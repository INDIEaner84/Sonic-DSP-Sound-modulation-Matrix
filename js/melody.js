/* Sonic DSP — Melodien: Erzeugen, Vergleichen, Bewerten
 * ----------------------------------------------------------------------------
 * Reine Funktionen. Kein DOM, kein Audio, keine Zeitquelle.
 *
 * Der Vergleich ist der Kern von Lernen, Rhythmus und Spiel. Er steht deshalb
 * genau einmal hier und wird von `rhythm.js` und `game.js` mitbenutzt.
 *
 * Grundregel: Verglichen wird auf **Pitch-Classes plus relativer Oktavlage**,
 * nicht auf absoluten MIDI-Nummern. Wer die richtige Melodie eine Oktave
 * tiefer spielt, hat die Aufgabe erfüllt — im Octave Duel ist das sogar die
 * Aufgabe. `octaveExact` meldet trotzdem, ob die absolute Lage stimmte.
 */

import {
  SCALES,
  scaleNotes,
  isMajorish,
  mod12,
  noteToName,
} from './theory.js';

/* ------------------------------------------------------------------ Zufall */

/**
 * Deterministischer Zufall (mulberry32) — gleicher Seed, gleiche Melodie.
 * Nötig, damit Tests reproduzierbar sind und eine Übung nach einem Reload
 * identisch ist.
 */
export function rng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ----------------------------------------------------- Schwierigkeitsprofile */

/**
 * Was ein Schwierigkeitsgrad (1–5) musikalisch bedeutet.
 *
 * `steps` = wie viele Noten, `range` = Ambitus in Skalenstufen, `leaps` =
 * erlaubte Sprünge (Anteil), `syncopation` = Anteil Noten auf schwachen
 * Zählzeiten, `rests` = Pausen möglich.
 */
export const DIFFICULTY = {
  1: { label: 'Sehr leicht', steps: 3, range: 3, leaps: 0, syncopation: 0, rests: false, rhythm: 1 },
  2: { label: 'Leicht', steps: 4, range: 4, leaps: 0.15, syncopation: 0, rests: false, rhythm: 2 },
  3: { label: 'Mittel', steps: 6, range: 5, leaps: 0.3, syncopation: 0.15, rests: true, rhythm: 2 },
  4: { label: 'Schwer', steps: 8, range: 7, leaps: 0.4, syncopation: 0.3, rests: true, rhythm: 4 },
  5: { label: 'Sehr schwer', steps: 10, range: 9, leaps: 0.5, syncopation: 0.45, rests: true, rhythm: 4 },
};

export const clampDifficulty = (d) => Math.max(1, Math.min(5, Math.round(Number(d) || 1)));

/* ------------------------------------------------------------ Melodie-Erzeugung */

/**
 * Erzeugt eine Melodie als Notenfolge relativer Skalenstufen.
 *
 * Rückgabe: { notes: [{ slot, degree, midi, dur }], slots }
 *  - `slot` ist die Position im Raster (0 … slots-1), `dur` in Slots.
 *  - `degree` ist 1-basiert (1 = Grundton), negativ = unter dem Grundton.
 *  - `midi` ist absolut, ausgehend von `rootMidi`.
 *
 * Warum Stufen und nicht absolute Noten: Eine Übung „in C-Dur" lässt sich
 * damit nach D-Dur transponieren, ohne die Melodie neu zu erfinden.
 */
export function generateMelody({
  seed = 1,
  difficulty = 2,
  scaleId = 'major',
  rootPc = 0,
  /* Ohne eigenes `rootMidi` wird der Grundton aus `rootPc` abgeleitet — sonst
   * gäbe es zwei Wahrheiten (Skala in A, Startton C) und die Melodie läge
   * außerhalb der Tonart. */
  rootMidi = 60 + mod12(rootPc),
  slots = 8,
  shape = 'stepwise',
  maxInterval = 0,
  /* Harte Obergrenze für den Ambitus in **Halbtönen** (0 = keine Grenze).
   * Nötig für das Octave Duel: dort spielt jeder in *einer* Oktave, also muss
   * die Aufgabe auch in eine Oktave passen. Ohne die Grenze erzeugte Stufe 5
   * Melodien mit bis zu 14 Halbtönen Spanne — die letzten Töne lagen dann
   * außerhalb der Spieleroktave und waren nicht erreichbar. */
  maxSpan = 0,
} = {}) {
  const level = clampDifficulty(difficulty);
  const profile = DIFFICULTY[level];
  const scale = SCALES[scaleId] || SCALES.major;
  const scaleLen = scale.steps.length;
  const rand = rng(seed);

  const count = Math.min(Math.max(2, profile.steps), Math.max(2, slots));
  const top = profile.range;
  const maxStep = maxInterval > 0 ? maxInterval : profile.leaps > rand() ? 3 : 2;

  const notes = [];
  let degree = 1 + Math.floor(rand() * Math.min(3, top));
  let slot = 0;
  /* Richtungsgedächtnis: eine Melodie, die bei jedem Ton die Richtung wechselt,
   * klingt wie ein Pendel. Mit Momentum bleibt sie melodisch. */
  let dir = rand() < 0.5 ? -1 : 1;
  let repeats = 0;

  for (let i = 0; i < count; i++) {
    if (i > 0) {
      if (rand() < 0.62) {
        /* Richtung beibehalten */
      } else {
        dir = -dir;
      }
      /* Sprünge sind die Ausnahme: 1 Stufe meist, größere Sprünge selten und
       * nur, wenn das Profil sie erlaubt. */
      const r = rand();
      let step = 1;
      if (profile.leaps > 0 && r < profile.leaps) step = 2 + Math.floor(rand() * Math.max(1, Math.min(2, maxStep - 1)));
      let next = degree + dir * step;

      /* Statt am Rand zu reflektieren (das erzeugt Pendeln zwischen zwei
       * Tönen) wird bei Überschreitung an eine andere Stelle der Skala
       * gesprungen. Eine Melodie soll wandern, nicht schaukeln. */
      if (next < 1 || next > top) {
        next = 1 + Math.floor(rand() * top);
        if (next === degree) next = degree > top / 2 ? top : 1;
        dir = next > degree ? 1 : -1;
      }

      /* Dreimal derselbe Ton ist keine Melodie — dann erzwingt ein Schritt. */
      if (next === degree) {
        repeats += 1;
        if (repeats >= 2) {
          next = degree + (degree >= top ? -1 : 1);
          dir = next > degree ? 1 : -1;
          repeats = 0;
        }
      } else {
        repeats = 0;
      }
      degree = next;
    }

    /* Pausen: nur auf schwachen Positionen und nur, wenn das Profil sie erlaubt.
     * Eine Pause am Anfang würde die Aufgabe unklar machen. */
    const isRest = profile.rests && i > 0 && i < count - 1 && rand() < 0.12;

    if (!isRest) {
      const midi = degreeMidi(degree, rootPc, rootMidi, scale);
      /* Ambitus-Grenze: eine Note, die nicht mehr in die erlaubte Spanne passt,
       * wird auf die nächstgelegene Stufe *innerhalb* der Grenze gelegt — nicht
       * abgeschnitten, sonst entstünde eine Tonwiederholung, die wie ein Fehler
       * klingt. */
      let finalMidi = midi;
      if (maxSpan > 0 && (midi < rootMidi || midi > rootMidi + maxSpan)) {
        let d = degree;
        const step = midi > rootMidi + maxSpan ? -1 : 1;
        while (d + step >= 1 && (finalMidi < rootMidi || finalMidi > rootMidi + maxSpan)) {
          d += step;
          finalMidi = degreeMidi(d, rootPc, rootMidi, scale);
        }
        degree = d;
      }
      notes.push({
        slot,
        degree,
        midi: finalMidi,
        dur: 1,
      });
    }
    slot += 1;
  }

  /* Längere Noten: die letzte Note hält, damit die Melodie nicht abgeschnitten
   * wirkt. Auf höheren Stufen zusätzlich gelegentlich eine halbe Note. */
  if (notes.length) notes[notes.length - 1].dur = 2;
  if (profile.rhythm > 2) {
    for (let i = 1; i < notes.length - 1; i++) {
      if (rand() < 0.18) notes[i].dur = 2;
    }
  }

  return { notes, slots: Math.max(slots, slot), rootMidi, rootPc, scaleId, difficulty: level, seed };
}

/** Skalenstufe (1-basiert, kann unter 1 liegen) → MIDI-Note. */
export function degreeMidi(degree, rootPc, rootMidi, scale) {
  const steps = scale.steps;
  const idx = degree - 1;
  const oct = Math.floor(idx / steps.length);
  const rem = ((idx % steps.length) + steps.length) % steps.length;
  const base = rootMidi - mod12(rootMidi - mod12(rootPc)) + mod12(rootPc);
  /* rootMidi ist bereits die absolute Note; die Rechnung verschiebt nur um
   * Skalenstufen, damit z. B. Stufe 8 die Oktave trifft. */
  return rootMidi + oct * 12 + steps[rem] - steps[0];
}

/* --------------------------------------------------------------- Vergleichen */

export const DEFAULT_TOLERANCE = {
  /** Timing-Fenster in Sekunden, innerhalb dessen eine Note „an der richtigen Stelle" ist. */
  timing: 0.25,
  /** Ab hier gilt die Note als klar daneben (Punktabzug). */
  timingHard: 0.4,
  /** Maximale Abweichung in Halbtönen, die noch als „fast richtig" gilt. */
  pitch: 1,
  /** Suchfenster für die Zuordnung erwartet↔gespielt. Außerhalb: „verpasst". */
  window: 0.64,
};

/**
 * Vergleicht gespielte Noten mit erwarteten.
 *
 * `played`   : [{ midi, time }]  time in Sekunden (Audio-Zeit oder beliebige
 *              Basis — Hauptsache gleiche Basis wie `expected`)
 * `expected` : [{ midi, time }]
 *
 * Bewertungsschritte:
 *  1. Jede erwartete Note sucht die zeitlich nächste unbenutzte gespielte Note.
 *  2. Stimmt die Pitch-Class → richtig; stimmt die absolute Note, gibt es
 *     zusätzlich `octaveExact`.
 *  3. Stimmt sie nicht, aber ist nur 1 Halbton daneben → „knapp daneben".
 *  4. Zeitdifferenz entscheidet über `timingOk`.
 *
 * Ergebnis enthält pro Note ein Urteil und Summen. Alles nachvollziehbar: die
 * Rohdaten (Deltas) bleiben erhalten, damit die UI sie zeigen kann.
 */
export function matchNotes(played, expected, { tolerance = DEFAULT_TOLERANCE, pitchClassOnly = true } = {}) {
  const window = tolerance.window ?? tolerance.timingHard * 1.6;
  const n = expected.length;
  const m = played.length;

  /* Kostenmodell (bewusst relativ, nicht in Sekunden absolut):
   *  - richtige Pitch-Class: 0
   *  - ≤ `tolerance.pitch` Halbtöne daneben: 0.2
   *  - falscher Ton: 0.45 + bis 0.5 für die Zeitferne
   *  - erwartete Note auslassen (missing): 0.8
   *  - gespielte Note nicht zuordnen (extra): 0.4
   *  Ein falscher Ton an der richtigen Stelle (≤0.95) ist damit billiger als
   *  „nichts gespielt" (1.2) — aber ein *richtiger* Ton an der falschen Stelle
   *  bleibt ausgeschlossen, weil Zuordnungen nur vorwärts laufen dürfen. */
  const SKIP_EXPECTED = 0.8;
  const SKIP_PLAYED = 0.4;

  const pairCost = (i, j) => {
    const want = expected[i];
    const got = played[j];
    const dt = Math.abs(got.time - want.time);
    if (dt > window) return Infinity;
    const pcMatch = pitchClassOnly ? mod12(got.midi) === mod12(want.midi) : got.midi === want.midi;
    const semi = Math.abs(got.midi - want.midi);
    const pitchCost = pcMatch ? 0 : semi <= tolerance.pitch ? 0.2 : 0.45;
    return pitchCost + 0.5 * (dt / window);
  };

  /* Dynamische Programmierung: erwartete und gespielte Noten werden in ihrer
   * **zeitlichen Reihenfolge** gegeneinander ausgerichtet. Genau das erzwingt,
   * dass dieselben Töne in falscher Reihenfolge als Fehler zählen und nicht
   * über Kreuz als „richtig, nur spät" durchgehen. */
  const INF = Infinity;
  const cost = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(INF));
  cost[0][0] = 0;
  for (let i = 1; i <= n; i++) cost[i][0] = cost[i - 1][0] + SKIP_EXPECTED;
  for (let j = 1; j <= m; j++) cost[0][j] = cost[0][j - 1] + SKIP_PLAYED;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const diag = cost[i - 1][j - 1] + pairCost(i - 1, j - 1);
      const skipE = cost[i - 1][j] + SKIP_EXPECTED;
      const skipP = cost[i][j - 1] + SKIP_PLAYED;
      cost[i][j] = Math.min(diag, skipE, skipP);
    }
  }

  /* Rückwärtsweg: pro erwarteter Note festhalten, was ihr zugeordnet wurde. */
  const assigned = new Array(n).fill(null);
  let extra = 0;
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0) {
      const c = pairCost(i - 1, j - 1);
      if (c !== INF && Math.abs(cost[i][j] - (cost[i - 1][j - 1] + c)) < 1e-9) {
        assigned[i - 1] = j - 1;
        i -= 1;
        j -= 1;
        continue;
      }
    }
    if (i > 0 && Math.abs(cost[i][j] - (cost[i - 1][j] + SKIP_EXPECTED)) < 1e-9) {
      i -= 1;
      continue;
    }
    /* gespielte Note ohne Partner */
    extra += 1;
    j -= 1;
  }

  const results = [];
  for (let k = 0; k < n; k++) {
    const want = expected[k];
    const pj = assigned[k];
    if (pj == null) {
      results.push({
        index: k,
        expected: want,
        played: null,
        verdict: 'missing',
        dt: null,
        dtSigned: null,
        semi: null,
        octaveExact: false,
      });
      continue;
    }
    const got = played[pj];
    const dt = Math.abs(got.time - want.time);
    const pcMatch = pitchClassOnly ? mod12(got.midi) === mod12(want.midi) : got.midi === want.midi;
    const semi = Math.abs(got.midi - want.midi);
    const timingOk = dt <= tolerance.timing;
    let verdict;
    if (pcMatch) {
      verdict = timingOk ? 'correct' : 'late';
    } else if (semi <= tolerance.pitch) {
      verdict = 'near';
    } else {
      verdict = 'wrong';
    }
    results.push({
      index: k,
      expected: want,
      played: got,
      verdict,
      dt,
      /* vorzeichenbehaftet: positiv = zu spät, negativ = zu früh */
      dtSigned: got.time - want.time,
      semi,
      octaveExact: got.midi === want.midi,
    });
  }

  const counts = { correct: 0, late: 0, near: 0, wrong: 0, missing: 0 };
  let timingSum = 0;
  let timingCount = 0;
  let timingMax = 0;
  let exactOctaves = 0;
  for (const r of results) {
    counts[r.verdict] += 1;
    if (r.dt != null) {
      timingSum += r.dt;
      timingCount += 1;
      timingMax = Math.max(timingMax, r.dt);
    }
    if (r.octaveExact) exactOctaves += 1;
  }

  const total = expected.length || 1;
  const hitCount = counts.correct + counts.late;
  return {
    results,
    counts,
    extra,
    total: expected.length,
    hitRate: hitCount / total,
    /** Trefferquote inkl. „fast richtig" — für weiche Fortschrittsanzeige. */
    nearRate: (hitCount + counts.near) / total,
    accuracy: hitCount / Math.max(1, played.length + counts.missing),
    /* Die erwarteten Noten mitgeben: die Wertung braucht sie, um die
     * Soll-Dauer einer Aufgabe zu kennen (Tempobonus im Speed-Modus). Ohne
     * sie wäre „schnell gespielt" nicht von „im vorgegebenen Tempo gespielt"
     * zu unterscheiden. */
    expected,
    meanTimingError: timingCount ? timingSum / timingCount : null,
    maxTimingError: timingCount ? timingMax : null,
    exactOctaves,
    octaveExactRate: results.length ? exactOctaves / results.length : 0,
    tolerance,
  };
}

/**
 * Konstanz über mehrere Abschnitte: Wie stark streuen die mittleren
 * Timing-Fehler? Ein Spieler, der gleichmäßig 40 ms zu spät ist, ist
 * konstanter als einer, der zwischen −20 und +120 ms pendelt.
 *
 * Rückgabe: { mean, spread, verdict, sections: number[] }
 */
export function timingConsistency(sections) {
  const values = sections.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (values.length < 2) return { mean: values[0] ?? null, spread: null, verdict: 'zu wenig Daten', sections: values };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  const spread = Math.sqrt(variance);
  let verdict;
  if (spread < 0.012) verdict = 'sehr konstant';
  else if (spread < 0.03) verdict = 'konstant';
  else if (spread < 0.06) verdict = 'leicht schwankend';
  else verdict = 'unregelmäßig';
  return { mean, spread, verdict, sections: values };
}

/* ---------------------------------------------------------------- Hilfsmittel */

/** Erwartete Noten aus einem Melodieobjekt (für Vergleiche). */
export function expectedFromMelody(melody, { slotSeconds = 0.5, startTime = 0 } = {}) {
  return melody.notes.map((n) => ({ midi: n.midi, time: startTime + n.slot * slotSeconds, dur: n.dur * slotSeconds }));
}

/** Lesbare Notenfolge für Anzeige/Report: "C4 E4 G4". */
export const melodyLabel = (notes) => notes.map((n) => noteToName(n.midi ?? n)).join(' ');

/**
 * Transposition einer Melodie in eine andere Oktave — die Kernoperation des
 * Octave Duel. `octaves` darf negativ sein.
 */
export function transpose(notes, octaves) {
  const shift = Math.round(octaves) * 12;
  return notes.map((n) => ({ ...n, midi: n.midi + shift }));
}

/** Tonika-Dreiklang als Hilfe („welche Töne passen sicher"). */
export function tonicTriad(rootPc, scaleId, octave = 4) {
  const major = isMajorish(scaleId);
  const base = (octave + 1) * 12 + mod12(rootPc);
  return [base, base + (major ? 4 : 3), base + 7];
}

export { scaleNotes };
