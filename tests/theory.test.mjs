/* Musiktheorie: Notennamen, Skalen, Intervalle, Akkorde, Stufen. */
import { test, assert, eq, near, setFile } from './harness.mjs';

setFile('theory');
import {
  noteToName, octaveOf, pitchClassOf, midiToFreq, mod12,
  SCALES, SCALE_IDS, scaleNotes, inScale, scaleDegree,
  INTERVALS, intervalOf, CHORDS, CHORD_IDS, chordNotes, chordContains,
  diatonicTriad, romanNumeral, keyLabel, chordLabel, isMajorish,
} from '../js/theory.js';

test('Theorie: Notennamen mit Oktave (C4 = 60)', () => {
  eq(noteToName(60), 'C4');
  eq(noteToName(61), 'C#4');
  eq(noteToName(69), 'A4');
  eq(noteToName(72), 'C5');
  eq(noteToName(0), 'C-1');
  eq(noteToName(127), 'G9');
  eq(octaveOf(60), 4);
  eq(octaveOf(59), 3);
  eq(octaveOf(72), 5);
});

test('Theorie: Notennamen sind rückwärts lesbar', () => {
  /* Jede MIDI-Note 0–127 muss über ihren Namen wieder auffindbar sein. */
  for (let n = 0; n < 128; n++) {
    const name = noteToName(n);
    eq(pitchClassOf(name), mod12(n), `${name} (${n})`);
  }
});

test('Theorie: Vorzeichen und deutsche Schreibweise', () => {
  eq(pitchClassOf('C'), 0);
  eq(pitchClassOf('C#'), 1);
  eq(pitchClassOf('Db'), 1);
  eq(pitchClassOf('Bb'), 10);
  eq(pitchClassOf('H'), 11, 'deutsch H = B');
  eq(pitchClassOf('Cb'), 11);
  eq(pitchClassOf('E#'), 5);
  eq(pitchClassOf('X'), null, 'unbekannter Buchstabe');
});

test('Theorie: Frequenzen stimmen (A4 = 440, Oktave = Faktor 2)', () => {
  near(midiToFreq(69), 440, 1e-9);
  near(midiToFreq(81), 880, 1e-9);
  near(midiToFreq(57), 220, 1e-9);
  near(midiToFreq(60), 261.625565, 1e-5);
});

test('Theorie: Skalen haben die richtigen Halbtonabstände', () => {
  eq(SCALES.major.steps, [0, 2, 4, 5, 7, 9, 11]);
  eq(SCALES.minor.steps, [0, 2, 3, 5, 7, 8, 10]);
  eq(SCALES.harmonicMinor.steps, [0, 2, 3, 5, 7, 8, 11]);
  eq(SCALES.pentatonicMinor.steps, [0, 3, 5, 7, 10]);
  /* Alle Skalen müssen aufsteigend und innerhalb einer Oktave sein. */
  for (const id of SCALE_IDS) {
    const s = SCALES[id].steps;
    assert(s.length >= 5, `${id}: zu wenig Stufen`);
    for (let i = 1; i < s.length; i++) {
      assert(s[i] > s[i - 1], `${id}: nicht aufsteigend bei ${i}`);
    }
    assert(s.at(-1) < 12, `${id}: überschreitet die Oktave`);
  }
});

test('Theorie: C-Dur enthält genau die weißen Tasten', () => {
  eq(scaleNotes(0, 'major', { octaves: 1, startOctave: 4 }), [60, 62, 64, 65, 67, 69, 71, 72]);
  const pcs = scaleNotes(0, 'major', { octaves: 1, startOctave: 4 }).map(mod12);
  eq(new Set(pcs), new Set([0, 2, 4, 5, 7, 9, 11]));
});

test('Theorie: A-Moll ist die natürliche Molltonleiter', () => {
  eq(scaleNotes(9, 'minor', { octaves: 1, startOctave: 4 }), [69, 71, 72, 74, 76, 77, 79, 81]);
});

test('Theorie: Skala über mehrere Oktaven verdoppelt korrekt', () => {
  const two = scaleNotes(0, 'major', { octaves: 2, startOctave: 3 });
  eq(two.length, 15);
  eq(two[7], 60, 'achter Ton = Oktave');
  eq(two[14], 72, 'letzter = zwei Oktaven über Start');
  eq(two[7] - two[0], 12, 'Stufe 8 ist eine Oktave über Stufe 1');
});

test('Theorie: inScale und scaleDegree', () => {
  assert(inScale(62, 0, 'major'), 'D in C-Dur');
  assert(!inScale(61, 0, 'major'), 'C# nicht in C-Dur');
  assert(!inScale(63, 0, 'major'), 'Eb nicht in C-Dur');
  eq(scaleDegree(60, 0, 'major'), 1);
  eq(scaleDegree(64, 0, 'major'), 3);
  eq(scaleDegree(71, 0, 'major'), 7);
  eq(scaleDegree(61, 0, 'major'), 0, 'nicht in der Skala');
});

test('Theorie: Intervalle inkl. Richtungsunabhängigkeit', () => {
  eq(intervalOf(60, 64).short, 'M3');
  eq(intervalOf(64, 60).short, 'M3', 'abwärts gleiches Intervall');
  eq(intervalOf(60, 67).short, 'P5');
  eq(intervalOf(60, 61).short, 'm2');
  eq(intervalOf(60, 66).short, 'TT');
  eq(intervalOf(60, 72).short, 'P8');
  eq(intervalOf(60, 60).short, 'P1');
  eq(INTERVALS.length, 13);
});

test('Theorie: Akkorde haben die richtigen Töne', () => {
  eq(chordNotes(60, 'maj'), [60, 64, 67]);
  eq(chordNotes(60, 'min'), [60, 63, 67]);
  eq(chordNotes(60, 'dim'), [60, 63, 66]);
  eq(chordNotes(60, 'aug'), [60, 64, 68]);
  eq(chordNotes(60, 'maj7'), [60, 64, 67, 71]);
  eq(chordNotes(60, 'min7'), [60, 63, 67, 70]);
  eq(chordNotes(60, 'dom7'), [60, 64, 67, 70]);
  eq(chordNotes(0, 'sus4'), [0, 5, 7]);
});

test('Theorie: chordContains prüft Pitch-Classes', () => {
  assert(chordContains('maj', 0, [0, 4, 7]), 'C-Dur enthält C E G');
  assert(chordContains('maj', 0, [0, 4]), 'Teilmenge ist auch enthalten');
  assert(!chordContains('maj', 0, [0, 4, 6]), 'F# gehört nicht zu C-Dur');
  assert(chordContains('maj', 0, [12, 16, 19]), 'Oktaven egal');
});

test('Theorie: Stufendreiklänge in Dur', () => {
  const ids = [1, 2, 3, 4, 5, 6, 7].map((d) => diatonicTriad(0, 'major', d).chordId);
  eq(ids, ['maj', 'min', 'min', 'maj', 'maj', 'min', 'dim']);
  eq(diatonicTriad(0, 'major', 1).label, 'I');
  eq(diatonicTriad(0, 'major', 2).label, 'ii');
  eq(diatonicTriad(0, 'major', 5).label, 'V');
  eq(diatonicTriad(0, 'major', 7).label, 'vii');
});

test('Theorie: Stufendreiklänge in Moll', () => {
  const ids = [1, 2, 3, 4, 5, 6, 7].map((d) => diatonicTriad(9, 'minor', d).chordId);
  eq(ids, ['min', 'dim', 'maj', 'min', 'min', 'maj', 'maj']);
});

test('Theorie: Bezeichnungen', () => {
  eq(keyLabel(0, 'major'), 'C-Dur');
  eq(keyLabel(9, 'minor'), 'A-Moll');
  eq(keyLabel(2, 'dorian'), 'D-Moll');
  eq(chordLabel(0, 'min7'), 'Cm7');
  eq(chordLabel(6, 'dim'), 'F#dim');
  eq(romanNumeral(1, 'min'), 'i');
  eq(romanNumeral(5, 'maj'), 'V');
});

test('Theorie: isMajorish trennt Dur- und Mollfamilien', () => {
  assert(isMajorish('major'), 'Dur');
  assert(isMajorish('lydian'));
  assert(isMajorish('mixolydian'));
  assert(isMajorish('pentatonicMajor'));
  assert(!isMajorish('minor'));
  assert(!isMajorish('dorian'), 'Dorisch hat kleine Terz');
  assert(!isMajorish('phrygian'));
  assert(!isMajorish('blues'));
});
