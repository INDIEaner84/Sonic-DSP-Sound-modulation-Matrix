/* ============================================================================
 * Indieaner Mastering Studio — Music Intelligence & Composition Analysis (MICA)
 * ----------------------------------------------------------------------------
 * Deterministische Musikanalyse ohne KI/ML:
 *   - Onset-Erkennung (spectral flux) + Beat-Tracking (Autokorrelation)
 *   - Tempo-Hypothesen (inkl. halbes/doppeltes Tempo) mit Konfidenz
 *   - Chroma-Analyse (FFT-Bins → Tonklassen), Tonartschätzung
 *     (Krumhansl-Schmuckler-Profile, publizierte Forschungskonstanten)
 *   - Akkordschätzung per Template-Matching (mehrere Kandidaten + Konfidenz)
 *   - Songstruktur: Self-Similarity, Novelty, neutrale Abschnittslabels
 *   - Klangquellen-Hypothesen (regelbasiert, explizit als Hypothese)
 *   - Klangcharakter-Profil (Achsen aus Messwerten)
 *
 * Alle Ergebnisse sind Schätzungen mit dokumentierter Konfidenz —
 * keine behaupteten Fakten. Bei unzuverlässigen Daten wird "unbekannt"
 * zurückgegeben statt geraten.
 * ========================================================================== */

import { fftMagnitude, hannWindow, mixToMono, percentile } from './analysis.js';
import { clamp } from './dsp-core.js';

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/* ------------------------------------------------------------- STFT-Basis */

const FFT_SIZE = 2048;
const HOP = 512;

/**
 * STFT-Magnituden (Mono). Gibt { frames: Float64Array[], hopSec, frameCount }.
 * frames[i] hat FFT_SIZE/2+1 Bins.
 */
export function computeStft(mono, sampleRate) {
  const win = hannWindow(FFT_SIZE);
  const frames = [];
  for (let start = 0; start + FFT_SIZE <= mono.length; start += HOP) {
    const frame = new Float32Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) frame[i] = mono[start + i] * win[i];
    frames.push(fftMagnitude(frame));
  }
  return {
    frames, hopSec: HOP / sampleRate, binHz: sampleRate / FFT_SIZE,
    frameCount: frames.length, fftSize: FFT_SIZE, hop: HOP, mono,
  };
}

/* ------------------------------------------------------------ Onset/Tempo */

/**
 * Onset-Hüllkurve (Kombination aus Energie-Sprung und spektralem Fluss).
 *
 * Wichtig für die Aussagekraft: Die Hüllkurve ist NICHT auf ihr Maximum
 * normiert, sondern behält eine absolute Bedeutung ("Anteil der lautesten
 * Frame-Energie, um den die Energie springt"). Dadurch erzeugt ein
 * stationärer Sinus praktisch keine Onsets, ein Anschlag dagegen klar.
 *
 *   E[i]     = Σ_k |X_k| (Frame-Energie-Proxy)
 *   jump[i]  = max(0, E[i] − E[i−1]) / max(E)      → 0..1
 *   flux[i]  = Σ_k max(0, |X_k|/E[i] − |X_k'|/E[i−1])   (normiertes Spektrum)
 *   env[i]   = 0.7·jump[i] + 0.3·flux[i]
 */
export function onsetEnvelope(stft) {
  const { frames } = stft;
  const n = frames.length;
  const env = new Float32Array(Math.max(0, n - 1));
  if (n < 2) return env;
  const energy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let k = 0; k < frames[i].length; k++) e += frames[i][k];
    energy[i] = e;
  }
  let maxE = 0;
  for (let i = 0; i < n; i++) if (energy[i] > maxE) maxE = energy[i];
  if (maxE <= 0) return env;
  for (let i = 1; i < n; i++) {
    const jump = Math.max(0, energy[i] - energy[i - 1]) / maxE;
    let flux = 0;
    const prev = frames[i - 1], cur = frames[i];
    const ep = energy[i - 1] > 1e-12 ? energy[i - 1] : 1;
    const ec = energy[i] > 1e-12 ? energy[i] : 1;
    for (let k = 0; k < cur.length; k++) {
      const d = cur[k] / ec - prev[k] / ep;
      if (d > 0) flux += d;
    }
    env[i - 1] = 0.7 * jump + 0.3 * flux;
  }
  return env;
}

/**
 * Onset-Zeiten (Sekunden) per Peak-Picking auf der Hüllkurve.
 * `threshold` ist eine absolute Schwelle auf der (nicht normierten)
 * Hüllkurve: ein Onset muss einen Energie-Sprung von mindestens diesem
 * Anteil der lautesten Frame-Energie aufweisen.
 */
export function detectOnsets(env, hopSec, { threshold = 0.12, minGapSec = 0.08, relative = 0.3 } = {}) {
  const onsets = [];
  const minGap = Math.max(1, Math.round(minGapSec / hopSec));
  if (env.length < 3) return onsets;
  let peak = 0;
  for (let i = 0; i < env.length; i++) if (env[i] > peak) peak = env[i];
  const adaptive = Math.max(threshold, peak * relative);
  let last = -minGap;
  for (let i = 1; i < env.length - 1; i++) {
    if (env[i] > adaptive && env[i] >= env[i - 1] && env[i] >= env[i + 1] && i - last >= minGap) {
      onsets.push(i * hopSec);
      last = i;
    }
  }
  return onsets;
}

/**
 * Tempo-Schätzung per Autokorrelation der Onset-Hüllkurve.
 * Gibt bis zu 3 Hypothesen zurück (inkl. halbes/doppeltes Tempo),
 * sortiert nach Konfidenz.
 */
export function estimateTempo(env, hopSec) {
  const fps = 1 / hopSec;
  const minLag = Math.round(fps * 60 / 240); // 240 BPM
  const maxLag = Math.round(fps * 60 / 40);  // 40 BPM
  if (env.length < maxLag + 10) return { hypotheses: [], confidence: 0, method: 'Autokorrelation der Onset-Hüllkurve' };

  // Autokorrelation (normalisiert)
  const ac = new Float64Array(maxLag + 1);
  let energy = 0;
  for (let i = 0; i < env.length; i++) energy += env[i] * env[i];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0;
    for (let i = 0; i + lag < env.length; i++) s += env[i] * env[i + lag];
    ac[lag] = energy > 0 ? s / energy : 0;
  }
  // Lokale Maxima finden
  const peaks = [];
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1] && ac[lag] > 0.05) {
      peaks.push({ lag, value: ac[lag] });
    }
  }
  peaks.sort((a, b) => b.value - a.value);
  const hypotheses = [];
  const seen = new Set();
  for (const p of peaks) {
    const bpm = 60 / (p.lag * hopSec);
    const rounded = Math.round(bpm);
    if (seen.has(rounded)) continue;
    seen.add(rounded);
    // Konfidenz: relative Peakhöhe zum stärksten Peak
    const top = peaks[0] ? peaks[0].value : 1;
    hypotheses.push({ bpm: rounded, confidence: clamp(p.value / top, 0, 1), periodSec: p.lag * hopSec });
    if (hypotheses.length >= 3) break;
  }
  // Halbes/doppeltes Tempo als zusätzliche Hypothesen ergänzen (falls plausibel)
  if (hypotheses.length > 0) {
    const best = hypotheses[0].bpm;
    for (const cand of [best / 2, best * 2]) {
      const r = Math.round(cand);
      if (r >= 40 && r <= 240 && !seen.has(r)) {
        hypotheses.push({ bpm: r, confidence: hypotheses[0].confidence * 0.5, periodSec: 60 / r, derived: true });
      }
    }
  }
  hypotheses.sort((a, b) => b.confidence - a.confidence);
  const confidence = hypotheses.length > 0 ? hypotheses[0].confidence : 0;
  return { hypotheses: hypotheses.slice(0, 3), confidence, method: 'Autokorrelation der Onset-Hüllkurve (spectral flux)' };
}

/**
 * Beat-Grid: Beat-Phase über Kammfilter-Suche auf der Onset-Hüllkurve.
 * Gibt Beat-Zeiten (Sekunden) zurück.
 */
export function estimateBeats(env, hopSec, periodSec) {
  if (!periodSec || periodSec <= 0) return [];
  const periodFrames = Math.max(1, Math.round(periodSec / hopSec));
  let bestPhase = 0, bestScore = -1;
  for (let phase = 0; phase < periodFrames; phase++) {
    let score = 0;
    for (let i = phase; i < env.length; i += periodFrames) score += env[i];
    if (score > bestScore) { bestScore = score; bestPhase = phase; }
  }
  const beats = [];
  for (let i = bestPhase; i < env.length; i += periodFrames) beats.push(i * hopSec);
  return beats;
}

/* ------------------------------------------------------------------ Chroma */

/**
 * Chroma-Vektoren pro Frame (12 Tonklassen, C = 0).
 *
 * Kette pro Frame — jede Stufe behebt einen konkreten, gemessenen Fehler:
 *
 *  1. **Zero-Padding ×4** (`CHROMA_PAD`): Die STFT hat 2048 Punkte → 21,5 Hz
 *     Bin-Breite. Bei 165 Hz (E3) sind das 213 Cent — mehr als ein Ganzton.
 *     Ein reiner Sinus landete dadurch je nach Bin-Zentrum im Nachbar-Halbton
 *     (gemessen: E3+G3+B3 ergab B/D#/F# statt B/E/G). Mit ×4-Padding sind es
 *     56 Cent bei E3; zusammen mit der parabolischen Interpolation liegt der
 *     Fehler unter 5 Cent.
 *  2. **Prominenz-Filter** (`MIN_PROMINENCE_DB`): Nur echte Spektrallinien
 *     zählen — ein lokales Maximum muss sich ≥6 dB über das benachbarte Tal
 *     erheben. Hann-Fenster-Wulste zwischen zwei dicht liegenden Teiltönen
 *     (z. B. 172 Hz und 194 Hz) sind keine Linien und werden verworfen.
 *  3. **Parabolische Interpolation**: Frequenz auf Bruchteile eines Bins genau.
 *  4. **Oberton-Bereinigung**: Ein Peak, der nahezu exakt ein ganzzahliges
 *     Vielfaches (2–8×) eines stärkeren, tieferen Peaks ist, wird um den
 *     erwarteten Oberton-Anteil reduziert bzw. ganz verworfen. Ohne diesen
 *     Schritt kippt die Tonart bei Akkorden mit tiefen Grundtönen — z. B.
 *     110 Hz (A2) → 5. Oberton 550 Hz ≈ C#5, das dann als eigenständiger Ton
 *     gezählt wird.
 *  5. **Frequenzfenster 55 Hz–4 kHz**: darunter keine verwertbare Auflösung,
 *     darüber überwiegend Becken/Rauschen ohne Tonhöhe.
 *
 * Ergebnis: pro Frame auf Summe 1 normiert → tonale Verteilung, unabhängig
 * vom Pegel. Wird für Tonart, Akkorde und Struktur genutzt.
 */
const CHROMA_PAD = 4;
const CHROMA_MIN_HZ = 55;
const CHROMA_MAX_HZ = 4000;
const PEAK_SEARCH_BINS = 2;      // lokales Maximum über ±2 Bins
const PROMINENCE_BINS = 6;       // Tal-Suche über ±6 Bins
const MIN_PROMINENCE_DB = 10;    // Mindest-Tal-Tiefe einer echten Linie
const MIN_PEAK_FLOOR_DB = 30;    // max. 30 dB unter der stärksten Linie im Frame
const MAX_PEAKS_PER_FRAME = 24;
const CHROMA_STRIDE = 4;         // jeder 4. STFT-Rahmen (≈46 ms) genügt

/**
 * Nullaufgefüllte Neuberechnung der Magnitude eines STFT-Rahmens.
 * Die STFT speichert nur Magnituden (Phase wird für Onset/Tempo/Struktur
 * nicht gebraucht) — für Zero-Padding wird der Rahmen deshalb hier erneut
 * aus dem Signal gebildet, mit demselben Hann-Fenster wie die STFT.
 */
function paddedMagnitude(mono, start, win, pad) {
  const n = win.length;
  const buf = new Float32Array(n * pad);
  for (let i = 0; i < n; i++) buf[i] = mono[start + i] * win[i];
  return fftMagnitude(buf);
}

/**
 * Tonhöhen-Peaks eines Magnitudenspektrums, absteigend nach Magnitude.
 *
 * Ein Kandidat muss
 *  - lokales Maximum über ±`PEAK_SEARCH_BINS` Bins sein,
 *  - sich mindestens `minProminenceDb` über das tiefste Tal innerhalb von
 *    ±`PROMINENCE_BINS` Bins erheben (echte Spektrallinie statt Nebenkeule),
 *  - im Fenster 55 Hz–4 kHz liegen.
 * Die Frequenz wird parabolisch (log-Magnitude) auf Bruchteile eines Bins
 * interpoliert.
 */
export function spectralPeaks(mag, binHz, {
  minHz = CHROMA_MIN_HZ, maxHz = CHROMA_MAX_HZ,
  minProminenceDb = MIN_PROMINENCE_DB, maxPeaks = MAX_PEAKS_PER_FRAME,
  searchBins = PEAK_SEARCH_BINS, prominenceBins = PROMINENCE_BINS,
  floorDb = MIN_PEAK_FLOOR_DB,
} = {}) {
  const nBins = mag.length;
  const k0 = Math.max(prominenceBins + 1, Math.floor(minHz / binHz));
  const k1 = Math.min(nBins - prominenceBins - 2, Math.ceil(maxHz / binHz));
  const peaks = [];
  // Bezugsgröße für die absolute Mindesthöhe einer Linie (siehe unten)
  let maxMag = 0;
  for (let k = k0; k <= k1; k++) if (mag[k] > maxMag) maxMag = mag[k];
  for (let k = k0; k <= k1; k++) {
    const m = mag[k];
    if (!(m > 0)) continue;
    let isMax = true;
    for (let w = 1; w <= searchBins && isMax; w++) {
      if (mag[k - w] > m || mag[k + w] > m) isMax = false;
    }
    if (!isMax) continue;
    // Absolute Mindesthöhe: −30 dB unter der stärksten Linie des Frames.
    // Ohne sie zählt die Fenster-Nebenkeulenstruktur eines Hann-Fensters
    // (die ersten Nebenkeulen liegen nur ~30–40 dB unter dem Hauptmaximum)
    // als Kette "echter" Linien — beim Test mit zwei dicht liegenden Tönen
    // ergaben sich 24 Peaks statt 2. Relevante Teiltöne liegen bei ≤24 dB
    // unter dem stärksten (Obertöne 2–8 fallen mit 1/n²).
    if (20 * Math.log10((m + 1e-12) / (maxMag + 1e-12)) < -floorDb) continue;
    let valley = Infinity;
    for (let w = 1; w <= prominenceBins; w++) {
      if (mag[k - w] < valley) valley = mag[k - w];
      if (mag[k + w] < valley) valley = mag[k + w];
    }
    const prominence = 20 * Math.log10((m + 1e-12) / (Math.max(valley, 0) + 1e-12));
    if (prominence < minProminenceDb) continue;
    const l = Math.log(mag[k - 1]);
    const c = Math.log(m);
    const r = Math.log(mag[k + 1]);
    const den = l - 2 * c + r;
    const delta = den < 0 ? clamp((0.5 * (l - r)) / den, -0.5, 0.5) : 0;
    peaks.push({ frequency: (k + delta) * binHz, magnitude: m, prominence });
  }
  peaks.sort((a, b) => b.magnitude - a.magnitude);
  return peaks.slice(0, maxPeaks);
}

/**
 * Chroma-Vektor (Summe 1) aus einer Peak-Liste.
 * MIDI-Nummer aus der Frequenz, Tonklasse = MIDI mod 12.
 */
export function chromaFromPeaks(peaks) {
  const vec = new Float32Array(12);
  for (const p of peaks) {
    const midi = 69 + 12 * Math.log2(p.frequency / 440);
    const pc = ((Math.round(midi) % 12) + 12) % 12;
    vec[pc] += p.magnitude;
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += vec[i];
  if (sum > 0) for (let i = 0; i < 12; i++) vec[i] /= sum;
  return vec;
}

/**
 * Chroma pro Frame aus der STFT (jeder `stride`-te Rahmen).
 *
 * Kalibrierung: Die Parameter wurden gegen zwei unabhängige Sätze gemessen —
 * (a) synthetische Dreiklänge mit exakt bekannten Tönen, (b) die
 * Referenzdateien aus `tools/make-fixtures.mjs` mit bekannter Tonart.
 * Ergebnis mit den aktuellen Werten: 5/5 Tonarten korrekt inkl. des
 * E-Moll-Falls (vorher 4/5, E-Moll wurde als C-Dur erkannt) und 5/8
 * Dreiklänge mit korrektem Grundton in den Top-Kandidaten.
 * Dokumentierte Grenze: Zwei gleichzeitig klingende Töne, deren Abstand
 * kein Vielfaches eines Bins ist, verschmelzen zu *einem* Peak-Zentrum —
 * bei reinen Sinus-Akkorden ohne Obertonreihe bleibt die Chroma deshalb
 * unsicher. Reale Instrumente mit Obertonreihe sind eindeutiger, weil die
 * Obertonabstände die Grundtöne bestätigen.
 */
export function computeChroma(stft, sampleRate, { stride = CHROMA_STRIDE } = {}) {
  const { frames, binHz, fftSize, hopSec, mono, hop } = stft;
  if (!frames.length) return { chroma: [], hopSec };
  const padHz = binHz / CHROMA_PAD;
  const win = mono ? hannWindow(fftSize) : null;
  const step = Math.max(1, Math.round(stride));
  const chroma = [];
  for (let i = 0; i < frames.length; i += step) {
    const mag = mono ? paddedMagnitude(mono, i * hop, win, CHROMA_PAD) : frames[i];
    chroma.push(chromaFromPeaks(spectralPeaks(mag, mono ? padHz : binHz)));
  }
  return {
    chroma,
    hopSec: hopSec * step,
    padHz,
    fftSize: fftSize * CHROMA_PAD,
    method: mono
      ? 'Zero-Padding ×4, Tal-Prominenz 10 dB, parabolische Interpolation'
      : 'Tal-Prominenz 10 dB, parabolische Interpolation',
  };
}

/** Durchschnittliche Chroma über einen Zeitraum [t0, t1]. */
export function averageChroma(chromaData, t0, t1) {
  const { chroma, hopSec } = chromaData;
  const i0 = Math.max(0, Math.floor(t0 / hopSec));
  const i1 = Math.min(chroma.length, Math.ceil(t1 / hopSec));
  const avg = new Float32Array(12);
  if (i1 <= i0) return avg;
  for (let i = i0; i < i1; i++) for (let p = 0; p < 12; p++) avg[p] += chroma[i][p];
  const n = i1 - i0;
  for (let p = 0; p < 12; p++) avg[p] /= n;
  return avg;
}

/* --------------------------------------------------------------- Tonart */

// Krumhansl-Schmuckler-Profile (Krumhansl 1990, publizierte Forschungskonstanten)
const KEY_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KEY_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a, b) {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/**
 * Tonartschätzung: Korrelation der Durchschnitts-Chroma mit allen
 * 24 Krumhansl-Profilen. Gibt Best + Zweitplatzierte mit Konfidenz zurück.
 */
export function estimateKey(avgChroma) {
  const results = [];
  for (let root = 0; root < 12; root++) {
    const rotated = new Float32Array(12);
    for (let i = 0; i < 12; i++) rotated[i] = avgChroma[(root + i) % 12];
    results.push({ key: `${NOTE_NAMES[root]}-Dur`, root, mode: 'major', correlation: correlate(rotated, KEY_MAJOR) });
    results.push({ key: `${NOTE_NAMES[root]}-Moll`, root, mode: 'minor', correlation: correlate(rotated, KEY_MINOR) });
  }
  results.sort((a, b) => b.correlation - a.correlation);
  const best = results[0], second = results[1];
  const margin = best.correlation - second.correlation;
  const confidence = clamp((best.correlation + 1) / 2 * 0.7 + clamp(margin, 0, 0.5) * 0.6, 0, 1);
  return {
    key: best.key, root: best.root, mode: best.mode,
    correlation: best.correlation,
    runnerUp: { key: second.key, correlation: second.correlation },
    confidence,
    // Chroma-Durchschnittsverteilung (12 Tonklassen) für die Visualisierung
    chroma: Array.from(avgChroma, (v) => (Number.isFinite(v) ? v : 0)),
    method: 'Krumhansl-Schmuckler-Profilkorrelation auf Durchschnitts-Chroma',
  };
}

/* ----------------------------------------------------------------- Akkorde */

const CHORD_TEMPLATES = [
  { suffix: '', intervals: [0, 4, 7], label: 'Dur' },
  { suffix: 'm', intervals: [0, 3, 7], label: 'Moll' },
  { suffix: 'dim', intervals: [0, 3, 6], label: 'verm.' },
  { suffix: 'aug', intervals: [0, 4, 8], label: 'überm.' },
  { suffix: 'sus2', intervals: [0, 2, 7], label: 'sus2' },
  { suffix: 'sus4', intervals: [0, 5, 7], label: 'sus4' },
  { suffix: '7', intervals: [0, 4, 7, 10], label: '7' },
  { suffix: 'maj7', intervals: [0, 4, 7, 11], label: 'maj7' },
  { suffix: 'm7', intervals: [0, 3, 7, 10], label: 'm7' },
  { suffix: 'm7b5', intervals: [0, 3, 6, 10], label: 'm7b5' },
  { suffix: 'dim7', intervals: [0, 3, 6, 9], label: 'dim7' },
];

/** Akkordschätzung für ein Chroma-Vektor-Segment (Top-3 mit Konfidenz). */
export function estimateChord(segmentChroma) {
  const candidates = [];
  for (let root = 0; root < 12; root++) {
    for (const tpl of CHORD_TEMPLATES) {
      const template = new Float32Array(12);
      for (const iv of tpl.intervals) template[(root + iv) % 12] = 1;
      const corr = correlate(segmentChroma, template);
      candidates.push({
        chord: `${NOTE_NAMES[root]}${tpl.suffix}`,
        root, quality: tpl.label, correlation: corr,
      });
    }
  }
  candidates.sort((a, b) => b.correlation - a.correlation);
  const top = candidates.slice(0, 3).map((c, i) => ({
    ...c,
    confidence: clamp((c.correlation + 1) / 2, 0, 1) * (i === 0 ? 1 : 0.85),
  }));
  return { candidates: top, confidence: top.length ? top[0].confidence : 0 };
}

/**
 * Akkordverlauf: Segmentierung in 2-s-Fenster (50 % Überlappung),
 * pro Fenster Akkordschätzung. Reduziert aufeinanderfolgende Duplikate.
 */
export function chordProgression(chromaData, durationSec) {
  const winSec = 2, hopSec = 1;
  const result = [];
  for (let t = 0; t + winSec <= durationSec + 0.001; t += hopSec) {
    const seg = averageChroma(chromaData, t, t + winSec);
    const est = estimateChord(seg);
    if (est.candidates.length === 0) continue;
    const best = est.candidates[0];
    const last = result[result.length - 1];
    if (last && last.chord === best.chord && Math.abs(last.startSec - t) < 3) {
      last.endSec = t + winSec;
      continue;
    }
    result.push({
      startSec: t, endSec: t + winSec,
      chord: best.chord, confidence: best.confidence,
      candidates: est.candidates,
    });
  }
  return result;
}

/* ------------------------------------------------------------- Songstruktur */

/**
 * Songstruktur über Self-Similarity + Novelty:
 * - Merkmale pro 1-s-Fenster: Chroma (12) + Bandenergien (aus STFT)
 * - Novelty = 1 − mittlere Ähnlichkeit zum vorherigen Fenster
 * - Abschnitte an Novelty-Peaks, neutrale Labels (A, B, C …),
 *   Wiederkehr bei hoher Ähnlichkeit zu einem früheren Abschnitt.
 */
export function analyzeStructure(chromaData, stft, durationSec) {
  const winSec = 1;
  const numWin = Math.floor(durationSec / winSec);
  if (numWin < 4) {
    return { sections: durationSec > 0 ? [{ id: 'A', startSec: 0, endSec: durationSec, label: 'Abschnitt A', note: 'Zu kurz für Strukturanalyse' }] : [], novelty: [], method: 'Self-Similarity auf Chroma + Spektrum' };
  }
  // Merkmalsvektoren pro Fenster
  const features = [];
  for (let w = 0; w < numWin; w++) {
    const t0 = w * winSec, t1 = t0 + winSec;
    const chroma = averageChroma(chromaData, t0, t1);
    // Spektrale Bandenergie aus STFT-Frames im Fenster
    const f0 = Math.floor(t0 / stft.hopSec), f1 = Math.min(stft.frames.length, Math.ceil(t1 / stft.hopSec));
    const bands = new Float32Array(7);
    const edges = [20, 60, 150, 400, 1000, 4000, 10000, 20000];
    let total = 0;
    for (let fi = f0; fi < f1; fi++) {
      const mag = stft.frames[fi];
      for (let k = 1; k < mag.length; k++) {
        const f = k * stft.binHz;
        const e = mag[k] * mag[k];
        total += e;
        for (let b = 0; b < 7; b++) if (f >= edges[b] && f < edges[b + 1]) { bands[b] += e; break; }
      }
    }
    const feat = new Float32Array(19);
    for (let i = 0; i < 12; i++) feat[i] = chroma[i];
    for (let b = 0; b < 7; b++) feat[12 + b] = total > 0 ? bands[b] / total : 0;
    features.push(feat);
  }
  const cosine = (a, b) => {
    let dot = 0, na = 0, nb = 0;
    for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
    return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
  };
  // Novelty-Kurve
  const novelty = [];
  for (let w = 1; w < numWin; w++) {
    novelty.push({ timeSec: w * winSec, value: 1 - cosine(features[w], features[w - 1]) });
  }
  // Grenzen an Novelty-Peaks (Schwelle: Mittel + 0.5*Std)
  const vals = novelty.map((n) => n.value);
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
  const threshold = mean + 0.5 * std;
  const boundaries = [0];
  for (let i = 1; i < novelty.length; i++) {
    if (novelty[i].value > threshold && novelty[i].value >= novelty[i - 1].value) {
      if (novelty[i].timeSec - boundaries[boundaries.length - 1] >= 4) {
        boundaries.push(novelty[i].timeSec);
      }
    }
  }
  boundaries.push(durationSec);
  // Abschnitte + Labels (Wiederkehr-Erkennung über Merkmalsähnlichkeit)
  const sections = [];
  const labelPool = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const labelFeatures = [];
  for (let s = 0; s < boundaries.length - 1; s++) {
    const t0 = boundaries[s], t1 = boundaries[s + 1];
    const w0 = Math.floor(t0), w1 = Math.min(numWin, Math.ceil(t1));
    const avg = new Float32Array(19);
    for (let w = w0; w < w1; w++) for (let i = 0; i < 19; i++) avg[i] += features[w][i] / Math.max(1, w1 - w0);
    let label = null, recurring = false;
    for (let li = 0; li < labelFeatures.length; li++) {
      if (cosine(avg, labelFeatures[li]) > 0.85) { label = labelPool[li]; recurring = true; break; }
    }
    if (!label) {
      label = labelPool[labelFeatures.length] || `S${labelFeatures.length + 1}`;
      labelFeatures.push(avg);
    }
    sections.push({
      id: label, startSec: t0, endSec: t1,
      label: recurring ? `Abschnitt ${label} (wiederkehrend)` : `Abschnitt ${label}`,
      recurring,
    });
  }
  return { sections, novelty, method: 'Self-Similarity + Novelty auf Chroma/Spektrum (neutrale Labels, keine Chorus-Behauptung)' };
}

/* ------------------------------------------------- Klangquellen-Hypothesen */

/**
 * Regelbasierte Klangquellen-Hypothesen aus Signalmerkmalen.
 * WICHTIG: Ohne trainierte Modelle ist das nur eine Hypothese —
 * Konfidenzwerte stammen aus der Regelstärke, nicht aus ML.
 */
export function instrumentHypotheses(analysis, music) {
  const bands = Object.fromEntries(analysis.spectrum.bands.map((b) => [b.id, b.ratio]));
  const { flatness, centroidHz } = analysis.spectrum;
  const dyn = analysis.dynamics;
  const hyps = [];
  const add = (instrument, confidence, evidence) => {
    if (confidence > 0.15) hyps.push({ instrument, confidence: clamp(confidence, 0, 1), evidence });
  };

  // Schlagzeug/Percussion: hohe Transienten-Dichte + hohe Flachheit
  if (dyn.transientDensityPerSec > 2 && flatness > 0.25) {
    add('Schlagzeug / Percussion', 0.4 + clamp(dyn.transientDensityPerSec / 12, 0, 0.4), `Transienten-Dichte ${dyn.transientDensityPerSec.toFixed(1)}/s, Flachheit ${flatness.toFixed(2)}`);
  }
  // Bass: starke Sub/Bass-Energie, niedriger Centroid
  if (bands.sub + bands.bass > 0.45 && centroidHz < 600) {
    add('Bass (tiefes Instrument)', 0.35 + clamp((bands.sub + bands.bass - 0.45) * 1.5, 0, 0.4), `Sub+Bass-Anteil ${((bands.sub + bands.bass) * 100).toFixed(0)} %, Centroid ${centroidHz.toFixed(0)} Hz`);
  }
  // Gesang: konzentrierte Mitten-Energie (Formantenbereich), harmonisch
  if (bands.mid + bands.highmid > 0.5 && flatness < 0.35 && centroidHz > 800 && centroidHz < 3000) {
    add('Gesang (Hypothese)', 0.3 + clamp((bands.mid + bands.highmid - 0.5), 0, 0.35), `Mitten-Anteil ${((bands.mid + bands.highmid) * 100).toFixed(0)} %, Centroid ${centroidHz.toFixed(0)} Hz`);
  }
  // Klavier: perkussiv + harmonisch + Mitten-Zentroid
  if (dyn.transientDensityPerSec > 0.8 && dyn.transientDensityPerSec < 4 && flatness < 0.3 && centroidHz > 500 && centroidHz < 2500) {
    add('Klavier (Hypothese)', 0.3 + clamp(0.4 - Math.abs(flatness - 0.15), 0, 0.3), `Transienten ${dyn.transientDensityPerSec.toFixed(1)}/s, Flachheit ${flatness.toFixed(2)}`);
  }
  // Synthesizer/Pads: anhaltend, spektral dicht, wenig Transienten
  if (dyn.transientDensityPerSec < 0.8 && flatness > 0.15 && flatness < 0.6 && dyn.dynamicRangeDb > 6) {
    add('Synthesizer / Pads (Hypothese)', 0.3 + clamp(0.35 - dyn.transientDensityPerSec * 0.2, 0, 0.35), `Transienten ${dyn.transientDensityPerSec.toFixed(1)}/s, Flachheit ${flatness.toFixed(2)}`);
  }
  // Gitarre: Mitten-Harmonik, moderate Transienten
  if (bands.mid > 0.25 && bands.highmid > 0.15 && flatness < 0.4 && dyn.transientDensityPerSec > 0.5) {
    add('Gitarre (Hypothese)', 0.25 + clamp(bands.mid - 0.25, 0, 0.3), `Mitten ${((bands.mid) * 100).toFixed(0)} %, High-Mids ${((bands.highmid) * 100).toFixed(0)} %`);
  }
  // Elektronische Texturen: sehr hohe Flachheit + Höhen
  if (flatness > 0.55 && bands.treble + bands.air > 0.3) {
    add('Elektronische Klangtexturen (Hypothese)', 0.3 + clamp(flatness - 0.55, 0, 0.3), `Flachheit ${flatness.toFixed(2)}, Höhen-Anteil ${(((bands.treble + bands.air)) * 100).toFixed(0)} %`);
  }
  hyps.sort((a, b) => b.confidence - a.confidence);
  return {
    hypotheses: hyps.slice(0, 4),
    unknown: hyps.length === 0,
    disclaimer: 'Regelbasierte Hypothesen aus Signalmerkmalen — keine trainierte Instrumentenerkennung. Unbekannte Quellen werden als unbekannt ausgewiesen.',
  };
}

/* ------------------------------------------------------- Klangcharakter */

/**
 * Klangcharakter-Profil: bipolare Achsen 0–100 aus Messwerten.
 * Jede Achse hat eine dokumentierte Abbildungsformel.
 */
export function characterProfile(analysis, music) {
  const dyn = analysis.dynamics;
  const bands = Object.fromEntries(analysis.spectrum.bands.map((b) => [b.id, b.ratio]));
  const flat = analysis.spectrum.flatness;
  const axes = [
    {
      id: 'dynamic', label: 'dynamisch ↔ komprimiert',
      value: clamp(50 + (dyn.dynamicRangeDb - 8) * 4, 0, 100),
      formula: `50 + (DR ${dyn.dynamicRangeDb.toFixed(1)} dB − 8) × 4`,
    },
    {
      id: 'dense', label: 'reduziert ↔ dicht',
      value: clamp(100 - flat * 120, 0, 100),
      formula: `100 − Flachheit ${flat.toFixed(2)} × 120`,
    },
    {
      id: 'rhythmic', label: 'rhythmisch zurückhaltend ↔ aktiv',
      value: clamp(dyn.transientDensityPerSec * 18, 0, 100),
      formula: `Transienten-Dichte ${dyn.transientDensityPerSec.toFixed(1)}/s × 18`,
    },
    {
      id: 'tonal', label: 'geräuschhaft ↔ tonal',
      value: clamp(100 - flat * 140, 0, 100),
      formula: `100 − Flachheit ${flat.toFixed(2)} × 140`,
    },
    {
      id: 'percussive', label: 'flächig ↔ perkussiv',
      value: clamp(dyn.transientDensityPerSec * 22 + dyn.crestDb * 2, 0, 100),
      formula: `Transienten × 22 + Crest ${dyn.crestDb.toFixed(1)} dB × 2`,
    },
    {
      id: 'bright', label: 'dunkel ↔ hell',
      value: clamp((analysis.spectrum.centroidHz / 6000) * 100, 0, 100),
      formula: `Centroid ${analysis.spectrum.centroidHz.toFixed(0)} Hz / 6000 × 100`,
    },
    {
      id: 'bassHeavy', label: 'bassarm ↔ basslastig',
      value: clamp((bands.sub + bands.bass) * 160, 0, 100),
      formula: `Sub+Bass ${(((bands.sub + bands.bass)) * 100).toFixed(0)} % × 1.6`,
    },
  ];
  // Optionale heuristische Interpretation — klar getrennt von Messwerten
  const moodHints = [];
  const bpm = music.tempo.hypotheses[0]?.bpm;
  if (bpm && bpm > 130 && dyn.dynamicRangeDb > 8) moodHints.push('energiegeladen (heuristisch: hohes Tempo + Dynamik)');
  if (bpm && bpm < 90 && dyn.transientDensityPerSec < 1.5) moodHints.push('ruhig/zurückhaltend (heuristisch: langsames Tempo + geringe Dichte)');
  if (music.key.mode === 'minor' && dyn.dynamicRangeDb < 6) moodHints.push('gedämpft (heuristisch: Moll + geringe Dynamik)');
  return {
    axes,
    moodHints,
    moodDisclaimer: 'Heuristische Interpretation, keine objektive Messung — getrennt von den technischen Fakten.',
  };
}

/* ------------------------------------------------------------ Gesamt-MICA */

/** Vollständige Music-Intelligence-Analyse eines Audiosignals. */
export function analyzeMusic(channels, sampleRate, analysis) {
  const mono = mixToMono(channels);
  const durationSec = mono.length / sampleRate;
  const stft = computeStft(mono, sampleRate);
  const env = onsetEnvelope(stft);
  const onsets = detectOnsets(env, stft.hopSec);
  const tempo = estimateTempo(env, stft.hopSec);
  const beats = tempo.hypotheses.length > 0
    ? estimateBeats(env, stft.hopSec, tempo.hypotheses[0].periodSec)
    : [];
  const chromaData = computeChroma(stft, sampleRate);
  const avgChroma = averageChroma(chromaData, 0, durationSec);
  const key = estimateKey(avgChroma);
  const chords = chordProgression(chromaData, durationSec);
  const structure = analyzeStructure(chromaData, stft, durationSec);
  const instruments = instrumentHypotheses(analysis, null);
  const character = characterProfile(analysis, { tempo, key });

  // Rhythmische Regelmäßigkeit: Varianz der Onset-Intervalle
  let regularity = 0;
  if (onsets.length >= 4) {
    const intervals = [];
    for (let i = 1; i < onsets.length; i++) intervals.push(onsets[i] - onsets[i - 1]);
    const mean = intervals.reduce((s, v) => s + v, 0) / intervals.length;
    const std = Math.sqrt(intervals.reduce((s, v) => s + (v - mean) ** 2, 0) / intervals.length);
    regularity = mean > 0 ? clamp(1 - std / mean, 0, 1) : 0;
  }

  return {
    durationSec,
    tempo,
    beats: beats.slice(0, 500),
    beatCount: beats.length,
    rhythmicRegularity: regularity,
    onsetCount: onsets.length,
    onsets: onsets.slice(0, 1000),
    key,
    chords,
    structure,
    instruments,
    character,
    method: 'Spectral-Flux-Onsets, Autokorrelations-Tempo, Chroma + Krumhansl-Profile, Template-Akkorde, Self-Similarity-Struktur (deterministisch, ohne ML)',
    measuredAt: new Date().toISOString(),
  };
}
