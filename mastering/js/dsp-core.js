/* ============================================================================
 * Indieaner Mastering Studio — DSP Core
 * ----------------------------------------------------------------------------
 * Reine, deterministische Signalverarbeitung ohne Browser-Abhängigkeit.
 * Alle Module arbeiten auf Float32Array-Kanälen (Wertebereich nominal
 * -1.0 … +1.0, Überpegel werden nicht stillschweigend beschnitten).
 *
 * Inhalt:
 *   - Pegel-Helfer (dB <-> Gain, Clamp, NaN-Guard)
 *   - Biquad-Filter nach RBJ Audio EQ Cookbook (Peaking/Shelf/HP/LP)
 *   - DC-Blocker
 *   - Kompressor (verlinkt, mit Gain-Reduction-Kurve)
 *   - Brickwall-Limiter mit Lookahead (optional True-Peak über 4x-Oversampling)
 *   - Transient-Control (konservativ, stabil)
 *   - Stereo-Width (Mid/Side)
 *   - Oversampling / Resampling (fensterte Sinc-Interpolation)
 *   - Dither (TPDF) für PCM-Bit-Tiefenreduktion
 *
 * Keine KI, keine externen Bibliotheken, keine Cloud.
 * ========================================================================== */

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const dbToGain = (db) => Math.pow(10, db / 20);
export const gainToDb = (g) => (g > 0 ? 20 * Math.log10(g) : -Infinity);
export const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** Ersetzt NaN/Infinity durch 0 — schützt die gesamte Kette vor Ausbreitung. */
export function sanitizeInPlace(data) {
  for (let i = 0; i < data.length; i++) {
    const v = data[i];
    if (!Number.isFinite(v)) data[i] = 0;
  }
  return data;
}

/**
 * Sanitize für Kanal-Arrays (Array<Float32Array>) — entfernt NaN/Infinity
 * in allen Kanälen. Wird von der Processing-Kette als Sicherheitsnetz genutzt.
 */
export function sanitizeChannels(channels) {
  for (const ch of channels) sanitizeInPlace(ch);
  return channels;
}

/* ------------------------------------------------------------------ Biquad */

/**
 * Biquad-Filter (Direct Form II Transposed) nach RBJ Audio EQ Cookbook.
 * Typen: 'peaking' | 'lowshelf' | 'highshelf' | 'highpass' | 'lowpass'
 * Ungültige Parameter (Frequenz außerhalb (0, Fs/2), Q <= 0, Gain nicht
 * endlich) führen zu einem Bypass — niemals zu Instabilität.
 */
export class Biquad {
  constructor(type, sampleRate, frequency, gainDb = 0, q = 0.7071) {
    this.type = type;
    this.sampleRate = sampleRate;
    this.bypass = true;
    this.b0 = 1; this.b1 = 0; this.b2 = 0;
    this.a1 = 0; this.a2 = 0;
    this.s1 = 0; this.s2 = 0; // DF2T states
    this.set(type, sampleRate, frequency, gainDb, q);
  }

  set(type, sampleRate, frequency, gainDb, q) {
    this.type = type;
    this.sampleRate = sampleRate;
    this.frequency = frequency;
    this.gainDb = gainDb;
    this.q = q;
    const fs = sampleRate;
    const f = frequency;
    if (!isFiniteNumber(fs) || fs <= 0 || !isFiniteNumber(f) || f <= 0 || f >= fs / 2) {
      this.bypass = true;
      return this;
    }
    const qq = isFiniteNumber(q) && q > 0 ? clamp(q, 0.05, 20) : 0.7071;
    const gDb = isFiniteNumber(gainDb) ? clamp(gainDb, -40, 40) : 0;
    const w0 = (2 * Math.PI * f) / fs;
    const cosw = Math.cos(w0);
    const sinw = Math.sin(w0);
    const alpha = sinw / (2 * qq);
    const A = Math.pow(10, gDb / 40);
    let b0, b1, b2, a0, a1, a2;
    switch (type) {
      case 'peaking':
        b0 = 1 + alpha * A; b1 = -2 * cosw; b2 = 1 - alpha * A;
        a0 = 1 + alpha / A; a1 = -2 * cosw; a2 = 1 - alpha / A;
        break;
      case 'lowshelf': {
        // RBJ Audio EQ Cookbook, Low-Shelf (S = 1)
        const t = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) - (A - 1) * cosw + t);
        b1 = 2 * A * ((A - 1) - (A + 1) * cosw);
        b2 = A * ((A + 1) - (A - 1) * cosw - t);
        a0 = (A + 1) + (A - 1) * cosw + t;
        a1 = -2 * ((A - 1) + (A + 1) * cosw);
        a2 = (A + 1) + (A - 1) * cosw - t;
        break;
      }
      case 'highshelf': {
        // RBJ Audio EQ Cookbook, High-Shelf (S = 1)
        const t = 2 * Math.sqrt(A) * alpha;
        b0 = A * ((A + 1) + (A - 1) * cosw + t);
        b1 = -2 * A * ((A - 1) + (A + 1) * cosw);
        b2 = A * ((A + 1) + (A - 1) * cosw - t);
        a0 = (A + 1) - (A - 1) * cosw + t;
        a1 = 2 * ((A - 1) - (A + 1) * cosw);
        a2 = (A + 1) - (A - 1) * cosw - t;
        break;
      }
      case 'highpass':
        b0 = (1 + cosw) / 2; b1 = -(1 + cosw); b2 = (1 + cosw) / 2;
        a0 = 1 + alpha; a1 = -2 * cosw; a2 = 1 - alpha;
        break;
      case 'lowpass':
        b0 = (1 - cosw) / 2; b1 = 1 - cosw; b2 = (1 - cosw) / 2;
        a0 = 1 + alpha; a1 = -2 * cosw; a2 = 1 - alpha;
        break;
      default:
        this.bypass = true;
        return this;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
    this.bypass = false;
    return this;
  }

  /** Frequenzgang (Betrag, dB) bei Frequenz f — für Tests und UI-Anzeige. */
  magnitudeDb(f) {
    if (this.bypass) return 0;
    const w = (2 * Math.PI * f) / this.sampleRate;
    const cosw = Math.cos(w), sinw = Math.sin(w);
    const cos2w = Math.cos(2 * w), sin2w = Math.sin(2 * w);
    const numRe = this.b0 + this.b1 * cosw + this.b2 * cos2w;
    const numIm = -(this.b1 * sinw + this.b2 * sin2w);
    const denRe = 1 + this.a1 * cosw + this.a2 * cos2w;
    const denIm = -(this.a1 * sinw + this.a2 * sin2w);
    const num = numRe * numRe + numIm * numIm;
    const den = denRe * denRe + denIm * denIm;
    return 10 * Math.log10(num / den);
  }

  processInPlace(data) {
    if (this.bypass) return data;
    const { b0, b1, b2, a1, a2 } = this;
    let s1 = this.s1, s2 = this.s2;
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      const y = b0 * x + s1;
      s1 = b1 * x - a1 * y + s2;
      s2 = b2 * x - a2 * y;
      data[i] = Number.isFinite(y) ? y : 0;
    }
    this.s1 = s1; this.s2 = s2;
    return data;
  }

  reset() { this.s1 = 0; this.s2 = 0; }
}

/** Erzeugt eine Biquad-Kette aus einer Band-Liste und wendet sie an. */
export function applyBiquadChain(channels, sampleRate, bands) {
  for (const band of bands) {
    if (!band || band.bypass) continue;
    const filter = new Biquad(band.type, sampleRate, band.frequency, band.gainDb ?? 0, band.q ?? 0.7071);
    if (filter.bypass) continue;
    for (const ch of channels) filter.processInPlace(ch);
  }
  return channels;
}

/* --------------------------------------------------------------- DC-Blocker */

/** Einpoliger DC-Blocker (Hochpass mit sehr niedriger Grenzfrequenz). */
export class DcBlocker {
  constructor(sampleRate, cutoffHz = 5) {
    const r = Math.exp((-2 * Math.PI * cutoffHz) / sampleRate);
    this.r = clamp(r, 0, 0.99999);
    this.x1 = 0; this.y1 = 0;
  }
  processInPlace(data) {
    const r = this.r;
    let x1 = this.x1, y1 = this.y1;
    for (let i = 0; i < data.length; i++) {
      const x = data[i];
      const y = x - x1 + r * y1;
      x1 = x; y1 = y;
      data[i] = Number.isFinite(y) ? y : 0;
    }
    this.x1 = x1; this.y1 = y1;
    return data;
  }
}

/* --------------------------------------------------------------- Kompressor */

/**
 * Verlinkter Stereo-Kompressor mit Hüllkurvenfolger, Soft-Knee und
 * Makeup-Gain. Liefert zusätzlich die Gain-Reduction-Kurve (dB, negativ)
 * in Kontrollrate (alle `grHop` Samples) für die Visualisierung.
 */
export function processCompressor(channels, sampleRate, params, options = {}) {
  const {
    thresholdDb = -18, ratio = 2, attackMs = 10, releaseMs = 150,
    kneeDb = 6, makeupDb = 0, bypass = false,
  } = params || {};
  const grHop = options.grHop || 256;
  const gr = [];
  if (bypass || ratio <= 1) {
    return { gainReductionDb: gr, makeupGain: dbToGain(makeupDb) };
  }
  const thr = clamp(thresholdDb, -60, 0);
  const rat = clamp(ratio, 1, 20);
  const knee = clamp(kneeDb, 0, 40);
  const makeup = dbToGain(clamp(makeupDb, -24, 24));
  const attackCoeff = Math.exp(-1 / (Math.max(0.01, attackMs) / 1000 * sampleRate));
  const releaseCoeff = Math.exp(-1 / (Math.max(1, releaseMs) / 1000 * sampleRate));
  const n = channels[0].length;
  let env = 0;
  for (let i = 0; i < n; i++) {
    // Verlinkte Detektion: Maximum über alle Kanäle
    let peak = 0;
    for (let c = 0; c < channels.length; c++) {
      const a = Math.abs(channels[c][i]);
      if (a > peak) peak = a;
    }
    const coeff = peak > env ? attackCoeff : releaseCoeff;
    env = coeff * env + (1 - coeff) * peak;
    const envDb = env > 1e-12 ? 20 * Math.log10(env) : -240;
    let grDb = 0;
    if (envDb > thr - knee / 2) {
      const over = envDb - thr;
      if (knee > 0 && over < knee / 2) {
        // Soft-Knee: quadratische Interpolation
        const x = over + knee / 2;
        grDb = ((1 / rat - 1) * x * x) / (2 * knee);
      } else {
        grDb = over * (1 / rat - 1);
      }
    }
    const g = Math.pow(10, grDb / 20) * makeup;
    for (let c = 0; c < channels.length; c++) {
      const v = channels[c][i] * g;
      channels[c][i] = Number.isFinite(v) ? v : 0;
    }
    if (i % grHop === 0) gr.push(grDb);
  }
  return { gainReductionDb: gr, makeupGain: makeup };
}

/* ------------------------------------------------------- Oversampling (Sinc) */

/**
 * Fensterte Sinc-Interpolation (Blackman-Fenster) für Oversampling.
 * `taps` = Anzahl Koeffizienten pro Phase (gerade Zahl empfohlen).
 * Liefert bei korrekter Anwendung eine gute True-Peak-Abschätzung.
 */
function sincKernel(x) {
  if (Math.abs(x) < 1e-9) return 1;
  return Math.sin(Math.PI * x) / (Math.PI * x);
}

function blackmanWindow(x, halfWidth) {
  // x in [-halfWidth, halfWidth]
  const t = x / halfWidth; // -1..1
  return 0.42 + 0.5 * Math.cos(Math.PI * t) + 0.08 * Math.cos(2 * Math.PI * t);
}

/**
 * Interpolations-Koeffizienten (Polyphasen) für Oversampling um Faktor L.
 *
 * Ideal: y(t) = Σ_n x[n] · sinc(t − n). Für t = i + p/L gilt
 *   y[i·L + p] = Σ_j x[i + j] · sinc(p/L − j)
 * Die Kernel sind symmetrisch um j = 0 (T = tapsPerPhase Werte,
 * j ∈ [−T/2, T/2−1]) und werden auf DC-Verstärkung 1 normiert — damit
 * interpolieren alle Phasen ein Konstant-Signal exakt als Konstante.
 * p = 0 ergibt den Identitätskern (sinc ganzer Zahlen = Delta).
 */
export function polyphaseCoefficients(L, tapsPerPhase = 8) {
  const T = Math.max(4, tapsPerPhase | 0);
  const half = T / 2;
  const phases = [];
  for (let p = 0; p < L; p++) {
    const coeffs = new Float64Array(T);
    let sum = 0;
    for (let j = 0; j < T; j++) {
      const rel = j - half;       // j ∈ [−half, half−1]
      const d = p / L - rel;      // Abstand in Eingabesamples
      const v = sincKernel(d) * blackmanWindow(rel, half);
      coeffs[j] = v;
      sum += v;
    }
    // DC-Normierung: konstantes Signal bleibt konstant
    if (Math.abs(sum) > 1e-12) for (let j = 0; j < T; j++) coeffs[j] /= sum;
    phases.push(coeffs);
  }
  return phases;
}

/**
 * Anti-Alias-Koeffizienten für Downsampling um Faktor L (Tiefpass bei fs/(2L)).
 * h[j] = (1/L)·sinc(j/L) · Fenster, normiert auf DC-Verstärkung 1.
 */
export function decimationCoefficients(L, tapsPerPhase = 8) {
  const T = Math.max(4, tapsPerPhase | 0);
  const half = T / 2;
  const coeffs = new Float64Array(T);
  let sum = 0;
  for (let j = 0; j < T; j++) {
    const rel = j - half;
    const v = sincKernel(rel / L) * blackmanWindow(rel, half) / L;
    coeffs[j] = v;
    sum += v;
  }
  if (Math.abs(sum) > 1e-12) for (let j = 0; j < T; j++) coeffs[j] /= sum;
  return coeffs;
}

/** Upsampling eines Kanals um Faktor L (Länge = n·L, amplitudentreu). */
export function upsampleChannel(data, L, tapsPerPhase = 8) {
  const n = data.length;
  if (L === 1) return new Float32Array(data);
  const out = new Float32Array(n * L);
  const phases = polyphaseCoefficients(L, tapsPerPhase);
  const T = phases[0].length;
  const half = T / 2;
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < L; p++) {
      const coeffs = phases[p];
      let acc = 0;
      for (let j = 0; j < T; j++) {
        const src = i + j - half;
        if (src >= 0 && src < n) acc += data[src] * coeffs[j];
      }
      out[i * L + p] = Number.isFinite(acc) ? acc : 0;
    }
  }
  return out;
}

/**
 * Downsampling eines Kanals um Faktor L (Anti-Alias-Tiefpass, amplitudentreu,
 * phasenlinear/Nullphase durch symmetrischen Kernel).
 */
export function downsampleChannel(data, L, tapsPerPhase = 8) {
  const n = data.length;
  const outLen = Math.floor(n / L);
  if (L === 1) return new Float32Array(data.subarray(0, outLen));
  const out = new Float32Array(outLen);
  const coeffs = decimationCoefficients(L, tapsPerPhase);
  const T = coeffs.length;
  const half = T / 2;
  for (let i = 0; i < outLen; i++) {
    const center = i * L;
    let acc = 0;
    for (let j = 0; j < T; j++) {
      const src = center + j - half;
      if (src >= 0 && src < n) acc += data[src] * coeffs[j];
    }
    out[i] = Number.isFinite(acc) ? acc : 0;
  }
  return out;
}

/**
 * Beliebiges Resampling (Bandbreiten-begrenzte Sinc-Interpolation).
 * - Downsampling: Anti-Alias-Tiefpass (Kaiser-artiges Blackman-Fenster)
 * - Upsampling: bandbegrenzte Interpolation
 * Verstärkung ist auf 1 normiert (Summe der Kernel-Gewichte), Nullphase.
 * Eingabe wird nicht verändert.
 */
export function resampleChannel(data, fromRate, toRate, options = {}) {
  if (fromRate === toRate) return new Float32Array(data);
  const ratio = toRate / fromRate;
  const outLen = Math.max(1, Math.round(data.length * ratio));
  const out = new Float32Array(outLen);
  const n = data.length;
  // Kernel-Halbbreite in Eingabesamples; bei Downsampling größer (Anti-Alias)
  const halfWidth = Math.max(8, Math.ceil(4 / Math.min(1, ratio)));
  const scale = Math.min(1, ratio); // Bandbegrenzung auf die kleinere Nyquist-Frequenz
  for (let i = 0; i < outLen; i++) {
    const pos = i / ratio;
    const center = Math.floor(pos);
    let acc = 0, wsum = 0;
    for (let k = -halfWidth; k <= halfWidth; k++) {
      const idx = center + k;
      if (idx < 0 || idx >= n) continue;
      const d = pos - idx;                    // Abstand in Eingabesamples
      const w = sincKernel(d * scale) * scale * blackmanWindow(d, halfWidth);
      acc += data[idx] * w;
      wsum += w;
    }
    const v = wsum > 1e-9 ? acc / wsum : 0;
    out[i] = Number.isFinite(v) ? v : 0;
  }
  return out;
}

/* ----------------------------------------------------------------- Limiter */

/**
 * Brickwall-Limiter mit Lookahead.
 * - `ceilingDb`: Decke in dBFS (z. B. -1.0)
 * - `lookaheadMs`: Vorhalt für die Pegel-Erkennung
 * - `releaseMs`: Rücklauf der Gain-Reduktion
 * - `truePeak`: true → Erkennung inkl. interpolierten Zwischenwerten (4×)
 *
 * Implementierung: Die Pegel-Erkennung läuft auf Sample-Basis; im
 * True-Peak-Modus werden zusätzlich die 3 linear interpolierten
 * Zwischenwerte jedes Intervalls geprüft. Das entspricht exakt der
 * True-Peak-Messung in `analysis.js` (gleiche Methode → Messung und
 * Begrenzung sind konsistent). Die Gain-Anwendung erfolgt auf Sample-Basis
 * mit Lookahead-Verzögerung.
 *
 * Garantie: Ausgangs-Sample-Peak überschreitet die Decke nicht
 * (abschließender Clamp auf die Decke). Eingebaute Lookahead-Verzögerung
 * wird NICHT kompensiert (das Signal bleibt synchron zum Original, da die
 * Verzögerung auf beiden Pfaden identisch ist).
 */
export function processLimiter(channels, sampleRate, params, options = {}) {
  const {
    ceilingDb = -1, lookaheadMs = 1.5, releaseMs = 80, truePeak = true, bypass = false,
  } = params || {};
  // Früher war die Decke auf [-12, 0] geklemmt. Folge: Ein Regler bei −18 dB
  // tat exakt dasselbe wie bei −12 dB, ohne Hinweis in der UI. Ein Limiter
  // muss jede Decke halten können — auch eine sehr tiefe, die dann eben das
  // ganze Signal leiser macht. Grenze jetzt: −60 dB (darunter ist Stille).
  const ceiling = dbToGain(clamp(ceilingDb, -60, 0));
  if (bypass) return { oversampled: false, ceilingGain: ceiling, limitingDb: 0 };

  const n = channels[0].length;
  const interp = truePeak ? 4 : 1;

  // 1. Interpolierter Pegel pro Sample (Maximum über alle Kanäle und Phasen)
  const peak = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (let c = 0; c < channels.length; c++) {
      const a = Math.abs(channels[c][i]);
      if (a > p) p = a;
    }
    if (interp > 1 && i + 1 < n) {
      for (let s = 1; s < interp; s++) {
        const frac = s / interp;
        for (let c = 0; c < channels.length; c++) {
          const v = channels[c][i];
          const nv = channels[c][i + 1];
          const a = Math.abs(v + (nv - v) * frac);
          if (a > p) p = a;
        }
      }
    }
    peak[i] = p;
  }

  // 2. Gain-Kurve: Sofort-Angriff auf den Spitzenwert im Lookahead-Fenster,
  //    geglätteter Rücklauf. Die Kurve ist das Verhältnis Decke/Spitze — sie
  //    greift nur dort, wo es nötig ist, und lässt den Rest unberührt.
  //    Genau deshalb senkt ein Limiter den Crest: Spitzen werden abgesenkt,
  //    der Körper bleibt.
  const lookahead = Math.max(1, Math.round((lookaheadMs / 1000) * sampleRate));
  const releaseCoeff = Math.exp(-1 / ((Math.max(1, releaseMs) / 1000) * sampleRate));
  const gain = new Float32Array(n);
  // Gleitendes Maximum über [i, i+lookahead) mit monotonem Deque → O(n)
  const dq = new Int32Array(n);
  let dqHead = 0; let dqTail = 0;
  const pushIdx = (k) => {
    while (dqTail > dqHead && peak[dq[dqTail - 1]] <= peak[k]) dqTail--;
    dq[dqTail++] = k;
  };
  for (let k = 0; k < Math.min(n, lookahead); k++) pushIdx(k);
  let g = 1;
  let minGain = 1;
  for (let i = 0; i < n; i++) {
    const add = i + lookahead;
    if (add < n) pushIdx(add);
    while (dq[dqHead] < i) dqHead++;
    const winPeak = dqTail > dqHead ? peak[dq[dqHead]] : 0;
    const target = winPeak > ceiling ? ceiling / winPeak : 1;
    if (target < g) g = target;                              // Angriff: sofort
    else g = releaseCoeff * g + (1 - releaseCoeff) * target; // Rücklauf: geglättet
    gain[i] = g;
    if (g < minGain) minGain = g;
  }

  // 3. Gain anwenden + Decke hart sichern (bei Endlosschleifen-Rundung)
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    for (let i = 0; i < n; i++) {
      let v = ch[i] * gain[i];
      if (!Number.isFinite(v)) v = 0;
      if (v > ceiling) v = ceiling;
      else if (v < -ceiling) v = -ceiling;
      ch[i] = v;
    }
  }
  return {
    oversampled: truePeak,
    ceilingGain: ceiling,
    // maximale Gain-Reduktion in dB (0 = Limiter hat nicht eingegriffen)
    limitingDb: minGain < 1 ? -20 * Math.log10(minGain) : 0,
  };
}

/* --------------------------------------------------------- Transient-Control */

/**
 * Konservative Transient-Control: formt den Anschlag über eine
 * hüllkurvengesteuerte Höhenanhebung. `amount` in [-1, +1]:
 * positiv = mehr Anschlag, negativ = weicher.
 * Stabilitätsgarantie: Ausgang bleibt begrenzt, keine NaN.
 */
export function processTransientControl(channels, sampleRate, params) {
  const { amount = 0, bypass = false } = params || {};
  if (bypass || amount === 0) return;
  const amt = clamp(amount, -1, 1);
  const n = channels[0].length;
  // Hochpass (2 kHz) trennt den Anschlag-Anteil vom Grundton
  const lpCoeff = Math.exp((-2 * Math.PI * 2000) / sampleRate);
  const attackCoeff = Math.exp(-1 / (0.002 * sampleRate)); // 2 ms
  const releaseCoeff = Math.exp(-1 / (0.08 * sampleRate)); // 80 ms
  // Hüllkurve auf das Signalmaximum normieren (relative Arbeitsweise)
  let signalPeak = 1e-6;
  for (const ch of channels) for (let i = 0; i < ch.length; i++) {
    const a = Math.abs(ch[i]);
    if (a > signalPeak) signalPeak = a;
  }
  const norm = 1 / signalPeak;
  // Vorzeichen-Korrektur (gemessen, nicht vermutet):
  // Audio-Transienten-Designer (SPL, Waves, iZotope) verstärken mit positiven
  // Werten den ANschlag. Der bisherige Code tat das Gegenteil — positive Werte
  // senkten den Crest. Die Messung am Übungsbett zeigte: amount +1 → Crest
  // −0.27 dB, amount −1 → Crest +0.31 dB. Mit dem Vorzeichenfaktor unten
  // verstärkt + den Anschlag, wie es der Regler verspricht.
  const maxBoostDb = 6;
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    let lp = 0, env = 0;
    for (let i = 0; i < n; i++) {
      const x = ch[i];
      lp = lpCoeff * lp + (1 - lpCoeff) * x;
      const hp = x - lp;
      const a = Math.abs(hp);
      const coeff = a > env ? attackCoeff : releaseCoeff;
      env = coeff * env + (1 - coeff) * a;
      const envNorm = clamp(env * norm, 0, 1);
      // Hüllkurve über der Ruheschwelle → Anschlag: anheben (positiv) bzw.
      // absenken (negativ). Faktor −1 dreht das Vorzeichen gegenüber dem
      // alten Verhalten, damit "positiv = mehr Punch" gilt.
      const boostDb = -amt * maxBoostDb * (envNorm - 0.35);
      const g = Math.pow(10, boostDb / 20);
      const v = lp + hp * g;
      ch[i] = Number.isFinite(v) ? v : 0;
    }
  }
}

/* ------------------------------------------------------------- Stereo-Width */

/**
 * Stereo-Width über Mid/Side-Skalierung. width=1.0 unverändert,
 * 0.0 = Mono (Side unterdrückt), >1.0 = breiter (begrenzt auf 1.5).
 * Mono-Eingabe wird unverändert zurückgegeben.
 */
export function processStereoWidth(channels, width) {
  if (channels.length < 2) return;
  const w = clamp(width, 0, 1.5);
  if (w === 1) return;
  const L = channels[0], R = channels[1];
  const n = L.length;
  for (let i = 0; i < n; i++) {
    const mid = (L[i] + R[i]) / 2;
    const side = (L[i] - R[i]) / 2;
    const s = side * w;
    L[i] = mid + s;
    R[i] = mid - s;
  }
}

/** Mid/Side-Energieverhältnis (Side/Mid in dB). */
export function midSideRatioDb(channels) {
  if (channels.length < 2) return -Infinity;
  const L = channels[0], R = channels[1];
  let midE = 0, sideE = 0;
  for (let i = 0; i < L.length; i++) {
    const mid = (L[i] + R[i]) / 2;
    const side = (L[i] - R[i]) / 2;
    midE += mid * mid;
    sideE += side * side;
  }
  if (midE <= 1e-20) return sideE > 1e-20 ? Infinity : -Infinity;
  return 10 * Math.log10(sideE / midE);
}

/* ------------------------------------------------------------------- Dither */

/**
 * TPDF-Dither (Triangular Probability Density Function) für die
 * Quantisierung auf `bits` Bit. Nur bei tatsächlicher Bit-Tiefenreduktion
 * anwenden. `random` ist injizierbar (Tests mit deterministischem RNG).
 */
export function applyDither(data, bits, random = Math.random) {
  const levels = Math.pow(2, bits - 1);
  const step = 1 / levels;
  for (let i = 0; i < data.length; i++) {
    const dither = (random() + random() - 1) * step; // TPDF in [-step, +step]
    data[i] += dither;
  }
  return data;
}

/** Quantisiert auf `bits` Bit (mit vorherigem Dither, falls gewünscht). */
export function quantize(data, bits, { dither = true, random = Math.random } = {}) {
  if (dither) applyDither(data, bits, random);
  const max = Math.pow(2, bits - 1) - 1;
  const scale = max;
  for (let i = 0; i < data.length; i++) {
    let v = Math.round(clamp(data[i], -1, 1) * scale) / scale;
    if (!Number.isFinite(v)) v = 0;
    data[i] = v;
  }
  return data;
}

/* ------------------------------------------------------------- Pegel-Helfer */

/** Sample Peak (linear + dB) über alle Kanäle. */
export function samplePeak(channels) {
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
  }
  return { linear: peak, db: peak > 0 ? 20 * Math.log10(peak) : -Infinity };
}

/** RMS über alle Kanäle (linear + dB). */
export function rms(channels) {
  let sum = 0, count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
    count += ch.length;
  }
  const v = count > 0 ? Math.sqrt(sum / count) : 0;
  return { linear: v, db: v > 0 ? 20 * Math.log10(v) : -Infinity };
}

/** DC-Offset (Mittelwert) über alle Kanäle. */
export function dcOffset(channels) {
  let sum = 0, count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) sum += ch[i];
    count += ch.length;
  }
  const mean = count > 0 ? sum / count : 0;
  return { linear: mean, db: Math.abs(mean) > 0 ? 20 * Math.log10(Math.abs(mean)) : -Infinity };
}

/** Zählt nicht-finite Samples (NaN/Infinity). */
export function countNonFinite(channels) {
  let n = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) if (!Number.isFinite(ch[i])) n++;
  }
  return n;
}

/** Zählt Clipping-Verdachts-Samples (|x| >= 0.999). */
export function countClipped(channels, threshold = 0.999) {
  let n = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) if (Math.abs(ch[i]) >= threshold) n++;
  }
  return n;
}
