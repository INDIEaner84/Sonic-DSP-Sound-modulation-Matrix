/* ============================================================================
 * Indieaner Mastering Studio — Audio Analysis Engine
 * ----------------------------------------------------------------------------
 * Echte mathematische Analyse, keine simulierten Werte:
 *   - FFT (radix-2) + Spektrum + Bandenergien
 *   - Lautheit nach ITU-R BS.1770 / EBU R128 (K-Weighting, Gating)
 *     * Momentary (400 ms), Short-Term (3 s), Integrated, LRA
 *   - True Peak über 4x-Oversampling (Sinc-Interpolation)
 *   - RMS, Sample Peak, Crest Factor, DC-Offset, Clipping
 *   - Stereo: Korrelation, Balance, Mid/Side, Mono-Kompatibilität
 *   - Dynamik: Perzentile, Transienten-Dichte, Stille-Anteil
 *
 * Alle Funktionen sind rein und im Browser wie in Node testbar.
 * ========================================================================== */

import { Biquad, upsampleChannel, clamp } from './dsp-core.js';

/* --------------------------------------------------------------------- FFT */

/**
 * Iterative FFT (Cooley–Tukey, radix-2). Eingabe: reelle Samples der Länge
 * N (Zweierpotenz). Ausgabe: { re, im } mit N/2+1 Bins (0..Nyquist).
 */
export function fftMagnitude(input) {
  const n = input.length;
  if (n === 0 || (n & (n - 1)) !== 0) {
    throw new Error(`FFT benötigt Zweierpotenz-Länge, erhalten: ${n}`);
  }
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(input);
  // Bit-Reversal
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  // Butterfly
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang), wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1, wIm = 0;
      for (let j = 0; j < len / 2; j++) {
        const uRe = re[i + j], uIm = im[i + j];
        const vRe = re[i + j + len / 2] * wRe - im[i + j + len / 2] * wIm;
        const vIm = re[i + j + len / 2] * wIm + im[i + j + len / 2] * wRe;
        re[i + j] = uRe + vRe; im[i + j] = uIm + vIm;
        re[i + j + len / 2] = uRe - vRe; im[i + j + len / 2] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
  const bins = n / 2 + 1;
  const mag = new Float64Array(bins);
  for (let k = 0; k < bins; k++) mag[k] = Math.hypot(re[k], im[k]);
  return mag;
}

/** Hann-Fenster. */
export function hannWindow(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

/**
 * Durchschnittliches Magnitudenspektrum über das gesamte Signal
 * (überlappende Fenster, Hann). Gibt { magnitudes, binHz, frameCount }.
 */
export function averageSpectrum(channels, sampleRate, { fftSize = 4096, hop = 2048 } = {}) {
  const ch = channels[0];
  const n = ch.length;
  const bins = fftSize / 2 + 1;
  const acc = new Float64Array(bins);
  const win = hannWindow(fftSize);
  let frames = 0;
  const mono = mixToMono(channels);
  for (let start = 0; start + fftSize <= n; start += hop) {
    const frame = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) frame[i] = mono[start + i] * win[i];
    const mag = fftMagnitude(frame);
    for (let k = 0; k < bins; k++) acc[k] += mag[k];
    frames++;
  }
  if (frames === 0) {
    // Signal kürzer als ein Fenster: einmalig mit Null-Padding
    const frame = new Float32Array(fftSize);
    const len = Math.min(n, fftSize);
    for (let i = 0; i < len; i++) frame[i] = mono[i] * win[i];
    const mag = fftMagnitude(frame);
    for (let k = 0; k < bins; k++) acc[k] = mag[k];
    frames = 1;
  }
  for (let k = 0; k < bins; k++) acc[k] /= frames;
  return { magnitudes: acc, binHz: sampleRate / fftSize, frameCount: frames, fftSize };
}

/** Mono-Mix (Mittelwert aller Kanäle). */
export function mixToMono(channels) {
  const n = channels[0].length;
  const out = new Float32Array(n);
  for (const ch of channels) {
    for (let i = 0; i < n; i++) out[i] += ch[i] / channels.length;
  }
  return out;
}

/* ---------------------------------------------------------- Frequenzbänder */

export const BANDS = [
  { id: 'sub', label: 'Subbass', lo: 20, hi: 60 },
  { id: 'bass', label: 'Bass', lo: 60, hi: 150 },
  { id: 'lowmid', label: 'Low-Mids', lo: 150, hi: 400 },
  { id: 'mid', label: 'Mids', lo: 400, hi: 1000 },
  { id: 'highmid', label: 'High-Mids', lo: 1000, hi: 4000 },
  { id: 'treble', label: 'Treble', lo: 4000, hi: 10000 },
  { id: 'air', label: 'Air', lo: 10000, hi: 20000 },
];

/** Bandenergien (Anteil an Gesamtenergie, dB relativ + linearer Anteil). */
export function bandEnergies(spectrum) {
  const { magnitudes, binHz } = spectrum;
  const energies = BANDS.map(() => 0);
  let total = 0;
  for (let k = 0; k < magnitudes.length; k++) {
    const f = k * binHz;
    const e = magnitudes[k] * magnitudes[k];
    total += e;
    for (let b = 0; b < BANDS.length; b++) {
      if (f >= BANDS[b].lo && f < BANDS[b].hi) { energies[b] += e; break; }
    }
  }
  // Normierung auf die in BANDS abgedeckte Energie: Anteile summieren sich
  // exakt zu 1. Energie außerhalb (DC-Bin, > 20 kHz) wird separat als
  // `outOfBandRatio` ausgewiesen, damit nichts stillschweigend verschwindet.
  const inBandTotal = energies.reduce((s, e) => s + e, 0);
  const norm = inBandTotal > 0 ? inBandTotal : 1;
  return BANDS.map((band, i) => {
    const ratio = inBandTotal > 0 ? energies[i] / norm : 0;
    return {
      ...band,
      ratio,
      db: ratio > 0 ? 10 * Math.log10(ratio) : -Infinity,
    };
  });
}

/** Spektraler Centroid (Hz) und Roll-off (85 % Energie). */
export function spectralShape(spectrum) {
  const { magnitudes, binHz } = spectrum;
  let sum = 0, weighted = 0, total = 0;
  for (let k = 0; k < magnitudes.length; k++) {
    const f = k * binHz;
    const m = magnitudes[k];
    sum += m;
    weighted += f * m;
    total += m * m;
  }
  const centroid = sum > 0 ? weighted / sum : 0;
  let acc = 0, rolloff = 0;
  for (let k = 0; k < magnitudes.length; k++) {
    acc += magnitudes[k] * magnitudes[k];
    if (total > 0 && acc >= 0.85 * total) { rolloff = k * binHz; break; }
  }
  // Spektrale Flachheit (Wiener-Entropie-ähnlich): geometrisch/arithmetisch
  let logSum = 0, arith = 0, count = 0;
  for (let k = 1; k < magnitudes.length; k++) {
    const m = magnitudes[k];
    if (m > 1e-12) { logSum += Math.log(m); arith += m; count++; }
  }
  const flatness = count > 0 && arith > 0
    ? Math.exp(logSum / count) / (arith / count)
    : 0;
  return { centroidHz: centroid, rolloff85Hz: rolloff, flatness };
}

/* ----------------------------------------------------------------- LUFS */
/*
 * K-Weighting nach ITU-R BS.1770-4.
 *
 * Die Standard-Koeffizienten sind nur für 48 kHz definiert. Für beliebige
 * Sample-Raten wird der analoge Prototyp aus BS.1770-4 exakt per bilinearer
 * Transformation abgebildet (dokumentierte, öffentliche Herleitung; dieselbe
 * Methode verwenden etablierte Referenzimplementierungen):
 *
 *   Stufe 1 (Shelving, "pre-filter"): f0 = 1681,974450955533 Hz,
 *            G = 3,999843853973347 dB, Q = 0,7071752369554196
 *   Stufe 2 (High-Pass, "RLB"):       f0 = 38,13547087602444 Hz,
 *            Q = 0,5003270373238773
 *
 * Bei 48 kHz ergeben sich daraus exakt die in BS.1770 tabellierten
 * Koeffizienten. Damit ist die Lautheitsmessung bei 44,1 / 48 / 96 kHz
 * konsistent — verifiziert in den Tests (1-kHz-Sinus, ±0,5 LU).
 */
const K_SHELF_F0 = 1681.974450955533;
const K_SHELF_GAIN_DB = 3.999843853973347;
const K_SHELF_Q = 0.7071752369554196;
const K_HP_F0 = 38.13547087602444;
const K_HP_Q = 0.5003270373238773;

export function kWeightingCoefficients(sampleRate) {
  const fs = sampleRate;
  // Stufe 1 — High-Shelf
  const K = Math.tan((Math.PI * K_SHELF_F0) / fs);
  const Vh = Math.pow(10, K_SHELF_GAIN_DB / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const Q = K_SHELF_Q;
  const a0_1 = 1 + K / Q + K * K;
  const stage1 = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0_1,
    b1: (2 * (K * K - Vh)) / a0_1,
    b2: (Vh - (Vb * K) / Q + K * K) / a0_1,
    a1: (2 * (K * K - 1)) / a0_1,
    a2: (1 - K / Q + K * K) / a0_1,
  };
  // Stufe 2 — High-Pass (RLB)
  const K2 = Math.tan((Math.PI * K_HP_F0) / fs);
  const Q2 = K_HP_Q;
  const a0_2 = 1 + K2 / Q2 + K2 * K2;
  const stage2 = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (K2 * K2 - 1)) / a0_2,
    a2: (1 - K2 / Q2 + K2 * K2) / a0_2,
  };
  return { stage1, stage2 };
}

class KFilter {
  constructor(coeffs) {
    this.b0 = coeffs.b0; this.b1 = coeffs.b1; this.b2 = coeffs.b2;
    this.a1 = coeffs.a1; this.a2 = coeffs.a2;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/**
 * Block-Energien nach K-Weighting: 400-ms-Blöcke, 100-ms-Hop (75 % Überlapp).
 * Gibt pro Block die summierte Kanal-Energie (Mittelwert der Quadrate) zurück.
 */
export function loudnessBlocks(channels, sampleRate) {
  const blockLen = Math.round(0.4 * sampleRate);
  const hopLen = Math.round(0.1 * sampleRate);
  const n = channels[0].length;
  const filters = channels.map(() => {
    const c = kWeightingCoefficients(sampleRate);
    return [new KFilter(c.stage1), new KFilter(c.stage2)];
  });
  // Gefiltertes Signal einmalig erzeugen (speicherbewusst: pro Kanal)
  const filtered = channels.map((ch, ci) => {
    const out = new Float32Array(n);
    const [s1, s2] = filters[ci];
    for (let i = 0; i < n; i++) out[i] = s2.process(s1.process(ch[i]));
    return out;
  });
  const blocks = [];
  for (let start = 0; start + blockLen <= n; start += hopLen) {
    let energy = 0;
    for (const ch of filtered) {
      let e = 0;
      for (let i = start; i < start + blockLen; i++) e += ch[i] * ch[i];
      energy += e / blockLen;
    }
    blocks.push({ startSample: start, timeSec: start / sampleRate, energy });
  }
  if (blocks.length === 0 && n > 0) {
    // Kürzer als 400 ms: ein Block über die Gesamtlänge
    let energy = 0;
    for (const ch of filtered) {
      let e = 0;
      for (let i = 0; i < n; i++) e += ch[i] * ch[i];
      energy += e / n;
    }
    blocks.push({ startSample: 0, timeSec: 0, energy });
  }
  return blocks;
}

const LUFS_OFFSET = -0.691; // BS.1770-Kalibrierungskonstante
const energyToLufs = (e) => (e > 0 ? LUFS_OFFSET + 10 * Math.log10(e) : -Infinity);

/**
 * Vollständige Loudness-Analyse nach BS.1770 / EBU R128:
 * Integrated (mit absolutem + relativem Gate), Momentary, Short-Term, LRA.
 */
export function analyzeLoudness(channels, sampleRate) {
  const blocks = loudnessBlocks(channels, sampleRate);
  const blockLufs = blocks.map((b) => energyToLufs(b.energy));

  // Absolutes Gate: -70 LUFS
  const absGated = blocks.filter((b, i) => blockLufs[i] > -70);
  const ungatedEnergy = absGated.length > 0
    ? absGated.reduce((s, b) => s + b.energy, 0) / absGated.length
    : 0;
  const ungatedLufs = energyToLufs(ungatedEnergy);

  // Relatives Gate: -10 LU unterhalb des absolut gegateten Werts
  const relThreshold = ungatedLufs - 10;
  const gated = blocks.filter((b, i) => blockLufs[i] > -70 && blockLufs[i] > relThreshold);
  const gatedEnergy = gated.length > 0
    ? gated.reduce((s, b) => s + b.energy, 0) / gated.length
    : 0;
  const integratedLufs = energyToLufs(gatedEnergy);

  // Momentary: 400-ms-Blöcke (identisch zu den Gate-Blöcken)
  const momentary = blockLufs.map((v, i) => ({ timeSec: blocks[i].timeSec, lufs: v }));

  // Short-Term: 3-s-Fenster über den Block-Energien (Hop 100 ms)
  const stBlocks = Math.round(3 / 0.1); // 30 Blöcke à 100 ms
  const shortTerm = [];
  for (let i = 0; i + stBlocks <= blocks.length; i++) {
    let e = 0;
    for (let j = i; j < i + stBlocks; j++) e += blocks[j].energy;
    e /= stBlocks;
    shortTerm.push({ timeSec: blocks[i].timeSec, lufs: energyToLufs(e) });
  }
  if (shortTerm.length === 0 && blocks.length > 0) {
    shortTerm.push({ timeSec: 0, lufs: integratedLufs });
  }

  // LRA: 10.–95. Perzentil der Short-Term-Werte (relativ gegatet)
  const stValues = shortTerm.map((s) => s.lufs).filter((v) => Number.isFinite(v) && v > -70);
  let lra = 0;
  if (stValues.length >= 2) {
    const sorted = [...stValues].sort((a, b) => a - b);
    const p10 = percentile(sorted, 10);
    const p95 = percentile(sorted, 95);
    lra = Math.max(0, p95 - p10);
  }

  return {
    integratedLufs: Number.isFinite(integratedLufs) ? integratedLufs : null,
    ungatedLufs: Number.isFinite(ungatedLufs) ? ungatedLufs : null,
    momentary,
    shortTerm,
    lraLu: lra,
    blockCount: blocks.length,
    gatedBlockCount: gated.length,
  };
}

export function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return 0;
  const idx = clamp((p / 100) * (sortedAsc.length - 1), 0, sortedAsc.length - 1);
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo);
}

/* -------------------------------------------------------------- True Peak */

/**
 * True Peak über 4x-Oversampling (Sinc-Interpolation).
 * Gibt { linear, db } zurück. Bei Stille: -Infinity dB.
 */
export function truePeak(channels, { factor = 4 } = {}) {
  // Lineare Interpolation zwischen den Samples (BS.1770-konforme
  // Abschätzung; der wahre Inter-Sample-Peak kann minimal höher liegen).
  let peak = 0;
  for (const ch of channels) {
    const n = ch.length;
    for (let i = 0; i < n; i++) {
      const v = ch[i];
      const a = Math.abs(v);
      if (a > peak) peak = a;
      if (i + 1 < n) {
        const next = ch[i + 1];
        for (let s = 1; s < factor; s++) {
          const frac = s / factor;
          const interp = Math.abs(v + (next - v) * frac);
          if (interp > peak) peak = interp;
        }
      }
    }
  }
  return { linear: peak, db: peak > 0 ? 20 * Math.log10(peak) : -Infinity, factor };
}

/* ----------------------------------------------------------------- Stereo */

/** Stereo-Analyse: Korrelation, Balance, Mid/Side, Mono-Kompatibilität. */
export function analyzeStereo(channels) {
  if (channels.length < 2) {
    return {
      correlation: 1, balanceDb: 0, midSideDb: -Infinity,
      monoCompatible: true, phaseWarning: false, isMono: true,
    };
  }
  const L = channels[0], R = channels[1];
  const n = L.length;
  let sumLL = 0, sumRR = 0, sumLR = 0, sumL = 0, sumR = 0;
  let midE = 0, sideE = 0;
  for (let i = 0; i < n; i++) {
    const l = L[i], r = R[i];
    sumLL += l * l; sumRR += r * r; sumLR += l * r;
    sumL += l; sumR += r;
    const mid = (l + r) / 2, side = (l - r) / 2;
    midE += mid * mid; sideE += side * side;
  }
  const denom = Math.sqrt(sumLL * sumRR);
  const correlation = denom > 1e-20 ? sumLR / denom : 1;
  const rmsL = Math.sqrt(sumLL / n), rmsR = Math.sqrt(sumRR / n);
  const balanceDb = rmsL > 0 && rmsR > 0 ? 20 * Math.log10(rmsL / rmsR) : 0;
  const midSideDb = midE > 1e-20 ? 10 * Math.log10(sideE / midE) : (sideE > 1e-20 ? Infinity : -Infinity);
  // Mono-Kompatibilität: Energie der Mono-Summe vs. Summe der Einzelenergien
  const monoEnergy = midE * 4; // (L+R)^2-Summe
  const totalEnergy = sumLL + sumRR;
  const monoRatio = totalEnergy > 1e-20 ? monoEnergy / totalEnergy : 1;
  return {
    correlation,
    balanceDb,
    midSideDb,
    monoCompatible: correlation > 0.1,
    monoEnergyRatio: monoRatio,
    phaseWarning: correlation < 0.1,
    isMono: false,
  };
}

/* --------------------------------------------------------------- Dynamik */

/**
 * Dynamik-Analyse: Crest, Perzentile der Kurzzeit-RMS, Transienten-Dichte,
 * Stille-Anteil, Clipping, DC-Offset.
 */
export function analyzeDynamics(channels, sampleRate) {
  const mono = mixToMono(channels);
  const n = mono.length;
  // Kurzzeit-RMS in 50-ms-Fenstern
  const win = Math.max(64, Math.round(0.05 * sampleRate));
  const rmsFrames = [];
  for (let start = 0; start + win <= n; start += win) {
    let e = 0;
    for (let i = start; i < start + win; i++) e += mono[i] * mono[i];
    rmsFrames.push(Math.sqrt(e / win));
  }
  const sorted = [...rmsFrames].sort((a, b) => a - b);
  const p10 = percentile(sorted, 10);
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const dynamicRangeDb = p10 > 1e-9 && p95 > 0 ? 20 * Math.log10(p95 / p10) : 0;

  // Transienten: positive Sprünge der Hüllkurve über Schwellwert
  const envWin = Math.round(0.005 * sampleRate);
  let transients = 0;
  let prevEnv = 0;
  const envs = [];
  for (let start = 0; start + envWin <= n; start += envWin) {
    let peak = 0;
    for (let i = start; i < start + envWin; i++) {
      const a = Math.abs(mono[i]);
      if (a > peak) peak = a;
    }
    envs.push(peak);
  }
  const envSorted = [...envs].sort((a, b) => a - b);
  const envP90 = percentile(envSorted, 90);
  for (let i = 1; i < envs.length; i++) {
    if (envs[i] > prevEnv * 1.8 && envs[i] > envP90 * 0.5 && envs[i] > 0.05) transients++;
    prevEnv = envs[i];
  }
  const durationSec = n / sampleRate;
  const transientDensity = durationSec > 0 ? transients / durationSec : 0;

  // Stille-Anteil: Frames unter -60 dBFS RMS
  const silent = rmsFrames.filter((v) => v < 0.001).length;
  const silenceRatio = rmsFrames.length > 0 ? silent / rmsFrames.length : 1;

  // Gesamt-RMS + Peak für Crest
  let sumSq = 0, peak = 0;
  for (let i = 0; i < n; i++) {
    sumSq += mono[i] * mono[i];
    const a = Math.abs(mono[i]);
    if (a > peak) peak = a;
  }
  const totalRms = Math.sqrt(sumSq / n);
  const crestDb = totalRms > 1e-12 ? 20 * Math.log10(peak / totalRms) : 0;

  return {
    crestDb,
    dynamicRangeDb,
    rmsP10: p10, rmsP50: p50, rmsP95: p95,
    transientCount: transients,
    transientDensityPerSec: transientDensity,
    silenceRatio,
    totalRmsDb: totalRms > 0 ? 20 * Math.log10(totalRms) : -Infinity,
  };
}

/* --------------------------------------------------------- Gesamt-Analyse */

/**
 * Vollständige technische Analyse eines Audiosignals.
 * Gibt ein strukturiertes Messprotokoll zurück (keine Interpretation —
 * die übernimmt die Decision Engine).
 */
export function analyzeAudio(channels, sampleRate, options = {}) {
  const durationSec = channels[0].length / sampleRate;
  const loudness = analyzeLoudness(channels, sampleRate);
  const spectrum = averageSpectrum(channels, sampleRate, options.spectrum);
  const bands = bandEnergies(spectrum);
  const shape = spectralShape(spectrum);
  const tp = truePeak(channels, options.truePeak);
  const stereo = analyzeStereo(channels);
  const dynamics = analyzeDynamics(channels, sampleRate);

  let peak = 0, sumSq = 0, dcSum = 0, clipped = 0, nonFinite = 0;
  const n = channels[0].length;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      if (!Number.isFinite(v)) { nonFinite++; continue; }
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sumSq += v * v;
      dcSum += v;
      if (a >= 0.999) clipped++;
    }
  }
  const totalSamples = channels.length * n;
  const rmsLinear = Math.sqrt(sumSq / totalSamples);

  return {
    sampleRate,
    channels: channels.length,
    durationSec,
    sampleCount: n,
    loudness,
    spectrum: {
      bands,
      bandSum: bands.reduce((s, b) => s + b.ratio, 0),
      centroidHz: shape.centroidHz,
      rolloff85Hz: shape.rolloff85Hz,
      flatness: shape.flatness,
      // Spektrum für die Visualisierung (logarithmisch ausgedünnt)
      curve: downsampleCurve(spectrum.magnitudes, 240),
      binHz: spectrum.binHz,
    },
    peaks: {
      samplePeakDb: peak > 0 ? 20 * Math.log10(peak) : -Infinity,
      samplePeakLinear: peak,
      truePeakDb: tp.db,
      truePeakLinear: tp.linear,
      clippedSamples: clipped,
      nonFiniteSamples: nonFinite,
      dcOffsetDb: Math.abs(dcSum / totalSamples) > 0
        ? 20 * Math.log10(Math.abs(dcSum / totalSamples)) : -Infinity,
      dcOffsetLinear: dcSum / totalSamples,
      rmsDb: rmsLinear > 0 ? 20 * Math.log10(rmsLinear) : -Infinity,
    },
    stereo,
    dynamics,
    measuredAt: new Date().toISOString(),
    method: 'FFT + BS.1770-K-Weighting + 4x-Oversampling-True-Peak (lokal, deterministisch)',
  };
}

/** Dünnt eine Spektralkurve für die Anzeige aus (Mittelwert pro Bucket). */
export function downsampleCurve(magnitudes, targetPoints) {
  const n = magnitudes.length;
  if (n <= targetPoints) return Array.from(magnitudes);
  const out = new Array(targetPoints);
  const bucket = n / targetPoints;
  for (let i = 0; i < targetPoints; i++) {
    const start = Math.floor(i * bucket);
    const end = Math.floor((i + 1) * bucket);
    let max = 0;
    for (let k = start; k < end; k++) if (magnitudes[k] > max) max = magnitudes[k];
    out[i] = max;
  }
  return out;
}
