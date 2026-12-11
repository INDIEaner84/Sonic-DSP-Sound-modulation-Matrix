/* Sonic DSP — Bereich IMPRO (Improvisations-Studio)
 * ----------------------------------------------------------------------------
 * Begleitung aus Akkorden, Bass und Drums, freies Spiel darüber, Hinweise auf
 * passende Töne und eine ehrliche Analyse am Ende.
 *
 * Die Begleitung läuft als **geplante Notenfolge** über die Engine und wird
 * bei jeder Wiederholung neu geplant (Lookahead). So bleibt sie im Tempo,
 * auch wenn der Browser kurz beschäftigt ist.
 */

import {
  buildCompanion,
  hintForBeat,
  variation,
  analyseOverChords,
  PROGRESSIONS,
  PROGRESSION_IDS,
} from './improvisation.js';
import {
  SCALES,
  SCALE_IDS,
  NOTE_NAMES,
  noteToName,
} from './theory.js';
import { DRUM_KIT } from './state.js';
import { recordSolo } from './solo-capture.js';
import { el, fillSelect, playSequence } from './view-common.js';

export const STYLES = [
  { id: 'pop', label: 'Pop (gerade)' },
  { id: 'ballad', label: 'Ballade (halb)' },
  { id: 'walking', label: 'Walking Bass' },
  { id: 'halfTime', label: 'Half Time' },
];

export function createImproView({
  doc = document,
  engine,
  clock,
  views,
  toast = () => {},
  getTrackIds = null,
  onExport = null,
  onRecordSolo = null,
}) {
  const $ = (id) => doc.getElementById(id);
  const now = () => clock.now();

  const state = {
    companion: null,
    playing: false,
    startAt: 0,
    loopIndex: 0,
    seqs: [],
    played: [], // gespielte Noten mit Zeit relativ zum Begleitungsstart
    timer: null,
    ticker: null,
    rootPc: 0,
    scaleId: 'major',
    progressionId: 'pop',
    style: 'pop',
    recording: false,
  };

  /* ---------------------------------------------------------------- Begleitung */

  function build() {
    state.companion = buildCompanion({
      rootPc: state.rootPc,
      scaleId: state.scaleId,
      progressionId: state.progressionId,
      bpm: 100,
      beatsPerChord: 4,
      style: state.style,
    });
    renderChords();
    renderHints(null);
    return state.companion;
  }

  function renderChords(activeIndex = -1) {
    const host = $('improChords');
    if (!host || !state.companion) return;
    host.innerHTML = '';
    state.companion.chords.forEach((c, i) => {
      const chip = el('span', 'chord-chip' + (i === activeIndex ? ' is-now' : ''));
      chip.append(el('span', null, c.label), el('small', null, c.roman));
      chip.title = `Akkordtöne: ${c.notes.map(noteToName).join(' ')}`;
      host.appendChild(chip);
    });
  }

  function renderHints(beat) {
    const host = $('improHints');
    if (!host || !state.companion) return;
    host.innerHTML = '';
    const hint = beat == null ? null : hintForBeat(state.companion, beat, { octave: 4 });
    const scale = state.companion.scale;

    const safe = el('div', 'hint-block good');
    safe.append(el('b', null, `Sicher: ${scale.label}`), el('p', null,
      'Diese Töne passen immer, weil sie in der Skala liegen.'));
    const safeNotes = el('div', 'hint-notes');
    for (const n of (hint ? hint.scaleTones : scale.notes.slice(0, 7))) {
      safeNotes.appendChild(el('span', null, noteToName(n)));
    }
    safe.appendChild(safeNotes);

    const colorBlock = el('div', 'hint-block color');
    colorBlock.append(el('b', null, 'Farbe: reizvoll, aber ungewohnt'));
    const colorText = el('p', null, scale.color && scale.color.length
      ? scale.color.map((c) => c.name).join(', ')
      : 'In dieser Skala gibt es keine typischen Farbtöne — der Klang ist in sich geschlossen.');
    colorBlock.appendChild(colorText);
    if (scale.color && scale.color.length) {
      const why = el('p', null, scale.color[0].why);
      colorBlock.appendChild(why);
    }

    const caution = el('div', 'hint-block caution');
    caution.append(el('b', null, 'Vorsicht: klingt leicht nach Fehler'),
      el('p', null, 'Töne außerhalb der Skala klingen nur dann gut, wenn sie bewusst gesetzt sind — '
        + 'z. B. als kurzer Durchgang, nicht als gehaltener Ton.'));

    host.append(safe);
    if (hint) {
      const best = el('div', 'hint-block');
      best.append(el('b', null, `Jetzt: ${hint.label}`), el('p', null, hint.note));
      const chordNotesEl = el('div', 'hint-notes');
      for (const n of hint.chordTones) chordNotesEl.appendChild(el('span', null, noteToName(n)));
      best.appendChild(chordNotesEl);
      host.appendChild(best);
    }
    host.append(colorBlock, caution);

    const nowHost = $('improNow');
    if (nowHost) {
      nowHost.innerHTML = '';
      nowHost.append(
        el('div', null, hint ? `Akkord: ${hint.label}` : `Folge: ${state.companion.progression.label}`),
        el('div', null, `${state.companion.progression.character}`),
      );
    }
  }

  /* --------------------------------------------------------------- Wiedergabe */

  function start() {
    if (!engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN', 'warn');
      return;
    }
    if (!state.companion) build();
    if (!getTrackIds) {
      toast('Begleitung nicht verdrahtet', 'err');
      return;
    }
    const ids = getTrackIds();
    if (!ids || !ids.ok) {
      toast(ids && ids.error ? ids.error : 'Begleit-Spuren fehlen', 'err');
      return;
    }

    stop();
    state.playing = true;
    state.played = [];
    state.startAt = engine.ctx.currentTime + 0.12;
    state.loopIndex = 0;
    planLoop(state.startAt);

    const btn = $('improStartBtn');
    if (btn) btn.disabled = true;
    const stopBtn = $('improStopBtn');
    if (stopBtn) stopBtn.disabled = false;
    const tag = $('improTag');
    if (tag) tag.textContent = 'LÄUFT';

    if (state.ticker) clearInterval(state.ticker);
    state.ticker = setInterval(() => follow(), 60);
    toast('Begleitung läuft — spiele darüber', 'ok');
  }

  /** Plant einen Durchlauf der Folge ab `at`. */
  function planLoop(at) {
    const c = state.companion;
    const ids = getTrackIds();
    const beatSec = 60 / c.bpm;

    const chordTrack = ids.chords;
    const bassTrack = ids.bass;
    const drumTrack = ids.drums;

    /* Akkorde: als Arpeggio, damit es nicht wie ein Orgelpunkt klingt. */
    const chordNotes = [];
    for (const ch of c.chords) {
      const startBeat = ch.startBeat;
      ch.notes.forEach((midi, i) => {
        chordNotes.push({ midi, time: (startBeat + i * 0.5) * beatSec, dur: beatSec * 0.45 });
      });
      /* Zweite Hälfte: Akkord noch einmal, höher — gibt Bewegung. */
      ch.notes.forEach((midi, i) => {
        chordNotes.push({ midi: midi + 12, time: (startBeat + 2 + i * 0.5) * beatSec, dur: beatSec * 0.45 });
      });
    }

    const bassNotes = c.bass.map((b) => ({
      midi: b.midi, time: b.startBeat * beatSec, dur: b.beats * beatSec * 0.9,
    }));

    const drumNotes = c.drums.map((d) => ({
      midi: drumNoteFor(d.kind),
      time: d.startBeat * beatSec,
      dur: 0.08,
      velocity: d.accent ? 0.95 : d.kind === 'hat' ? 0.45 : 0.8,
    })).filter((d) => d.midi);

    /* `playSequence` plant jeden Ton mit absoluter Zeit (`now`), damit die
     * Begleitung samplegenau im Takt liegt und nicht am Timer hängt. */
    const loops = [
      chordTrack ? playSequence(engine, chordNotes, { trackId: chordTrack, now: at }) : null,
      bassTrack ? playSequence(engine, bassNotes, { trackId: bassTrack, now: at }) : null,
      drumTrack ? playSequence(engine, drumNotes, { trackId: drumTrack, now: at }) : null,
    ].filter(Boolean);

    state.seqs = loops;
    state.loopRefs = loops;
    state.nextAt = at + c.seconds;
  }

  function drumNoteFor(kind) {
    const map = { kick: 'kick', snare: 'snare', hat: 'hatClosed' };
    const entry = DRUM_KIT.find((d) => d.id === map[kind]);
    return entry ? entry.note : null;
  }

  /** Position verfolgen und bei Bedarf die nächste Runde planen. */
  function follow() {
    if (!state.playing || !engine.ctx) return;
    const c = state.companion;
    const t = engine.ctx.currentTime - state.startAt;
    if (t < 0) return;
    const pos = ((t % c.seconds) + c.seconds) % c.seconds;
    const beats = (pos / c.seconds) * c.totalBeats;
    const idx = c.chords.findIndex((ch) => beats >= ch.startBeat && beats < ch.startBeat + ch.beats);
    if (idx !== state.chordIndex) {
      state.chordIndex = idx;
      renderChords(idx);
      renderHints(beats);
    }
    const bar = Math.floor(beats / c.beatsPerBar) + 1;
    const beat = Math.floor(beats % c.beatsPerBar) + 1;
    const nowHost = $('improNow');
    if (nowHost && nowHost.firstChild) {
      const line = nowHost.querySelector('.impro-pos');
      const text = `${bar}.${beat}`;
      if (line) line.textContent = text;
      else {
        const p = el('div', 'impro-pos', text);
        nowHost.appendChild(p);
      }
    }
    /* Nächste Runde 0,8 s vor Schluss planen. */
    if (state.nextAt && engine.ctx.currentTime > state.nextAt - 0.8) {
      const at = state.nextAt;
      state.nextAt = null;
      planLoop(at);
    }
  }

  function stop() {
    state.playing = false;
    if (state.ticker) clearInterval(state.ticker);
    state.ticker = null;
    for (const s of state.seqs || []) if (s && s.stop) s.stop();
    state.seqs = [];
    state.nextAt = null;
    if (engine) engine.allNotesOff();
    const btn = $('improStartBtn');
    if (btn) btn.disabled = false;
    const stopBtn = $('improStopBtn');
    if (stopBtn) stopBtn.disabled = true;
    const tag = $('improTag');
    if (tag) tag.textContent = 'BEREIT';
    renderChords(-1);
  }

  /* ----------------------------------------------------------------- Analyse */

  function onNote(midi) {
    if (!state.playing || !engine.ctx) return;
    const t = engine.ctx.currentTime - state.startAt;
    state.played.push({ midi, time: Math.max(0, t) });
    renderAnalysis();
  }

  function renderAnalysis() {
    const host = $('improAnalysis');
    if (!host) return;
    host.innerHTML = '';
    if (!state.played.length) {
      host.append(el('p', 'hint', 'Spiele über die Begleitung — die Analyse entsteht aus deinen Tönen.'));
      return;
    }
    const analysis = analyseOverChords(state.played, state.companion);
    const stats = el('p', null,
      `${state.played.length} Töne · Umfang ${Math.max(...state.played.map((n) => n.midi)) - Math.min(...state.played.map((n) => n.midi))} Halbtöne`);
    host.appendChild(stats);
    for (const o of analysis.observations) host.appendChild(el('p', null, o));
    if (onExport) onExport({ notes: state.played.slice(), analysis });
  }

  /**
   * Solo-Mitschnitt starten.
   *
   * Aufgenommen wird nur die Solostimme (die aktuell aktive Spielspur), nicht
   * die Begleitung — sonst wäre es ein Mix und keine Aufnahme der
   * Improvisation. Die Dauer entspricht zwei vollen Durchläufen der
   * Akkordfolge, damit ein musikalisches Ganzes entsteht.
   */
  async function recordSoloTake() {
    if (!engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN', 'warn');
      return { ok: false, error: 'kein Audio' };
    }
    if (state.recording) {
      toast('Aufnahme läuft bereits', 'warn');
      return { ok: false, error: 'läuft bereits' };
    }
    const btn = $('improRecordBtn');
    const hint = $('improRecordHint');
    const ids = getTrackIds ? getTrackIds() : null;
    if (!ids || !ids.ok || !ids.solo) {
      toast('Keine Solo-Spur verdrahtet', 'err');
      return { ok: false, error: 'keine Solo-Spur' };
    }
    const loops = 2;
    const seconds = state.companion ? state.companion.seconds * loops : 8;

    state.recording = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'nimmt auf …';
    }
    if (hint) hint.textContent = `Aufnahme läuft (${seconds.toFixed(1)} s) — spiele jetzt.`;
    try {
      const result = await recordSolo(engine.ctx, {
        seconds,
        trackIds: [ids.solo],
        /* Die Engine hält ihre Ketten in `chains` (trackId → {input, pan, gain}). */
        lookup: (id) => (engine.chains ? engine.chains.get(id) || null : null),
        onProgress: (p) => {
          if (btn) btn.textContent = `nimmt auf … ${Math.round(p * 100)} %`;
        },
      });
      if (!result.ok) {
        toast(result.error || 'Aufnahme fehlgeschlagen', 'warn');
        return result;
      }
      if (onRecordSolo) onRecordSolo(result);
      toast('Solo aufgenommen — als WAV bereit', 'ok');
      if (hint) hint.textContent = `Aufnahme fertig (${(result.duration || seconds).toFixed(1)} s).`;
      return result;
    } finally {
      state.recording = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Solo aufnehmen';
      }
    }
  }

  function doVariation() {
    if (!state.companion) build();
    const kinds = ['substitute', 'extend', 'modal'];
    state.variationIndex = ((state.variationIndex || 0) + 1) % kinds.length;
    const v = variation(state.companion, kinds[state.variationIndex]);
    if (!v) return;
    /* Modal: Skala wirklich wechseln. */
    if (v.kind === 'modal') {
      state.scaleId = v.scaleId;
      const sel = $('improScale');
      if (sel) sel.value = v.scaleId;
      build();
    }
    toast(`${v.label}: ${v.description}`, 'ok');
    const host = $('improHints');
    if (host) {
      const block = el('div', 'hint-block color');
      block.append(el('b', null, v.label), el('p', null, v.description));
      host.prepend(block);
    }
  }

  /* -------------------------------------------------------------------- Init */

  fillSelect($('improRoot'), NOTE_NAMES.map((n, i) => ({ value: i, label: n })), state.rootPc);
  fillSelect($('improScale'), SCALE_IDS.map((id) => ({ value: id, label: SCALES[id].label })), state.scaleId);
  fillSelect($('improProgression'), PROGRESSION_IDS.map((id) => ({ value: id, label: PROGRESSIONS[id].label })), state.progressionId);
  fillSelect($('improStyle'), STYLES.map((s) => ({ value: s.id, label: s.label })), state.style);

  $('improRoot')?.addEventListener('change', (e) => { state.rootPc = Number(e.target.value); build(); });
  $('improScale')?.addEventListener('change', (e) => { state.scaleId = e.target.value; build(); });
  $('improProgression')?.addEventListener('change', (e) => { state.progressionId = e.target.value; build(); });
  $('improStyle')?.addEventListener('change', (e) => { state.style = e.target.value; build(); });
  $('improStartBtn')?.addEventListener('click', start);
  $('improStopBtn')?.addEventListener('click', stop);
  $('improVariationBtn')?.addEventListener('click', doVariation);
  $('improRecordBtn')?.addEventListener('click', () => { recordSoloTake(); });

  if (views) {
    views.register('impro', {
      onEnter: () => {
        if (!state.companion) build();
      },
      onLeave: () => {
        if (state.playing) stop();
      },
    });
  }

  build();

  return {
    get companion() {
      return state.companion;
    },
    get playing() {
      return state.playing;
    },
    start,
    stop,
    noteOn: onNote,
    build,
    variation: doVariation,
    recordSolo: recordSoloTake,
    get recording() {
      return state.recording;
    },
    render: () => {
      renderChords(-1);
      renderHints(null);
      renderAnalysis();
    },
    state,
  };
}
