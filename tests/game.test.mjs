/* Octave Duel: Oktavzuordnung, Rundenablauf, Reihenfolge, Ausgleich, Wertung. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('game');
import {
  OCTAVE_RANGES, assignOctaves, GAME_MODES, GAME_MODE_IDS,
  createGame, currentPlayer, startRound, startTurn, beginAttempt, recordNote,
  finishAttempt, advanceTurn, standingsOf, finishGame, expectedForPlayer,
  reverseMelody, callResponseSplit, teamSection,
  useRetry,
  retryState,
} from '../js/game.js';
import { MODE_POINTS, scoreAttempt } from '../js/scoring.js';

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

/* --------------------------------------------- Call and Response & Team */

test('Call and Response: nur die Antwort ist zu spielen', () => {
  const g = createGame({ players: 2, mode: 'callResponse', seed: 5, difficulty: 2 });
  startRound(g);
  const split = callResponseSplit(g.melody);
  eq(split.call.length + split.response.length, g.melody.notes.length, 'Call + Antwort = Melodie');
  assert(split.call.length >= 1 && split.response.length >= 1);
  const exp = expectedForPlayer(g, g.players[0].id);
  eq(exp.length, split.response.length, 'der Call wird nicht abgefragt');
});

test('Call and Response: die Antwort beginnt nach dem Call', () => {
  const g = createGame({ players: 2, mode: 'callResponse', seed: 8, difficulty: 3 });
  startRound(g);
  const exp = expectedForPlayer(g, g.players[0].id);
  assert(exp.length > 0);
  assert(exp[0].time >= 0, `Antwort beginnt bei ${exp[0].time}`);
  /* Die Töne müssen die der Antwort sein, nicht die des Calls. */
  const split = callResponseSplit(g.melody);
  eq(exp.map((n) => n.slot), split.response.map((n) => n.slot));
});

test('Call and Response: Melody Memory fragt dagegen alles ab', () => {
  const g = createGame({ players: 2, mode: 'melodyMemory', seed: 5, difficulty: 2 });
  startRound(g);
  eq(expectedForPlayer(g, g.players[0].id).length, g.melody.notes.length);
});

test('Call and Response: geteilte Antwort bei ungerader Notenzahl', () => {
  const split = callResponseSplit({ notes: [1, 2, 3, 4, 5].map((m) => ({ midi: 60 + m, slot: m })) });
  eq(split.call.length, 2);
  eq(split.response.length, 3, 'die Antwort bekommt den Rest');
});

test('Call and Response: zu kurze Melodie ergibt keine Ausnahme', () => {
  eq(callResponseSplit({ notes: [] }).response.length, 0);
  eq(callResponseSplit({ notes: [{ midi: 60, slot: 0 }] }).response.length, 0);
  eq(callResponseSplit(null).response.length, 0);
});

test('Team: jeder Spieler bekommt einen eigenen Abschnitt', () => {
  const g = createGame({ players: 3, mode: 'team', seed: 9, difficulty: 3, rounds: 1 });
  startRound(g);
  const sections = g.players.map((p) => teamSection(g, p.id));
  for (const s of sections) {
    assert(s.notes.length >= 1, `leerer Abschnitt ${s.from}-${s.to}`);
  }
  /* Alle Abschnitte zusammen ergeben die ganze Melodie — nichts fehlt,
   * nichts doppelt. */
  const all = sections.flatMap((s) => s.notes.map((n) => n.slot));
  eq(all, g.melody.notes.map((n) => n.slot), 'Abschnitte decken die Melodie ab');
});

test('Team: die Abschnitte schließen lückenlos aneinander an', () => {
  const g = createGame({ players: 4, mode: 'team', seed: 21, difficulty: 4, rounds: 1 });
  startRound(g);
  const sections = g.players.map((p) => teamSection(g, p.id));
  for (let i = 1; i < sections.length; i++) {
    eq(sections[i].from, sections[i - 1].to, `Lücke zwischen Platz ${i} und ${i + 1}`);
  }
  eq(sections.at(-1).to, g.melody.notes.length, 'der Letzte bekommt den Rest');
});

test('Team: erwartete Noten entsprechen dem eigenen Abschnitt', () => {
  const g = createGame({ players: 3, mode: 'team', seed: 4, difficulty: 3, rounds: 1 });
  startRound(g);
  for (const p of g.players) {
    const sec = teamSection(g, p.id);
    const exp = expectedForPlayer(g, p.id);
    eq(exp.length, sec.notes.length, `${p.name}: falsche Anzahl`);
    eq(exp[0].time, 0, 'jeder Abschnitt beginnt an seiner eigenen Null');
  }
});

test('Team: die Gesamtwertung summiert die Spieler', () => {
  const g = createGame({ players: 3, mode: 'team', seed: 2, difficulty: 1, rounds: 1 });
  startRound(g);
  for (let i = 0; i < 3; i++) {
    const p = startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, p.id);
    for (const e of exp) recordNote(g, { midi: e.midi, time: e.time });
    finishAttempt(g, { startTime: 0 });
    advanceTurn(g);
  }
  const s = finishGame(g);
  eq(s.team, true);
  eq(s.teamTotal, s.standings.reduce((a, x) => a + x.points, 0), 'Summe stimmt nicht');
  assert(s.teamTotal > 0, 'kein Teampunkt');
});

test('Team: im Einzelmodus gibt es keine Teamsumme', () => {
  const g = createGame({ players: 2, mode: 'melodyMemory', rounds: 1 });
  startRound(g);
  const s = finishGame(g);
  eq(s.team, false);
  eq(s.teamTotal, null);
});

test('Team: Abschnitte bei mehr Spielern als Noten bleiben gültig', () => {
  /* 8 Spieler, kurze Melodie: nicht jeder kann einen Ton bekommen — aber
   * niemand darf einen ungültigen Abschnitt erhalten. */
  const g = createGame({ players: 8, mode: 'team', seed: 3, difficulty: 1, rounds: 1 });
  startRound(g);
  for (const p of g.players) {
    const sec = teamSection(g, p.id);
    assert(sec.from <= sec.to, `${p.name}: from > to`);
    assert(sec.notes.every((n) => Number.isFinite(n.midi)), `${p.name}: ungültige Note`);
  }
});

/* --------------------------------------------- Oktavlage (Nachtrag)
 *
 * Der Fehler: `expectedForPlayer` verschob nur in Oktaven. Sobald die Melodie
 * breiter war als eine Oktave, lagen die oberen Töne außerhalb der
 * Spieleroktave — bei vier Spielern bekam „C5–B5" eine Aufgabe bis D6, die
 * niemand greifen konnte. Diese Tests halten die Zusage fest: **jede** Aufgabe
 * liegt vollständig in der Oktave des Spielers.
 */

test('Octave Duel: Aufgabe liegt immer in der Oktave des Spielers', () => {
  let checked = 0;
  for (const players of [2, 3, 4, 5, 8]) {
    for (const difficulty of [1, 2, 3, 4, 5]) {
      for (const rootPc of [0, 1, 2, 5, 7, 9, 10, 11]) {
        const g = createGame({ players, mode: 'melodyMemory', difficulty, rounds: 1, seed: 77, rootPc });
        startRound(g);
        for (const p of g.players) {
          const exp = expectedForPlayer(g, p.id, { startTime: 0, slotSeconds: 0.25 });
          assert(exp.length > 0, `${players} Spieler, Stufe ${difficulty}: keine Noten`);
          const lo = Math.min(...exp.map((e) => e.midi));
          const hi = Math.max(...exp.map((e) => e.midi));
          assert(lo >= p.low && hi <= p.high,
            `${p.octaveLabel}: ${lo}–${hi} liegt außerhalb (Grundton ${rootPc}, Stufe ${difficulty})`);
          checked += 1;
        }
      }
    }
  }
  assert(checked >= 500, `nur ${checked} Fälle geprüft`);
});

test('Octave Duel: Melodie umfasst höchstens eine Oktave', () => {
  for (const difficulty of [1, 5]) {
    for (let seed = 1; seed <= 25; seed++) {
      const g = createGame({ players: 4, mode: 'melodyMemory', difficulty, rounds: 1, seed });
      startRound(g);
      const midis = g.melody.notes.map((n) => n.midi);
      const span = Math.max(...midis) - Math.min(...midis);
      assert(span <= 11, `Stufe ${difficulty}, Seed ${seed}: Spanne ${span} > 11`);
    }
  }
});

test('Octave Duel: Transposition erhält die Tonart (Oktaven, nicht Halbtöne)', () => {
  const g = createGame({ players: 4, mode: 'melodyMemory', difficulty: 3, rounds: 1, seed: 9, rootPc: 2 });
  startRound(g);
  const p1 = g.players[0];
  const exp = expectedForPlayer(g, p1.id, { startTime: 0, slotSeconds: 0.25 });
  const melody = g.melody.notes;
  /* Jede erwartete Note muss ein Vielfaches von 12 entfernt sein — ein
   * Halbtonversatz hätte die Aufgabe unbemerkt in eine andere Tonart gelegt. */
  for (let i = 0; i < Math.min(exp.length, melody.length); i++) {
    const shift = exp[i].midi - melody[i].midi;
    eq(((shift % 12) + 12) % 12, 0, `Note ${i}: Versatz ${shift} ist kein Vielfaches von 12`);
  }
});

test('Speed Challenge: schnelleres Spiel bringt messbar mehr Punkte', () => {
  const times = [0, 0.5, 1.0, 1.5];
  const evaluation = {
    counts: { correct: 4, late: 0, near: 0, wrong: 0, missing: 0 },
    total: 4,
    meanTimingError: 0.04,
    expected: times.map((t) => ({ time: t })),
  };
  const normal = scoreAttempt({ mode: 'speed', evaluation, elapsedSec: 1.5 });
  const fast = scoreAttempt({ mode: 'speed', evaluation, elapsedSec: 1.0 });
  const slow = scoreAttempt({ mode: 'speed', evaluation, elapsedSec: 3.0 });
  assert(fast.total > normal.total, `schnell ${fast.total} !> normal ${normal.total}`);
  assert(normal.total > slow.total, `normal ${normal.total} !> langsam ${slow.total}`);
  /* Der alte Faktor war für alle gleich — genau das war der Fehler. */
  assert(normal.breakdown.speedFactor !== fast.breakdown.speedFactor, 'Tempofaktor ist konstant');
});

/* ------------------------------------------ Ausgleichswiederholung (Nachtrag)
 *
 * `roundPlan.extraTry` wurde berechnet, aber nie angeboten — der Auftrag nennt
 * „optional eine zusätzliche Wiederholung", und die Zahl stand im Modell, ohne
 * dass jemand sie erreichen konnte.
 */

/** Spielt eine Runde durch; `weak` markiert Indizes, die absichtlich patzen. */
function playRound(g, weak = []) {
  for (let i = 0; i < g.order.length; i++) {
    const pid = g.order[g.turn];
    startTurn(g);
    beginAttempt(g);
    const exp = expectedForPlayer(g, pid, { startTime: 0 });
    const take = weak.includes(i) ? exp.slice(0, 1) : exp;
    for (const e of take) recordNote(g, { midi: e.midi, time: e.time });
    finishAttempt(g, { startTime: 0 });
    advanceTurn(g);
  }
}

test('Ausgleich: nur der Letztplatzierte bekommt eine Wiederholung', () => {
  const g = createGame({ players: 4, mode: 'melodyMemory', difficulty: 2, rounds: 3, seed: 1 });
  startRound(g);
  playRound(g, [1, 3]);
  startRound(g);
  const lastId = g.roundPlan.handicapFor;
  assert(lastId, 'kein Ausgleich vorgesehen');
  assert(g.roundPlan.extraTry, 'extraTry nicht gesetzt');
  /* Zum Letzten der Vorrunde springen. */
  while (g.order[g.turn] !== lastId) {
    const pid = g.order[g.turn];
    startTurn(g);
    beginAttempt(g);
    for (const e of expectedForPlayer(g, pid, { startTime: 0 })) recordNote(g, { midi: e.midi, time: e.time });
    finishAttempt(g, { startTime: 0 });
    advanceTurn(g);
  }
  const st = retryState(g);
  eq(st.allowed, true);
  eq(st.limit, 1);
  eq(st.used, 0);
});

test('Ausgleich: Wiederholung ist auf einmal begrenzt', () => {
  const g = createGame({ players: 4, mode: 'melodyMemory', difficulty: 2, rounds: 3, seed: 1 });
  startRound(g);
  playRound(g, [1, 3]);
  startRound(g);
  const lastId = g.roundPlan.handicapFor;
  while (g.order[g.turn] !== lastId) {
    const pid = g.order[g.turn];
    startTurn(g); beginAttempt(g);
    for (const e of expectedForPlayer(g, pid, { startTime: 0 })) recordNote(g, { midi: e.midi, time: e.time });
    finishAttempt(g, { startTime: 0 }); advanceTurn(g);
  }
  const first = useRetry(g);
  eq(first.ok, true);
  const second = useRetry(g);
  eq(second.ok, false, 'zweite Wiederholung muss abgelehnt werden');
  eq(second.used, 1);
  eq(retryState(g).allowed, false);
});

test('Ausgleich: Wiederholung gibt es nicht in Runde 1', () => {
  const g = createGame({ players: 4, mode: 'melodyMemory', difficulty: 2, rounds: 3, seed: 1 });
  startRound(g);
  eq(g.roundPlan.extraTry, false, 'Runde 1 hat noch keine Rangliste');
  eq(retryState(g).allowed, false);
});

test('Ausgleich: ohne Rückstand keine Wiederholung', () => {
  const g = createGame({ players: 4, mode: 'melodyMemory', difficulty: 2, rounds: 3, seed: 1 });
  startRound(g);
  /* Alle spielen gleich gut → kein Rückstand, kein Ausgleich. */
  playRound(g, []);
  startRound(g);
  assert(g.roundPlan.handicap < 0.2, `Ausgleich ${g.roundPlan.handicap} zu hoch`);
  eq(g.roundPlan.extraTry, false);
});
