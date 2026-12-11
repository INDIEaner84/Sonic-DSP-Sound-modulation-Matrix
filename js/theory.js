/* Sonic DSP — Musiktheorie
 * ----------------------------------------------------------------------------
 * Reine Funktionen: Skalen, Intervalle, Akkorde, Stufen. Kein DOM, kein Audio.
 * Alle Funktionen sind deterministisch und damit ohne Browser testbar.
 *
 * Konventionen:
 *  - MIDI-Note 60 = C4 (mittleres C). Notation mit Oktavzahl: C4, A#3.
 *  - "pc" = pitch class 0–11 (C = 0).
 *  - Skalen werden als Halbtonabstände ab Grundton angegeben, nicht als
 *    Notennamenliste — dadurch ist jede Tonart automatisch verfügbar.
 */

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export const mod12 = (n) => ((n % 12) + 12) % 12;

/** MIDI-Note → Name mit Oktave, z. B. 61 → "C#4". */
export function noteToName(midi) {
  const n = Math.round(midi);
  return NOTE_NAMES[mod12(n)] + (Math.floor(n / 12) - 1);
}

/** MIDI-Note → Name mit Oktave, b-Vorzeichen (für Tonarten mit b). */
export function noteToFlatName(midi) {
  const n = Math.round(midi);
  return FLAT_NAMES[mod12(n)] + (Math.floor(n / 12) - 1);
}

/** MIDI-Note → Oktave (C4 = 4). */
export const octaveOf = (midi) => Math.floor(Math.round(midi) / 12) - 1;

/**
 * Name → Pitch-Class. Akzeptiert "C", "C#", "Db", "Bb", "H".
 *
 * Deutsche Schreibweise: H = B (11), B = Bb (10). Weil das englisches "Bb"
 * und deutsches "B" kollidiert, gilt: Ein einzelnes "B" wird als 11 gelesen
 * (englische Konvention, wie in Notenbezeichnungen üblich), "Bb" als 10.
 * Für alles andere zählt der Buchstabe plus Vor-/Nachzeichen.
 */
export function pitchClassOf(name) {
  const s = String(name).trim();
  if (!s) return null;
  const upper = s[0].toUpperCase();
  if (upper === 'H') return mod12(11 + accidentals(s.slice(1)));
  let pc = NOTE_NAMES.indexOf(upper);
  if (pc < 0) return null;
  return mod12(pc + accidentals(s.slice(1)));
}

/** Vorzeichen zählen: '#' +1, 'b' −1. Alles andere bricht ab. */
function accidentals(rest) {
  let sum = 0;
  for (const ch of rest) {
    if (ch === '#') sum += 1;
    else if (ch === 'b') sum -= 1;
    else break;
  }
  return sum;
}

export const midiToFreq = (midi, a4 = 440) => a4 * Math.pow(2, (midi - 69) / 12);

/* ------------------------------------------------------------------ Skalen */

/**
 * Skalen als Halbtonstufen. `degrees` ist die Anzahl der Stufen (für Stufen-
 * bezeichnung/Römisch), `label` der Anzeigename.
 *
 * Die Kirchentonarten sind enthalten, weil Improvisation sie braucht: „Moll"
 * ist im Pop meist Äolisch, und der Wechsel nach Dorisch ist ein musikalisch
 * relevanter Hinweis, den das Impro-Studio anbieten kann.
 */
export const SCALES = {
  major: { label: 'Dur (Ionisch)', steps: [0, 2, 4, 5, 7, 9, 11], mood: 'hell, stabil, Grundton klar' },
  minor: { label: 'Moll (Äolisch)', steps: [0, 2, 3, 5, 7, 8, 10], mood: 'dunkler, weicher, modern' },
  harmonicMinor: { label: 'Harmonisch Moll', steps: [0, 2, 3, 5, 7, 8, 11], mood: 'exotisch, große Septime als Leitton' },
  dorian: { label: 'Dorisch', steps: [0, 2, 3, 5, 7, 9, 10], mood: 'mollig, aber offen – kleine Sexte fehlt' },
  phrygian: { label: 'Phrygisch', steps: [0, 1, 3, 5, 7, 8, 10], mood: 'spanisch, kleine Sekunde als Farbe' },
  lydian: { label: 'Lydisch', steps: [0, 2, 4, 6, 7, 9, 11], mood: 'schwebend, übermäßige Quarte' },
  mixolydian: { label: 'Mixolydisch', steps: [0, 2, 4, 5, 7, 9, 10], mood: 'Dur mit kleiner Septime – Blues/Rock' },
  locrian: { label: 'Lokrisch', steps: [0, 1, 3, 5, 6, 8, 10], mood: 'instabil, verminderte Quinte' },
  pentatonicMajor: { label: 'Dur-Pentatonik', steps: [0, 2, 4, 7, 9], mood: 'keine Halbtöne – schwer falsch zu spielen' },
  pentatonicMinor: { label: 'Moll-Pentatonik', steps: [0, 3, 5, 7, 10], mood: 'Rock/Blues-Standard, keine Halbtöne' },
  blues: { label: 'Blues', steps: [0, 3, 5, 6, 7, 10], mood: 'Moll-Pentatonik + Blue Note' },
};

export const SCALE_IDS = Object.keys(SCALES);

/** Ist die Skala Dur-artig (große Terz)? Wird für Akkordwahl genutzt. */
export function isMajorish(scaleId) {
  const scale = SCALES[scaleId];
  if (!scale) return true;
  return scale.steps.includes(4);
}

/**
 * Noten einer Skala ab einem Grundton, über `octaves` Oktaven.
 * Rückgabe: aufsteigende MIDI-Noten, inklusive der Oktave über dem Ende.
 */
export function scaleNotes(rootPc, scaleId, { octaves = 1, startOctave = 4 } = {}) {
  const scale = SCALES[scaleId] || SCALES.major;
  const base = (startOctave + 1) * 12 + mod12(rootPc);
  const out = [];
  for (let o = 0; o < octaves; o++) {
    for (const step of scale.steps) out.push(base + o * 12 + step);
  }
  out.push(base + octaves * 12);
  return out;
}

/** Ist eine MIDI-Note in der Skala? */
export function inScale(midi, rootPc, scaleId) {
  const scale = SCALES[scaleId] || SCALES.major;
  return scale.steps.includes(mod12(midi - mod12(rootPc)));
}

/** Skalenstufe (1-basiert) einer Note, oder 0 wenn außerhalb. */
export function scaleDegree(midi, rootPc, scaleId) {
  const scale = SCALES[scaleId] || SCALES.major;
  const rel = mod12(midi - mod12(rootPc));
  const i = scale.steps.indexOf(rel);
  return i < 0 ? 0 : i + 1;
}

/* -------------------------------------------------------------- Intervalle */

export const INTERVALS = [
  { semis: 0, short: 'P1', label: 'Prime', character: 'gleicher Ton' },
  { semis: 1, short: 'm2', label: 'kleine Sekunde', character: 'reibend, eng' },
  { semis: 2, short: 'M2', label: 'große Sekunde', character: 'Schritt' },
  { semis: 3, short: 'm3', label: 'kleine Terz', character: 'moll-Farbe' },
  { semis: 4, short: 'M3', label: 'große Terz', character: 'Dur-Farbe' },
  { semis: 5, short: 'P4', label: 'Quarte', character: 'offen, schwebend' },
  { semis: 6, short: 'TT', label: 'Tritonus', character: 'spannungsvoll, instabil' },
  { semis: 7, short: 'P5', label: 'Quinte', character: 'stabil, hohl' },
  { semis: 8, short: 'm6', label: 'kleine Sexte', character: 'wehmütig' },
  { semis: 9, short: 'M6', label: 'große Sexte', character: 'warm, offen' },
  { semis: 10, short: 'm7', label: 'kleine Septime', character: 'Blues-Spannung' },
  { semis: 11, short: 'M7', label: 'große Septime', character: 'scharf, auflösungsbedürftig' },
  { semis: 12, short: 'P8', label: 'Oktave', character: 'gleiche Klasse, größerer Raum' },
];

export function intervalOf(a, b) {
  const semis = Math.abs(Math.round(b) - Math.round(a));
  return INTERVALS.find((i) => i.semis === semis) || null;
}

/** Intervallname unabhängig von der Richtung (auf- und abwärts gleich). */
export const intervalSemitones = (a, b) => Math.abs(Math.round(b) - Math.round(a));

/* ------------------------------------------------------------------ Akkorde */

/**
 * Akkordtypen. `degrees` sind Halbtonabstände über dem Grundton.
 * Bewusst klein gehalten: was für Begleitung und Übungen gebraucht wird.
 */
export const CHORDS = {
  maj: { label: 'Dur', degrees: [0, 4, 7], symbol: '' },
  min: { label: 'Moll', degrees: [0, 3, 7], symbol: 'm' },
  dim: { label: 'vermindert', degrees: [0, 3, 6], symbol: 'dim' },
  aug: { label: 'übermäßig', degrees: [0, 4, 8], symbol: 'aug' },
  sus2: { label: 'sus2', degrees: [0, 2, 7], symbol: 'sus2' },
  sus4: { label: 'sus4', degrees: [0, 5, 7], symbol: 'sus4' },
  maj7: { label: 'Dur-Sept', degrees: [0, 4, 7, 11], symbol: 'maj7' },
  min7: { label: 'Moll-Sept', degrees: [0, 3, 7, 10], symbol: 'm7' },
  dom7: { label: 'Dominant-Sept', degrees: [0, 4, 7, 10], symbol: '7' },
  m7b5: { label: 'halbvermindert', degrees: [0, 3, 6, 10], symbol: 'm7b5' },
};

export const CHORD_IDS = Object.keys(CHORDS);

/** Akkordnoten in einer Lage. `voicing` = Grundton als MIDI-Note. */
export function chordNotes(rootMidi, chordId) {
  const chord = CHORDS[chordId] || CHORDS.maj;
  return chord.degrees.map((d) => rootMidi + d);
}

/** Passt eine Notenmenge (pitch classes) zur Akkorddefinition? */
export function chordContains(chordId, rootPc, pcs) {
  const chord = CHORDS[chordId] || CHORDS.maj;
  const want = new Set(chord.degrees.map((d) => mod12(mod12(rootPc) + d)));
  return pcs.every((pc) => want.has(mod12(pc)));
}

/* --------------------------------------------------------- Stufen & Funktion */

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];

/** Römische Stufe (1-basiert), mit Kleinbuchstaben für Moll-Akkorde. */
export function romanNumeral(degree, chordId) {
  const base = ROMAN[(degree - 1) % 7] || '?';
  const isMinor = chordId === 'min' || chordId === 'min7' || chordId === 'dim' || chordId === 'm7b5';
  return isMinor ? base.toLowerCase() : base;
}

/** Dreiklang auf einer Skalenstufe (diatonisch, ohne Zusatzannahmen). */
export function diatonicTriad(rootPc, scaleId, degree) {
  const scale = SCALES[scaleId] || SCALES.major;
  const steps = scale.steps;
  const i = ((degree - 1) % steps.length + steps.length) % steps.length;
  const at = (k) => {
    const idx = i + k;
    const oct = Math.floor(idx / steps.length);
    return oct * 12 + steps[idx % steps.length];
  };
  const third = at(2) - at(0);
  const fifth = at(4) - at(0);
  let id = 'maj';
  if (third === 3 && fifth === 6) id = 'dim';
  else if (third === 3) id = 'min';
  else if (third === 4 && fifth === 8) id = 'aug';
  return {
    degree: i + 1,
    chordId: id,
    rootPc: mod12(mod12(rootPc) + steps[i]),
    label: romanNumeral(i + 1, id),
    degrees: [at(0), at(2), at(4)],
  };
}

/**
 * Diatonische Akkordfolge als Stufen (z. B. [1, 6, 4, 5]).
 * Gibt absolute Grundtöne (pitch classes) und Akkord-IDs zurück.
 */
export function progressionChords(rootPc, scaleId, degrees) {
  return degrees.map((d) => diatonicTriad(rootPc, scaleId, d));
}

/* ------------------------------------------------------------- Namensausgabe */

/** Tonart als Text: "C-Dur", "A-Moll". */
export function keyLabel(rootPc, scaleId) {
  const scale = SCALES[scaleId] || SCALES.major;
  const isMinor = scaleId === 'minor' || scaleId === 'harmonicMinor' ||
    scaleId === 'dorian' || scaleId === 'phrygian' || scaleId === 'locrian' ||
    scaleId === 'pentatonicMinor' || scaleId === 'blues';
  return `${NOTE_NAMES[mod12(rootPc)]}-${isMinor ? 'Moll' : 'Dur'}`;
}

/** Akkordname: "Cm7", "F#dim". */
export function chordLabel(rootPc, chordId) {
  const chord = CHORDS[chordId] || CHORDS.maj;
  return NOTE_NAMES[mod12(rootPc)] + chord.symbol;
}
