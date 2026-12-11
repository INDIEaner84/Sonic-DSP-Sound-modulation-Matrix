/* Loop Station: Raster, Aufnahme, Overdub, Undo/Redo, Mute/Solo, Export. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('loopstation');
import {
  LOOP_ROLES, MAX_LOOP_TRACKS, createLoopTrack, createLoopStation,
  loopTicks, barsOfTicks, quantizeTick, snapToBar, trackAudible, audibleTracks,
  createRecorder, recorderNoteOn, recorderNoteOff, closeOpen, finalizeTake,
  applyTake, undo, redo, canUndo, canRedo, trackEvents, stationNotes,
  eventsInWindow, loopSeconds, exportLoopProject, stationSummary, activeTrack,
} from '../js/loopstation.js';
import { PPQ, BEATS_PER_BAR } from '../js/project.js';

/* ------------------------------------------------------------------- Raster */

test('Loop: sechs Rollen sind definiert', () => {
  eq(LOOP_ROLES.map((r) => r.id), ['drums', 'bass', 'chords', 'melody', 'perc', 'free']);
  for (const r of LOOP_ROLES) {
    assert(r.label && r.defaultPatch, `${r.id} unvollständig`);
    assert(['synth', 'drums'].includes(r.instrument), `${r.id}: Instrument ${r.instrument}`);
  }
  eq(MAX_LOOP_TRACKS, 8);
});

test('Loop: Tick-Länge hängt an der Taktzahl', () => {
  eq(loopTicks(1), BEATS_PER_BAR * PPQ);
  eq(loopTicks(4), 4 * BEATS_PER_BAR * PPQ);
  eq(loopTicks(0), BEATS_PER_BAR * PPQ, 'mindestens ein Takt');
  eq(barsOfTicks(loopTicks(3)), 3);
});

test('Loop: Quantisierung rastet und bleibt im Loop', () => {
  const loop = loopTicks(1);
  eq(quantizeTick(0, PPQ / 4, loop), 0);
  eq(quantizeTick(10, PPQ / 4, loop), 0, '10 Ticks rasten auf 0');
  eq(quantizeTick(100, PPQ / 4, loop), 120, '100 → 120');
  eq(quantizeTick(loop - 10, PPQ / 4, loop), 0, 'kurz vor Ende → Anfang');
  eq(quantizeTick(loop + 100, PPQ / 4, loop), 120, 'über das Ende hinaus gewrappt');
  eq(quantizeTick(-10, PPQ / 4, loop), 0, 'negativ bleibt gültig');
});

test('Loop: Taktgrenzen werden gesnappt', () => {
  const bar = BEATS_PER_BAR * PPQ;
  eq(snapToBar(0, bar), 0);
  eq(snapToBar(bar * 0.4, bar), 0);
  eq(snapToBar(bar * 0.6, bar), bar);
  eq(snapToBar(bar * 2.9, bar), bar * 3);
});

/* ------------------------------------------------------------- Spurverwaltung */

test('Loop: Station startet mit vier Rollen', () => {
  const st = createLoopStation();
  eq(st.tracks.length, 4);
  eq(st.tracks.map((t) => t.role), ['drums', 'bass', 'chords', 'melody']);
  eq(st.activeTrackId, st.tracks[0].id);
  eq(st.bars, 4);
  eq(st.overdub, true);
  assert(st.quantizeTicks > 0, 'Standard-Quantisierung gesetzt');
});

test('Loop: Spur übernimmt Instrument und Patch der Rolle', () => {
  const bass = createLoopTrack({ role: 'bass' });
  eq(bass.instrument, 'synth');
  eq(bass.patchName, 'Sub Bass');
  const drums = createLoopTrack({ role: 'drums' });
  eq(drums.instrument, 'drums');
});

test('Loop: Mute und Solo verhalten sich wie in der Engine', () => {
  const st = createLoopStation();
  const [a, b, c, d] = st.tracks;
  eq(audibleTracks(st).length, 4, 'alle vier Spuren klingen zunächst');

  b.muted = true;
  eq(audibleTracks(st).map((t) => t.id), [a.id, c.id, d.id], 'b ist stumm');
  b.muted = false;

  a.solo = true;
  eq(audibleTracks(st).map((t) => t.id), [a.id], 'Solo schaltet alle anderen stumm');
  a.solo = false;

  /* Solo + Mute auf derselben Spur: **Mute gewinnt** — genau wie in
   * `project.trackAudible`. Ein stummgeschalteter Solo-Kanal bleibt stumm;
   * das verhindert die Überraschung „Solo gedrückt, aber nichts zu hören". */
  d.muted = true;
  d.solo = true;
  assert(!trackAudible(d, st.tracks), 'Mute gewinnt gegen Solo');
  eq(audibleTracks(st).length, 0, 'nur die stumme Solo-Spur ist solo → nichts hörbar');

  d.solo = false;
  assert(!trackAudible(d, st.tracks), 'Mute ohne Solo ist stumm');
});

/* ---------------------------------------------------------------- Aufnahme */

function recordNotes(st, notes, { quantize = PPQ / 4, trackId = null } = {}) {
  const rec = createRecorder({ station: st, trackId: trackId || st.activeTrackId });
  const total = loopTicks(st.bars);
  for (const n of notes) {
    recorderNoteOn(rec, { tick: n.on, note: n.note, velocity: n.vel ?? 0.8, total });
    recorderNoteOff(rec, { tick: n.off, note: n.note, total });
  }
  return finalizeTake(rec, { quantize });
}

test('Loop: Aufnahme erzeugt einen Take mit quantisierten Events', () => {
  const st = createLoopStation();
  const take = recordNotes(st, [
    { on: 5, off: 240, note: 60 },
    { on: 480, off: 700, note: 64 },
  ]);
  eq(take.events.length, 2);
  eq(take.events[0].tick, 0, '5 → 0 quantisiert');
  eq(take.events[0].dur, 240);
  eq(take.events[1].tick, 480, 'bereits im Raster');
  eq(take.quantized, true);
  for (const e of take.events) assert(e.takeId, 'jedes Event kennt seinen Take');
});

test('Loop: Quantisierung 0 lässt die Rohposition stehen', () => {
  const st = createLoopStation();
  const take = recordNotes(st, [{ on: 7, off: 100, note: 60 }], { quantize: 0 });
  eq(take.events[0].tick, 7);
  eq(take.quantized, false);
});

test('Loop: Noten über das Loop-Ende werden gewrappt', () => {
  const st = createLoopStation();
  const total = loopTicks(st.bars);
  const take = recordNotes(st, [{ on: total - 20, off: total + 100, note: 60 }]);
  assert(take.events.length >= 1);
  const ev = take.events[0];
  assert(ev.tick >= 0 && ev.tick < total, `Tick ${ev.tick} außerhalb`);
});

test('Loop: offene Noten werden am Loop-Ende geschlossen', () => {
  const st = createLoopStation();
  const rec = createRecorder({ station: st });
  recorderNoteOn(rec, { tick: 100, note: 60, velocity: 0.8 });
  const closed = closeOpen(rec);
  eq(closed, 1);
  const take = finalizeTake(rec, { quantize: 0 });
  eq(take.events.length, 1);
  assert(take.events[0].dur > 0, 'Dauer gesetzt');
});

test('Loop: Note ohne Loslassen bekommt trotzdem eine Dauer', () => {
  const st = createLoopStation();
  const rec = createRecorder({ station: st });
  recorderNoteOn(rec, { tick: 240, note: 67 });
  const take = finalizeTake(rec, { quantize: 0 });
  eq(take.events.length, 1);
  assert(take.events[0].dur > 0);
});

test('Loop: Events sind stabil sortiert', () => {
  const st = createLoopStation();
  const take = recordNotes(st, [
    { on: 500, off: 600, note: 64 },
    { on: 100, off: 200, note: 60 },
    { on: 500, off: 600, note: 67 },
  ], { quantize: 0 });
  eq(take.events.map((e) => [e.tick, e.note]), [[100, 60], [500, 64], [500, 67]]);
});

test('Loop: Overdub legt eine Schicht dazu', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [{ on: 0, off: 240, note: 60 }]), { overdub: true });
  eq(activeTrack(st).takes.length, 1);
  eq(trackEvents(activeTrack(st)).length, 1);
  applyTake(st, id, recordNotes(st, [{ on: 480, off: 720, note: 64 }]), { overdub: true });
  eq(activeTrack(st).takes.length, 2);
  eq(trackEvents(activeTrack(st)).length, 2, 'beide Schichten klingen');
});

test('Loop: Ersetzen wirft die alten Takes weg', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [{ on: 0, off: 240, note: 60 }]), { overdub: true });
  applyTake(st, id, recordNotes(st, [{ on: 480, off: 720, note: 64 }]), { overdub: true });
  const r = applyTake(st, id, recordNotes(st, [{ on: 960, off: 1200, note: 67 }]), { overdub: false });
  eq(activeTrack(st).takes.length, 1);
  eq(trackEvents(activeTrack(st)).map((e) => e.note), [67]);
  eq(r.replaced.length, 2, 'alte Takes sind im Ergebnis erhalten');
});

/* ------------------------------------------------------------- Undo / Redo */

test('Loop: Undo nimmt den letzten Overdub zurück', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [{ on: 0, off: 240, note: 60 }]), { overdub: true });
  applyTake(st, id, recordNotes(st, [{ on: 480, off: 720, note: 64 }]), { overdub: true });
  eq(canUndo(st), true);
  const r = undo(st);
  eq(r.ok, true);
  eq(activeTrack(st).takes.length, 1);
  eq(trackEvents(activeTrack(st)).map((e) => e.note), [60]);
});

test('Loop: Redo stellt den Overdub wieder her', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [{ on: 0, off: 240, note: 60 }]), { overdub: true });
  applyTake(st, id, recordNotes(st, [{ on: 480, off: 720, note: 64 }]), { overdub: true });
  undo(st);
  eq(canRedo(st), true);
  redo(st);
  eq(activeTrack(st).takes.length, 2);
  eq(canRedo(st), false, 'Redo-Stapel ist danach leer');
});

test('Loop: Undo nach Ersetzen stellt die alten Takes wieder her', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [{ on: 0, off: 240, note: 60 }]), { overdub: true });
  applyTake(st, id, recordNotes(st, [{ on: 480, off: 720, note: 64 }]), { overdub: true });
  applyTake(st, id, recordNotes(st, [{ on: 960, off: 1200, note: 67 }]), { overdub: false });
  eq(activeTrack(st).takes.length, 1);
  undo(st);
  eq(activeTrack(st).takes.length, 2, 'beide alten Takes zurück');
  eq(trackEvents(activeTrack(st)).map((e) => e.note), [60, 64]);
});

test('Loop: neue Aufnahme löscht den Redo-Stapel', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [{ on: 0, off: 240, note: 60 }]), { overdub: true });
  undo(st);
  eq(canRedo(st), true);
  applyTake(st, id, recordNotes(st, [{ on: 100, off: 300, note: 62 }]), { overdub: true });
  eq(canRedo(st), false, 'nach neuer Aktion kein Redo mehr');
});

test('Loop: Undo ohne Aktion meldet den Grund', () => {
  const st = createLoopStation();
  const r = undo(st);
  eq(r.ok, false);
  assert(/nichts/i.test(r.reason), r.reason);
  eq(redo(st).ok, false);
});

test('Loop: Undo gilt pro Spur', () => {
  const st = createLoopStation();
  const [a, b] = st.tracks;
  applyTake(st, a.id, recordNotes(st, [{ on: 0, off: 240, note: 60 }], { trackId: a.id }), { overdub: true });
  applyTake(st, b.id, recordNotes(st, [{ on: 0, off: 240, note: 40 }], { trackId: b.id }), { overdub: true });
  eq(canUndo(st, a.id), true);
  eq(canUndo(st, b.id), true);
  undo(st, a.id);
  eq(trackEvents(st.tracks[0]).length, 0);
  eq(trackEvents(st.tracks[1]).length, 1, 'Spur B unberührt');
});

/* ------------------------------------------------------- Sync und Wiedergabe */

test('Loop: Wiedergabe-Fenster liefert Noten mit korrekter Zeit', () => {
  const st = createLoopStation();
  st.bpm = 120;
  st.bars = 1;
  const id = st.activeTrackId;
  /* Tick 0 und Tick 480 (= Beat 3 bei PPQ 480) */
  applyTake(st, id, recordNotes(st, [
    { on: 0, off: 240, note: 60 },
    { on: 480, off: 720, note: 64 },
  ], { quantize: 0 }), { overdub: true });

  /* Loop 1 Takt 4/4 bei 120 BPM = 2 s; PPQ 480 → 1920 Ticks = 2 s */
  near(loopSeconds(st), 2, 1e-9);
  const win = eventsInWindow(st, 0, 2);
  eq(win.length, 2);
  near(win[0].time, 0, 1e-9);
  near(win[1].time, 0.5, 1e-9, 'Tick 480 = 0,5 s');
});

test('Loop: Tempowechsel verschiebt die Wiedergabe, nicht die Noten', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [{ on: 480, off: 960, note: 60 }], { quantize: 0 }), { overdub: true });
  st.bpm = 60;
  st.bars = 1;
  const slow = eventsInWindow(st, 0, 10);
  eq(slow[0].time, 1, 'bei 60 BPM dauert ein Beat 1 s');
  st.bpm = 120;
  const fast = eventsInWindow(st, 0, 10);
  eq(fast[0].time, 0.5, 'bei 120 BPM 0,5 s');
  eq(trackEvents(activeTrack(st))[0].tick, 480, 'Tick bleibt unverändert');
});

test('Loop: stumme Spuren erscheinen nicht in der Wiedergabe', () => {
  const st = createLoopStation();
  const [a, b] = st.tracks;
  applyTake(st, a.id, recordNotes(st, [{ on: 0, off: 240, note: 60 }], { trackId: a.id }), { overdub: true });
  applyTake(st, b.id, recordNotes(st, [{ on: 0, off: 240, note: 40 }], { trackId: b.id }), { overdub: true });
  eq(eventsInWindow(st, 0, 10).length, 2);
  a.muted = true;
  eq(eventsInWindow(st, 0, 10).length, 1);
  eq(eventsInWindow(st, 0, 10, { onlyAudible: false }).length, 2, 'alle Spuren optional');
});

test('Loop: Wiedergabe ist zeitlich sortiert', () => {
  const st = createLoopStation();
  const id = st.activeTrackId;
  applyTake(st, id, recordNotes(st, [
    { on: 960, off: 1200, note: 67 },
    { on: 0, off: 240, note: 60 },
    { on: 480, off: 720, note: 64 },
  ], { quantize: 0 }), { overdub: true });
  const win = eventsInWindow(st, 0, 10);
  eq(win.map((e) => e.time), [...win.map((e) => e.time)].sort((a, b) => a - b));
});

/* ------------------------------------------------------------------ Export */

test('Loop: Export enthält alle hörbaren Spuren mit Noten', () => {
  const st = createLoopStation();
  const [a, b] = st.tracks;
  applyTake(st, a.id, recordNotes(st, [{ on: 0, off: 240, note: 60 }], { trackId: a.id }), { overdub: true });
  applyTake(st, b.id, recordNotes(st, [{ on: 0, off: 240, note: 36 }], { trackId: b.id }), { overdub: true });
  const r = exportLoopProject(st, { name: 'Mein Loop' });
  eq(r.ok, true);
  eq(r.project.name, 'Mein Loop');
  eq(r.project.tracks.length, 2, 'nur Spuren mit Noten');
  eq(r.project.tracks[0].events[0].note, 60);
  eq(r.project.bpm, st.bpm);
  eq(r.project.bars, st.bars);
});

test('Loop: Export ignoriert stumme Spuren', () => {
  const st = createLoopStation();
  const [a, b] = st.tracks;
  applyTake(st, a.id, recordNotes(st, [{ on: 0, off: 240, note: 60 }], { trackId: a.id }), { overdub: true });
  applyTake(st, b.id, recordNotes(st, [{ on: 0, off: 240, note: 36 }], { trackId: b.id }), { overdub: true });
  a.muted = true;
  const r = exportLoopProject(st);
  eq(r.project.tracks.length, 1, 'stumme Spur fehlt');
  eq(r.project.tracks[0].events[0].note, 36);
});

test('Loop: leerer Export wird mit Grund abgelehnt', () => {
  const st = createLoopStation();
  const r = exportLoopProject(st);
  eq(r.ok, false);
  assert(/keine Noten/i.test(r.errors[0]), r.errors[0]);
});

test('Loop: Export ohne Station wirft nicht', () => {
  const r = exportLoopProject(null);
  eq(r.ok, false);
  assert(r.errors.length > 0);
});

test('Loop: Zusammenfassung für die Anzeige', () => {
  const st = createLoopStation();
  applyTake(st, st.activeTrackId, recordNotes(st, [{ on: 0, off: 240, note: 60 }]), { overdub: true });
  const s = stationSummary(st);
  eq(s.length, 4);
  eq(s[0].notes, 1);
  eq(s[0].takes, 1);
  eq(s[0].canUndo, true);
  eq(s[0].audible, true);
  eq(stationNotes(st), 1);
});

/* ------------------------------------------------- Wiedergabe-Planung (pump)
 *
 * Der Fehler, den diese Tests festhalten: `pump()` plante den Inhalt des
 * **letzten Fensters** komplett neu. Weil sich die Fenster überlappen (160 ms
 * Vorlauf, 40 ms Schritt), wurde jede Note bis zu viermal angeschlagen. Die
 * Simulation hier bildet die Fensterlogik exakt nach — ohne Browser, aber mit
 * der echten `eventsInWindow`-Funktion und einer vorgestellten Uhr.
 */

/** Bildet die Planungsschleife aus `view-loop.js` nach (gleiche Konstanten). */
function simulatePlanning(station, { stepSec = 0.04, ahead = 0.16, runs = 2 } = {}) {
  const loopSec = loopSeconds(station);
  const scheduled = [];
  let plannedLoopId = null;
  let plannedUntil = 0;
  for (let t = 0; t <= runs * loopSec - 1e-9; t += stepSec) {
    const loopIndex = Math.floor(t / loopSec);
    const inLoop = t - loopIndex * loopSec;
    const to = Math.min(loopSec, inLoop + ahead);
    const loopId = String(loopIndex);
    if (plannedLoopId !== loopId) {
      plannedLoopId = loopId;
      plannedUntil = 0;
    }
    const from2 = plannedUntil;
    if (to <= from2) continue;
    plannedUntil = to;
    for (const ev of eventsInWindow(station, from2, to)) {
      scheduled.push({ note: ev.note, when: +(loopIndex * loopSec + ev.time).toFixed(3) });
    }
  }
  return scheduled;
}

function stationWithBeats() {
  const st = createLoopStation({ roleIds: ['drums'] });
  st.bpm = 120;
  st.bars = 1;
  const trackId = st.tracks[0].id;
  const rec = createRecorder({ station: st, trackId, startTick: 0 });
  const total = loopTicks(1);
  for (let beat = 0; beat < 4; beat++) {
    /* PPQ 480: ein Viertel = 480 Ticks. Die Note hält ein Achtel (240). */
    recorderNoteOn(rec, { tick: beat * PPQ, note: 60 + beat, velocity: 0.8, total });
    recorderNoteOff(rec, { tick: beat * PPQ + PPQ / 2, note: 60 + beat, total });
  }
  applyTake(st, trackId, finalizeTake(rec, { quantize: 0 }), { overdub: false });
  return st;
}

test('Loop-Wiedergabe: jede Note wird pro Durchlauf genau einmal geplant', () => {
  const st = stationWithBeats();
  const scheduled = simulatePlanning(st, { runs: 2 });
  /* 4 Noten × 2 Durchläufe = 8. Vorher waren es 27 — hörbar als Stottern. */
  eq(scheduled.length, 8);
  const counts = {};
  for (const s of scheduled) counts[s.note] = (counts[s.note] || 0) + 1;
  for (const note of [60, 61, 62, 63]) eq(counts[note], 2, `Note ${note}`);
});

test('Loop-Wiedergabe: Noten liegen im Raster, nicht verschoben', () => {
  const st = stationWithBeats();
  const scheduled = simulatePlanning(st, { runs: 1 });
  /* 120 BPM, 4/4: Viertel bei 0, 0.5, 1.0, 1.5 s. */
  eq(scheduled.map((s) => s.when), [0, 0.5, 1, 1.5]);
});

test('Loop-Wiedergabe: auch bei unruhiger Uhr keine Doppelanschläge', () => {
  const st = stationWithBeats();
  /* Schrittweite 37 ms statt 40 ms — die Fenster überlappen anders, das darf
   * das Ergebnis nicht ändern. */
  const scheduled = simulatePlanning(st, { runs: 3, stepSec: 0.037 });
  eq(scheduled.length, 12, '4 Noten × 3 Durchläufe');
});

test('Loop-Wiedergabe: stumme Spur wird nicht geplant', () => {
  const st = stationWithBeats();
  st.tracks[0].muted = true;
  eq(simulatePlanning(st, { runs: 1 }).length, 0);
});
