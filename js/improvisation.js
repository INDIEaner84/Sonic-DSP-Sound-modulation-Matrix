/* Sonic DSP — Improvisations-Studio
 * ----------------------------------------------------------------------------
 * Reine Logik. Kein DOM, kein Audio.
 *
 * Haltung: Harmonielehre ist hier **Angebot, nicht Vorschrift**. Das Modul
 * berechnet passende Töne und Begleitungen, markiert aber ausdrücklich, dass
 * Abweichung erlaubt ist — und dass bestimmte Abweichungen interessant klingen
 * (Blue Note, modale Färbung, Tritonus als Spannung).
 *
 * Deshalb liefert jeder Hinweis drei Dinge:
 *   notes      — was sicher passt
 *   color      — was reizvoll, aber ungewohnt ist
 *   avoid      — was in diesem Kontext meist nach Fehler klingt (mit Grund)
 * Damit kann die UI „erlaubt / spannend / Vorsicht" anzeigen, ohne zu sagen
 * „verboten".
 */

import {
  SCALES, scaleNotes, diatonicTriad, chordNotes, chordLabel, mod12, noteToName,
  pitchClassOf, keyLabel, isMajorish, CHORDS,
} from './theory.js';

/* -------------------------------------------------------------- Akkordfolgen */

/**
 * Erprobte Folgen. Jede hat einen `character`, weil die Stufen allein nichts
 * erklären: I–V–vi–IV und ii–V–I sind beide „vier Akkorde", klingen aber
 * völlig verschieden.
 */
export const PROGRESSIONS = {
  pop: { label: 'Pop-Kadenz', degrees: [1, 5, 6, 4], character: 'Der bekannteste Umlauf: spannungsarm, sofort eingängig.' },
  dooWop: { label: '50er-Ballade', degrees: [1, 6, 4, 5], character: 'Weich und nostalgisch; die Sexte macht es wehmütig.' },
  jazz: { label: 'ii–V–I', degrees: [2, 5, 1, 6], character: 'Klassische Jazz-Kadenz: erst Spannung aufbauen, dann auflösen.' },
  minorLoop: { label: 'Moll-Umlauf', degrees: [1, 6, 3, 7], character: 'Dunkel und offen; kein klarer Schluss, gut zum Weiterspielen.' },
  modal: { label: 'Modal (statisch)', degrees: [1, 4, 1, 7], character: 'Bleibt auf einem Klang — ideal, um eine Skala auszuprobieren.' },
  blues: { label: 'Blues', degrees: [1, 4, 1, 5], character: 'Dreiklänge über Blues-Schema; Platz für Blue Notes.' },
  andalusian: { label: 'Andalusisch', degrees: [1, 7, 6, 5], character: 'Absteigend, spanisch gefärbt durch die kleine Sekunde.' },
};

export const PROGRESSION_IDS = Object.keys(PROGRESSIONS);

/**
 * Was die Begleitstile konkret tun. Ohne diese Erklärung wäre „Ballade" nur ein
 * Etikett; mit ihr sieht man, warum der Bass wandert und die Hi-Hat pausiert.
 */
export const STYLE_HINTS = {
  pop: 'Gerader Puls: Kick auf 1 und 3, Hi-Hat auf jedem Beat.',
  ballad: 'Ruhiger Puls, Bass hält lange Töne — Platz für Melodie.',
  walking: 'Walking Bass: Grundton, Terz, Quinte, Durchgang pro Beat.',
  halfTime: 'Halbes Tempo im Schlagzeug: Kick nur auf 1, Hi-Hat jeden 2. Beat.',
};

/**
 * Baut die Begleitung zu einer Folge.
 *
 * Rückgabe: {
 *   chords: [{ degree, rootPc, chordId, label, notes: [midi…], startBeat, beats }],
 *   bass:   [{ midi, startBeat, beats }],
 *   drums:  [{ kind, startBeat }],
 *   scale:  { id, notes, label },
 * }
 *
 * `style`: 'pop' | 'ballad' | 'walking' | 'halfTime' — steuert Bass/Drum-Muster.
 */
export function buildCompanion({
  rootPc = 0,
  scaleId = 'major',
  progressionId = 'pop',
  bpm = 100,
  beatsPerChord = 4,
  beatsPerBar = 4,
  style = 'pop',
  octave = 3,
} = {}) {
  /* Unbekannte IDs werden normalisiert und **im Ergebnis auch so gemeldet** —
   * sonst behauptet die Anzeige „Skala: auchnicht", während intern Dur läuft. */
  const progressIdSafe = PROGRESSIONS[progressionId] ? progressionId : 'pop';
  const prog = PROGRESSIONS[progressIdSafe];
  const scaleIdSafe = SCALES[scaleId] ? scaleId : 'major';
  const scale = SCALES[scaleIdSafe];
  const base = (octave + 1) * 12 + mod12(rootPc);

  const chords = prog.degrees.map((d, i) => {
    const triad = diatonicTriad(rootPc, scaleIdSafe, d);
    /* Voicing: Akkordgrundton auf die gewählte Lage legen, Intervalle relativ
     * zum Akkordgrundton addieren. `triad.degrees` sind Skalenabstände ab dem
     * Skalengrundton — deshalb wird der erste Wert abgezogen. */
    const chordRoot = (octave + 1) * 12 + mod12(triad.rootPc);
    const notes = triad.degrees.map((semi) => chordRoot + (semi - triad.degrees[0]));
    return {
      degree: d,
      rootPc: triad.rootPc,
      chordId: triad.chordId,
      label: chordLabel(triad.rootPc, triad.chordId),
      roman: triad.label,
      notes,
      startBeat: i * beatsPerChord,
      beats: beatsPerChord,
    };
  });

  const totalBeats = chords.length * beatsPerChord;

  /* Bass: Grundton auf 1, bei längeren Akkorden Quinte oder Oktave als
   * Bewegung. Ein durchgehender Grundton wäre korrekt, aber statisch. */
  const bass = [];
  for (const c of chords) {
    /* Der Bass wird aus dem **Akkordregister** abgeleitet, nicht aus einer
     * festen Zahl: eine Oktave unter dem tiefsten Akkorton. Damit kann er
     * nicht in die Akkordlage hineinrutschen, wenn die Lage (Oktave) oder der
     * Grundton wechselt. */
    const low = c.notes[0] - 12;
    bass.push({ midi: low, startBeat: c.startBeat, beats: style === 'walking' ? 1 : 2 });
    if (style === 'walking') {
      const third = low + (isMajorish(scaleIdSafe) ? 4 : 3);
      bass.push({ midi: third, startBeat: c.startBeat + 1, beats: 1 });
      bass.push({ midi: low + 7, startBeat: c.startBeat + 2, beats: 1 });
      bass.push({ midi: third + 12 > low + 7 ? low + 12 : low + 10, startBeat: c.startBeat + 3, beats: 1 });
    } else if (beatsPerChord >= 4) {
      bass.push({ midi: low + 7, startBeat: c.startBeat + 2, beats: 2 });
    }
  }

  /* Drums: bewusst einfach und hörbar — Kick auf 1 und 3, Snare auf 2 und 4,
   * Hi-Hat auf jedem Beat (oder halb so oft bei halfTime). */
  const drums = [];
  const hatEvery = style === 'halfTime' ? 2 : 1;
  for (let bar = 0; bar < Math.ceil(totalBeats / beatsPerBar); bar++) {
    const b0 = bar * beatsPerBar;
    drums.push({ kind: 'kick', startBeat: b0 });
    if (style !== 'halfTime') drums.push({ kind: 'kick', startBeat: b0 + 2 });
    drums.push({ kind: 'snare', startBeat: b0 + 1 });
    drums.push({ kind: 'snare', startBeat: b0 + 3 });
    for (let b = 0; b < beatsPerBar; b += hatEvery) {
      drums.push({ kind: 'hat', startBeat: b0 + b, accent: b === 0 });
    }
  }

  /* Skalenhinweise getrennt nach „sicher / Farbe / Vorsicht". */
  const safe = scaleNotes(rootPc, scaleIdSafe, { octaves: 2, startOctave: 4 });
  const color = colorNotes(rootPc, scaleIdSafe, progressIdSafe);
  const scaleObj = {
    id: scaleIdSafe,
    label: keyLabel(rootPc, scaleIdSafe),
    notes: safe,
    mood: scale.mood,
    color,
  };

  return {
    progression: { id: progressIdSafe, ...prog },
    chords,
    bass,
    drums,
    scale: scaleObj,
    style,
    styleHint: STYLE_HINTS[style] || STYLE_HINTS.pop,
    totalBeats,
    seconds: (totalBeats * 60) / Math.max(1, bpm),
    bpm,
    beatsPerBar,
  };
}

/**
 * „Farb"-Töne: nicht in der Skala, aber in diesem Kontext reizvoll.
 * Jede Empfehlung nennt den Grund — ohne Begründung wäre sie ein Ratespiel.
 */
export function colorNotes(rootPc, scaleId, progressionId = 'pop') {
  const out = [];
  const scale = SCALES[scaleId] || SCALES.major;
  const has = (semi) => scale.steps.includes(mod12(semi));

  if (scaleId === 'blues' || progressionId === 'blues') {
    out.push({
      midi: 60 + mod12(rootPc) + 6,
      name: `${noteToName(60 + mod12(rootPc) + 6)} (Blue Note)`,
      why: 'Die verminderte Quinte ist die Blue Note — sie reibt und löst sich gern zur Quinte auf.',
    });
  }
  if (!has(2) && scaleId === 'phrygian') {
    out.push({
      midi: 60 + mod12(rootPc) + 1,
      name: noteToName(60 + mod12(rootPc) + 1),
      why: 'Die kleine Sekunde ist das Kennzeichen von Phrygisch — sie klingt spanisch, nicht falsch.',
    });
  }
  /* Dur ohne kleine Septime: die mixolydische b7 ist der klassische
   * „Blues-/Rock-Farbton". Sie steht nicht in der Skala, ist aber über einem
   * Durakkord völlig gebräuchlich — deshalb als Farbe, nicht als Fehler. */
  if (has(4) && !has(10)) {
    out.push({
      midi: 60 + mod12(rootPc) + 10,
      name: `${noteToName(60 + mod12(rootPc) + 10)} (kleine Septime)`,
      why: 'Die kleine Septime über Dur macht den Klang mixolydisch: rockig, offen, ein bisschen schmutzig.',
    });
  }
  if (has(4) && !has(11)) {
    out.push({
      midi: 60 + mod12(rootPc) + 11,
      name: `${noteToName(60 + mod12(rootPc) + 11)} (große Septime)`,
      why: 'Als Durchgangston gespielt wirkt die große Septime jazzig; lang gehalten klingt sie scharf.',
    });
  }
  if (scaleId === 'minor' || scaleId === 'dorian') {
    out.push({
      midi: 60 + mod12(rootPc) + 9,
      name: `${noteToName(60 + mod12(rootPc) + 9)} (große Sexte)`,
      why: 'Die große Sexte in Moll macht den Klang dorisch — heller als Äolisch, ohne nach Dur zu kippen.',
    });
  }
  return out;
}

/**
 * Hinweise für die laufende Akkordfolge. Zu jedem Zeitpunkt (in Beats) wird
 * gesagt, welche Töne jetzt passen — abhängig vom aktuellen Akkord.
 */
export function hintForBeat(companion, beat, { octave = 4 } = {}) {
  if (!companion || !companion.chords.length) return null;
  const totalBeats = companion.totalBeats;
  const b = ((beat % totalBeats) + totalBeats) % totalBeats;
  const chord = companion.chords.find((c) => b >= c.startBeat && b < c.startBeat + c.beats) || companion.chords[0];
  const chordTones = chord.notes.map((n) => n + 12 * (octave - 3));
  const scaleTones = companion.scale.notes.filter((n) => n >= (octave + 1) * 12 && n < (octave + 2) * 12);
  const color = (companion.scale.color || []).map((c) => c.midi + 12 * (octave - 4));

  return {
    chord,
    chordTones,
    scaleTones,
    colorTones: color,
    /** Töne, die in diesem Moment am stärksten tragen: Akkordtöne. */
    best: chordTones,
    label: `${chord.label} (${chord.roman})`,
    note: 'Akkordtöne tragen am stärksten. Skalentöne dazwischen sind Durchgang — beides ist richtig.',
  };
}

/**
 * Variationen der Folge erzeugen — für „harmonische Variationen".
 *
 * Keine dieser Varianten ist „besser"; sie verschieben die Erwartung:
 *  substitute  ersetzt einen Akkord durch einen verwandten
 *  extend      macht aus dem Dreiklang einen Vierklang
 *  modal       tauscht die Skala (gleicher Grundton, andere Färbung)
 */
export function variation(companion, kind = 'extend') {
  if (!companion) return null;
  if (kind === 'substitute') {
    /* Typische Ersetzung: die Sexte statt der Tonika, oder ii statt IV. */
    const degrees = companion.progression.degrees.slice();
    const idx = degrees.findIndex((d) => d === 1);
    if (idx >= 0) degrees[idx] = 6;
    return {
      kind,
      label: 'Ersetzung: Tonika → Sexte',
      description: 'Die Sexte übernimmt die Rolle der Tonika. Der Klang wird weicher und weniger „zu Hause".',
      degrees,
      scaleId: companion.scale.id,
    };
  }
  if (kind === 'extend') {
    return {
      kind,
      label: 'Erweiterung: Dreiklänge → Septakkorde',
      description: 'Septimen fügen Spannung hinzu, die aufgelöst werden will. Der nächste Akkord wirkt dadurch stärker.',
      degrees: companion.progression.degrees.slice(),
      scaleId: companion.scale.id,
      sevenths: true,
    };
  }
  /* modal */
  const alt = companion.scale.id === 'major' ? 'lydian'
    : companion.scale.id === 'minor' ? 'dorian'
      : companion.scale.id === 'dorian' ? 'phrygian'
        : 'major';
  return {
    kind: 'modal',
    label: `Modus wechseln: ${(SCALES[alt] || SCALES.major).label}`,
    description: `Gleicher Grundton, andere Skala. ${(SCALES[alt] || SCALES.major).mood}.`,
    degrees: companion.progression.degrees.slice(),
    scaleId: alt,
  };
}

/**
 * Beschreibt eine Improvisation im Kontext der Begleitung — dieselbe Idee wie
 * in `learning.evaluateImprovisation`, aber mit Akkordbezug: Welche Noten
 * lagen auf welchem Akkord?
 */
export function analyseOverChords(notes, companion) {
  if (!companion || !notes || !notes.length) {
    return { empty: true, observations: ['Keine Noten — es gibt nichts zu beschreiben.'] };
  }
  /* Noten haben Zeiten in Sekunden; Beats = Sekunden * BPM / 60. */
  const beatsPerSec = companion.bpm / 60;
  const perChord = companion.chords.map((c) => ({ chord: c, notes: [] }));
  for (const n of notes) {
    if (!Number.isFinite(n.time)) continue;
    const beat = n.time * beatsPerSec;
    const b = ((beat % companion.totalBeats) + companion.totalBeats) % companion.totalBeats;
    const entry = perChord.find((p) => b >= p.chord.startBeat && b < p.chord.startBeat + p.chord.beats);
    if (entry) entry.notes.push(n);
  }

  const observations = [];
  for (const { chord, notes: ns } of perChord) {
    if (!ns.length) {
      observations.push(`Über ${chord.label} wurde nichts gespielt.`);
      continue;
    }
    const chordPcs = chord.notes.map((m) => mod12(m));
    const onChord = ns.filter((n) => chordPcs.includes(mod12(n.midi))).length;
    const rate = Math.round((onChord / ns.length) * 100);
    if (rate >= 70) observations.push(`Über ${chord.label}: ${rate} % Akkordtöne — sehr gefestigt.`);
    else if (rate >= 40) observations.push(`Über ${chord.label}: ${rate} % Akkordtöne, der Rest Durchgang — gut.`);
    else observations.push(`Über ${chord.label}: nur ${rate} % Akkordtöne — die Linie schwebt über dem Akkord. Das kann Absicht sein.`);
  }

  return {
    empty: false,
    perChord: perChord.map((p) => ({ label: p.chord.label, roman: p.chord.roman, notes: p.notes.length })),
    observations,
  };
}

export { pitchClassOf, chordNotes, CHORDS, keyLabel };
