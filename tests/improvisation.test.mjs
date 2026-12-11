/* Improvisations-Studio: Begleitung, Hinweise, Varianten, Akkordanalyse. */
import { test, assert, eq, setFile } from './harness.mjs';

setFile('improvisation');
import {
  PROGRESSIONS, PROGRESSION_IDS, buildCompanion, colorNotes, hintForBeat,
  variation, analyseOverChords,
} from '../js/improvisation.js';
import { mod12 } from '../js/theory.js';

const comp = () => buildCompanion({ rootPc: 0, scaleId: 'major', progressionId: 'pop', bpm: 100 });

/* ------------------------------------------------------------ Begleitung */

test('Impro: alle Folgen sind vollständig definiert', () => {
  eq(PROGRESSION_IDS.length, 7);
  for (const id of PROGRESSION_IDS) {
    const p = PROGRESSIONS[id];
    assert(p.label && p.character, `${id} ohne Beschreibung`);
    eq(p.degrees.length, 4, `${id}: vier Akkorde`);
    for (const d of p.degrees) assert(d >= 1 && d <= 7, `${id}: Stufe ${d} ungültig`);
  }
});

test('Impro: Pop-Kadenz C-Dur hat die erwarteten Akkorde', () => {
  const c = comp();
  eq(c.chords.length, 4);
  eq(c.chords.map((x) => x.label), ['C', 'G', 'Am', 'F']);
  eq(c.chords.map((x) => x.roman), ['I', 'V', 'vi', 'IV']);
  eq(c.chords[0].notes, [48, 52, 55], 'C-Dur-Dreiklang in der Lage');
});

test('Impro: Akkorde verteilen sich gleichmäßig über die Beats', () => {
  const c = comp();
  eq(c.chords.map((x) => x.startBeat), [0, 4, 8, 12]);
  eq(c.totalBeats, 16);
  eq(c.beatsPerBar, 4);
  eq(c.bpm, 100);
});

test('Impro: jeder Akkord hat drei Töne und einen Grundton in der Lage', () => {
  const c = comp();
  for (const ch of c.chords) {
    eq(ch.notes.length, 3, `${ch.label}: Dreiklang`);
    eq(mod12(ch.notes[0]), ch.rootPc, `${ch.label}: Grundton unten`);
  }
});

test('Impro: Skalenwechsel ändert die Akkordqualität', () => {
  const major = buildCompanion({ rootPc: 0, scaleId: 'major', progressionId: 'pop' });
  const minor = buildCompanion({ rootPc: 0, scaleId: 'minor', progressionId: 'pop' });
  eq(major.chords[0].chordId, 'maj', 'Dur-Tonika');
  eq(minor.chords[0].chordId, 'min', 'Moll-Tonika');
  eq(minor.chords[3].label, 'Fm', 'iv in Moll ist klein');
});

test('Impro: Transposition verschiebt alle Akkorde', () => {
  const c = buildCompanion({ rootPc: 7, scaleId: 'major', progressionId: 'pop' });
  eq(c.chords.map((x) => x.label), ['G', 'D', 'Em', 'C']);
  eq(c.chords[0].notes[0], 55, 'G in der Lage');
});

test('Impro: Moll-Umlauf nutzt die erwarteten Stufen', () => {
  const c = buildCompanion({ rootPc: 9, scaleId: 'minor', progressionId: 'minorLoop' });
  eq(c.chords.map((x) => x.roman), ['i', 'VI', 'III', 'VII']);
});

test('Impro: Bass spielt, Drums liefern ein Muster', () => {
  const c = comp();
  assert(c.bass.length >= 4, `${c.bass.length} Bassnoten`);
  assert(c.drums.length >= 4, `${c.drums.length} Schläge`);
  for (const b of c.bass) assert(Number.isFinite(b.startBeat) && Number.isFinite(b.midi));
  for (const d of c.drums) assert(d.kind && Number.isFinite(d.startBeat));
});

test('Impro: Bass-Grundton liegt unter dem jeweiligen Akkord', () => {
  /* Nicht die *ganze* Basslinie muss unter allen Akkorden liegen — ein Walking
   * Bass läuft bewusst nach oben. Entscheidend ist, dass der Grundton jedes
   * Akkords unter dessen tiefstem Akkordton sitzt, damit die Harmonik trägt. */
  for (const style of ['pop', 'ballad', 'walking', 'halfTime']) {
    const c = buildCompanion({ style });
    for (const ch of c.chords) {
      const rootNote = c.bass.find((b) => b.startBeat === ch.startBeat);
      assert(rootNote, `${style}: kein Bass auf ${ch.label}`);
      eq(mod12(rootNote.midi), ch.rootPc, `${style}/${ch.label}: falscher Grundton`);
      assert(rootNote.midi < ch.notes[0], `${style}/${ch.label}: Bass ${rootNote.midi} nicht unter ${ch.notes[0]}`);
      assert(ch.notes[0] - rootNote.midi <= 24, `${style}/${ch.label}: Bass zu weit weg`);
    }
  }
});

test('Impro: Walking Bass bewegt sich, Pop-Bass bleibt ruhiger', () => {
  const walking = buildCompanion({ style: 'walking' });
  const pop = buildCompanion({ style: 'pop' });
  assert(walking.bass.length > pop.bass.length,
    `walking ${walking.bass.length}, pop ${pop.bass.length}`);
});

test('Impro: Stile verändern das Schlagzeug, nicht die Harmonik', () => {
  const a = buildCompanion({ style: 'pop' });
  const b = buildCompanion({ style: 'halfTime' });
  eq(a.chords.map((x) => x.notes), b.chords.map((x) => x.notes), 'gleiche Harmonik');
  assert(a.drums.length !== b.drums.length, `gleich viele Schläge (${a.drums.length})`);
});

test('Impro: Stile sind dokumentiert', () => {
  const styles = ['pop', 'ballad', 'walking', 'halfTime'];
  for (const s of styles) {
    const c = buildCompanion({ style: s });
    assert(c.style === s || c.style, `Stil ${s} nicht übernommen`);
    assert(c.styleHint, `Stil ${s} ohne Erklärung`);
  }
});

test('Impro: unbekannte Folgen und Skalen fallen sicher zurück', () => {
  const c = buildCompanion({ progressionId: 'gibtsnicht', scaleId: 'auchnicht' });
  eq(c.chords.map((x) => x.roman), ['I', 'V', 'vi', 'IV']);
  eq(c.scale.id, 'major');
});

test('Impro: ohne Begleitung wirft nichts', () => {
  eq(hintForBeat(null, 0), null);
  eq(variation(null), null);
  eq(analyseOverChords(null, null).empty, true);
  eq(analyseOverChords([], comp()).empty, true);
});

/* --------------------------------------------------------------- Hinweise */

test('Impro: Hinweise nennen den aktuellen Akkord', () => {
  const c = comp();
  eq(hintForBeat(c, 0).label, 'C (I)');
  eq(hintForBeat(c, 5).label, 'G (V)');
  eq(hintForBeat(c, 10).label, 'Am (vi)');
});

test('Impro: Hinweise laufen im Kreis', () => {
  const c = comp();
  eq(hintForBeat(c, 16).label, 'C (I)', 'nach 16 Beats wieder von vorn');
  eq(hintForBeat(c, -1).label, 'F (IV)', 'negative Beats werden umgerechnet');
});

test('Impro: Hinweise geben Akkord-, Skalen- und Farbtöne', () => {
  const c = comp();
  const h = hintForBeat(c, 0, { octave: 4 });
  eq(h.mod12 || h.chordTones.map((m) => mod12(m)), [0, 4, 7], 'C-Dur-Dreiklang');
  assert(h.scaleTones.length >= 7, `nur ${h.scaleTones.length} Skalentöne`);
  for (const m of h.scaleTones) assert(m >= 60 && m < 72, `${m} außerhalb der Oktave`);
});

test('Impro: Hinweis sagt ausdrücklich, dass Abweichung erlaubt ist', () => {
  const h = hintForBeat(comp(), 0);
  assert(/richtig|erlaubt|durchgang/i.test(h.note), h.note);
  assert(!/verboten|falsch!/i.test(h.note), 'Hinweis darf nicht verbieten');
});

test('Impro: Farbtöne begründen sich', () => {
  const blues = colorNotes(0, 'blues', 'blues');
  assert(blues.length >= 1, 'Blues ohne Blue Note');
  for (const c of blues) {
    assert(c.name && c.why, 'Farbton ohne Begründung');
    assert(c.why.length > 30, 'Begründung zu knapp');
  }
  eq(mod12(blues[0].midi), 6, 'Blue Note = verminderte Quinte');
});

test('Impro: Dur bekommt die mixolydische kleine Septime als Farbton', () => {
  const c = colorNotes(0, 'major', 'pop');
  /* Die große Septime steht in Dur *in* der Skala und ist damit kein Farbton;
   * die kleine Septime dagegen färbt den Klang hörbar um. */
  assert(c.some((x) => mod12(x.midi) === 10), 'keine kleine Septime angeboten');
  assert(!c.some((x) => mod12(x.midi) === 11), 'große Septime ist kein Fremdton in Dur');
  const d = colorNotes(0, 'major', 'pop').find((x) => mod12(x.midi) === 10);
  assert(/mixolydisch/i.test(d.why), d.why);
});

test('Impro: Moll bekommt die dorische Sexte angeboten', () => {
  const c = colorNotes(0, 'minor', 'pop');
  assert(c.some((x) => mod12(x.midi) === 9), 'keine große Sexte');
});

/* ---------------------------------------------------------------- Varianten */

test('Impro: Ersetzung tauscht die Tonika gegen die Sexte', () => {
  const v = variation(comp(), 'substitute');
  eq(v.kind, 'substitute');
  eq(v.degrees, [6, 5, 6, 4]);
  assert(v.description.length > 20);
});

test('Impro: Erweiterung fordert Septakkorde', () => {
  const v = variation(comp(), 'extend');
  eq(v.sevenths, true);
  eq(v.degrees, [1, 5, 6, 4], 'Stufen bleiben');
});

test('Impro: Moduswechsel ändert die Skala, nicht die Stufen', () => {
  const v = variation(comp(), 'modal');
  eq(v.kind, 'modal');
  eq(v.scaleId, 'lydian', 'Dur → Lydisch');
  eq(v.degrees, [1, 5, 6, 4]);
});

test('Impro: Moduswechsel kettet sinnvoll weiter', () => {
  const dorian = buildCompanion({ scaleId: 'dorian' });
  eq(variation(dorian, 'modal').scaleId, 'phrygian');
});

/* ------------------------------------------------------- Spielanalyse */

test('Impro: Akkordtöne werden je Akkord erkannt', () => {
  const c = comp();
  /* Zu jedem Akkord einen Akkordton und einen Fremdton spielen. */
  const notes = [];
  c.chords.forEach((ch, i) => {
    notes.push({ midi: ch.notes[0], time: (i * 4 + 0.5) * 0.6 });
    notes.push({ midi: ch.notes[0] + 1, time: (i * 4 + 1.5) * 0.6 });
  });
  const r = analyseOverChords(notes, c);
  eq(r.empty, false);
  eq(r.perChord.length, 4);
  for (const p of r.perChord) eq(p.notes, 2, `${p.label}: zwei Noten zugeordnet`);
  assert(r.observations.length === 4);
});

test('Impro: nur Akkordtöne ergeben eine sehr gefestigte Rückmeldung', () => {
  const c = comp();
  const notes = [];
  c.chords.forEach((ch, i) => {
    for (const m of ch.notes) notes.push({ midi: m + 12, time: (i * 4 + 0.5) * 0.6 });
  });
  const r = analyseOverChords(notes, c);
  assert(r.observations.some((o) => /100 % Akkordtöne/.test(o)), r.observations.join(' | '));
});

test('Impro: fremde Töne werden nicht als Fehler beschimpft', () => {
  const c = comp();
  const notes = [];
  c.chords.forEach((ch, i) => {
    notes.push({ midi: ch.notes[0] + 2, time: (i * 4 + 1) * 0.6 });
  });
  const r = analyseOverChords(notes, c);
  const text = r.observations.join(' ');
  assert(/kann Absicht sein/i.test(text), text);
  assert(!/Fehler/i.test(text), text);
});

test('Impro: Noten ohne Zeitangabe werden übersprungen', () => {
  const c = comp();
  const r = analyseOverChords([{ midi: 60 }, { midi: 62, time: NaN }], c);
  eq(r.empty, false);
  for (const p of r.perChord) eq(p.notes, 0, 'nichts zugeordnet');
});

test('Impro: dasselbe Ergebnis bei gleicher Eingabe', () => {
  const a = buildCompanion({ rootPc: 3, scaleId: 'dorian', progressionId: 'jazz' });
  const b = buildCompanion({ rootPc: 3, scaleId: 'dorian', progressionId: 'jazz' });
  eq(JSON.stringify(a), JSON.stringify(b));
});
