/* Lern-Coach: Stufen, Fortschritt, Aufgaben, Improvisations- und Kompositionsanalyse. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('learning');
import {
  LEVELS, LEVEL_IDS, levelById, createProgress, recordAttempt, nextLevel,
  progressSummary, serializeProgress, parseProgress, buildTask,
  evaluateImprovisation, analyseComposition, PROMOTE_RATE, DEMOTE_RATE,
  PROGRESS_VERSION,
} from '../js/learning.js';
import { keyLabel } from '../js/theory.js';

/* ---------------------------------------------------------------- Stufen */

test('Lernen: sieben Stufen in fester Reihenfolge', () => {
  eq(LEVEL_IDS, ['keys', 'melody', 'timing', 'intervals', 'scales', 'improvisation', 'compose']);
  LEVELS.forEach((l, i) => {
    eq(l.index, i + 1);
    assert(l.title && l.summary && l.why, `${l.id} unvollständig`);
    assert(l.tasks, `${l.id} ohne Aufgabenbeschreibung`);
    assert(Array.isArray(l.skills) && l.skills.length, `${l.id} ohne Fähigkeiten`);
  });
});

test('Lernen: unbekannte Stufe fällt auf die erste zurück', () => {
  eq(levelById('quatsch').id, 'keys');
  eq(levelById(undefined).id, 'keys');
});

/* ------------------------------------------------------------ Fortschritt */

test('Lernen: neuer Fortschritt startet bei Stufe 1', () => {
  const p = createProgress();
  eq(p.version, PROGRESS_VERSION);
  eq(p.level, 1);
  eq(p.difficulty, 1);
  eq(p.levels.keys.unlocked, true);
  eq(p.levels.scales.unlocked, false, 'höhere Stufen sind gesperrt');
});

test('Lernen: gute Leistung schaltet die nächste Stufe frei', () => {
  let p = createProgress();
  let last;
  for (let i = 0; i < 3; i++) last = recordAttempt(p, { levelId: 'keys', accuracy: 0.95 });
  p = last.progress;
  eq(last.event, 'promoted');
  eq(p.levels.keys.completed, true);
  eq(p.levels.melody.unlocked, true);
  assert(/abgeschlossen/.test(last.reason), last.reason);
});

test('Lernen: eine einzelne gute Runde reicht nicht', () => {
  const p = createProgress();
  const r = recordAttempt(p, { levelId: 'keys', accuracy: 1 });
  eq(r.event, null);
  eq(r.progress.levels.keys.completed, false);
});

test('Lernen: Beförderung nur einmal', () => {
  let p = createProgress();
  for (let i = 0; i < 3; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 1 }).progress;
  const again = recordAttempt(p, { levelId: 'keys', accuracy: 1 });
  eq(again.event, null, 'kein zweites „promoted"');
  eq(again.progress.levels.keys.completed, true);
});

test('Lernen: schwache Leistung stuft zurück — aber nur die aktuelle Stufe', () => {
  let p = createProgress();
  p.level = 2;
  p.levels.melody.unlocked = true;
  for (let i = 0; i < 4; i++) p = recordAttempt(p, { levelId: 'melody', accuracy: 0.2 }).progress;
  eq(p.level, 1, 'zurück auf Stufe 1');

  /* Üben auf einer *niedrigeren* Stufe straft nicht. */
  const low = createProgress();
  low.level = 3;
  let r;
  for (let i = 0; i < 4; i++) r = recordAttempt(low, { levelId: 'keys', accuracy: 0.1 });
  eq(r.event, null, 'Üben auf Stufe 1 senkt nicht');
});

test('Lernen: Rückstufung geht nicht unter Stufe 1', () => {
  let p = createProgress();
  for (let i = 0; i < 6; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 0.1 }).progress;
  eq(p.level, 1);
});

test('Lernen: Schwierigkeit steigt bei sehr guter Leistung', () => {
  let p = createProgress();
  for (let i = 0; i < 4; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 0.98 }).progress;
  assert(p.difficulty > 1, `Schwierigkeit ${p.difficulty}`);
});

test('Lernen: Schwierigkeit sinkt bei schwacher Leistung', () => {
  let p = createProgress();
  p.difficulty = 4;
  for (let i = 0; i < 4; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 0.3 }).progress;
  assert(p.difficulty < 4, `Schwierigkeit ${p.difficulty}`);
});

test('Lernen: Schwierigkeit bleibt zwischen 1 und 5', () => {
  let p = createProgress();
  for (let i = 0; i < 40; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 1 }).progress;
  eq(p.difficulty, 5);
  for (let i = 0; i < 60; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 0 }).progress;
  eq(p.difficulty, 1);
});

test('Lernen: XP wachsen mit der Stufe langsamer als die Punktzahl', () => {
  const a = recordAttempt(createProgress(), { levelId: 'keys', accuracy: 1 });
  const p2 = createProgress();
  p2.level = 6;
  p2.levels.improvisation.unlocked = true;
  const b = recordAttempt(p2, { levelId: 'improvisation', accuracy: 1 });
  assert(b.progress.totalXp > a.progress.totalXp, 'höhere Stufe gibt mehr XP');
});

test('Lernen: Serie zählt gute Versuche in Folge', () => {
  let p = createProgress();
  p = recordAttempt(p, { levelId: 'keys', accuracy: 0.9 }).progress;
  p = recordAttempt(p, { levelId: 'keys', accuracy: 0.9 }).progress;
  eq(p.streak, 2);
  p = recordAttempt(p, { levelId: 'keys', accuracy: 0.2 }).progress;
  eq(p.streak, 0, 'schwacher Versuch bricht die Serie');
});

test('Lernen: Zusammenfassung ist vollständig', () => {
  const s = progressSummary(createProgress());
  eq(s.done, 0);
  eq(s.total, 7);
  eq(s.percent, 0);
  eq(s.unlocked, ['keys']);
  eq(s.level, 1);
});

test('Lernen: nächste Übung ist die erste offene Stufe', () => {
  eq(nextLevel(createProgress()).id, 'keys');
  let p = createProgress();
  for (let i = 0; i < 3; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 1 }).progress;
  eq(nextLevel(p).id, 'melody');
});

test('Lernen: Fortschritt überlebt Speichern und Laden', () => {
  let p = createProgress();
  for (let i = 0; i < 3; i++) p = recordAttempt(p, { levelId: 'keys', accuracy: 0.9 }).progress;
  const { progress: back, errors } = parseProgress(serializeProgress(p));
  eq(errors, []);
  eq(back.level, p.level);
  eq(back.difficulty, p.difficulty);
  eq(back.levels.keys.completed, true);
  eq(back.levels.melody.unlocked, true);
  eq(back.totalXp, p.totalXp);
});

test('Lernen: kaputter gespeicherter Fortschritt wird repariert', () => {
  eq(parseProgress('{kaputt').errors.length, 1);
  eq(parseProgress(serializeProgress(createProgress())).progress.level, 1);
  const weird = parseProgress(JSON.stringify({ level: 99, difficulty: -3, levels: { keys: { recent: [1, 2] } } }));
  eq(weird.errors, []);
  eq(weird.progress.level, 7, 'geklemmt');
  eq(weird.progress.difficulty, 1, 'geklemmt');
});

test('Lernen: alte Fortschritte ohne neue Stufen bleiben lesbar', () => {
  const old = JSON.stringify({ version: 1, level: 2, difficulty: 2, levels: { keys: { attempts: 3, recent: [0.9], best: 0.9, unlocked: true, completed: true } } });
  const { progress, errors } = parseProgress(old);
  eq(errors.length, 0);
  eq(progress.levels.keys.completed, true);
  eq(progress.levels.compose.unlocked, false, 'fehlende Stufen bekommen Defaults');
});

/* ---------------------------------------------------------------- Aufgaben */

test('Lernen: Tastenaufgabe zeigt ein Ziel im Bereich', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const t = buildTask({ levelId: 'keys', seed, range: { low: 48, high: 72 }, scaleId: 'major', rootPc: 0 });
    eq(t.type, 'findNote');
    assert(t.target >= 48 && t.target <= 72, `${t.target} außerhalb`);
    assert(t.label && t.prompt.includes(t.label), 'Prompt nennt das Ziel nicht');
    assert(/Oktave/.test(t.hint), t.hint);
  }
});

test('Lernen: Tastenaufgabe bleibt in der Tonart', () => {
  const inC = new Set([0, 2, 4, 5, 7, 9, 11]);
  for (let seed = 1; seed <= 30; seed++) {
    const t = buildTask({ levelId: 'keys', seed, scaleId: 'major', rootPc: 0 });
    assert(inC.has(t.target % 12), `Seed ${seed}: ${t.target % 12} ist nicht in C-Dur`);
  }
});

test('Lernen: Melodieaufgabe wächst mit der Stufe', () => {
  const easy = buildTask({ levelId: 'melody', seed: 3, difficulty: 1 });
  const hard = buildTask({ levelId: 'melody', seed: 3, difficulty: 5 });
  eq(easy.type, 'playMelody');
  assert(hard.melody.notes.length > easy.melody.notes.length,
    `${easy.melody.notes.length} → ${hard.melody.notes.length}`);
  assert(/Töne in/.test(easy.hint), easy.hint);
});

test('Lernen: Melodieaufgabe ist reproduzierbar', () => {
  const a = buildTask({ levelId: 'melody', seed: 42, difficulty: 3 });
  const b = buildTask({ levelId: 'melody', seed: 42, difficulty: 3 });
  eq(a.melody.notes.map((n) => n.midi), b.melody.notes.map((n) => n.midi));
});

test('Lernen: Rhythmusaufgabe hat Tempo und Unterteilung', () => {
  const t = buildTask({ levelId: 'timing', difficulty: 2 });
  eq(t.type, 'playRhythm');
  eq(t.subdivision, 2);
  eq(t.bars, 2);
  assert(t.bpm >= 60 && t.bpm <= 200);
  eq(buildTask({ levelId: 'timing', difficulty: 4 }).subdivision, 4, 'ab Stufe 3 Sechzehntel');
});

test('Lernen: Intervallaufgabe nennt ein echtes Intervall', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const t = buildTask({ levelId: 'intervals', seed });
    eq(t.type, 'playInterval');
    eq(t.semitones, t.to - t.from);
    assert(t.semitones >= 1 && t.semitones <= 12, `Intervall ${t.semitones}`);
    assert(t.interval && t.interval.label, 'Intervall ohne Namen');
    seen.add(t.semitones);
  }
  assert(seen.size >= 5, `nur ${seen.size} verschiedene Intervalle`);
});

test('Lernen: Skalenaufgabe hält sich an die geforderte Skala', () => {
  const t = buildTask({ levelId: 'scales', rootPc: 2, scaleId: 'major' });
  eq(t.type, 'playScale');
  eq(t.notes.length, 8, 'eine Oktave inkl. Oktavton');
  eq(t.notes[0] % 12, 2);
  eq(t.notes.at(-1) - t.notes[0], 12);
  assert(t.prompt.includes(keyLabel(2, 'major')), t.prompt);
});

test('Lernen: Lückenaufgabe erst ab Stufe 3', () => {
  eq(buildTask({ levelId: 'scales', difficulty: 2 }).gapIndex, null);
  const t = buildTask({ levelId: 'scales', difficulty: 4, seed: 5 });
  assert(t.gapIndex > 0 && t.gapIndex < 7, `Lücke ${t.gapIndex}`);
});

test('Lernen: Improvisationsaufgabe verbietet nichts', () => {
  const t = buildTask({ levelId: 'improvisation', rootPc: 0, scaleId: 'minor' });
  eq(t.type, 'improvise');
  assert(/erlaubt/i.test(t.hint), t.hint);
  assert(!/verboten/i.test(t.hint), t.hint);
});

test('Lernen: Kompositionsaufgabe liefert ein Startmotiv', () => {
  const t = buildTask({ levelId: 'compose', seed: 2 });
  eq(t.type, 'compose');
  eq(t.bars, 2);
  assert(t.motif.notes.length >= 2, 'kein Motiv');
  assert(/verwerfen/.test(t.hint), 'Motiv darf verworfen werden');
});

test('Lernen: unbekannte Stufe baut trotzdem eine Aufgabe', () => {
  const t = buildTask({ levelId: 'gibtsnicht' });
  eq(t.type, 'findNote');
});

test('Lernen: Schwierigkeit wird geklemmt', () => {
  eq(buildTask({ levelId: 'melody', difficulty: 0 }).difficulty, 1);
  eq(buildTask({ levelId: 'melody', difficulty: 99 }).difficulty, 5);
});

/* ------------------------------------------------- Improvisationsanalyse */

test('Improvisation: leere Eingabe wird erklärt, nicht bewertet', () => {
  const r = evaluateImprovisation([], {});
  eq(r.empty, true);
  eq(r.verdict, 'keine Noten gespielt');
  assert(r.observations.length === 1);
});

test('Improvisation: Skalentreue wird gemessen', () => {
  const inScale = [60, 62, 64, 65, 67, 69, 71].map((midi, i) => ({ midi, time: i * 0.3 }));
  const r = evaluateImprovisation(inScale, { rootPc: 0, scaleId: 'major' });
  eq(r.inScaleRate, 1);
  assert(/gefestigt/.test(r.observations[0]), r.observations[0]);
});

test('Improvisation: Fremdtöne werden nicht als Fehler beschimpft', () => {
  /* bewusst kein C enthalten: 61/63/66/68 sind alle außerhalb von C-Dur */
  const notes = [61, 63, 66, 68].map((midi, i) => ({ midi, time: i * 0.3 }));
  const r = evaluateImprovisation(notes, { rootPc: 0, scaleId: 'major' });
  eq(r.inScaleRate, 0);
  const text = r.observations.join(' ');
  assert(/Absicht/.test(text), text);
  assert(!/Fehler/.test(text), text);
});

test('Improvisation: Umfang und Dichte werden berichtet', () => {
  const narrow = [60, 61, 62].map((midi, i) => ({ midi, time: i * 0.5 }));
  eq(evaluateImprovisation(narrow, {}).range, 2);
  assert(/eng/.test(evaluateImprovisation(narrow, {}).observations.join(' ')));

  const wide = [48, 72].map((midi, i) => ({ midi, time: i * 1 }));
  const w = evaluateImprovisation(wide, {});
  eq(w.range, 24);
  assert(/weit/.test(w.observations.join(' ')));
});

test('Improvisation: Schluss auf Grundton wird als abgeschlossen gewertet', () => {
  const notes = [60, 64, 67, 72].map((midi, i) => ({ midi, time: i * 0.5 }));
  const r = evaluateImprovisation(notes, { rootPc: 0 });
  eq(r.lastDegree, 0);
  assert(/Grundton/.test(r.observations.at(-1)), r.observations.at(-1));
});

test('Improvisation: Wiederholungen werden erkannt', () => {
  const notes = [60, 60, 60, 60, 62].map((midi, i) => ({ midi, time: i * 0.3 }));
  const r = evaluateImprovisation(notes, {});
  near(r.repeatRate, 0.75);
  assert(/Stocken|Wiederhol/.test(r.observations.join(' ')));
});

test('Improvisation: ohne Zeitangaben fällt die Dichte weg, der Rest bleibt', () => {
  const r = evaluateImprovisation([{ midi: 60 }, { midi: 64 }], {});
  eq(r.density, null);
  eq(r.notes, 2);
  assert(r.verdict.includes('2 Noten'));
});

/* ---------------------------------------------------- Komposition prüfen */

test('Komposition: zu kurze Eingabe wird abgelehnt', () => {
  eq(analyseComposition([{ midi: 60 }]).empty, true);
  eq(analyseComposition([]).empty, true);
});

test('Komposition: Schluss auf dem Grundton wird gelobt', () => {
  const r = analyseComposition([{ midi: 64 }, { midi: 67 }, { midi: 60 }], { rootPc: 0 });
  eq(r.degrees.at(-1), 1);
  assert(/Grundton/.test(r.observations[0]), r.observations[0]);
});

test('Komposition: offener Schluss bekommt einen Vorschlag', () => {
  const r = analyseComposition([{ midi: 60 }, { midi: 62 }, { midi: 65 }], { rootPc: 0 });
  eq(r.degrees.at(-1), 4);
  assert(/Stufe 4/.test(r.observations[0]), r.observations[0]);
  assert(r.suggestions.some((s) => /Grundton/.test(s)), 'kein Vorschlag zum Schluss');
});

test('Komposition: wiederkehrendes Motiv wird erkannt', () => {
  const notes = [60, 62, 64, 60, 62, 64, 67].map((midi) => ({ midi }));
  const r = analyseComposition(notes, { rootPc: 0 });
  assert(r.motifHits >= 1, `Motivtreffer ${r.motifHits}`);
  assert(/motiv/i.test(r.observations.join(' ')));
});

test('Komposition: große Sprünge werden benannt', () => {
  const r = analyseComposition([{ midi: 60 }, { midi: 72 }], { rootPc: 0 });
  eq(r.maxLeap, 12);
  assert(r.suggestions.some((s) => /singen|Zwischenton/i.test(s)), r.suggestions.join(' | '));
});

test('Komposition: Noten außerhalb der Tonart werden gezählt, nicht verboten', () => {
  const r = analyseComposition([{ midi: 60 }, { midi: 61 }, { midi: 64 }], { rootPc: 0 });
  eq(r.outside, 1);
  const text = r.observations.join(' ');
  assert(/außerhalb/.test(text), text);
  assert(r.suggestions.some((s) => /kein Fehler/.test(s)), 'fremde Töne werden verteufelt');
});

test('Komposition: Stufen werden korrekt benannt', () => {
  const r = analyseComposition([{ midi: 60 }, { midi: 62 }, { midi: 64 }, { midi: 65 }, { midi: 67 }], { rootPc: 0 });
  eq(r.degrees, [1, 2, 3, 4, 5]);
});

test('Komposition: anderer Grundton verschiebt die Stufen', () => {
  const r = analyseComposition([{ midi: 62 }, { midi: 64 }, { midi: 66 }], { rootPc: 2 });
  eq(r.degrees, [1, 2, 3]);
});

test('Komposition: viele Wiederholungen ergeben einen Hinweis', () => {
  const notes = [60, 60, 60, 60, 64].map((midi) => ({ midi }));
  const r = analyseComposition(notes, { rootPc: 0 });
  eq(r.repeats, 3);
  assert(r.suggestions.some((s) => /Bewege/.test(s)), r.suggestions.join(' | '));
});

/* ------------------------------------- Gehärtete Fortschritts-Einlesung
 *
 * Beim Import einer fremden oder manipulierten Fortschrittsdatei wurden
 * vorher ganze Einträge übernommen (`...entry`). Ein `attempts: "viele"`
 * oder ein `recent`-Array mit Text landete damit ungeprüft im Lernstand und
 * verfälschte jede spätere Auswertung.
 */

test('Lernstand: fremde Feldtypen werden abgewiesen, nicht übernommen', () => {
  const text = JSON.stringify({
    version: 1,
    level: 3,
    levels: {
      keys: { attempts: 'viele', recent: ['x', 1, 2, 3], best: 'hoch' },
      melody: { attempts: 7, recent: [0.5, 0.25], best: 0.7 },
    },
  });
  const { progress } = parseProgress(text);
  eq(progress.levels.keys.attempts, 0, 'attempts muss eine Zahl bleiben');
  eq(progress.levels.keys.best, 0, 'best muss eine Zahl bleiben');
  eq(progress.levels.keys.recent, [1, 2, 3], 'nur Zahlen im Fenster');
  eq(progress.levels.melody.attempts, 7, 'gültige Werte bleiben erhalten');
  eq(progress.level, 3);
});

test('Lernstand: unbekannte Version wird additiv gelesen, nicht blind übernommen', () => {
  const { progress, errors } = parseProgress(JSON.stringify({
    version: 99,
    level: 2,
    levels: { keys: { attempts: 4, recent: [1], best: 0.5 } },
  }));
  eq(progress.version, PROGRESS_VERSION, 'Version bleibt bei der bekannten');
  eq(progress.levels.keys.attempts, 4, 'Daten gehen nicht verloren');
  eq(progress.level, 2);
  assert(errors.length > 0, 'Hinweis auf fremde Version fehlt');
  assert(/99/.test(errors[0]), `Hinweis nennt die Version nicht: ${errors[0]}`);
});

test('Lernstand: kaputte Datei beginnt neu, ohne zu werfen', () => {
  for (const bad of ['', '{', 'null', '[]']) {
    const r = parseProgress(bad);
    eq(r.progress.level, 1);
    assert(r.progress.levels.keys, 'Struktur fehlt');
  }
});
