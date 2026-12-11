/* Punkte, Rangliste, Gleichstand, Ausgleich. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('scoring');
import {
  MODE_POINTS, MODE_IDS, clampMode, scoreAttempt, handicapFor,
  rankPlayers, gapToLeader, scoreTable,
} from '../js/scoring.js';
import { matchNotes } from '../js/melody.js';

const perfectEval = (n = 4) => {
  const exp = Array.from({ length: n }, (_, i) => ({ midi: 60 + i, time: i * 0.5 }));
  return matchNotes(exp.map((e) => ({ ...e })), exp);
};

test('Punkte: alle Modi sind definiert', () => {
  for (const id of MODE_IDS) {
    assert(MODE_POINTS[id].label, `${id} ohne Label`);
    assert(typeof MODE_POINTS[id].perHit === 'number');
  }
  eq(MODE_IDS.length, 6);
  eq(clampMode('gibtsnicht'), 'melodyMemory');
  eq(clampMode('speed'), 'speed');
});

test('Punkte: perfekter Versuch ergibt Treffer- plus Timingpunkte', () => {
  const s = scoreAttempt({ mode: 'melodyMemory', evaluation: perfectEval(4), difficulty: 1 });
  eq(s.breakdown.hits, 4);
  eq(s.breakdown.hitPoints, 400, '4 × 100');
  eq(s.breakdown.timingPoints, 200, '4 × 50 bei perfektem Timing');
  eq(s.total, 600);
  eq(s.breakdown.base, 600);
});

test('Punkte: höhere Stufe gibt mehr Punkte für dieselbe Leistung', () => {
  const e = perfectEval(4);
  const s1 = scoreAttempt({ evaluation: e, difficulty: 1 });
  const s3 = scoreAttempt({ evaluation: e, difficulty: 3 });
  const s5 = scoreAttempt({ evaluation: e, difficulty: 5 });
  assert(s3.total > s1.total, `${s3.total} > ${s1.total}`);
  assert(s5.total > s3.total);
  near(s1.breakdown.levelFactor, 1.0, 1e-9);
  near(s3.breakdown.levelFactor, 1.5, 1e-9);
  near(s5.breakdown.levelFactor, 2.0, 1e-9);
});

test('Punkte: Timing-Fehler senkt den Bonus, nicht die Treffer', () => {
  const exp = Array.from({ length: 4 }, (_, i) => ({ midi: 60 + i, time: i * 0.5 }));
  const late = matchNotes(exp.map((e) => ({ midi: e.midi, time: e.time + 0.3 })), exp);
  const s = scoreAttempt({ evaluation: late, difficulty: 1 });
  eq(s.breakdown.hits, 4, 'Treffer bleiben');
  assert(s.breakdown.timingPoints < 200, `Timing ${s.breakdown.timingPoints}`);
  assert(s.total < 600, `Gesamt ${s.total}`);
});

test('Punkte: keine Treffer ergeben 0 Punkte', () => {
  const exp = [{ midi: 60, time: 0 }, { midi: 64, time: 0.5 }];
  const nothing = matchNotes([], exp);
  const s = scoreAttempt({ evaluation: nothing, difficulty: 3 });
  eq(s.breakdown.hits, 0);
  eq(s.total, 0);
});

test('Punkte: „fast richtig" zählt halb, ist aber kein Treffer', () => {
  const exp = [{ midi: 60, time: 0 }, { midi: 64, time: 0.5 }];
  const near1 = matchNotes([{ midi: 61, time: 0 }, { midi: 64, time: 0.5 }], exp);
  const s = scoreAttempt({ evaluation: near1, difficulty: 1 });
  eq(s.breakdown.near, 1);
  eq(s.breakdown.hits, 1);
  near(s.accuracy, (1 + 0.5) / 2, 1e-9);
});

test('Punkte: Hilfen kosten einen sichtbaren Abschlag', () => {
  const e = perfectEval(4);
  const plain = scoreAttempt({ evaluation: e, difficulty: 2, assisted: false });
  const assisted = scoreAttempt({ evaluation: e, difficulty: 2, assisted: true });
  assert(assisted.total < plain.total);
  near(assisted.total, Math.round(plain.total * 0.75), 1);
  assert(assisted.breakdown.assistancePenalty < 0, 'Abschlag ist als Posten sichtbar');
});

test('Punkte: Team-Modus teilt durch die Spielerzahl', () => {
  const e = perfectEval(4);
  const solo = scoreAttempt({ evaluation: e, mode: 'melodyMemory' });
  const team2 = scoreAttempt({ evaluation: e, mode: 'team', octaves: 2 });
  const team4 = scoreAttempt({ evaluation: e, mode: 'team', octaves: 4 });
  assert(team2.total < solo.total);
  assert(team4.total < team2.total);
  eq(team2.breakdown.teamDivisor, 2);
  eq(team4.breakdown.teamDivisor, 4);
});

test('Punkte: Speed-Bonus steigt mit dem Tempo, ist aber gedeckelt', () => {
  const e = perfectEval(4);
  const slow = scoreAttempt({ evaluation: e, mode: 'speed', bpm: 60 });
  const fast = scoreAttempt({ evaluation: e, mode: 'speed', bpm: 180 });
  const crazy = scoreAttempt({ evaluation: e, mode: 'speed', bpm: 400 });
  assert(fast.total > slow.total);
  assert(crazy.breakdown.timingPoints / 4 <= MODE_POINTS.speed.timingBonus * 2 + 0.01,
    'Deckel bei doppeltem Bonus');
});

test('Punkte: Punkte sind nie negativ (auch mit Abzug)', () => {
  const exp = [{ midi: 60, time: 0 }, { midi: 64, time: 0.5 }];
  const bad = matchNotes([{ midi: 72, time: 0 }, { midi: 75, time: 0.5 }], exp);
  const s = scoreAttempt({ evaluation: bad, mode: 'rhythm', difficulty: 1 });
  assert(s.total >= 0, `Punkte ${s.total}`);
});

test('Punkte: jeder Punkt ist nachrechenbar (Summe der Posten)', () => {
  const s = scoreAttempt({ evaluation: perfectEval(5), difficulty: 3, mode: 'rhythm', bpm: 120 });
  const b = s.breakdown;
  const expected = Math.round((b.hitPoints + b.timingPoints + b.penaltyPoints) / b.teamDivisor);
  eq(b.base, expected);
  eq(s.total, Math.round((b.base + b.handicapBonus) * (s.assisted ? 0.75 : 1)));
});

/* ---------------------------------------------------------------- Ausgleich */

test('Ausgleich: ein einzelner Spieler bekommt nichts', () => {
  eq(handicapFor({ players: 1, rank: 0 }), 0);
});

test('Ausgleich: nur der Letzte bekommt etwas', () => {
  eq(handicapFor({ players: 3, rank: 0, gapRatio: 0.5 }), 0);
  eq(handicapFor({ players: 3, rank: 1, gapRatio: 0.5 }), 0);
  assert(handicapFor({ players: 3, rank: 2, gapRatio: 0.5 }) > 0);
});

test('Ausgleich: steigt mit der Spielerzahl', () => {
  const two = handicapFor({ players: 2, rank: 1, gapRatio: 0 });
  const four = handicapFor({ players: 4, rank: 3, gapRatio: 0 });
  const eight = handicapFor({ players: 8, rank: 7, gapRatio: 0 });
  assert(four > two, `${four} > ${two}`);
  assert(eight > four, `${eight} > ${four}`);
});

test('Ausgleich: ist bei 35 % gedeckelt', () => {
  const max = handicapFor({ players: 8, rank: 7, gapRatio: 1 });
  assert(max <= 0.35 + 1e-9, `Ausgleich ${max}`);
  eq(Math.round(max * 100), 30, 'bei 8 Spielern und vollem Rückstand: 30 %');
});

test('Ausgleich: größerer Rückstand gibt mehr', () => {
  const small = handicapFor({ players: 4, rank: 3, gapRatio: 0.1 });
  const large = handicapFor({ players: 4, rank: 3, gapRatio: 0.9 });
  assert(large > small);
});

test('Ausgleich landet als eigener Posten in den Punkten', () => {
  const s = scoreAttempt({ evaluation: perfectEval(4), difficulty: 2, handicap: 0.2 });
  assert(s.breakdown.handicapBonus > 0);
  near(s.breakdown.handicapBonus, Math.round(s.breakdown.base * 0.2), 1);
  eq(s.total, s.breakdown.base + s.breakdown.handicapBonus);
});

test('gapToLeader rechnet den Rückstand in Prozent', () => {
  eq(gapToLeader({ points: 500 }, { points: 500 }), 0);
  eq(gapToLeader({ points: 250 }, { points: 500 }), 0.5);
  eq(gapToLeader({ points: 0 }, { points: 500 }), 1);
  eq(gapToLeader({ points: 0 }, { points: 0 }), 1, 'kein Führender = voller Rückstand');
});

/* --------------------------------------------------------------- Rangliste */

test('Rangliste: sortiert nach Punkten', () => {
  const r = rankPlayers([
    { id: 'a', name: 'A', points: 100, seat: 1 },
    { id: 'b', name: 'B', points: 300, seat: 2 },
    { id: 'c', name: 'C', points: 200, seat: 3 },
  ]);
  eq(r.map((x) => x.name), ['B', 'C', 'A']);
  eq(r.map((x) => x.rank), [1, 2, 3]);
});

test('Rangliste: Gleichstand → Trefferquote entscheidet', () => {
  const r = rankPlayers([
    { id: 'a', name: 'A', points: 300, accuracy: 0.7, seat: 1 },
    { id: 'b', name: 'B', points: 300, accuracy: 0.9, seat: 2 },
  ]);
  eq(r[0].name, 'B');
  /* `tied`/`tieBreak` markiert den *nachfolgenden* Platz: er hängt am
   * Gleichstand mit dem Vordermann. Der Führende hat keinen. */
  eq(r[0].tied, false);
  eq(r[1].tied, true);
  assert(/Trefferquote/.test(r[1].tieBreak), r[1].tieBreak);
});

test('Rangliste: gleiche Quote → Timing entscheidet', () => {
  const r = rankPlayers([
    { id: 'a', name: 'A', points: 300, accuracy: 0.9, meanTimingError: 0.08, seat: 1 },
    { id: 'b', name: 'B', points: 300, accuracy: 0.9, meanTimingError: 0.02, seat: 2 },
  ]);
  eq(r[0].name, 'B');
  assert(r[1].tied, 'Platz 2 hängt am Gleichstand');
  assert(/Timing/.test(r[1].tieBreak), r[1].tieBreak);
});

test('Rangliste: alles gleich → Startnummer (stabil, nicht zufällig)', () => {
  const input = [
    { id: 'a', name: 'A', points: 300, accuracy: 0.9, meanTimingError: 0.02, seat: 1 },
    { id: 'b', name: 'B', points: 300, accuracy: 0.9, meanTimingError: 0.02, seat: 2 },
  ];
  const first = rankPlayers(input);
  eq(first[0].name, 'A', 'kleinere Startnummer zuerst');
  assert(/Startnummer/.test(first[1].tieBreak), first[1].tieBreak);
  /* Wiederholte Aufrufe müssen dasselbe Ergebnis liefern. */
  for (let i = 0; i < 5; i++) eq(rankPlayers(input)[0].name, 'A');
});

test('Rangliste: Schwierigkeit entscheidet vor der Startnummer', () => {
  const r = rankPlayers([
    { id: 'a', name: 'A', points: 300, accuracy: 0.9, meanTimingError: 0.02, difficulty: 2, seat: 1 },
    { id: 'b', name: 'B', points: 300, accuracy: 0.9, meanTimingError: 0.02, difficulty: 4, seat: 2 },
  ]);
  eq(r[0].name, 'B', 'schwerer geschafft zählt mehr');
  assert(/Schwierigkeit/.test(r[1].tieBreak), r[1].tieBreak);
});

test('Rangliste: verändert die Eingabe nicht', () => {
  const input = [{ id: 'a', points: 100, seat: 1 }, { id: 'b', points: 200, seat: 2 }];
  const copy = JSON.stringify(input);
  rankPlayers(input);
  eq(JSON.stringify(input), copy);
});

test('Rangliste: leere und fehlende Werte werfen nicht', () => {
  eq(rankPlayers([]), []);
  eq(rankPlayers(null), []);
  const r = rankPlayers([{ id: 'x', points: 0 }]);
  eq(r.length, 1);
  eq(r[0].rank, 1);
});

test('scoreTable liefert lesbare Zeilen', () => {
  const r = rankPlayers([{ id: 'a', name: 'Anna', points: 600, accuracy: 1, meanTimingError: 0, seat: 1 }]);
  const t = scoreTable(r);
  eq(t[0].Platz, 1);
  eq(t[0].Spieler, 'Anna');
  eq(t[0].Punkte, 600);
  eq(t[0].Trefferquote, '100 %');
  eq(t[0].Timing, '0 ms');
});
