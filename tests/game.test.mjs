/* Octave Duel: Oktavzuordnung, Rundenablauf, Reihenfolge, Ausgleich, Wertung. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('game');
import {
  OCTAVE_RANGES, assignOctaves, GAME_MODES, GAME_MODE_IDS,
  createGame, currentPlayer, startRound, startTurn, beginAttempt, recordNote,
  finishAttempt, advanceTurn, standingsOf, finishGame, expectedForPlayer,
  reverseMelody,
} from '../js/game.js';
import { MODE_POINTS } from '../js/scoring.js';

/* --------------------------------------------------------- Oktavzuordnung */

test('Spiel: acht Oktaven sind definiert', () => {
  eq(OCTAVE_RANGES.length, 8);
  for (const r of OCTAVE_RANGES) {
    eq(r.high - r.low, 11, `${r.label}: eine Oktave`);
    eq(r.low % 12, 0, `${r.label}: beginnt auf C`);
  }
});

test('Spiel: 2–8 Spieler bekommen verschiedene Oktaven', () => {
  for (let n = 2; n <= 8; n++) {
    const oct = assignOctaves(n);
    eq(oct.length, n, `${n} Spieler`);
    const indices = new Set(oct.map((o) => o.index));
    eq(indices.size, n, `${n} Spieler: keine doppelte Oktave`);
    eq(oct.map((o) => o.seat), Array.from({ length: n }, (_, i) => i));
  }
});

test('Spiel: bei zwei Spielern liegen die Oktaven eine Oktave auseinander', () => {
  const oct = assignOctaves(2);
  eq(oct.map((o) => o.index), [4, 3], 'C4 für Spieler 1, C3 für Spieler 2');
  eq(oct[0].low - oct[1].low, 12, 'genau zwölf Halbtöne Abstand');
});

test('Spiel: bei vier Spielern deckt die Auswahl vier Oktaven ab', () => {
  eq(assignOctaves(4).map((o) => o.index), [5, 4, 3, 2]);
});

test('Spiel: weniger als 2 oder mehr als 8 wird geklemmt', () => {
  eq(assignOctaves(1).length, 2);
  eq(assignOctaves(12).length, 8);
});

/* ------------------------------------------------------------------ Sitzung */

test('Spiel: Sitzung wird mit 2–8 Spielern gebaut', () => {
  const g = createGame({ players: 3, rounds: 4, mode: 'speed', difficulty: 3 });
  eq(g.players.length, 3);
  eq(g.rounds, 4);
  eq(g.mode, 'speed');
  eq(g.difficulty, 3);
  eq(g.phase, 'idle');
  eq(g.round, 0);
  g.players.forEach((p, i) => eq(p.seat, i));
});

test('Spiel: alle sechs Modi sind vorhanden', () => {
  eq(GAME_MODE_IDS, ['melodyMemory', 'speed', 'rhythm', 'reverse', 'callResponse', 'team']);
  for (const id of GAME_MODE_IDS) {
    assert(GAME_MODES[id].label && GAME_MODES[id].hint, `${id} unvollständig`);
    assert(MODE_POINTS[id], `${id} hat keine Punkteformel`);
  }
});

test('Spiel: Namen werden übernommen oder ersetzt', () => {
  const g = createGame({ players: 3, names: ['Anna', '', 'Cleo'] });
  eq(g.players[0].name, 'Anna');
  eq(g.players[1].name, 'Spieler 2', 'leerer Name wird ersetzt');
  eq(g.players[2].name, 'Cleo');
  const long = createGame({ players: 2, names: ['A'.repeat(50)] });
  eq(long.players[0].name.length, 16, 'Namen sind begrenzt');
});

/* ----------------------------------------------------------------- Runden */

test('Spiel: Runde 1 startet in Sitzordnung', () => {
  const g = createGame({ players: 3, rounds: 3, seed: 5 });
  const plan = startRound(g);
  eq(plan.round, 1);
  eq(plan.order, ['p1', 'p2', 'p3']);
  eq(plan.handicap, 0, 'in Runde 1 gibt es keinen Ausgleich');
  eq(g.phase, 'listen');
});

test('Spiel: Melodie liegt in der mittleren Oktave', () => {
  const g = createGame({ players: 2, seed: 9, difficulty: 3 });
  startRound(g);
  eq(g.melody.rootMidi, 60, 'zentrale Lage C4');
  for (const n of g.melody.notes) {
    assert(n.midi >= 48 && n.midi <= 84, `${n.midi} weit außerhalb der Mitte`);
  }
});

test('Spiel: erwartete Noten liegen in der Oktave des Spielers', () => {
  for (let n = 2; n <= 8; n++) {
    const g = createGame({ players: n, seed: 3, difficulty: 2 });
    startRound(g);
    for (const p of g.players) {
      const exp = expectedForPlayer(g, p.id);
      assert(exp.length > 0, `${n} Spieler: ${p.name} hat keine Aufgabe`);
      for (const e of exp) {
        assert(e.midi >= p.low - 12 && e.midi <= p.high + 12,
          `${n} Spieler: ${p.name}@${p.octaveLabel} erwartet ${e.midi}`);
      }
    }
  }
});

test('Spiel: dieselbe Aufgabe für alle, nur die Lage unterscheidet sich', () => {
  const g = createGame({ players: 3, seed: 15 });
  startRound(g);
  const a = expectedForPlayer(g, 'p1');
  const b = expectedForPlayer(g, 'p2');
  const c = expectedForPlayer(g, 'p3');
  eq(a.length, b.length);
  /* Gleiche Kontur: die Abstände zwischen den Tönen sind identisch. */
  const contour = (list) => list.slice(1).map((n, i) => n.midi - list[i].midi);
  eq(contour(a), contour(b));
  eq(contour(b), contour(c));
  /* Aber unterschiedliche absolute Lagen. */
  assert(a[0].midi !== b[0].midi, 'Spieler 1 und 2 klingen nicht gleich');
});

test('Spiel: Oktavverschiebung ist ein Vielfaches von 12', () => {
  const g = createGame({ players: 2, seed: 4 });
  startRound(g);
  const p1 = expectedForPlayer(g, 'p1');
  const p2 = expectedForPlayer(g, 'p2');
  const diff = p1[0].midi - p2[0].midi;
  eq(diff % 12, 0, `Verschiebung ${diff} ist keine ganze Oktave`);
});

test('reverseMelody dreht die Reihenfolge um', () => {
  const mel = { notes: [{ slot: 0, dur: 1, midi: 60 }, { slot: 1, dur: 1, midi: 64 }, { slot: 2, dur: 1, midi: 67 }] };
  const rev = reverseMelody(mel);
  eq(rev.notes.map((n) => n.midi), [67, 64, 60]);
  eq(rev.notes.map((n) => n.slot), [0, 1, 2], 'Slots bleiben fortlaufend');
});

test('Spiel: Reverse-Modus dreht die Aufgabe um', () => {
  const g = createGame({ players: 2, mode: 'reverse', seed: 21 });
  startRound(g);
  const forward = createGame({ players: 2, mode: 'melodyMemory', seed: 21 });
  startRound(forward);
  eq(g.melody.notes.map((n) => n.midi), forward.melody.notes.map((n) => n.midi).reverse());
});

test('Spiel: Speed-Modus erhöht das Tempo', () => {
  const g = createGame({ players: 2, mode: 'speed', bpm: 100 });
  const plan = startRound(g);
  eq(plan.bpm, 150, '1,5-faches Tempo');
});

/* ---------------------------------------------------------------- Züge */

test('Spiel: startTurn gibt den Zug frei', () => {
  const g = createGame({ players: 2 });
  startRound(g);
  eq(currentPlayer(g), null, 'vor startTurn ist niemand dran');
  const p = startTurn(g);
  eq(p.id, 'p1');
  eq(g.phase, 'playing');
  eq(currentPlayer(g).id, 'p1');
});

test('Spiel: Noten außerhalb des Zuges werden ignoriert', () => {
  const g = createGame({ players: 2 });
  startRound(g);
  eq(recordNote(g, { midi: 60, time: 0 }), null, 'Phase listen: keine Aufnahme');
  startTurn(g);
  beginAttempt(g);
  assert(recordNote(g, { midi: 60, time: 0.1 }), 'im Zug wird aufgenommen');
});

test('Spiel: perfecter Versuch gibt Punkte', () => {
  const g = createGame({ players: 2, seed: 8, difficulty: 1, rounds: 2 });
  startRound(g);
  const p = startTurn(g);
  beginAttempt(g);
  const exp = expectedForPlayer(g, p.id);
  for (const e of exp) recordNote(g, { midi: e.midi, time: e.time + 10 });
  const r = finishAttempt(g, { startTime: 10 });
  assert(r.result.total > 0, `Punkte ${r.result.total}`);
  eq(r.result.breakdown.hits, exp.length);
  eq(p.points, r.result.total);
  eq(g.phase, 'judge');
});

test('Spiel: leerer Versuch ergibt 0 Punkte, nicht null', () => {
  const g = createGame({ players: 2, seed: 8 });
  startRound(g);
  const p = startTurn(g);
  beginAttempt(g);
  const r = finishAttempt(g);
  eq(r.result.total, 0);
  eq(r.result.empty, true);
  eq(p.points, 0);
});

test('Spiel: falsche Oktave ist KEIN Fehler (Kern des Octave Duel)', () => {
  const g = createGame({ players: 2, seed: 12, difficulty: 1 });
  startRound(g);
  const p = startTurn(g);
  beginAttempt(g);
  const exp = expectedForPlayer(g, p.id);
  /* Alles eine Oktave zu tief gespielt. */
  for (const e of exp) recordNote(g, { midi: e.midi - 12, time: e.time });
  const r = finishAttempt(g, { startTime: 0 });
  eq(r.result.breakdown.hits, exp.length, 'alle Töne als Treffer gewertet');
  assert(r.result.total > 0);
});

test('Spiel: falsche Melodie gibt keine Treffer', () => {
  const g = createGame({ players: 2, seed: 12, difficulty: 1 });
  startRound(g);
  const p = startTurn(g);
  beginAttempt(g);
  const exp = expectedForPlayer(g, p.id);
  /* Alles einen Ganzton daneben. */
  for (const e of exp) recordNote(g, { midi: e.midi + 2, time: e.time });
  const r = finishAttempt(g, { startTime: 0 });
  eq(r.result.breakdown.hits, 0, 'nichts als Treffer');
});

/* ------------------------------------------------------- Reihenfolge */

test('Spiel: Reihenfolge folgt dem Punktestand ab Runde 2', () => {
  const g = createGame({ players: 3, seed: 2, difficulty: 1, rounds: 3 });
  startRound(g);
  /* Spieler 1 schlecht, Spieler 2 mittel, Spieler 3 perfekt. */
  const playTurn = (quality) => {
    const p = startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, p.id);
    exp.forEach((e, i) => {
      if (i < Math.round(exp.length * quality)) recordNote(g, { midi: e.midi, time: e.time });
    });
    finishAttempt(g, { startTime: 0 });
    advanceTurn(g);
    return p;
  };
  playTurn(0.2);
  playTurn(0.6);
  playTurn(1.0);

  const standings = standingsOf(g);
  eq(standings[0].id, 'p3', 'Spieler 3 führt');
  const plan = startRound(g);
  eq(plan.order[0], 'p3', 'Führender spielt zuerst');
  eq(plan.order.at(-1), standings.at(-1).id, 'Letzter spielt zuletzt');
});

test('Spiel: der Letzte bekommt einen Ausgleich', () => {
  const g = createGame({ players: 3, seed: 2, difficulty: 1, rounds: 3 });
  startRound(g);
  for (const q of [0.1, 0.5, 1.0]) {
    const p = startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, p.id);
    exp.forEach((e, i) => { if (i < Math.round(exp.length * q)) recordNote(g, { midi: e.midi, time: e.time }); });
    finishAttempt(g, { startTime: 0 });
    advanceTurn(g);
  }
  const plan = startRound(g);
  assert(plan.handicap > 0, `Ausgleich ${plan.handicap}`);
  eq(plan.handicapFor, plan.order.at(-1), 'Ausgleich gilt für den Letzten');
});

test('Spiel: der Ausgleich erscheint als eigener Posten in den Punkten', () => {
  const g = createGame({ players: 3, seed: 2, difficulty: 1, rounds: 3 });
  startRound(g);
  const qualities = [0.1, 0.5, 1.0];
  for (const q of qualities) {
    const p = startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, p.id);
    exp.forEach((e, i) => { if (i < Math.round(exp.length * q)) recordNote(g, { midi: e.midi, time: e.time }); });
    finishAttempt(g, { startTime: 0 });
    advanceTurn(g);
  }
  startRound(g);
  /* Der Letzte der Vorrunde spielt jetzt zuletzt und bekommt den Bonus. */
  const lastId = g.order.at(-1);
  let guard = 0;
  while (g.turn < g.order.length - 1 && guard++ < 8) {
    startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, lastId);
    void exp;
    advanceTurn(g);
  }
  const p = startTurn(g);
  eq(p.id, lastId);
  beginAttempt(g);
  const exp = expectedForPlayer(g, p.id);
  for (const e of exp) recordNote(g, { midi: e.midi, time: e.time });
  const r = finishAttempt(g, { startTime: 0 });
  assert(r.result.breakdown.handicapBonus > 0, `Bonus ${r.result.breakdown.handicapBonus}`);
});

test('Spiel: advanceTurn geht durch alle Spieler', () => {
  const g = createGame({ players: 3, rounds: 1 });
  startRound(g);
  eq(startTurn(g).id, 'p1');
  beginAttempt(g);
  finishAttempt(g);
  const a1 = advanceTurn(g);
  eq(a1.roundOver, false);
  eq(a1.nextPlayerId, 'p2');
  eq(g.phase, 'listen', 'nach dem Zug wird erst wieder vorgespielt');
  eq(startTurn(g).id, 'p2');
  beginAttempt(g);
  finishAttempt(g);
  const a2 = advanceTurn(g);
  eq(a2.nextPlayerId, 'p3');
  startTurn(g);
  beginAttempt(g);
  finishAttempt(g);
  const a3 = advanceTurn(g);
  eq(a3.roundOver, true);
  eq(g.phase, 'roundEnd');
});

/* ------------------------------------------------------------- Spielende */

test('Spiel: nach der letzten Runde ist das Spiel beendet', () => {
  const g = createGame({ players: 2, rounds: 1, seed: 3 });
  startRound(g);
  let done = false;
  let guard = 0;
  while (!done && guard++ < 10) {
    startTurn(g);
    beginAttempt(g);
    const p = currentPlayer(g);
    const exp = expectedForPlayer(g, p.id);
    for (const e of exp) recordNote(g, { midi: e.midi, time: e.time });
    finishAttempt(g, { startTime: 0 });
    const adv = advanceTurn(g);
    done = adv.gameOver;
  }
  assert(done, 'Spiel endet nach der letzten Runde');
  const summary = finishGame(g);
  eq(g.phase, 'finished');
  assert(summary.winner, 'es gibt einen Sieger');
  eq(summary.standings.length, 2);
});

test('Spiel: Gleichstand wird als solcher gemeldet', () => {
  const g = createGame({ players: 2, rounds: 1, seed: 3 });
  startRound(g);
  /* Beide spielen identisch (perfekt) → gleiche Punktzahl. */
  for (let i = 0; i < 2; i++) {
    const p = startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, p.id);
    for (const e of exp) recordNote(g, { midi: e.midi, time: e.time });
    finishAttempt(g, { startTime: 0 });
    advanceTurn(g);
  }
  const summary = finishGame(g);
  eq(summary.decidedByTieBreak, true, 'Sieg durch Gleichstandsregel');
  eq(summary.standings[0].points, summary.standings[1].points);
});

test('Spiel: Rangliste enthält Oktave und Ausgleich', () => {
  const g = createGame({ players: 3, seed: 6 });
  startRound(g);
  const s = standingsOf(g);
  eq(s.length, 3);
  for (const e of s) {
    assert(e.octaveLabel, `${e.name} ohne Oktave`);
    assert(typeof e.handicapBonus === 'number');
  }
});

/* --------------------------------------------------------------- Robustheit */

test('Spiel: Aufrufe ohne Sitzung werfen nicht', () => {
  eq(currentPlayer(null), null);
  eq(startRound(null), null);
  eq(startTurn(null), null);
  eq(beginAttempt(null), null);
  eq(finishAttempt(null), null);
  eq(finishGame(null), null);
  eq(advanceTurn(null).roundOver, true);
  eq(expectedForPlayer({ players: [], melody: null }, 'p1'), []);
});

test('Spiel: unbekannter Modus fällt sicher zurück', () => {
  const g = createGame({ players: 2, mode: 'quatsch' });
  eq(g.mode, 'melodyMemory');
});

test('Spiel: Schwierigkeit und Runden werden begrenzt', () => {
  eq(createGame({ players: 2, difficulty: 0 }).difficulty, 1);
  eq(createGame({ players: 2, difficulty: 99 }).difficulty, 5);
  eq(createGame({ players: 2, rounds: 0 }).rounds, 1);
  eq(createGame({ players: 2, rounds: 99 }).rounds, 20);
});

test('Spiel: gleicher Seed ergibt dieselbe Melodie', () => {
  const a = createGame({ players: 2, seed: 77, difficulty: 3 });
  const b = createGame({ players: 2, seed: 77, difficulty: 3 });
  startRound(a);
  startRound(b);
  eq(a.melody.notes.map((n) => n.midi), b.melody.notes.map((n) => n.midi));
});

test('Spiel: verschiedene Seeds ergeben verschiedene Melodien', () => {
  const seen = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const g = createGame({ players: 2, seed, difficulty: 4 });
    startRound(g);
    seen.add(g.melody.notes.map((n) => n.midi).join(','));
  }
  assert(seen.size >= 4, `Nur ${seen.size} verschiedene Melodien aus 6 Seeds`);
});

test('Spiel: Hilfen sind standardmäßig an und abschaltbar', () => {
  eq(createGame({ players: 2 }).assists, true);
  eq(createGame({ players: 2, assists: false }).assists, false);
});

test('Spiel: Hilfen senken die Punkte sichtbar', () => {
  const withHelp = createGame({ players: 2, seed: 3, difficulty: 1, assists: true });
  const without = createGame({ players: 2, seed: 3, difficulty: 1, assists: false });
  startRound(withHelp);
  startRound(without);
  const run = (g) => {
    const p = startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, p.id);
    for (const e of exp) recordNote(g, { midi: e.midi, time: e.time });
    return finishAttempt(g, { startTime: 0 });
  };
  const a = run(withHelp);
  const b = run(without);
  assert(a.result.total < b.result.total,
    `mit Hilfe ${a.result.total}, ohne ${b.result.total}`);
  assert(a.result.breakdown.assistancePenalty < 0);
});
