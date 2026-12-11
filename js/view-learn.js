/* Sonic DSP — Bereich LEARN
 * ----------------------------------------------------------------------------
 * Verbindet die Lern-Engine (js/learning.js) mit der Oberfläche und der Engine.
 *
 * Bewertet wird ausschließlich, was über die Tastatur (Maus, Touch, Computer-
 * tasten, MIDI) tatsächlich hereinkommt. `recordNote` wird von `main.js`
 * gefüttert — der Bereich lauscht nicht selbst am DOM, damit es nur **einen**
 * Eingabepfad gibt.
 */

import {
  LEVELS,
  levelById,
  createProgress,
  recordAttempt,
  progressSummary,
  buildTask,
  evaluateImprovisation,
  analyseComposition,
  parseProgress,
  serializeProgress,
} from './learning.js';
import {
  SCALES,
  SCALE_IDS,
  NOTE_NAMES,
  scaleNotes,
  noteToName,
  mod12,
} from './theory.js';
import { matchNotes } from './melody.js';
import {
  el,
  fillSelect,
  playSequence,
  readJson,
  writeJson,
  percent,
  ms,
} from './view-common.js';

export const LEARN_STORAGE_KEY = 'sonicdsp.learn';

export function createLearnView({
  doc = document,
  engine,
  clock,
  views,
  toast = () => {},
  getTrackId,
  onDownload = null,
  confirmReplace = null,
}) {
  const $ = (id) => doc.getElementById(id);

  const state = {
    progress: createProgress(),
    levelId: 'keys',
    task: null,
    phase: 'idle', // idle | listening | answer | done
    notes: [], // gespielte Noten des aktuellen Versuchs
    seq: null,
    startedAt: null,
    rootPc: 0,
    scaleId: 'major',
    seed: 1,
    errors: [],
  };

  const now = () => clock.now();

  /* --------------------------------------------------------------- Speichern */

  function loadProgress() {
    const { data, errors } = readJson(LEARN_STORAGE_KEY, null);
    if (errors.length) {
      state.errors.push(...errors);
    }
    if (data) {
      const parsed = parseProgress(data);
      state.progress = parsed.progress;
      if (parsed.errors.length) state.errors.push(...parsed.errors);
    }
    const current = levelById(LEVELS[state.progress.level - 1] ? LEVELS[state.progress.level - 1].id : 'keys');
    state.levelId = current.id;
    if (state.progress.levels[state.levelId] && !state.progress.levels[state.levelId].unlocked) {
      state.levelId = 'keys';
    }
  }

  function saveProgress() {
    const p = { ...state.progress, updatedAt: new Date().toISOString() };
    state.progress = p;
    const written = writeJson(LEARN_STORAGE_KEY, JSON.parse(serializeProgress(p)));
    if (!written.ok) toast(`Lernstand nicht gespeichert: ${written.error}`, 'warn');
  }

  /* ---------------------------------------------------------------- Anzeige */

  /* --------------------------------------------------- Lernstand als Datei */

  /**
   * Lernstand als JSON exportieren.
   *
   * Der Lernstand liegt im `localStorage` und ist damit an einen Browser
   * gebunden. Ein Umzug auf ein anderes Gerät oder ein Browser-Reset würde ihn
   * vernichten — deshalb gibt es denselben Weg wie beim Projekt: eine Datei.
   */
  function exportProgress() {
    const data = JSON.parse(serializeProgress(state.progress));
    data.exportedAt = new Date().toISOString();
    if (onDownload) onDownload(data);
    return data;
  }

  /**
   * Lernstand aus einer Datei übernehmen.
   *
   * Bewusst **ersetzend nach Rückfrage**: ein Zusammenführen zweier Stände ist
   * nicht eindeutig (welcher Versuch zählt?), und ein stilles Überschreiben
   * wäre schlimmer. Der Aufrufer bestätigt vorher.
   */
  function importProgress(text) {
    const parsed = parseProgress(text);
    if (parsed.errors.length) return { ok: false, error: parsed.errors[0] };
    const before = progressSummary(state.progress);
    state.progress = { ...parsed.progress, updatedAt: new Date().toISOString() };
    saveProgress();
    renderProgress();
    renderLevels();
    renderDifficulty();
    const after = progressSummary(state.progress);
    if (state.keyboard) state.keyboard.setScale(state.rootPc, state.scaleId);
    return {
      ok: true,
      before,
      after,
      summary: `Stufe ${after.level} · ${after.done}/${after.total} abgeschlossen · `
        + `${after.xp} Übungspunkte (vorher ${before.xp})`,
    };
  }

  function renderProgress() {
    const s = progressSummary(state.progress);
    const host = $('learnProgress');
    if (!host) return;
    host.innerHTML = '';
    const line = el('div', null, `Stufe ${s.level} von ${s.total} · ${s.done} abgeschlossen · Schwierigkeit ${s.difficulty}/5`);
    const bar = el('div', 'progress-bar');
    const fill = el('i');
    fill.style.width = `${s.percent}%`;
    bar.appendChild(fill);
    const xp = el('div', null, `${s.xp} Übungspunkte${s.streak > 1 ? ` · ${s.streak}× in Folge gut` : ''}`);
    host.append(line, bar, xp);
  }

  function renderLevels() {
    const host = $('learnLevelList');
    if (!host) return;
    host.innerHTML = '';
    for (const level of LEVELS) {
      const entry = state.progress.levels[level.id];
      const li = doc.createElement('li');
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'level-item';
      if (level.id === state.levelId) btn.classList.add('is-current');
      if (!entry.unlocked) btn.classList.add('is-locked');
      if (entry.completed) btn.classList.add('is-done');
      btn.disabled = !entry.unlocked;

      const num = el('span', 'level-num', String(level.index));
      const body = el('span');
      const name = el('span', 'level-name', level.title);
      const sub = el('span', 'level-sub', level.summary);
      body.append(name, sub);
      const stateEl = el('span', 'level-state',
        entry.completed ? '✓' : entry.unlocked ? `${entry.attempts}×` : '🔒');
      btn.append(num, body, stateEl);
      btn.addEventListener('click', () => {
        if (!entry.unlocked) return;
        state.levelId = level.id;
        renderLevels();
        newTask();
      });
      li.appendChild(btn);
      host.appendChild(li);
    }
  }

  function renderDifficulty() {
    const host = $('learnDifficulty');
    if (!host) return;
    host.innerHTML = '';
    for (let d = 1; d <= 5; d++) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.textContent = String(d);
      b.setAttribute('aria-label', `Schwierigkeit ${d}`);
      if (state.progress.difficulty === d) b.classList.add('is-on');
      b.addEventListener('click', () => {
        state.progress.difficulty = d;
        renderDifficulty();
        newTask();
      });
      host.appendChild(b);
    }
  }

  function renderScaleStrip() {
    const host = $('learnScaleStrip');
    if (!host) return;
    host.innerHTML = '';
    const notes = scaleNotes(state.rootPc, state.scaleId, { octaves: 1, startOctave: 4 });
    for (const n of notes) {
      const s = el('span', mod12(n) === mod12(state.rootPc) ? 'is-root' : '', noteToName(n));
      host.appendChild(s);
    }
  }

  function renderTheory() {
    const host = $('learnTheory');
    if (!host) return;
    const level = levelById(state.levelId);
    const scale = SCALES[state.scaleId] || SCALES.major;
    host.innerHTML = '';
    const why = el('p', null, level.why);
    const tasks = el('p', null, `Aufgabe: ${level.tasks}`);
    const mood = el('p', null, `Skala: ${scale.label} — ${scale.mood}.`);
    const ul = doc.createElement('ul');
    for (const s of level.skills) ul.appendChild(el('li', null, s));
    host.append(why, tasks, mood, ul);
  }

  /* Die Aufgaben-Tastatur wird von `main.js` gebaut und über
   * `attachKeyboard` hereingereicht. Ein zweiter Keyboard-Baustein hier wäre
   * ein zweiter Codepfad für dasselbe Bedienelement — deshalb gibt es keinen. */

  /* ---------------------------------------------------------- Eingabe (von außen) */

  let onNoteOn = null;
  let onNoteOff = null;

  function noteOn(note, velocity = 0.8) {
    if (state.phase !== 'answer') return;
    state.notes.push({ midi: note, time: now() });
    if (state.keyboard) state.keyboard.flash(note, 'hit', 160);
    /* Bei Tastenaufgaben ist die Antwort mit dem ersten Ton vollständig. */
    if (state.task && state.task.type === 'findNote') {
      setTimeout(() => check(), 60);
    }
  }

  function noteOff() {
    /* Kein Bedarf für die Bewertung — Notenlängen zählen hier nicht. */
  }

  /* ------------------------------------------------------------- Aufgabenlauf */

  function newTask() {
    const level = levelById(state.levelId);
    state.seed = (state.seed * 1103515245 + 12345) >>> 0;
    state.task = buildTask({
      levelId: level.id,
      difficulty: state.progress.difficulty,
      seed: state.seed,
      scaleId: state.scaleId,
      rootPc: state.rootPc,
    });
    state.phase = 'idle';
    state.notes = [];
    if (state.seq) {
      state.seq.stop();
      state.seq = null;
    }

    const title = $('learnTaskTitle');
    if (title) title.textContent = `${level.index}. ${level.title}`;
    const prompt = $('learnPrompt');
    if (prompt) prompt.textContent = state.task.prompt;
    const hint = $('learnHint');
    if (hint) hint.textContent = state.task.hint || '';
    const tag = $('learnLevelTag');
    if (tag) tag.textContent = `STUFE ${level.index}`;
    const feedback = $('learnFeedback');
    if (feedback) {
      feedback.className = 'learn-feedback';
      feedback.textContent = level.id === 'compose'
        ? 'Spiele deine Idee. „Prüfen" beschreibt sie — es gibt hier kein Richtig oder Falsch.'
        : 'Bereit. „Vorspielen" hören, dann spielen.';
    }
    const check = $('learnCheckBtn');
    if (check) check.disabled = true;

    if (state.keyboard) {
      state.keyboard.setScale(state.rootPc, state.scaleId);
      state.keyboard.clearMarks();
      const marks = new Map();
      if (state.task.type === 'findNote') marks.set(state.task.target, 'expect');
      if (state.task.type === 'playMelody' && state.task.melody) {
        for (const n of state.task.melody.notes) marks.set(n.midi, 'expect');
      }
      if (state.task.type === 'playInterval') marks.set(state.task.from, 'hint');
      state.keyboard.setMarks(marks);
      state.keyboard.setBase(state.task.type === 'findNote'
        ? Math.max(48, Math.min(60, state.task.target - 12))
        : 60 - (state.rootPc ? 0 : 0));
    }
    armAnswer();
  }

  /**
   * Antwortphase beginnen. Für Aufgaben mit Vorspiel läuft die Uhr ab dem
   * Moment, in dem der Nutzer spielt (erste Note) — wer wartet, wird nicht
   * bestraft. Für Tastenaufgaben sofort.
   */
  function armAnswer() {
    const needsListen = state.task && (state.task.type === 'playMelody'
      || state.task.type === 'playInterval' || state.task.type === 'playScale');
    if (needsListen) {
      state.phase = 'idle';
      const check = $('learnCheckBtn');
      if (check) check.disabled = false;
      return;
    }
    state.phase = 'answer';
    state.startedAt = now();
    const check = $('learnCheckBtn');
    if (check) check.disabled = false;
  }

  function listen() {
    if (!state.task) return;
    const trackId = getTrackId ? getTrackId() : null;
    if (!engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN — Vorspielen braucht laufendes Audio', 'warn');
      return;
    }
    if (state.seq) state.seq.stop();
    const slotSec = 0.5;
    const notes = [];
    if (state.task.melody) {
      for (const n of state.task.melody.notes) {
        notes.push({ midi: n.midi, time: n.slot * slotSec, dur: n.dur * slotSec * 0.92 });
      }
    } else if (state.task.type === 'playInterval') {
      notes.push({ midi: state.task.from, time: 0, dur: 0.45 });
      notes.push({ midi: state.task.to, time: 0.6, dur: 0.6 });
    } else if (state.task.type === 'playScale') {
      state.task.notes.forEach((n, i) => notes.push({ midi: n, time: i * 0.28, dur: 0.26 }));
    } else if (state.task.type === 'findNote') {
      notes.push({ midi: state.task.target, time: 0, dur: 0.5 });
    }

    state.seq = playSequence(engine, notes, {
      trackId,
      onNote: ({ midi }) => state.keyboard && state.keyboard.flash(midi, 'hint', 200),
    });
    state.phase = 'answer';
    state.notes = [];
    state.startedAt = now() + 0.08;
    const check = $('learnCheckBtn');
    if (check) check.disabled = false;
    const tag = $('learnTaskTag');
    if (tag) tag.textContent = 'HÖREN';
    setTimeout(() => {
      const t = $('learnTaskTag');
      if (t) t.textContent = 'DU BIST DRAN';
    }, Math.max(400, (notes.at(-1)?.time ?? 0) * 1000 + 400));
  }

  /* ---------------------------------------------------------------- Prüfen */

  function check() {
    if (!state.task) return;
    const level = levelById(state.levelId);
    const feedback = $('learnFeedback');

    if (level.id === 'compose') {
      const analysis = analyseComposition(state.notes, { rootPc: state.rootPc, scaleId: state.scaleId });
      renderFeedback(analysis.observations, analysis.suggestions, 'info');
      recordResult(level.id, analysis.empty ? 0 : Math.min(1, 0.5 + analysis.motifHits * 0.1));
      return;
    }

    if (level.id === 'improvisation') {
      const ev = evaluateImprovisation(state.notes, { rootPc: state.rootPc, scaleId: state.scaleId });
      renderFeedback([ev.verdict, ...ev.observations], [], 'info');
      recordResult(level.id, ev.inScaleRate);
      return;
    }

    if (state.task.type === 'findNote') {
      const hitNote = state.notes.find((n) => n.midi === state.task.target);
      const ok = !!hitNote;
      if (ok) {
        renderFeedback(
          [`Richtig — ${noteToName(state.task.target)} getroffen.`],
          [],
          'good',
        );
      } else if (state.notes.length) {
        const got = state.notes[0].midi;
        const diff = got - state.task.target;
        renderFeedback(
          [`${noteToName(got)} statt ${noteToName(state.task.target)} — `
            + `${Math.abs(diff)} Halbtöne ${diff > 0 ? 'zu hoch' : 'zu tief'}.`],
          [`Orientierung: Das C liegt ${state.task.target >= 60 ? 'über' : 'unter'} der Mitte. Zähle vom nächsten C.`],
          'bad',
        );
        if (state.keyboard) state.keyboard.flash(got, 'miss', 400);
        if (state.keyboard) state.keyboard.setMarks(new Map([[state.task.target, 'expect']]));
      } else {
        renderFeedback(['Keine Taste gespielt.'], ['Spiele die markierte Taste.'], 'bad');
      }
      recordResult(level.id, ok ? 1 : 0);
      return;
    }

    if (state.task.type === 'playMelody' || state.task.type === 'playScale' || state.task.type === 'playInterval') {
      const expected = expectedNotes();
      if (!state.notes.length) {
        renderFeedback(['Nichts gespielt.'], ['„Vorspielen" hören, dann nachspielen.'], 'bad');
        recordResult(level.id, 0);
        return;
      }
      /* Bezugszeit: erste gespielte Note — kein Nachteil durch Warten. */
      const base = state.notes[0].time;
      const played = state.notes.map((n) => ({ midi: n.midi, time: n.time - base }));
      const evaluation = matchNotes(played, expected);
      const lines = [
        `${evaluation.counts.correct + evaluation.counts.late} von ${evaluation.total} Tönen richtig`,
        evaluation.counts.near ? `${evaluation.counts.near}× ein Halbton daneben` : '',
        evaluation.counts.wrong ? `${evaluation.counts.wrong}× falscher Ton` : '',
        evaluation.counts.missing ? `${evaluation.counts.missing}× nicht gespielt` : '',
        evaluation.extra ? `${evaluation.extra} zusätzliche Töne` : '',
      ].filter(Boolean);
      const good = evaluation.hitRate >= 0.8;
      renderFeedback(
        [lines.join(' · ')],
        good ? [] : [hintFor(evaluation)],
        good ? 'good' : 'bad',
      );
      markExpected(evaluation);
      recordResult(level.id, evaluation.hitRate);
      return;
    }

    /* timing (Kommt nur, wenn der Bereich Rhythmus genutzt wird — hier als
     * Hinweis, damit die Stufe nicht ins Leere läuft.) */
    renderFeedback(
      ['Diese Stufe wird im Bereich RHYTHM gemessen — dort steht die Abweichung in Millisekunden.'],
      ['Wechsle zu RHYTHM, übe dort, und komm zurück: Der Fortschritt zählt für beide.'],
      'info',
    );
    void feedback;
  }

  function hintFor(evaluation) {
    if (evaluation.counts.missing > 0) return 'Hör noch einmal zu und achte auf die Richtung (rauf/runter).';
    if (evaluation.counts.wrong > 0) return 'Die Tonart ist gefärbt — die passenden Tasten sind heller.';
    if (evaluation.meanTimingError != null && evaluation.meanTimingError > 0.35) {
      return `Die Töne stimmen, aber der Abstand war ungleichmäßig (⌀ ${ms(evaluation.meanTimingError)}).`;
    }
    return 'Fast — noch einmal mit „Vorspielen".';
  }

  function markExpected(evaluation) {
    if (!state.keyboard) return;
    const marks = new Map();
    for (const r of evaluation.results) {
      if (r.verdict === 'correct') marks.set(r.expected.midi, 'hit');
      else if (r.verdict === 'missing') marks.set(r.expected.midi, 'expect');
      else marks.set(r.expected.midi, 'miss');
    }
    state.keyboard.setMarks(marks);
  }

  function expectedNotes() {
    const slotSec = 0.5;
    if (state.task.melody) {
      return state.task.melody.notes.map((n) => ({ midi: n.midi, time: n.slot * slotSec }));
    }
    if (state.task.type === 'playScale') {
      return state.task.notes.map((n, i) => ({ midi: n, time: i * 0.28 }));
    }
    if (state.task.type === 'playInterval') {
      return [{ midi: state.task.from, time: 0 }, { midi: state.task.to, time: 0.6 }];
    }
    return [];
  }

  function renderFeedback(lines, tips, kind) {
    const host = $('learnFeedback');
    if (!host) return;
    host.className = `learn-feedback is-${kind}`;
    host.innerHTML = '';
    for (const l of lines) if (l) host.appendChild(el('p', null, l));
    for (const t of tips || []) if (t) host.appendChild(el('p', null, `→ ${t}`));
  }

  function recordResult(levelId, accuracy) {
    const before = state.progress.level;
    const result = recordAttempt(state.progress, {
      levelId,
      accuracy,
      difficulty: state.progress.difficulty,
    });
    state.progress = result.progress;
    saveProgress();
    renderProgress();
    renderLevels();
    renderDifficulty();

    if (result.event === 'promoted') {
      toast(`Stufe geschafft: ${result.reason}`, 'ok');
    } else if (result.event === 'demoted') {
      toast(result.reason, 'warn');
    } else if (result.progress.level !== before) {
      /* Stufe angehoben, aber nicht abgeschlossen (z. B. Wiederholung). */
    }
    const tag = $('learnTaskTag');
    if (tag) tag.textContent = accuracy >= 0.8 ? 'GUT' : accuracy >= 0.5 ? 'TEILWEISE' : 'NOCHMAL';
  }

  /* ------------------------------------------------------------------- Init */

  loadProgress();

  /* Auswahllisten füllen */
  fillSelect($('learnRoot'), NOTE_NAMES.map((n, i) => ({ value: i, label: n })), state.rootPc);
  fillSelect($('learnScale'), SCALE_IDS.map((id) => ({ value: id, label: SCALES[id].label })), state.scaleId);

  $('learnRoot')?.addEventListener('change', (e) => {
    state.rootPc = Number(e.target.value);
    renderScaleStrip();
    renderTheory();
    newTask();
  });
  $('learnScale')?.addEventListener('change', (e) => {
    state.scaleId = e.target.value;
    renderScaleStrip();
    renderTheory();
    newTask();
  });

  $('learnNewBtn')?.addEventListener('click', newTask);
  $('learnListenBtn')?.addEventListener('click', listen);
  $('learnCheckBtn')?.addEventListener('click', check);

  $('learnExportBtn')?.addEventListener('click', () => {
    const data = exportProgress();
    toast(`Lernstand gesichert (${data.totalXp || 0} Übungspunkte)`, 'ok');
  });

  $('learnImportBtn')?.addEventListener('click', () => {
    $('learnFileInput')?.click();
  });

  $('learnFileInput')?.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    const ask = confirmReplace || (() => true);
    if (!ask('Der aktuelle Lernstand wird ersetzt. Fortfahren?')) return;
    const r = importProgress(text);
    if (!r.ok) {
      toast(`Lernstand nicht lesbar: ${r.error}`, 'err');
      return;
    }
    toast(r.summary, 'ok');
    const hint = $('learnDataHint');
    if (hint) hint.textContent = r.summary;
  });

  if (views) {
    views.register('learn', {
      onEnter: () => {
        renderProgress();
        renderLevels();
        renderDifficulty();
        renderScaleStrip();
        renderTheory();
        if (!state.task) newTask();
      },
      onLeave: () => {
        if (state.seq) {
          state.seq.stop();
          state.seq = null;
        }
        state.phase = 'idle';
        if (state.keyboard) state.keyboard.clearMarks();
      },
    });
  }

  renderProgress();
  renderLevels();
  renderDifficulty();
  renderScaleStrip();
  renderTheory();

  return {
    /** Von `main.js` gefüttert — es gibt nur einen Eingabepfad. */
    noteOn,
    noteOff,
    /** Tastatur-Baustein nachreichen (main.js baut sie, damit Optik gleich ist). */
    attachKeyboard(keyboard) {
      state.keyboard = keyboard;
      if (keyboard) {
        keyboard.setScale(state.rootPc, state.scaleId);
        if (!state.task) newTask();
      }
    },
    get progress() {
      return state.progress;
    },
    /** Für Tests: Aufgabe direkt setzen. */
    setTask(task) {
      state.task = task;
    },
    check,
    listen,
    newTask,
    render: () => {
      renderProgress();
      renderLevels();
      renderDifficulty();
      renderScaleStrip();
      renderTheory();
    },
    /** Fortschritt aus einem anderen Bereich (RHYTHM) übernehmen. */
    recordExternal(levelId, accuracy) {
      recordResult(levelId, accuracy);
    },
    scores: () => progressSummary(state.progress),
    exportProgress,
    importProgress,
    state,
  };
}
