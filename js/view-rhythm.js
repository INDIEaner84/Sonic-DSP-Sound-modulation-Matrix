/* Sonic DSP — Bereich RHYTHM (Rhythmustraining)
 * ----------------------------------------------------------------------------
 * Drei Übungsarten:
 *   play     — Muster wird auf einem Pad gespielt (Timing wird gemessen)
 *   listen   — Muster wird vorgespielt
 *   memory   — Muster hören, dann aus dem Gedächtnis wiederholen
 *
 * Gemessen wird gegen die **AudioContext-Zeit**, nicht gegen rAF. Ein Tap, der
 * im Browser-Event ankommt, wird sofort mit `clock.now()` gestempelt; die
 * Verzögerung zwischen Ereignis und Stempel ist kleiner als ein Frame.
 */

import {
  generateRhythm, evaluateRhythm, compareRhythmOrder, polyrhythm, polyrhythmPattern, compareLengths,
  TIME_SIGNATURES, SUBDIVISIONS, timingVerdict,
} from './rhythm.js';
import {
  el,
  fillSelect,
  playSequence,
  ms,
  qualityClass,
} from './view-common.js';

export const EXERCISES = [
  { id: 'quarters', label: 'Viertel (Grundpuls)', cells: ['quarter'], sub: 1 },
  { id: 'eighths', label: 'Achtel', cells: ['quarter', 'eighthPair', 'eightOffbeat'], sub: 2 },
  { id: 'offbeat', label: 'Offbeat (gegen den Klick)', cells: ['eightOffbeat'], sub: 2 },
  { id: 'syncopation', label: 'Synkopen', cells: ['syncopation', 'tresillo'], sub: 4 },
  { id: 'sixteenths', label: 'Sechzehntel', cells: ['sixteenthRun', 'sixteenthOff', 'quarter'], sub: 4 },
  { id: 'triplets', label: 'Triolen', cells: ['triplet'], sub: 3 },
  { id: 'poly32', label: 'Polyrhythmik 3 gegen 2', cells: ['triplet'], sub: 3, poly: [3, 2] },
  { id: 'poly43', label: 'Polyrhythmik 3 gegen 4', cells: ['triplet'], sub: 3, poly: [3, 4] },
  { id: 'memory', label: 'Rhythmus-Memory', cells: ['quarter', 'eighthPair', 'eightOffbeat', 'sixteenthOff'], sub: 2, memory: true },
];

export function createRhythmView({
  doc = document,
  engine,
  clock,
  views,
  toast = () => {},
  getTrackId,
  onResult = null,
}) {
  const $ = (id) => doc.getElementById(id);
  const now = () => clock.now();

  /** Metronom-Klicks an/aus (der Schalter ist sichtbar, muss also wirken). */
  function metroOn() {
    const el2 = $('rhythmMetro');
    return el2 ? !!el2.checked : true;
  }

  const state = {
    pattern: null,
    exerciseId: 'eighths',
    phase: 'idle', // idle | countin | armed | playing | done
    taps: [],
    listenSeq: null,
    listenUntil: 0,
    startedAt: null,
    result: null,
    seed: 1,
    schedule: [],
    timer: null,
  };

  /* ---------------------------------------------------------------- Erzeugen */

  function currentExercise() {
    return EXERCISES.find((e) => e.id === state.exerciseId) || EXERCISES[0];
  }

  function buildPattern({ advance = true } = {}) {
    const ex = currentExercise();
    if (advance) state.seed = (state.seed * 1664525 + 1013904223) >>> 0;
    const bpm = Number($('rhythmBpm')?.value || 90);
    const sig = $('rhythmSig')?.value || '4/4';
    const bars = Number($('rhythmBars')?.value || 2);
    if (ex.poly) {
      /* Polyrhythmik: **eigenes** Muster, nicht Triolen mit Etikett.
       *
       * Vorher liefen die Übungen „3 gegen 2" und „3 gegen 4" als reine
       * Triolen — gespielt wurde also nur die obere Stimme, und der Klick lag
       * auf dem Grundpuls statt auf der Gegenstimme. Damit war es keine
       * Polyrhythmik, sondern ein Triolen-Training mit irreführendem Namen.
       * Jetzt kommen die Schläge aus `polyrhythmPattern`, und der Klick läuft
       * in der Gegenstimme. */
      state.pattern = polyrhythmPattern({
        against: ex.poly[0],
        over: ex.poly[1],
        bpm,
        bars,
        beatsPerBar: TIME_SIGNATURES[sig] ? TIME_SIGNATURES[sig].beats : 4,
        countInBars: 1,
      });
    } else {
      state.pattern = generateRhythm({
        timeSignature: sig,
        subdivision: ex.sub,
        bars,
        bpm,
        seed: state.seed,
        cells: ex.cells,
        countInBars: 1,
      });
    }
    state.pattern.poly = ex.poly || null;
    state.pattern.memory = !!ex.memory;
    renderTimeline();
    renderPhase();
    return state.pattern;
  }

  /* ---------------------------------------------------------------- Anzeige */

  function renderTimeline() {
    const host = $('rhythmTimeline');
    if (!host || !state.pattern) return;
    host.innerHTML = '';
    const p = state.pattern;
    const total = p.totalSteps;
    for (let s = 0; s < total; s++) {
      if (s % p.stepsPerBar === 0) {
        const line = doc.createElement('i');
        line.className = 'bar';
        line.style.left = `${(s / total) * 100}%`;
        host.appendChild(line);
      } else if (s % p.stepsPerBeat === 0) {
        const line = doc.createElement('i');
        line.style.left = `${(s / total) * 100}%`;
        host.appendChild(line);
      }
    }
    for (const ev of p.events) {
      const b = doc.createElement('b');
      b.style.left = `${(ev.step / total) * 100}%`;
      b.style.background = ev.accent ? 'var(--amber)' : 'var(--muted)';
      b.dataset.step = String(ev.step);
      host.appendChild(b);
    }
  }

  function renderPhase() {
    const tag = $('rhythmPhase');
    const map = {
      idle: 'BEREIT', countin: 'EINZÄHLEN', armed: 'DEIN EINSATZ', playing: 'LÄUFT', done: 'FERTIG',
    };
    if (tag) tag.textContent = map[state.phase] || '—';
    const pad = $('rhythmPad');
    if (pad) {
      pad.classList.toggle('is-armed', state.phase === 'armed' || state.phase === 'playing');
      pad.classList.remove('is-hit');
    }
    const beat = $('rhythmTag');
    if (beat) beat.textContent = state.phase === 'playing' ? 'MESSUNG' : 'BEREIT';
  }

  /* ------------------------------------------------------------- Vorspielen */

  function listen() {
    if (!engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN — Vorspielen braucht laufendes Audio', 'warn');
      return null;
    }
    if (!state.pattern) buildPattern({ advance: false });
    const p = state.pattern;
    const trackId = getTrackId ? getTrackId() : null;
    if (state.listenSeq) state.listenSeq.stop();

    /* Metronom-Klicks über die Engine (echter Klick, kein Sample). */
    const clickNotes = [];
    const beatSec = p.beatSec;
    const countBeats = p.countInSteps / p.stepsPerBeat;
    for (let b = 0; b < countBeats; b++) {
      clickNotes.push({ midi: null, time: b * beatSec, accent: b % p.beats === 0 });
    }
    if (p.poly && p.clicks) {
      /* Bei Polyrhythmik ist der Klick die **Gegenstimme** — nicht der
       * Grundpuls. Genau darin besteht die Aufgabe. */
      for (const c of p.clicks) clickNotes.push({ midi: null, time: c.time, accent: c.accent });
    } else {
      for (let b = 0; b < (p.totalSteps / p.stepsPerBeat); b++) {
        clickNotes.push({
          midi: null,
          time: p.countInSeconds + b * beatSec,
          accent: b % p.beats === 0,
        });
      }
    }
    for (const c of clickNotes) {
      const when = (engine.ctx.currentTime + 0.08) + c.time;
      engine.click(when, c.accent);
    }

    /* Muster hörbar machen: ein hoher, kurzer Ton pro Schlag (C6 = 84).
     * Der Klang kommt von der aktiven Spur; ohne Spur bleibt der Klick. */
    const notes = p.events.map((ev) => ({
      midi: 84,
      time: ev.time,
      dur: Math.min(0.18, p.stepSec * 0.9),
      velocity: ev.accent ? 0.95 : 0.7,
    }));
    state.listenSeq = playSequence(engine, notes, {
      trackId,
      onNote: () => {
        const pad = $('rhythmPad');
        if (pad) {
          pad.classList.add('is-hit');
          setTimeout(() => pad.classList.remove('is-hit'), 90);
        }
      },
    });

    state.phase = 'armed';
    state.taps = [];
    state.result = null;
    renderPhase();
    const totalMs = (p.countInSeconds + p.durationSeconds) * 1000 + 300;
    state.listenUntil = now() + totalMs / 1000;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      if (state.phase === 'armed') {
        state.phase = 'done';
        renderPhase();
      }
    }, totalMs);
    return { countIn: p.countInSeconds, duration: p.durationSeconds };
  }

  /**
   * Übung starten: Einzähler läuft, danach wird gemessen.
   * `armedAt` ist die Audio-Zeit, zu der das Muster beginnt (nach Count-in).
   */
  function start() {
    if (!engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN', 'warn');
      return;
    }
    if (!state.pattern) buildPattern();
    const p = state.pattern;

    /* Klicks planen: Count-in + Muster. Der Einzähler klingt **immer** —
     * ohne ihn ist der Einstieg nicht zu treffen; das Metronom während des
     * Musters folgt dem Schalter. */
    const beatSec = p.beatSec;
    const base = engine.ctx.currentTime + 0.1;
    const countBeats = p.countInSteps / p.stepsPerBeat;
    for (let b = 0; b < countBeats; b++) {
      engine.click(base + b * beatSec, b % p.beats === 0);
    }
    if (metroOn()) {
      for (let b = 0; b < p.totalSteps / p.stepsPerBeat; b++) {
        engine.click(base + p.countInSeconds + b * beatSec, b % p.beats === 0);
      }
    }

    state.startedAt = base + p.countInSeconds;
    state.taps = [];
    state.result = null;
    state.phase = 'playing';
    renderPhase();

    const durationMs = p.durationSeconds * 1000 + 400;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => finish(), durationMs);
  }

  /**
   * Tap mit Audio-Zeit stempeln.
   *
   * `heldSec` ist die gemessene Haltedauer, wenn die Eingabe ein Loslassen
   * kennt (Tastatur, Pad). Ohne Loslassen bleibt sie `null` — dann wird auch
   * keine Länge behauptet (siehe `compareLengths`).
   */
  function tap({ heldSec = null } = {}) {
    if (state.phase !== 'playing') {
      if (state.phase === 'idle' || state.phase === 'done') start();
      return null;
    }
    const t = now() - state.startedAt;
    if (t < -0.3) return null; // noch im Count-in
    const entry = { time: t, velocity: 0.8, duration: heldSec != null && heldSec > 0 ? heldSec : null };
    state.taps.push(entry);
    const pad = $('rhythmPad');
    if (pad) {
      pad.classList.add('is-hit');
      setTimeout(() => pad.classList.remove('is-hit'), 80);
    }
    return entry;
  }

  /* --------------------------------------------------------------- Auswertung */

  function finish() {
    if (!state.pattern) return null;
    state.phase = 'done';
    renderPhase();
    const p = state.pattern;

    /* `state.taps[].time` ist relativ zu `state.startedAt` (Musterbeginn nach
     * dem Count-in). Das Muster selbst rechnet aber inklusive Count-in. Deshalb
     * werden die Taps hier um die Count-in-Zeit verschoben — sonst läge jeder
     * Tap um den Einzähler daneben (und das wäre ein Messfehler, kein
     * Spielerfehler). */
    const shifted = state.taps.map((t) => ({ ...t, time: t.time + p.countInSeconds }));
    const result = p.memory
      ? memoryResult(p)
      : evaluateRhythm(shifted, p, { toleranceSec: 0.12, windowSec: 0.25 });
    /* Notenlängen — nur, wenn wirklich eine Haltedauer gemessen wurde. Ein
     * reiner Anschlag hat keine Länge; dort bleibt das Feld leer. */
    if (!p.memory) {
      state.lengths = compareLengths(shifted, p, { pairs: result.hits });
      result.lengths = state.lengths;
    }
    state.result = result;
    renderResult(result);
    if (onResult) onResult(result);
    return result;
  }

  function memoryResult(p) {
    const order = compareRhythmOrder(
      state.taps.map((t) => ({ ...t, time: t.time + p.countInSeconds })), p);
    return {
      memory: true,
      order,
      total: p.events.length,
      hitRate: order.accuracy,
      precision: order.accuracy,
      onTime: order.correct,
      late: 0,
      early: 0,
      missed: p.events.length - order.correct,
      extra: Math.max(0, order.lengthDiff),
      meanMs: null,
      sdMs: null,
      consistency: '—',
      toleranceSec: 0,
      hits: [],
    };
  }

  function renderResult(result) {
    const host = $('rhythmResult');
    const score = $('rhythmScore');
    if (!host || !result) return;
    host.innerHTML = '';

    if (result.memory) {
      const grid = el('div', 'metric-grid');
      grid.append(
        metricCell('Richtige Schläge', `${result.order.correct}/${result.total}`, result.order.accuracy >= 0.8 ? 'good' : result.order.accuracy >= 0.5 ? 'warn' : 'bad'),
        metricCell('Länge', result.order.lengthDiff === 0 ? 'korrekt' : `${result.order.lengthDiff > 0 ? '+' : ''}${result.order.lengthDiff}`, result.order.lengthDiff === 0 ? 'good' : 'warn'),
      );
      host.append(grid, el('p', null,
        'Im Memory-Modus wird die Reihenfolge der Schläge bewertet, nicht das Timing — sonst wäre es eine doppelte Aufgabe.'));
      if (score) score.textContent = `${Math.round(result.order.accuracy * 100)} % richtig`;
      return;
    }

    const good = result.precision >= 0.75;
    const grid = el('div', 'metric-grid');
    grid.append(
      metricCell('Treffer', `${result.onTime + result.late + result.early}/${result.total}`, result.hitRate >= 0.8 ? 'good' : result.hitRate >= 0.5 ? 'warn' : 'bad'),
      metricCell('⌀ Abweichung', result.meanMs == null ? '—' : ms(result.meanMs / 1000), qualityClass(Math.abs(result.meanMs ?? 999))),
      metricCell('Streuung', result.sdMs == null ? '—' : `${Math.round(result.sdMs)} ms`, result.sdMs != null && result.sdMs < 25 ? 'good' : result.sdMs != null && result.sdMs < 50 ? 'warn' : 'bad'),
      metricCell('Genau', `${result.onTime}`, ''),
    );
    host.append(grid);

    host.append(el('p', null, `${timingVerdict(result.meanMs)} · ${result.consistency}`));
    const lens = result.lengths;
    if (lens && lens.measured) {
      host.append(el('p', 'hint',
        `Notenlängen: ${lens.verdict} (${lens.hits}/${lens.measured} im Toleranzbereich, `
        + `⌀ ${Math.round(lens.meanAbsDiff * 1000)} ms Abweichung).`));
    } else if (!result.memory) {
      host.append(el('p', 'hint',
        'Notenlängen nicht messbar — die Eingabe kennt kein Loslassen (Tastatur oder Tippen halten).'));
    }
    if (result.late || result.early) {
      host.append(el('p', null,
        `${result.late}× zu spät, ${result.early}× zu früh. `
        + (result.meanMs > 0
          ? 'Ein gleichmäßiger Vorlauf entsteht oft durch Latenz — versuche, früher zu tippen.'
          : 'Du bist insgesamt zu früh dran — warte den Klick ab.')));
    }
    if (result.missed) {
      host.append(el('p', null, `${result.missed} Schläge wurden nicht gespielt oder lagen außerhalb von ±${Math.round(result.windowSec * 1000)} ms.`));
    }

    /* Abweichungen als Punkte — verständlicher als eine Zahl. */
    const chart = el('div', 'deviation-chart');
    chart.appendChild(el('div', 'zero'));
    const max = Math.max(0.1, ...result.hits.map((h) => Math.abs(h.delta || 0)));
    for (const h of result.hits) {
      if (h.delta == null) continue;
      const dot = el('span', 'dot');
      const x = (h.expected.step / (state.pattern.totalSteps - 1)) * 100;
      const y = 50 - (h.delta / max) * 45;
      dot.style.left = `${x}%`;
      dot.style.top = `${y}%`;
      if (h.verdict === 'late') dot.classList.add('late');
      if (h.verdict === 'early' || Math.abs(h.delta) > 0.12) dot.classList.add('bad');
      dot.title = `Schlag ${h.expected.step}: ${ms(h.delta)}`;
      chart.appendChild(dot);
    }
    host.append(chart, el('p', 'hint', 'Punkte über der Mittellinie = zu spät, darunter = zu früh.'));

    if (good) host.append(el('p', null, 'Sehr gleichmäßig. Erhöhe das Tempo oder nimm eine schwierigere Unterteilung.'));
    else if (result.hitRate >= 0.5) host.append(el('p', null, 'Die Schläge sitzen, aber ungleichmäßig. Zähle laut mit und achte auf den Puls.'));
    else host.append(el('p', null, 'Noch nicht im Raster. Langsameres Tempo hilft mehr als schnelleres Üben.'));

    if (score) score.textContent = `${result.total} Schläge · ${Math.round(result.precision * 100)} % genau`;
  }

  function metricCell(label, value, quality) {
    const cell = el('div', 'metric' + (quality ? ` ${quality}` : ''));
    cell.append(el('b', null, value), el('span', null, label));
    return cell;
  }

  /* -------------------------------------------------------------------- Init */

  fillSelect($('rhythmSig'), Object.entries(TIME_SIGNATURES).map(([id, s]) => ({ value: id, label: s.label })), '4/4');
  fillSelect($('rhythmSub'), Object.entries(SUBDIVISIONS).map(([id, s]) => ({ value: id, label: s.label })), 2);
  fillSelect($('rhythmBars'), [1, 2, 4].map((b) => ({ value: b, label: `${b} Takt${b > 1 ? 'e' : ''}` })), 2);
  fillSelect($('rhythmExercise'), EXERCISES.map((e) => ({ value: e.id, label: e.label })), 'eighths');

  $('rhythmBpm')?.addEventListener('input', (e) => {
    const out = $('rhythmBpmOut');
    if (out) out.textContent = `${e.target.value} BPM`;
  });

  /* Taktart, Unterteilung und Taktzahl ändern das Muster sofort. Ohne diese
   * Listener wären die Regler reine Anzeige — sie stünden im UI und täten
   * nichts. */
  $('rhythmSig')?.addEventListener('change', () => {
    buildPattern({ advance: false });
  });
  $('rhythmBars')?.addEventListener('change', () => {
    buildPattern({ advance: false });
  });
  $('rhythmSub')?.addEventListener('change', (e) => {
    /* Die Unterteilung gehört zur Übung; eine freie Wahl überschreibt sie für
     * den aktuellen Durchlauf, ohne die Übungsliste zu verändern. */
    const sub = Number(e.target.value);
    const ex = currentExercise();
    state.pattern = { ...(state.pattern || {}) };
    ex.sub = sub;
    buildPattern({ advance: false });
  });
  $('rhythmBpm')?.addEventListener('change', () => {
    buildPattern({ advance: false });
  });

  $('rhythmExercise')?.addEventListener('change', (e) => {
    state.exerciseId = e.target.value;
    const ex = currentExercise();
    const sub = $('rhythmSub');
    if (sub) sub.value = String(ex.sub);
    buildPattern();
    renderResult(null);
    const hint = $('rhythmHint');
    if (hint) {
      hint.textContent = ex.poly
        ? `${ex.poly[0]} gegen ${ex.poly[1]}: Der Klick läuft im ${ex.poly[1]}er-Raster, gespielt wird im ${ex.poly[0]}er-Raster. Tippe nur die ${ex.poly[0]}er-Schläge.`
        : ex.memory
          ? 'Höre das Muster und wiederhole es aus dem Gedächtnis — bewertet wird die Reihenfolge.'
          : 'Tippe im Takt. Die Abweichung wird in Millisekunden gemessen.';
    }
  });

  $('rhythmStartBtn')?.addEventListener('click', () => {
    buildPattern({ advance: false });
    start();
  });
  $('rhythmListenBtn')?.addEventListener('click', () => {
    buildPattern({ advance: false });
    listen();
  });
  $('rhythmMetro')?.addEventListener('change', (e) => {
    toast(e.target.checked ? 'Metronom an' : 'Metronom aus', 'ok');
  });
  $('rhythmNewBtn')?.addEventListener('click', () => {
    buildPattern();
    toast('Neues Muster erzeugt', 'ok');
  });

  const pad = $('rhythmPad');
  if (pad) {
    /* Haltedauer messen: `pointerdown` setzt den Startpunkt, `pointerup` liefert
     * die Länge. Das ist die einzige ehrliche Quelle für „wie lange wurde der
     * Ton gehalten" — aus reinen Anschlägen lässt sie sich nicht ableiten. */
    let downAt = null;
    let keyAt = null;
    const handler = (ev) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      ev.preventDefault();
      downAt = now();
      tap();
    };
    pad.addEventListener('pointerdown', handler);
    pad.addEventListener('pointerup', () => {
      if (downAt == null) return;
      const held = now() - downAt;
      downAt = null;
      const lastTap = state.taps[state.taps.length - 1];
      if (lastTap && lastTap.duration == null) lastTap.duration = held;
    });
    pad.addEventListener('pointercancel', () => { downAt = null; });
    pad.addEventListener('keydown', (ev) => {
      if (ev.code === 'Space' || ev.code === 'Enter') {
        ev.preventDefault();
        if (ev.repeat) return;
        keyAt = now();
        tap();
      }
    });
    pad.addEventListener('keyup', (ev) => {
      if (ev.code !== 'Space' && ev.code !== 'Enter') return;
      if (keyAt == null) return;
      const held = now() - keyAt;
      keyAt = null;
      const lastTap = state.taps[state.taps.length - 1];
      if (lastTap && lastTap.duration == null) lastTap.duration = held;
    });
  }

  if (views) {
    views.register('rhythm', {
      onEnter: () => {
        if (!state.pattern) buildPattern();
        renderTimeline();
        renderPhase();
      },
      onLeave: () => {
        if (state.timer) clearTimeout(state.timer);
        if (state.listenSeq) state.listenSeq.stop();
        state.phase = 'idle';
      },
      onKey: (ev) => {
        if (ev.code === 'Space') {
          ev.preventDefault();
          if (state.phase === 'playing') tap();
          else start();
          return true;
        }
        return false;
      },
    });
  }

  buildPattern();

  return {
    get pattern() {
      return state.pattern;
    },
    get result() {
      return state.result;
    },
    start,
    listen,
    tap,
    finish,
    buildPattern,
    render: () => {
      renderTimeline();
      renderPhase();
    },
    state,
  };
}

export { polyrhythm, evaluateRhythm };
