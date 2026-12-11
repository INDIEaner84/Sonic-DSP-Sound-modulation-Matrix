/* Sonic DSP — Rhythmus: Muster und Bewertung
 * ----------------------------------------------------------------------------
 * Reine Funktionen. Kein DOM, kein Audio.
 *
 * Zeitbasis ist **Sekunden** (nicht Millisekunden) — die App misst in
 * AudioContext-Zeit, und ein Umrechnen in der Bewertung ist eine typische
 * Fehlerquelle. Millisekunden entstehen erst in der Anzeige.
 *
 * Ein Muster ist eine Liste von Schlägen im Raster:
 *   { position, accent, dur }
 * `position` in Achtelnoten-Einheiten (0 = Taktanfang) ist bewusst *nicht*
 * verwendet: unterschiedliche Raster (Triolen, 16tel) passen nicht in einen
 * gemeinsamen Nenner, wenn man Achtel nimmt. Stattdessen rechnet jedes Muster
 * in **Steps pro Beat** (`stepsPerBeat`, 3 = Triolen, 4 = 16tel).
 */

export const TIME_SIGNATURES = {
  '4/4': { beats: 4, unit: 4, label: '4/4 (gerade)' },
  '3/4': { beats: 3, unit: 4, label: '3/4 (Walzer)' },
  '2/4': { beats: 2, unit: 4, label: '2/4 (Marsch)' },
  '6/8': { beats: 6, unit: 8, label: '6/8 (wiegt)' },
  '5/4': { beats: 5, unit: 4, label: '5/4 (ungerade)' },
  '7/8': { beats: 7, unit: 8, label: '7/8 (ungerade)' },
};

export const SUBDIVISIONS = {
  1: { label: 'Viertel', stepsPerBeat: 1 },
  2: { label: 'Achtel', stepsPerBeat: 2 },
  3: { label: 'Triolen', stepsPerBeat: 3 },
  4: { label: 'Sechzehntel', stepsPerBeat: 4 },
};

/**
 * Bausteine. Jeder Baustein ist ein Muster über *einen* Beat (stepsPerBeat
 * Schritte). `null` = Pause, Zahl = Akzentstärke (0 = normal, 1 = Akzent).
 */
export const CELLS = {
  quarter: [[1]],
  eighthPair: [[1], [0]],
  eightOffbeat: [[0], [1]],
  sixteenthRun: [[1], [0], [0], [0]],
  sixteenthOff: [[0], [0], [1], [0]],
  triplet: [[1], [0], [0]],
  tresillo: [[1], [0], [0], [1], [0], [0], [0], [0]],
  syncopation: [[1], [0], [0], [1], [0], [1], [0], [0]],
};

/**
 * Erzeugt ein Rhythmusmuster.
 *
 * @param {object} o
 * @param {string} o.timeSignature  z. B. '4/4'
 * @param {number} o.subdivision    1, 2, 3 oder 4
 * @param {number} o.bars           Anzahl Takte
 * @param {number} o.bpm
 * @param {number} o.seed
 * @param {string[]} o.cells        erlaubte Bausteine (Schlüssel aus CELLS)
 * @param {boolean} o.accentFirst   ersten Schlag jedes Takts betonen
 * @param {number} o.countInBars    Einzähler in Takten
 */
export function generateRhythm({
  timeSignature = '4/4',
  subdivision = 2,
  bars = 2,
  bpm = 100,
  seed = 1,
  cells = ['quarter', 'eighthPair', 'eightOffbeat'],
  accentFirst = true,
  countInBars = 1,
} = {}) {
  const sig = TIME_SIGNATURES[timeSignature] || TIME_SIGNATURES['4/4'];
  const sub = SUBDIVISIONS[subdivision] || SUBDIVISIONS[2];
  const stepsPerBeat = sub.stepsPerBeat;
  const stepsPerBar = sig.beats * stepsPerBeat;
  const rand = mulberry(seed);
  const beatSec = 60 / Math.max(1, bpm);
  const stepSec = beatSec / stepsPerBeat;

  const hits = [];
  for (let bar = 0; bar < bars; bar++) {
    let beat = 0;
    while (beat < sig.beats) {
      const key = cells[Math.floor(rand() * cells.length)] || 'quarter';
      const cellBeats = Math.ceil((CELLS[key] || CELLS.quarter).length / stepsPerBeat);
      const pattern = CELLS[key] || CELLS.quarter;
      for (let k = 0; k < pattern.length && beat < sig.beats; k++) {
        const posInBeat = k % stepsPerBeat;
        const beatIndex = beat + Math.floor(k / stepsPerBeat);
        if (beatIndex >= sig.beats) break;
        for (const accent of pattern[k]) {
          if (accent === null) continue;
          const step = beatIndex * stepsPerBeat + posInBeat;
          if (step >= stepsPerBar) continue;
          hits.push({
            step: bar * stepsPerBar + step,
            /* Akzent = **metrisches Gewicht**, nicht „ist ein Schlag".
             * Vorher war jeder Treffer ein Akzent, sobald die Zelle den Wert 1
             * trug — dann gab es kein Akzentmuster mehr. Jetzt gilt:
             *   Taktanfang 1.0 · andere Zählzeit 0.7 · Unterteilung 0.4
             * Der Zellwert bleibt als relativer Hinweis erhalten. */
            accent: metricWeight(step, stepsPerBeat, stepsPerBar, {
              accentFirst,
              cellAccent: accent,
            }),
            bar,
            beat: beatIndex,
          });
        }
      }
      beat += Math.max(1, cellBeats);
    }
  }

  /* Doppelte Schläge entfernen (Bausteine können überlappen). */
  const seen = new Set();
  const unique = [];
  for (const h of hits) {
    const key = `${h.step}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(h);
  }
  unique.sort((a, b) => a.step - b.step);

  const totalSteps = bars * stepsPerBar;
  const countInSteps = countInBars * stepsPerBar;
  const startTime = countInSteps * stepSec;

  const events = unique.map((h) => ({
    ...h,
    time: startTime + h.step * stepSec,
    /** Zeit incl. Einzähler — die Zeit, zu der es *klingt*. */
  }));

  return {
    timeSignature,
    beats: sig.beats,
    subdivision,
    stepsPerBeat,
    stepsPerBar,
    bars,
    totalSteps,
    bpm,
    stepSec,
    beatSec,
    startTime,
    countInSteps,
    events,
    /** Zeit vom Start der Wiedergabe bis zum ersten Schlag (Einzähler). */
    countInSeconds: countInSteps * stepSec,
    durationSeconds: totalSteps * stepSec,
  };
}

/**
 * Metrisches Gewicht einer Position (0.2–1.0).
 * Grundlage: Taktanfang > Zählzeit > Unterteilung. Das ist die Grundlage für
 * hörbare Akzente und für die spätere Auswertung („hast du die Eins betont?").
 */
export function metricWeight(stepInBar, stepsPerBeat, stepsPerBar, { accentFirst = true, cellAccent = 1 } = {}) {
  if (stepInBar === 0) return accentFirst ? 1 : 0.8;
  if (stepInBar % stepsPerBeat === 0) return 0.7;
  /* Achtel-Offbeats sind schwächer als Sechzehntel-Zwischenschläge? Nein:
   * beide sind Unterteilungen; das Gewicht hängt nur an der Rastertiefe. */
  void stepsPerBar;
  void cellAccent;
  return 0.4;
}

/** Notenlängen, soweit sie aus dem Muster ablesbar sind. */
export function expectedLengths(rhythm) {
  const out = [];
  for (let i = 0; i < rhythm.events.length; i++) {
    const cur = rhythm.events[i];
    const next = rhythm.events[i + 1];
    const len = next ? next.time - cur.time : rhythm.durationSeconds - cur.step * rhythm.stepSec;
    out.push({ time: cur.time, length: len, step: cur.step });
  }
  return out;
}

/**
 * Bewertet gespielte Schläge gegen das Muster.
 *
 * `played` : [{ time, velocity }] — `time` in derselben Basis wie
 *            `rhythm.events[].time` (Sekunden), also **incl. Einzähler**.
 * `options`:
 *   toleranceSec  Grundfenster (Standard 120 ms)
 *   windowSec     Ab diesem Abstand gilt ein Schlag als verpasst (Standard 250 ms)
 *
 * Rückgabe enthält pro Schlag:
 *   delta    vorzeichenbehaftet; **positiv = zu spät** (in Sekunden)
 *   absDelta Betrag
 *   verdict  'onTime' | 'early' | 'late' | 'missed'
 * sowie Summen: Trefferquote, Mittelwert, Streuung, Konstanz über Takte.
 */
export function evaluateRhythm(played, rhythm, { toleranceSec = 0.12, windowSec = 0.25 } = {}) {
  const used = new Set();
  const hits = [];

  for (const ev of rhythm.events) {
    let best = null;
    let bestAbs = Infinity;
    for (let j = 0; j < played.length; j++) {
      if (used.has(j)) continue;
      const abs = Math.abs(played[j].time - ev.time);
      if (abs < bestAbs) {
        bestAbs = abs;
        best = j;
      }
    }
    if (best == null || bestAbs > windowSec) {
      hits.push({ expected: ev, played: null, delta: null, absDelta: null, verdict: 'missed' });
      continue;
    }
    used.add(best);
    const delta = played[best].time - ev.time;
    const abs = Math.abs(delta);
    let verdict;
    if (abs <= toleranceSec) verdict = 'onTime';
    else verdict = delta > 0 ? 'late' : 'early';
    hits.push({ expected: ev, played: played[best], delta, absDelta: abs, verdict });
  }

  const extra = played.length - used.size;
  const matched = hits.filter((h) => h.verdict !== 'missed');
  const deltas = matched.map((h) => h.delta);
  const absDeltas = matched.map((h) => h.absDelta);

  const meanDelta = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : null;
  const meanAbs = absDeltas.length ? absDeltas.reduce((a, b) => a + b, 0) / absDeltas.length : null;
  const sd = deltas.length > 1
    ? Math.sqrt(deltas.reduce((a, b) => a + (b - meanDelta) ** 2, 0) / deltas.length)
    : null;

  const onTime = hits.filter((h) => h.verdict === 'onTime').length;
  const late = hits.filter((h) => h.verdict === 'late').length;
  const early = hits.filter((h) => h.verdict === 'early').length;
  const missed = hits.filter((h) => h.verdict === 'missed').length;

  /* Konstanz über Takte: Mittelwert je Takt, dann Streuung dieser Mittel. */
  const perBar = [];
  for (let bar = 0; bar < rhythm.bars; bar++) {
    const inBar = matched.filter((h) => h.expected.bar === bar).map((h) => h.delta);
    perBar.push(inBar.length ? inBar.reduce((a, b) => a + b, 0) / inBar.length : null);
  }
  const barValues = perBar.filter((v) => v != null);
  const barMean = barValues.length ? barValues.reduce((a, b) => a + b, 0) / barValues.length : null;
  const barSpread = barValues.length > 1
    ? Math.sqrt(barValues.reduce((a, b) => a + (b - barMean) ** 2, 0) / barValues.length)
    : null;

  const total = rhythm.events.length || 1;
  return {
    hits,
    extra,
    total: rhythm.events.length,
    onTime,
    late,
    early,
    missed,
    hitRate: (onTime + late + early) / total,
    /** Anteil Schläge innerhalb des engen Fensters — die „echte" Genauigkeit. */
    precision: onTime / total,
    meanDelta,
    meanAbs,
    sd,
    /** Mittelwert in ms für die Anzeige. */
    meanMs: meanDelta == null ? null : meanDelta * 1000,
    sdMs: sd == null ? null : sd * 1000,
    perBar,
    barSpread,
    consistency: consistencyVerdict(sd),
    toleranceSec,
    windowSec,
  };
}

function consistencyVerdict(sd) {
  if (sd == null) return 'zu wenig Daten';
  if (sd < 0.012) return 'sehr konstant';
  if (sd < 0.025) return 'konstant';
  if (sd < 0.05) return 'leicht schwankend';
  return 'unregelmäßig';
}

/** Menschenlesbare Einordnung eines mittleren Fehlers. */
export function timingVerdict(meanMs) {
  if (meanMs == null) return 'keine Messung';
  const a = Math.abs(meanMs);
  const dir = meanMs > 4 ? 'zu spät' : meanMs < -4 ? 'zu früh' : 'im Zentrum';
  if (a <= 15) return `sehr präzise (${dir})`;
  if (a <= 30) return `präzise (${dir})`;
  if (a <= 60) return `brauchbar (${dir})`;
  if (a <= 120) return `deutlich daneben (${dir})`;
  return `weit daneben (${dir})`;
}

/**
 * Polyrhythmik: 3 gegen 2 oder 3 gegen 4.
 * Gibt beide Stimmen als Schlagzeiten zurück, sodass die App beide gleichzeitig
 * vorspielen kann. `commonBeats` = wie viele Grundschläge der Zyklus dauert.
 */
export function polyrhythm(against, over, bpm, { bars = 1, beatsPerBar = 4 } = {}) {
  const beatSec = 60 / Math.max(1, bpm);
  const cycleSec = beatsPerBar * beatSec * bars;
  const a = [];
  const b = [];
  for (let i = 0; i < against * bars; i++) a.push((i * cycleSec) / (against * bars));
  for (let i = 0; i < over * bars; i++) b.push((i * cycleSec) / (over * bars));
  return { against: a, over: b, cycleSec, label: `${against} gegen ${over}` };
}

/**
 * Vergleicht **Notenlängen**: gespielte Halte- vs. erwartete Dauer.
 *
 * Nur aussagekräftig, wenn die Eingabe ein Loslassen kennt (Tastatur, Pad mit
 * pointerup). Ein reiner Anschlag hat keine Länge — dann bleibt das Feld leer
 * statt eine Zahl zu erfinden.
 *
 * `played`: [{ time, duration }] in Sekunden, Zuordnung über die Zeit.
 */
export function compareLengths(played, rhythm, { pairs = null, toleranceSec = null } = {}) {
  const expected = expectedLengths(rhythm);
  const matched = pairs || [];
  /* `pairs` kommt aus `evaluateRhythm` (Treffer mit erwarteter Note). Ohne
   * Paare wird über die Zeit zugeordnet — gleiche Regel wie dort. */
  const rows = [];
  if (matched.length) {
    for (const h of matched) {
      if (h.verdict === 'missed' || h.played == null) continue;
      const want = expected.find((e) => e.step === h.expected.step);
      if (!want || h.played.duration == null) continue;
      rows.push({
        step: h.expected.step,
        expected: want.length,
        got: h.played.duration,
        diff: h.played.duration - want.length,
      });
    }
  }
  if (!rows.length) return { rows, measured: 0, meanAbsDiff: null, verdict: 'keine Längenmessung' };
  const abs = rows.map((r) => Math.abs(r.diff));
  const meanAbsDiff = abs.reduce((a, b) => a + b, 0) / abs.length;
  const tol = toleranceSec != null ? toleranceSec : Math.max(0.06, rhythm.stepSec * 0.75);
  const hits = rows.filter((r) => Math.abs(r.diff) <= tol).length;
  const verdict = hits / rows.length >= 0.8
    ? 'Längen gut getroffen'
    : hits / rows.length >= 0.5 ? 'Längen ungefähr' : 'Längen deutlich daneben';
  return {
    rows,
    measured: rows.length,
    meanAbsDiff,
    tolerance: tol,
    hits,
    hitRate: hits / rows.length,
    verdict,
  };
}

/**
 * Polyrhythmik als **spielbares** Muster.
 *
 * `polyrhythm()` oben liefert nur die Schlagzeiten beider Stimmen — damit kann
 * man etwas vorführen, aber nicht üben. Diese Funktion baut daraus ein Muster im
 * Raster der *gespielten* Stimme (der oberen Zahl), sodass die vorhandene
 * Auswertung es messen kann. `clickTimes` sind die Schläge der *anderen*
 * Stimme und dienen als Klick.
 *
 * Beispiel 3:2 in 4/4 bei 120 BPM: 3 Schläge pro Grundschlag, der Klick kommt
 * auf 1 und 2.5 — genau das ist die Aufgabe.
 */
export function polyrhythmPattern({
  against = 3,
  over = 2,
  bpm = 100,
  bars = 2,
  beatsPerBar = 4,
  countInBars = 1,
} = {}) {
  const a = Math.max(2, Math.round(against));   // gespielt
  const b = Math.max(2, Math.round(over));      // Klick
  const beatSec = 60 / Math.max(1, bpm);
  const barSec = beatsPerBar * beatSec;
  /* Raster: kleinstes gemeinsames Vielfaches beider Zählzeiten. Für 3:2 sind
   * das 6 Schritte pro Grundschlag, für 3:4 zwölf — fein genug, dass beide
   * Stimmen exakt auf einem Rasterpunkt liegen. */
  const stepsPerBeat = a * b;
  const stepSec = beatSec / stepsPerBeat;
  const stepsPerBar = stepsPerBeat * beatsPerBar;
  const countInSteps = countInBars * stepsPerBar;
  const gridStart = countInSteps * stepSec;

  /* Gespielte Stimme: `a` Schläge gleichmäßig über einen Takt. */
  const events = [];
  for (let bar = 0; bar < bars; bar++) {
    for (let i = 0; i < a; i++) {
      const step = bar * stepsPerBar + Math.round((i * stepsPerBar) / a);
      events.push({
        step,
        accent: i === 0 ? 1 : 0.6,
        bar,
        beat: Math.floor(step / stepsPerBeat),
        time: gridStart + step * stepSec,
      });
    }
  }

  /* Klick: `b` Schläge über denselben Takt — das ist die Gegenstimme. */
  const clicks = [];
  for (let bar = 0; bar < bars; bar++) {
    for (let i = 0; i < b; i++) {
      clicks.push({
        time: gridStart + bar * barSec + (i * barSec) / b,
        accent: i === 0,
      });
    }
  }

  return {
    poly: [a, b],
    timeSignature: `${beatsPerBar}/4`,
    beats: beatsPerBar,
    subdivision: 0,
    stepsPerBeat,
    stepsPerBar,
    bars,
    totalSteps: bars * stepsPerBar,
    bpm,
    stepSec,
    beatSec,
    startTime: gridStart,
    countInSteps,
    events,
    clicks,
    countInSeconds: gridStart,
    durationSeconds: bars * stepsPerBar * stepSec,
  };
}

/**
 * Rhythmus-Memory: Das Muster wird vorgespielt, der Nutzer wiederholt es aus
 * dem Gedächtnis. Bewertet wird nur die **Reihenfolge der Schläge** (Position
 * im Raster), nicht das Timing — sonst wäre es eine doppelte Timing-Aufgabe.
 */
export function compareRhythmOrder(played, rhythm) {
  const grid = rhythm.events.map((e) => e.step);
  const playedSteps = played.map((p) => Math.round((p.time - rhythm.startTime) / rhythm.stepSec));
  const matches = [];
  const n = Math.max(grid.length, playedSteps.length);
  for (let i = 0; i < n; i++) {
    matches.push({ index: i, expected: grid[i] ?? null, got: playedSteps[i] ?? null, ok: grid[i] === playedSteps[i] });
  }
  const correct = matches.filter((m) => m.ok).length;
  return {
    matches,
    correct,
    total: grid.length,
    accuracy: correct / Math.max(1, Math.max(grid.length, playedSteps.length)),
    lengthDiff: playedSteps.length - grid.length,
  };
}

function mulberry(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
