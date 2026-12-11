/* Rhythmus: Muster, Taktarten, Unterteilungen, Bewertung, Konstanz. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('rhythm');
import {
  TIME_SIGNATURES, SUBDIVISIONS, CELLS, generateRhythm, expectedLengths,
  evaluateRhythm, timingVerdict, polyrhythm, polyrhythmPattern, compareRhythmOrder, compareLengths,
} from '../js/rhythm.js';

test('Rhythmus: Taktarten haben die richtigen Schlagzahlen', () => {
  eq(TIME_SIGNATURES['4/4'].beats, 4);
  eq(TIME_SIGNATURES['3/4'].beats, 3);
  eq(TIME_SIGNATURES['2/4'].beats, 2);
  eq(TIME_SIGNATURES['6/8'].beats, 6);
  eq(TIME_SIGNATURES['5/4'].beats, 5);
  eq(TIME_SIGNATURES['7/8'].beats, 7);
});

test('Rhythmus: Unterteilungen haben die richtigen Raster', () => {
  eq(SUBDIVISIONS[1].stepsPerBeat, 1);
  eq(SUBDIVISIONS[2].stepsPerBeat, 2);
  eq(SUBDIVISIONS[3].stepsPerBeat, 3);
  eq(SUBDIVISIONS[4].stepsPerBeat, 4);
});

test('Rhythmus: 120 BPM, Viertel → 0,5 s Abstand', () => {
  const r = generateRhythm({ timeSignature: '4/4', subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  eq(r.events.length, 4);
  eq(r.beatSec, 0.5);
  /* Mit `countInBars: 0` beginnt das Muster bei 0 — der Count-in wird sonst
   * aufaddiert, was die Bewertung verschieben würde. */
  eq(r.events.map((e) => e.time), [0, 0.5, 1, 1.5]);
});

test('Rhythmus: Count-in verschiebt alle Schläge', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 1 });
  eq(r.countInSeconds, 2, 'ein Takt 4/4 bei 120 BPM = 2 s');
  eq(r.events[0].time, 2);
  eq(r.events.map((e) => e.time), [2, 2.5, 3, 3.5]);
});

test('Rhythmus: Triolen ergeben 12 Schritte pro 4/4-Takt', () => {
  const r = generateRhythm({ subdivision: 3, bars: 1, bpm: 60, cells: ['triplet'], countInBars: 0 });
  eq(r.stepsPerBeat, 3);
  eq(r.stepsPerBar, 12);
  eq(r.totalSteps, 12);
  eq(r.events.length, 12);
  near(r.stepSec, 1 / 3, 1e-9, 'bei 60 BPM ist ein Triolenschritt 1/3 s');
});

test('Rhythmus: Sechzehntel ergeben 16 Schritte pro 4/4-Takt', () => {
  const r = generateRhythm({ subdivision: 4, bars: 1, bpm: 60, cells: ['sixteenthRun'], countInBars: 0 });
  eq(r.totalSteps, 16);
  eq(r.stepSec, 0.25);
  eq(r.events.length, 16);
});

test('Rhythmus: 7/8 hat 14 Achtelschritte, 3/4 hat 6', () => {
  const odd = generateRhythm({ timeSignature: '7/8', subdivision: 2, bars: 1, cells: ['quarter'], countInBars: 0 });
  eq(odd.stepsPerBar, 14);
  eq(odd.events.length, 7);
  const waltz = generateRhythm({ timeSignature: '3/4', subdivision: 2, bars: 1, cells: ['quarter'], countInBars: 0 });
  eq(waltz.stepsPerBar, 6);
  eq(waltz.events.length, 3);
});

test('Rhythmus: mehrtaktige Muster sind fortlaufend nummeriert', () => {
  /* Bei `subdivision: 1` ist ein Schritt ein Beat → 8 Beats in 2 Takten. */
  const r = generateRhythm({ bars: 2, subdivision: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  eq(r.events.length, 8);
  eq(r.events.map((e) => e.step), [0, 1, 2, 3, 4, 5, 6, 7]);
  eq(r.events.filter((e) => e.accent === 1).length, 2, 'ein starker Akzent pro Takt');
});

test('Rhythmus: Akzente folgen dem metrischen Gewicht', () => {
  const r = generateRhythm({ bars: 1, subdivision: 2, bpm: 100, cells: ['eighthPair'], countInBars: 0 });
  const byStep = new Map(r.events.map((e) => [e.step, e.accent]));
  eq(byStep.get(0), 1, 'Taktanfang voll');
  eq(byStep.get(2), 0.7, 'Zählzeit mittel');
  eq(byStep.get(1), 0.4, 'Achtel-Offbeat schwach');
  /* Kein Schlag darf mehr „automatisch" ein Akzent sein. */
  const strong = r.events.filter((e) => e.accent === 1).length;
  eq(strong, 1, 'genau ein starker Akzent pro Takt');
});

test('Rhythmus: erster Schlag jedes Takts ist betont', () => {
  const r = generateRhythm({ bars: 2, subdivision: 2, bpm: 100, cells: ['eighthPair'], countInBars: 0 });
  const firstOfBar = r.events.filter((e) => e.step % r.stepsPerBar === 0);
  eq(firstOfBar.length, 2);
  assert(firstOfBar.every((e) => e.accent === 1), 'beide Taktanfänge betont');
});

test('Rhythmus: Muster sind deterministisch und ohne Doppel-Schläge', () => {
  const a = generateRhythm({ seed: 9, bars: 2, subdivision: 4, cells: ['sixteenthRun', 'sixteenthOff'], countInBars: 0 });
  const b = generateRhythm({ seed: 9, bars: 2, subdivision: 4, cells: ['sixteenthRun', 'sixteenthOff'], countInBars: 0 });
  eq(a.events.map((e) => e.step), b.events.map((e) => e.step));
  const steps = a.events.map((e) => e.step);
  eq(new Set(steps).size, steps.length, 'keine doppelten Schritte');
});

test('Rhythmus: Notenlängen sind bis zum nächsten Schlag', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const lengths = expectedLengths(r);
  eq(lengths.length, 4);
  for (let i = 0; i < 3; i++) near(lengths[i].length, 0.5, 1e-9);
});

/* -------------------------------------------------------------- Bewertung */

function perfectTaps(r) {
  return r.events.map((e) => ({ time: e.time, velocity: 0.8 }));
}

test('Bewertung: perfektes Spiel ist 100 % genau', () => {
  const r = generateRhythm({ subdivision: 2, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const ev = evaluateRhythm(perfectTaps(r), r);
  eq(ev.onTime, 4);
  eq(ev.missed, 0);
  eq(ev.precision, 1);
  eq(ev.meanMs, 0);
});

test('Bewertung: 40 ms zu spät ist noch ein Treffer, wird aber gemessen', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const ev = evaluateRhythm(r.events.map((e) => ({ time: e.time + 0.04, velocity: 0.8 })), r);
  eq(ev.onTime, 4);
  near(ev.meanMs, 40, 0.001);
  eq(timingVerdict(ev.meanMs), 'brauchbar (zu spät)');
});

test('Bewertung: Abweichung über das Toleranzfenster wird benannt', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const ev = evaluateRhythm(r.events.map((e) => ({ time: e.time + 0.2, velocity: 0.8 })), r);
  eq(ev.onTime, 0);
  eq(ev.late, 4);
  near(ev.meanMs, 200, 0.001);
});

test('Bewertung: zu früh ist negativ', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const ev = evaluateRhythm(r.events.map((e) => ({ time: e.time - 0.2, velocity: 0.8 })), r);
  eq(ev.early, 4);
  assert(ev.meanMs < 0, `Mittelwert ${ev.meanMs}`);
});

test('Bewertung: verpasste Schläge zählen, zusätzliche Taps auch', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const ev = evaluateRhythm(r.events.slice(0, 2).map((e) => ({ time: e.time, velocity: 0.8 })), r);
  eq(ev.missed, 2);
  eq(ev.onTime, 2);
  eq(ev.hitRate, 0.5);

  const tooMany = perfectTaps(r);
  tooMany.push({ time: 3.0, velocity: 0.8 });
  const ev2 = evaluateRhythm(tooMany, r);
  eq(ev2.extra, 1);
  eq(ev2.onTime, 4, 'zusätzliche Taps machen die Treffer nicht schlechter');
});

test('Bewertung: ein Tap wird nicht doppelt zugeordnet', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const ev = evaluateRhythm([{ time: 0.01, velocity: 0.8 }], r);
  eq(ev.onTime, 1);
  eq(ev.missed, 3);
});

test('Bewertung: Streuung unterscheidet gleichmäßig von schwankend', () => {
  const r = generateRhythm({ bars: 2, subdivision: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const steady = r.events.map((e) => ({ time: e.time + 0.03, velocity: 0.8 }));
  const wobbly = r.events.map((e, i) => ({ time: e.time + (i % 2 ? 0.09 : -0.02), velocity: 0.8 }));
  const a = evaluateRhythm(steady, r);
  const b = evaluateRhythm(wobbly, r);
  assert(a.sd < b.sd, `gleichmäßig ${a.sd} vs schwankend ${b.sd}`);
  eq(a.consistency, 'sehr konstant');
  assert(b.consistency !== 'sehr konstant', `schwankend wurde als ${b.consistency} bewertet`);
});

test('Bewertung: Tempo beeinflusst die absoluten Zeiten', () => {
  const slow = generateRhythm({ subdivision: 1, bars: 1, bpm: 60, cells: ['quarter'], countInBars: 0 });
  const fast = generateRhythm({ subdivision: 1, bars: 1, bpm: 180, cells: ['quarter'], countInBars: 0 });
  eq(slow.beatSec, 1);
  near(fast.beatSec, 1 / 3, 1e-9);
  eq(slow.events[1].time, 1);
  near(fast.events[1].time, 1 / 3, 1e-9);
});

test('Bewertung: leere Eingabe wird benannt, nicht geschätzt', () => {
  const r = generateRhythm({ bars: 1, subdivision: 1, cells: ['quarter'], countInBars: 0 });
  const ev = evaluateRhythm([], r);
  eq(ev.missed, 4);
  eq(ev.meanMs, null);
  eq(ev.sdMs, null);
  eq(ev.consistency, 'zu wenig Daten');
});

test('timingVerdict beschreibt Betrag und Richtung', () => {
  eq(timingVerdict(2), 'sehr präzise (im Zentrum)');
  eq(timingVerdict(5), 'sehr präzise (zu spät)', 'die Richtung wird immer benannt');
  eq(timingVerdict(40), 'brauchbar (zu spät)');
  eq(timingVerdict(-40), 'brauchbar (zu früh)');
  eq(timingVerdict(200), 'weit daneben (zu spät)');
  eq(timingVerdict(null), 'keine Messung');
});

/* ----------------------------------------------------------- Polyrhythmik */

test('Polyrhythmik 3:2 verteilt 3 Schläge über 2 Grundschläge', () => {
  const p = polyrhythm(3, 2, 120, { bars: 1, beatsPerBar: 4 });
  eq(p.cycleSec, 2);
  eq(p.against.length, 3);
  eq(p.over.length, 2);
  near(p.against[0], 0, 1e-9);
  near(p.against[1], 2 / 3, 1e-9);
  near(p.over[1], 1, 1e-9);
  eq(p.label, '3 gegen 2');
});

test('Polyrhythmik 3:4 fällt am Zyklusende zusammen', () => {
  const p = polyrhythm(3, 4, 100, { bars: 1, beatsPerBar: 4 });
  eq(p.against.length, 3);
  eq(p.over.length, 4);
  /* Beide Stimmen treffen sich am Anfang; die 4er-Stimme hat 4 Schläge. */
  near(p.over[0], 0, 1e-9);
  near(p.over[2] - p.over[1], p.cycleSec / 4, 1e-9);
});

test('Polyrhythmik skaliert mit Takten', () => {
  const p = polyrhythm(3, 2, 120, { bars: 2, beatsPerBar: 4 });
  eq(p.against.length, 6);
  eq(p.over.length, 4);
  near(p.cycleSec, 4, 1e-9);
});

/* -------------------------------------------------------------- Memory */

test('Memory: richtige Reihenfolge ergibt volle Punktzahl', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const order = compareRhythmOrder(perfectTaps(r), r);
  eq(order.correct, 4);
  eq(order.accuracy, 1);
  eq(order.lengthDiff, 0);
});

test('Memory: zu wenige Schläge werden erkannt', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  const order = compareRhythmOrder(perfectTaps(r).slice(0, 2), r);
  eq(order.correct, 2);
  eq(order.lengthDiff, -2);
});

test('Memory: falsche Positionen werden einzeln markiert', () => {
  const r = generateRhythm({ subdivision: 1, bars: 1, bpm: 120, cells: ['quarter'], countInBars: 0 });
  /* Erster Tap eine Achtel zu spät → Schritt 1 statt 0 */
  const taps = perfectTaps(r);
  taps[0] = { time: 0.25, velocity: 0.8 };
  const order = compareRhythmOrder(taps, r);
  eq(order.matches[0].ok, false);
  eq(order.matches[0].got, 1);
  eq(order.correct, 3);
});

test('Zellen-Bausteine sind nicht leer', () => {
  for (const [name, cell] of Object.entries(CELLS)) {
    assert(Array.isArray(cell) && cell.length > 0, `${name} ist leer`);
  }
});

/* ------------------------------------------------ Polyrhythmik (Nachtrag)
 *
 * Der Fehler: die Übungen „3 gegen 2" und „3 gegen 4" liefen als reine Triolen.
 * Gespielt wurde also nur die obere Stimme, und der Klick lag auf dem Grundpuls
 * statt auf der Gegenstimme — Polyrhythmik war damit nur ein Etikett.
 */

test('Polyrhythmik 3:2 als spielbares Muster: 3 Schläge pro Takt, Klick auf 2', () => {
  const p = polyrhythmPattern({ against: 3, over: 2, bpm: 120, bars: 2, beatsPerBar: 4, countInBars: 1 });
  eq(p.events.length, 6, '3 pro Takt × 2 Takte');
  eq(p.clicks.length, 4, '2 pro Takt × 2 Takte');
  /* 120 BPM, Count-in 1 Takt = 2 s. Takt 1: 2.00, 2.67, 3.33; Takt 2: 4.00… */
  near(p.events[0].time, 2.0, 1e-9);
  near(p.events[1].time, 2.0 + 2 / 3, 1e-9);
  near(p.events[2].time, 2.0 + 4 / 3, 1e-9);
  /* Der Klick ist nicht der Grundpuls des Musters, sondern die Gegenstimme. */
  near(p.clicks[0].time, 2.0, 1e-9);
  near(p.clicks[1].time, 3.0, 1e-9);
});

test('Polyrhythmik 3:4: 3 gegen 4 im selben Takt', () => {
  const p = polyrhythmPattern({ against: 3, over: 4, bpm: 120, bars: 1, beatsPerBar: 4, countInBars: 0 });
  eq(p.events.length, 3);
  eq(p.clicks.length, 4);
  /* 3:4 über 4 Grundschläge = 2 s: 0, 0.667, 1.333 */
  near(p.events[1].time, 2 / 3, 1e-9);
  near(p.events[2].time, 4 / 3, 1e-9);
  near(p.clicks[2].time, 1.0, 1e-9);
});

test('Polyrhythmik: perfekt gespielt ergibt 100 %', () => {
  const p = polyrhythmPattern({ against: 3, over: 2, bpm: 120, bars: 2, beatsPerBar: 4, countInBars: 1 });
  const played = p.events.map((e) => ({ time: e.time, velocity: 0.8 }));
  const r = evaluateRhythm(played, p, { toleranceSec: 0.12, windowSec: 0.25 });
  eq(r.onTime, 6);
  eq(r.hitRate, 1);
});

test('Polyrhythmik: die falsche Stimme fällt durch', () => {
  const p = polyrhythmPattern({ against: 3, over: 2, bpm: 120, bars: 2, beatsPerBar: 4, countInBars: 1 });
  /* Wer nur den Klick mitspielt, hat die Aufgabe verfehlt. */
  const played = p.clicks.map((c) => ({ time: c.time, velocity: 0.8 }));
  const r = evaluateRhythm(played, p, { toleranceSec: 0.12, windowSec: 0.25 });
  assert(r.hitRate < 0.5, `Trefferquote ${r.hitRate} — die Gegenstimme dürfte nicht durchgehen`);
});

test('Polyrhythmik: 40 ms Verzögerung wird als 40 ms gemessen', () => {
  const p = polyrhythmPattern({ against: 3, over: 2, bpm: 120, bars: 1, beatsPerBar: 4, countInBars: 1 });
  const played = p.events.map((e) => ({ time: e.time + 0.04, velocity: 0.8 }));
  const r = evaluateRhythm(played, p, { toleranceSec: 0.12, windowSec: 0.25 });
  near(r.meanMs, 40, 0.5);
});

/* ------------------------------------------------- Notenlängen (Nachtrag)
 *
 * Vorher wurde nur der Anschlag gemessen. „Notenlängen, soweit messbar" stand
 * im Auftrag, war aber nicht umgesetzt: ein Staccato-Spieler und ein
 * Legato-Spieler bekamen dasselbe Ergebnis.
 */

test('Notenlängen: gehaltene Dauer wird gegen die Soll-Länge geprüft', () => {
  const r = generateRhythm({
    timeSignature: '4/4', subdivision: 2, bars: 1, bpm: 120, seed: 3,
    cells: ['eighthPair', 'quarter'], countInBars: 1,
  });
  const lens = expectedLengths(r);
  /* Korrekt gehalten: die Länge, die das Muster vorsieht. */
  const held = r.events.map((e, i) => ({ time: e.time, duration: lens[i].length, velocity: 0.8 }));
  const ev = evaluateRhythm(held, r);
  const cmp = compareLengths(held, r, { pairs: ev.hits });
  eq(cmp.measured, r.events.length);
  near(cmp.meanAbsDiff, 0, 1e-9);
  eq(cmp.verdict, 'Längen gut getroffen');
});

test('Notenlängen: alles zu kurz wird als deutlich daneben erkannt', () => {
  const r = generateRhythm({
    timeSignature: '4/4', subdivision: 2, bars: 1, bpm: 120, seed: 3,
    cells: ['eighthPair', 'quarter'], countInBars: 1,
  });
  const lens = expectedLengths(r);
  const staccato = r.events.map((e, i) => ({ time: e.time, duration: lens[i].length * 0.2, velocity: 0.8 }));
  const ev = evaluateRhythm(staccato, r);
  const cmp = compareLengths(staccato, r, { pairs: ev.hits });
  eq(cmp.hits, 0);
  eq(cmp.verdict, 'Längen deutlich daneben');
});

test('Notenlängen: ohne Loslassen wird keine Länge behauptet', () => {
  const r = generateRhythm({
    timeSignature: '4/4', subdivision: 2, bars: 1, bpm: 120, seed: 3,
    cells: ['quarter'], countInBars: 1,
  });
  /* Nur Anschläge — `duration` fehlt, wie bei einem reinen Tap. */
  const taps = r.events.map((e) => ({ time: e.time, velocity: 0.8 }));
  const ev = evaluateRhythm(taps, r);
  const cmp = compareLengths(taps, r, { pairs: ev.hits });
  eq(cmp.measured, 0);
  eq(cmp.meanAbsDiff, null);
  assert(!cmp.verdict.includes('%'), `erfundene Bewertung: ${cmp.verdict}`);
});
