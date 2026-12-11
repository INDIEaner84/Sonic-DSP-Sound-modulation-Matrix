/* Melodien: Erzeugung, Vergleich, Oktavtransposition, Konstanz. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('melody');
import {
  rng, DIFFICULTY, clampDifficulty, generateMelody, degreeMidi,
  matchNotes, DEFAULT_TOLERANCE, timingConsistency, expectedFromMelody,
  melodyLabel, transpose, tonicTriad,
} from '../js/melody.js';
import { mod12 } from '../js/theory.js';

test('Melodie: Zufall ist deterministisch', () => {
  const a = rng(42);
  const b = rng(42);
  for (let i = 0; i < 20; i++) eq(a(), b(), `Wert ${i}`);
  const c = rng(43);
  assert(c() !== rng(42)(), 'verschiedene Seeds liefern verschiedene Werte');
});

test('Melodie: gleicher Seed erzeugt dieselbe Melodie', () => {
  const a = generateMelody({ seed: 7, difficulty: 3, slots: 8 });
  const b = generateMelody({ seed: 7, difficulty: 3, slots: 8 });
  eq(JSON.stringify(a), JSON.stringify(b));
});

test('Melodie: verschiedene Seeds erzeugen verschiedene Melodien', () => {
  const seen = new Set();
  for (let s = 0; s < 20; s++) {
    seen.add(generateMelody({ seed: s, difficulty: 4, slots: 12 }).notes.map((n) => n.degree).join(','));
  }
  assert(seen.size > 12, `Nur ${seen.size} verschiedene Melodien aus 20 Seeds`);
});

test('Melodie: Ambitus wird eingehalten', () => {
  for (const d of [1, 2, 3, 4, 5]) {
    const top = DIFFICULTY[d].range;
    for (let s = 0; s < 25; s++) {
      const m = generateMelody({ seed: s * 31 + 3, difficulty: d, slots: 16 });
      for (const n of m.notes) {
        assert(n.degree >= 1 && n.degree <= top,
          `Stufe ${d}, Seed ${s}: Grad ${n.degree} außerhalb 1..${top}`);
      }
    }
  }
});

test('Melodie: Noten liegen in der Skala', () => {
  const m = generateMelody({ seed: 11, difficulty: 4, slots: 16, scaleId: 'minor', rootPc: 9 });
  const minorPcs = new Set([9, 11, 0, 2, 4, 5, 7]);
  for (const n of m.notes) {
    assert(minorPcs.has(mod12(n.midi)), `${n.midi} nicht in A-Moll`);
  }
});

test('Melodie: Stufe 1 ist kürzer als Stufe 5', () => {
  /* Auf Stufe 5 sind Pausen erlaubt (`rests: true`), deshalb ist die Zahl der
   * *geplanten* Schritte größer als die der klingenden Noten. Genau das wird
   * geprüft — nicht eine Gleichheit, die es nicht gibt. */
  const e = generateMelody({ seed: 5, difficulty: 1, slots: 16 });
  const h = generateMelody({ seed: 5, difficulty: 5, slots: 16 });
  eq(e.notes.length, DIFFICULTY[1].steps, 'Stufe 1 hat keine Pausen');
  assert(h.notes.length >= 6, `Stufe 5 hat nur ${h.notes.length} Noten`);
  assert(h.notes.length <= DIFFICULTY[5].steps, 'nie mehr als geplant');
  assert(e.notes.length < h.notes.length,
    `Leicht ${e.notes.length}, schwer ${h.notes.length}`);
});

test('Melodie: Noten sind zeitlich geordnet und überlappen nicht', () => {
  for (let s = 0; s < 10; s++) {
    const m = generateMelody({ seed: s, difficulty: 3, slots: 12 });
    let cursor = 0;
    for (const n of m.notes) {
      assert(n.slot >= cursor, `Seed ${s}: Slot ${n.slot} vor ${cursor}`);
      assert(n.dur >= 1, 'Dauer mindestens 1');
      cursor = n.slot + n.dur;
    }
  }
});

test('Melodie: gleiche Skalenstufe in verschiedenen Oktaven', () => {
  const m = generateMelody({ seed: 3, difficulty: 3, slots: 8 });
  for (const n of m.notes) {
    const up = degreeMidi(n.degree + 7, 0, 60, { steps: [0, 2, 4, 5, 7, 9, 11] });
    eq(up - n.midi, 12, `Stufe ${n.degree} + 7 = Oktave`);
  }
});

test('Melodie: clampDifficulty begrenzt auf 1–5', () => {
  eq(clampDifficulty(0), 1);
  eq(clampDifficulty(9), 5);
  eq(clampDifficulty(3.4), 3);
  eq(clampDifficulty('2'), 2);
  eq(clampDifficulty(null), 1);
});

/* ------------------------------------------------------------- Vergleich */

const expected = [
  { midi: 60, time: 0 },
  { midi: 64, time: 0.5 },
  { midi: 67, time: 1.0 },
];

test('Vergleich: perfekte Wiedergabe ergibt 3 Treffer', () => {
  const r = matchNotes(expected.map((n) => ({ ...n })), expected);
  eq(r.counts, { correct: 3, late: 0, near: 0, wrong: 0, missing: 0 });
  eq(r.hitRate, 1);
  eq(r.extra, 0);
  eq(r.meanTimingError, 0);
  eq(r.exactOctaves, 3);
});

test('Vergleich: kleine Verzögerung bleibt ein Treffer', () => {
  const r = matchNotes(expected.map((n) => ({ midi: n.midi, time: n.time + 0.03 })), expected);
  eq(r.counts.correct, 3);
  near(r.meanTimingError, 0.03, 1e-9);
  assert(r.results.every((x) => x.dtSigned > 0), 'alle zu spät');
});

test('Vergleich: große Verzögerung wird als „late" gewertet', () => {
  const r = matchNotes(expected.map((n) => ({ midi: n.midi, time: n.time + 0.35 })), expected);
  eq(r.counts.late, 3);
  eq(r.counts.correct, 0);
  assert(r.results.every((x) => x.verdict === 'late'));
});

test('Vergleich: Oktave tiefer ist KEIN Fehler (Octave-Duel-Regel)', () => {
  const played = expected.map((n) => ({ midi: n.midi - 12, time: n.time }));
  const r = matchNotes(played, expected);
  eq(r.counts.correct, 3, 'Pitch-Class stimmt');
  eq(r.exactOctaves, 0, 'absolute Lage stimmt nicht');
  eq(r.octaveExactRate, 0);
  eq(r.hitRate, 1);
});

test('Vergleich: zwei Oktaven tiefer ebenfalls Treffer', () => {
  const played = expected.map((n) => ({ midi: n.midi - 24, time: n.time }));
  eq(matchNotes(played, expected).counts.correct, 3);
});

test('Vergleich: Halbton daneben zählt als „near", nicht als richtig', () => {
  const played = [{ midi: 61, time: 0 }, { midi: 64, time: 0.5 }, { midi: 67, time: 1.0 }];
  const r = matchNotes(played, expected);
  eq(r.counts.near, 1);
  eq(r.counts.correct, 2);
  eq(r.hitRate, 2 / 3);
});

test('Vergleich: falscher Ton wird erkannt', () => {
  const played = [{ midi: 62, time: 0 }, { midi: 64, time: 0.5 }, { midi: 67, time: 1.0 }];
  const r = matchNotes(played, expected);
  eq(r.counts.wrong, 1);
  eq(r.counts.correct, 2);
});

test('Vergleich: fehlende Noten werden gezählt', () => {
  const r = matchNotes([{ midi: 60, time: 0 }], expected);
  eq(r.counts.missing, 2);
  eq(r.counts.correct, 1);
  eq(r.hitRate, 1 / 3);
});

test('Vergleich: zusätzliche Noten ändern die Treffer nicht', () => {
  const played = expected.map((n) => ({ ...n }));
  played.push({ midi: 72, time: 2.0 });
  const r = matchNotes(played, expected);
  eq(r.counts.correct, 3);
  eq(r.extra, 1);
});

test('Vergleich: eine gespielte Note wird nicht doppelt verwendet', () => {
  /* Zwei erwartete Noten, nur eine gespielt — die zweite muss „missing" sein. */
  const exp = [{ midi: 60, time: 0 }, { midi: 60, time: 0.5 }];
  const r = matchNotes([{ midi: 60, time: 0.01 }], exp);
  eq(r.counts.correct, 1);
  eq(r.counts.missing, 1);
});

test('Vergleich: vertauschte Reihenfolge zählt als Fehler, nicht als „spät"', () => {
  /* Die richtigen Töne in der falschen Reihenfolge sind eine falsche Melodie.
   * Ohne Suchfenster würde der Vergleich den richtigen Ton eine Sekunde später
   * finden und ihn „late" nennen — der Spieler bekäme Punkte für etwas, das er
   * nicht gespielt hat. */
  const exp = [{ midi: 60, time: 0 }, { midi: 64, time: 1.0 }];
  const r = matchNotes([{ midi: 64, time: 0 }, { midi: 60, time: 1.0 }], exp);
  eq(r.counts.wrong, 2, 'beide Töne an der falschen Stelle');
  eq(r.counts.correct + r.counts.late, 0);
});

test('Vergleich: Vorzeichen des Timing-Fehlers stimmt', () => {
  const late = matchNotes([{ midi: 60, time: 0.1 }], [{ midi: 60, time: 0 }]);
  assert(late.results[0].dtSigned > 0, 'zu spät = positiv');
  const early = matchNotes([{ midi: 60, time: -0.1 }], [{ midi: 60, time: 0 }]);
  assert(early.results[0].dtSigned < 0, 'zu früh = negativ');
});

test('Vergleich: leere Eingaben werfen nicht', () => {
  const r = matchNotes([], []);
  eq(r.total, 0);
  eq(r.hitRate, 0);
  eq(r.meanTimingError, null);
  eq(matchNotes([{ midi: 60, time: 0 }], []).counts.correct, 0);
  eq(matchNotes([], expected).counts.missing, 3);
});

/* -------------------------------------------------------------- Konstanz */

test('Konstanz: gleichmäßiger Fehler ist konstant', () => {
  const c = timingConsistency([0.04, 0.041, 0.039, 0.04]);
  eq(c.verdict, 'sehr konstant');
  assert(c.spread < 0.002, `Streuung ${c.spread}`);
});

test('Konstanz: schwankender Fehler ist unregelmäßig', () => {
  const c = timingConsistency([-0.02, 0.12, 0.0, 0.1]);
  eq(c.verdict, 'unregelmäßig');
});

test('Konstanz: zu wenig Daten wird benannt, nicht geschätzt', () => {
  eq(timingConsistency([0.05]).verdict, 'zu wenig Daten');
  eq(timingConsistency([]).mean, null);
  eq(timingConsistency([null, undefined]).spread, null);
});

/* ------------------------------------------------------- Hilfsmittel */

test('Transposition: Oktaven verschieben alle Töne', () => {
  const notes = [{ midi: 60, dur: 1 }, { midi: 64, dur: 2 }];
  eq(transpose(notes, -1).map((n) => n.midi), [48, 52]);
  eq(transpose(notes, 1).map((n) => n.midi), [72, 76]);
  eq(transpose(notes, 0).map((n) => n.midi), [60, 64]);
  eq(notes[0].midi, 60, 'Original bleibt unverändert');
});

test('expectedFromMelody: Zeiten folgen den Slots', () => {
  const m = generateMelody({ seed: 2, difficulty: 2, slots: 8 });
  const exp = expectedFromMelody(m, { slotSeconds: 0.5, startTime: 1 });
  eq(exp.length, m.notes.length);
  eq(exp[0].time, 1);
  if (m.notes.length > 1) near(exp[1].time - exp[0].time, (m.notes[1].slot - m.notes[0].slot) * 0.5, 1e-9);
});

test('melodyLabel liefert lesbare Notennamen', () => {
  eq(melodyLabel([{ midi: 60 }, { midi: 64 }, { midi: 67 }]), 'C4 E4 G4');
});

test('tonicTriad: Dur-Dreiklang auf dem Grundton', () => {
  eq(tonicTriad(0, 'major'), [60, 64, 67]);
  eq(tonicTriad(0, 'minor'), [60, 63, 67]);
});

test('Standardtoleranz ist dokumentiert und plausibel', () => {
  eq(DEFAULT_TOLERANCE.timing, 0.25);
  eq(DEFAULT_TOLERANCE.timingHard, 0.4);
  eq(DEFAULT_TOLERANCE.pitch, 1);
});
