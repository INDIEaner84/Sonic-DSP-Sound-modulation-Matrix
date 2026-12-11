/* Sonic DSP — Loop Station
 * ----------------------------------------------------------------------------
 * Reine Logik. Kein DOM, kein Audio, keine Zeitquelle.
 *
 * Was eine Loop Station von einer Spur-Liste unterscheidet:
 *  1. **Aufnahme an der Taktgrenze.** Eine Aufnahme beginnt immer an einem
 *     Taktanfang und endet an einem Taktanfang. Noten, die „zwischendrin"
 *     gedrückt werden, landen im Raster — nicht dort, wo der Finger war.
 *  2. **Alle Spuren teilen eine Zeitbasis.** Ändert sich das Tempo, ändert
 *     sich die Wiedergabe, nicht die Aufnahme (Ticks, keine Sekunden).
 *  3. **Overdub** legt eine neue Schicht über die bestehende, ohne sie zu
 *     löschen.
 *  4. **Undo/Redo** arbeitet auf Schichten (Takes), nicht auf einzelnen Noten.
 *     Ein „Undo" nach einem misslungenen Durchgang entfernt genau diesen.
 *
 * Datenmodell pro Spur:
 *   { id, name, role, instrument, muted, solo, gain, takes: [{ id, events }] }
 *   events: { tick, dur, note, vel, takeId } — tick in Ticks ab Loop-Anfang.
 */

import { PPQ, BEATS_PER_BAR, LIMITS } from './project.js';

/** Die sechs Spur-Rollen, die der Auftrag nennt. */
export const LOOP_ROLES = [
  { id: 'drums', label: 'Drums', instrument: 'drums', defaultPatch: 'Noise Hat', color: '#ff7a5c' },
  { id: 'bass', label: 'Bass', instrument: 'synth', defaultPatch: 'Sub Bass', color: '#54d7c7' },
  { id: 'chords', label: 'Akkorde', instrument: 'synth', defaultPatch: 'Drift Pad', color: '#8f7bff' },
  { id: 'melody', label: 'Melodie', instrument: 'synth', defaultPatch: 'Pluck Lead', color: '#ffb245' },
  { id: 'perc', label: 'Percussion', instrument: 'drums', defaultPatch: 'Noise Hat', color: '#e8e05c' },
  { id: 'free', label: 'Frei', instrument: 'synth', defaultPatch: 'Init Lead', color: '#7ad6ff' },
];

export const MAX_LOOP_TRACKS = 8;

let seq = 0;
const nextId = (prefix) => `${prefix}${Date.now().toString(36)}-${(seq++).toString(36)}`;

/* ---------------------------------------------------------------- Spurverwaltung */

export function createLoopTrack({ role = 'free', name, index = 0 } = {}) {
  const spec = LOOP_ROLES.find((r) => r.id === role) || LOOP_ROLES[5];
  return {
    id: nextId('lt'),
    name: (name || spec.label).slice(0, LIMITS.maxTrackName),
    role: spec.id,
    instrument: spec.instrument,
    patchName: spec.defaultPatch,
    muted: false,
    solo: false,
    gain: 0.8,
    takes: [],
    /** Verlauf für Undo/Redo — nur IDs, damit die Takes selbst unveränderlich bleiben. */
    undoStack: [],
    redoStack: [],
  };
}

export function createLoopStation({ roleIds = ['drums', 'bass', 'chords', 'melody'] } = {}) {
  const tracks = roleIds.slice(0, MAX_LOOP_TRACKS).map((role, i) => createLoopTrack({ role, index: i }));
  return {
    version: 1,
    tracks,
    activeTrackId: tracks[0] ? tracks[0].id : null,
    /** Loop-Länge in Takten — frei einstellbar (1–16). */
    bars: 4,
    bpm: 110,
    metronome: true,
    countInBars: 1,
    quantizeTicks: PPQ / 4, // 1/16 als Standard
    overdub: true,
    /** Wiedergabe-Sicht: welche Spur klingt? (mute/solo aufgelöst) */
  };
}

export const activeTrack = (station) => (station ? station.tracks.find((t) => t.id === station.activeTrackId) : null);

/**
 * Hörbarkeit inkl. Solo-Logik.
 *
 * **Bewusst identisch zu `project.trackAudible`** (Mute gewinnt immer, Solo
 * schaltet die übrigen stumm). Eine eigene, „ähnliche" Regel wäre eine zweite
 * Wahrheit — die Loop Station muss klingen wie der Rest der App.
 */
export function trackAudible(track, tracks) {
  if (!track) return false;
  if (track.muted) return false;
  const anySolo = tracks.some((t) => t.solo);
  return !anySolo || track.solo;
}

export function audibleTracks(station) {
  if (!station) return [];
  return station.tracks.filter((t) => trackAudible(t, station.tracks));
}

/* --------------------------------------------------------------------- Raster */

/** Ticks pro Loop. */
export const loopTicks = (bars) => Math.max(1, Math.round(bars)) * BEATS_PER_BAR * PPQ;
export const barsOfTicks = (ticks) => Math.max(1, Math.round(ticks / (BEATS_PER_BAR * PPQ)));

/**
 * Quantisierung relativ zur Loop-Länge. `step` ist der Rasterabstand in Ticks.
 * Rückgabe ist immer im Bereich [0, loopTicks) — eine Note am Ende landet also
 * am Anfang, nicht außerhalb.
 */
export function quantizeTick(tick, step, total = loopTicks(4)) {
  const s = Math.max(1, Math.round(step));
  let q = Math.round(tick / s) * s;
  q %= total;
  if (q < 0) q += total;
  return q;
}

/** Welche Taktgrenze liegt am nächsten (für „Aufnahme beginnt im Takt")? */
export function snapToBar(tick, barTicks = BEATS_PER_BAR * PPQ) {
  return Math.round(tick / barTicks) * barTicks;
}

/* ------------------------------------------------------------------- Aufnahme */

/**
 * Aufnahmepuffer. Sammelt Noten mit **roher** Tick-Position (ungequantisiert)
 * und liefert am Ende einen Take. Die Quantisierung passiert bewusst erst
 * beim Abschließen: So kann der Nutzer sie nachträglich ändern, ohne neu
 * aufzunehmen.
 */
export function createRecorder({ station, trackId = null, startTick = 0 } = {}) {
  return {
    station,
    trackId: trackId || (station && station.activeTrackId),
    startTick: Math.max(0, Math.round(startTick)),
    open: new Map(), // note -> {tick, vel}
    events: [],
    startedAt: null, // wird vom Aufrufer gesetzt (Zeit der UI)
    cancelled: false,
  };
}

/**
 * Note im Puffer beginnen. `tick` ist die Position **im Loop** (nicht global),
 * also bereits modulo der Loop-Länge.
 */
export function recorderNoteOn(rec, { tick, note, velocity = 0.8, total = null }) {
  if (!rec || rec.cancelled) return null;
  const loop = total || loopTicks(rec.station.bars);
  const pos = ((Math.round(tick) % loop) + loop) % loop;
  const ev = { tick: pos, note, vel: velocity, open: true };
  rec.events.push(ev);
  rec.open.set(note, ev);
  return ev;
}

export function recorderNoteOff(rec, { tick, note, total = null }) {
  if (!rec || rec.cancelled) return null;
  const ev = rec.open.get(note);
  if (!ev) return null;
  const loop = total || loopTicks(rec.station.bars);
  const pos = ((Math.round(tick) % loop) + loop) % loop;
  ev.dur = Math.max(1, pos - ev.tick);
  ev.open = false;
  rec.open.delete(note);
  return ev;
}

/** Offene Noten schließen (z. B. wenn die Aufnahme stoppt, während eine Taste liegt). */
export function closeOpen(rec, { total = null } = {}) {
  if (!rec) return 0;
  const loop = total || loopTicks(rec.station.bars);
  let n = 0;
  for (const [, ev] of rec.open) {
    ev.dur = Math.max(1, loop - ev.tick);
    ev.open = false;
    n += 1;
  }
  rec.open.clear();
  return n;
}

/**
 * Puffer in einen Take verwandeln — hier passiert die Quantisierung.
 *
 * `quantize`: Rasterweite in Ticks (0 = keine Quantisierung).
 * Ergebnis-Events tragen ihren Take, damit Undo sie als Gruppe entfernt.
 */
export function finalizeTake(rec, { quantize = PPQ / 4, id = null } = {}) {
  if (!rec) return null;
  closeOpen(rec);
  const loop = loopTicks(rec.station.bars);
  const takeId = id || nextId('tk');
  const events = rec.events
    .filter((e) => e.dur > 0)
    .map((e) => {
      const start = quantize > 0 ? quantizeTick(e.tick, quantize, loop) : e.tick;
      const end = quantize > 0 ? quantizeTick(e.tick + e.dur, quantize, loop) : e.tick + e.dur;
      /* Die Dauer wird aus **beiden** quantisierten Enden berechnet. Sonst
       * würde eine Note, die auf 0 gerastet wird, ihre ungerastete Länge
       * behalten und minimal neben dem Raster enden. */
      let dur = end - start;
      if (dur <= 0) dur += loop;
      return {
        tick: start,
        dur: Math.max(1, dur),
        note: e.note,
        vel: e.vel,
        takeId,
      };
    })
    /* Stabile Ordnung: gleiche Ticks nach Tonhöhe, damit Vergleiche in Tests
     * nicht von der Aufnahmereihenfolge abhängen. */
    .sort((a, b) => a.tick - b.tick || a.note - b.note);

  return { id: takeId, events, quantized: quantize > 0, quantize };
}

/**
 * Take auf eine Spur legen.
 *
 * `overdub: true`  → neuer Take kommt dazu (Schicht).
 * `overdub: false` → ersetzt die bisherigen Takes (nach Undo möglich).
 *
 * Rückgabe: { ok, track, replaced } — `replaced` sind die alten Takes, damit
 * Undo sie zurückholen kann.
 */
export function applyTake(station, trackId, take, { overdub = true } = {}) {
  const track = station.tracks.find((t) => t.id === trackId);
  if (!track || !take) return { ok: false, track: null, replaced: [] };
  const replaced = overdub ? [] : track.takes.slice();
  if (!overdub) track.takes = [];

  /* Ein Take mit denselben Noten an derselben Stelle wie ein bestehender
   * würde doppelt klingen. Bei Overdub ist das gewollt (Verstärkung), bei
   * Ersetzen nicht — deshalb hier keine Filterung. */
  track.takes.push(take);
  track.undoStack.push({ type: overdub ? 'add' : 'replace', take, replaced });
  track.redoStack = [];
  return { ok: true, track, replaced };
}

/** Undo: letzten Vorgang auf dieser Spur zurücknehmen. */
export function undo(station, trackId = null) {
  const track = station.tracks.find((t) => t.id === (trackId || station.activeTrackId));
  if (!track || !track.undoStack.length) return { ok: false, reason: 'nichts rückgängig zu machen' };
  const action = track.undoStack.pop();
  if (action.type === 'add') {
    const i = track.takes.findIndex((t) => t.id === action.take.id);
    if (i >= 0) track.takes.splice(i, 1);
  } else {
    /* Ersetzen rückgängig: den neuen Take weg, die alten zurück. */
    const i = track.takes.findIndex((t) => t.id === action.take.id);
    if (i >= 0) track.takes.splice(i, 1);
    track.takes = action.replaced.concat(track.takes);
  }
  track.redoStack.push(action);
  return { ok: true, track, action: action.type };
}

/** Redo: letzten Undo wiederherstellen. */
export function redo(station, trackId = null) {
  const track = station.tracks.find((t) => t.id === (trackId || station.activeTrackId));
  if (!track || !track.redoStack.length) return { ok: false, reason: 'nichts wiederherzustellen' };
  const action = track.redoStack.pop();
  if (action.type === 'add') {
    track.takes.push(action.take);
  } else {
    const i = track.takes.findIndex((t) => t.id === action.take.id);
    if (i >= 0) track.takes.splice(i, 1);
    track.takes = [action.take];
  }
  track.undoStack.push(action);
  return { ok: true, track, action: action.type };
}

export const canUndo = (station, trackId = null) => {
  const track = station.tracks.find((t) => t.id === (trackId || station.activeTrackId));
  return !!(track && track.undoStack.length);
};
export const canRedo = (station, trackId = null) => {
  const track = station.tracks.find((t) => t.id === (trackId || station.activeTrackId));
  return !!(track && track.redoStack.length);
};

/** Alle Events einer Spur (über alle Takes), stabil sortiert. */
export function trackEvents(track) {
  if (!track) return [];
  const out = [];
  for (const take of track.takes) for (const ev of take.events) out.push(ev);
  out.sort((a, b) => a.tick - b.tick || a.note - b.note);
  return out;
}

/** Gesamtzahl Noten in der Station. */
export function stationNotes(station) {
  return (station ? station.tracks : []).reduce((n, t) => n + t.takes.reduce((m, k) => m + k.events.length, 0), 0);
}

/**
 * Noten, die in einem Zeitfenster beginnen — die Wiedergabe-Schnittstelle.
 *
 * `from`/`to` sind Sekunden relativ zum Loop-Anfang. Ticks werden über
 * `secPerTick` umgerechnet, damit ein Tempowechsel nur diese Rechnung
 * verschiebt und nicht die Daten.
 */
export function eventsInWindow(station, from, to, { onlyAudible = true } = {}) {
  const loopSec = (station.bars * BEATS_PER_BAR * 60) / station.bpm;
  const secPerTick = loopSec / loopTicks(station.bars);
  const out = [];
  const tracks = onlyAudible ? audibleTracks(station) : station.tracks;
  for (const track of tracks) {
    for (const ev of trackEvents(track)) {
      const t = ev.tick * secPerTick;
      if (t >= from && t < to) {
        out.push({
          trackId: track.id,
          note: ev.note,
          velocity: ev.vel,
          time: t,
          dur: ev.dur * secPerTick,
          gain: track.gain,
          instrument: track.instrument,
          patchName: track.patchName,
        });
      }
    }
  }
  return out.sort((a, b) => a.time - b.time || a.note - b.note);
}

/** Loop-Dauer in Sekunden. */
export function loopSeconds(station) {
  return (station.bars * BEATS_PER_BAR * 60) / station.bpm;
}

/* -------------------------------------------------------------------- Export */

/**
 * Loop als eigenständiges Projekt (nicht als Audiodatei).
 *
 * Warum kein Audio: Die Loop Station speichert Noten. Ein Audioexport würde
 * die Klangregler einfrieren und beim nächsten Tempowechsel falsch klingen.
 * Für eine Audiodatei gibt es den Mix-Mitschnitt (`recorder.js`) — das ist der
 * ehrliche Weg, und er ist bereits getestet.
 *
 * Rückgabe: { ok, project, errors }
 */
export function exportLoopProject(station, { name = 'Loop' } = {}) {
  if (!station) return { ok: false, project: null, errors: ['keine Loop Station'] };
  if (!stationNotes(station)) return { ok: false, project: null, errors: ['keine Noten aufgenommen'] };
  /* Nur Spuren mit Inhalt exportieren: leere Spuren im Export wären Rauschen
   * (und beim Import leere Spuren im Projekt). */
  const tracks = audibleTracks(station).filter((t) => trackEvents(t).length > 0);
  if (!tracks.length) return { ok: false, project: null, errors: ['keine hörbare Spur — nichts zu exportieren'] };
  if (!stationNotes(station)) return { ok: false, project: null, errors: ['keine Noten aufgenommen'] };

  return {
    ok: true,
    errors: [],
    project: {
      name: String(name).slice(0, LIMITS.maxProjectName),
      bpm: station.bpm,
      bars: station.bars,
      metronome: station.metronome,
      tracks: tracks.map((t) => ({
        name: t.name,
        instrument: t.instrument,
        patchName: t.patchName,
        gain: t.gain,
        events: trackEvents(t).map((e) => ({
          tick: e.tick, dur: e.dur, note: e.note, vel: e.vel,
        })),
      })),
    },
  };
}

/** Zustand für die Anzeige: was ist auf welcher Spur? */
export function stationSummary(station) {
  if (!station) return [];
  return station.tracks.map((t) => {
    const events = trackEvents(t);
    return {
      id: t.id,
      name: t.name,
      role: t.role,
      takes: t.takes.length,
      notes: events.length,
      audible: trackAudible(t, station.tracks),
      muted: t.muted,
      solo: t.solo,
      gain: t.gain,
      canUndo: canUndo(station, t.id),
      canRedo: canRedo(station, t.id),
      lastNote: events.length ? events[events.length - 1].note : null,
    };
  });
}
