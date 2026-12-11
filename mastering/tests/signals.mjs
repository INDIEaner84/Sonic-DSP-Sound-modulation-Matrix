/* ============================================================================
 * Synthetische Testsignale — mathematisch exakt definiert.
 * Jedes Signal hat bekannte, nachrechenbare Eigenschaften (siehe Kommentare),
 * damit Analyse-Erwartungen im Test wirklich überprüfbar sind.
 * ========================================================================== */

/** Sinus mit Amplitude a (Peak = a, RMS = a/√2), optional Stereo-Phase. */
export function sine(freq, seconds, sampleRate = 48000, amp = 0.5, phase = 0) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) ch[i] = amp * Math.sin(2 * Math.PI * freq * i / sampleRate + phase);
  return [ch];
}

/** Stereo-Sinus, rechter Kanal phasenverschoben (Korrelation cos(phaseShift)). */
export function sineStereo(freq, seconds, sampleRate = 48000, amp = 0.5, phaseShiftDeg = 0) {
  const n = Math.round(seconds * sampleRate);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const p = (phaseShiftDeg * Math.PI) / 180;
  for (let i = 0; i < n; i++) {
    const v = Math.sin(2 * Math.PI * freq * i / sampleRate);
    L[i] = amp * v;
    R[i] = amp * Math.sin(2 * Math.PI * freq * i / sampleRate + p);
  }
  return [L, R];
}

/** Weißes Rauschen mit deterministischem RNG und exaktem RMS = amp/√3 (uniform). */
export function whiteNoise(seconds, sampleRate = 48000, amp = 0.3, seed = 12345) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    ch[i] = amp * (2 * (s / 4294967296) - 1); // uniform in [-amp, amp]
  }
  return [ch];
}

/**
 * Pinkes Rauschen (−3 dB/Oktave) über den Paul-Kellett-Economy-Filter
 * (klassischer IIR-Approximation, public domain, keine externe Abhängigkeit).
 * Deterministischer RNG (LCG) → reproduzierbar.
 */
export function pinkNoise(seconds, sampleRate = 48000, amp = 0.2, seed = 999) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  let s = seed;
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const white = 2 * (s / 4294967296) - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    ch[i] = amp * pink;
  }
  // Auf Ziel-Amplitude normieren (Peak = amp) für reproduzierbare Pegel
  let peak = 0;
  for (const v of ch) peak = Math.max(peak, Math.abs(v));
  if (peak > 1e-9) {
    const g = amp / peak;
    for (let i = 0; i < n; i++) ch[i] *= g;
  }
  return [ch];
}

/** Dirac-Impuls bei position (Sekunden) — exakt 1.0 an einem Sample. */
export function impulse(seconds, sampleRate = 48000, position = 0.1) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  const idx = Math.min(n - 1, Math.round(position * sampleRate));
  ch[idx] = 1;
  return [ch];
}

/** Stille. */
export function silence(seconds, sampleRate = 48000, channels = 1) {
  const n = Math.round(seconds * sampleRate);
  return Array.from({ length: channels }, () => new Float32Array(n));
}

/** Konstantspannung als DC-Test. */
export function dc(seconds, sampleRate = 48000, value = 0.1) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  ch.fill(value);
  return [ch];
}

/** Rechteck-Klickfolge (Transienten) mit bekanntem Abstand. */
export function clicks(seconds, sampleRate = 48000, intervalSec = 0.5, amp = 0.8) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  const step = Math.round(intervalSec * sampleRate);
  for (let i = 0; i < n; i += step) {
    ch[i] = amp;
    if (i + 1 < n) ch[i + 1] = -amp * 0.5;
    if (i + 2 < n) ch[i + 2] = amp * 0.25;
  }
  return [ch];
}

/**
 * Rhythmischer Puls-Track mit BPM → für Tempo-Tests mit bekannter Wahrheit.
 * Erzeugt kurze, bandbreitenreiche Bursts auf jedem Beat.
 */
export function pulseTrack(bpm, seconds, sampleRate = 48000, amp = 0.7) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  const period = 60 / bpm;
  let s = 777;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let t = 0; t < seconds; t += period) {
    const start = Math.round(t * sampleRate);
    const len = Math.round(0.06 * sampleRate);
    for (let i = 0; i < len && start + i < n; i++) {
      const env = Math.exp(-i / (0.012 * sampleRate));
      ch[start + i] += amp * env * (2 * rnd() - 1) * 0.9;
      ch[start + i] += amp * env * Math.sin(2 * Math.PI * 90 * i / sampleRate) * 0.6;
    }
  }
  return [ch];
}

/** Stereo-Puls-Track (L/R leicht unterschiedlich für Korrelation < 1). */
export function pulseTrackStereo(bpm, seconds, sampleRate = 48000, amp = 0.6) {
  const mono = pulseTrack(bpm, seconds, sampleRate, amp)[0];
  const L = new Float32Array(mono);
  const R = new Float32Array(mono.length);
  for (let i = 0; i < mono.length; i++) R[i] = mono[i] * 0.85;
  return [L, R];
}

/** Zwei-Ton-Signal (Dur-Terz) für Chroma/Key-Tests. */
export function dyad(freqA, freqB, seconds, sampleRate = 48000, amp = 0.3) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    ch[i] = amp * (Math.sin(2 * Math.PI * freqA * i / sampleRate) + Math.sin(2 * Math.PI * freqB * i / sampleRate)) * 0.9;
  }
  return [ch];
}

/** Dreiklang (drei Frequenzen) für Akkord-/Tonarttests. */
export function triad(freqs, seconds, sampleRate = 48000, amp = 0.25) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (const f of freqs) v += Math.sin(2 * Math.PI * f * i / sampleRate);
    ch[i] = (amp / freqs.length) * v;
  }
  return [ch];
}

/** Material mit Strukturwechseln: laute Abschnitte (Dichte) wechseln mit ruhigen. */
export function structuredTrack(seconds, sampleRate = 48000, sectionSec = 4) {
  const n = Math.round(seconds * sampleRate);
  const ch = new Float32Array(n);
  let s = 4242;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const sections = Math.floor(seconds / sectionSec);
  for (let sec = 0; sec < sections; sec++) {
    const dense = sec % 2 === 0;
    const t0 = sec * sectionSec;
    const i0 = Math.round(t0 * sampleRate);
    const i1 = Math.min(n, Math.round((t0 + sectionSec) * sampleRate));
    const baseFreq = dense ? 220 : 440;
    for (let i = i0; i < i1; i++) {
      const tsec = (i - i0) / sampleRate;
      let v = 0.25 * Math.sin(2 * Math.PI * baseFreq * tsec);
      if (dense) {
        v += 0.18 * (2 * rnd() - 1);
        // Beat-Pulse
        const beatPos = tsec % 0.5;
        if (beatPos < 0.03) v += 0.4 * Math.exp(-beatPos / 0.008) * (2 * rnd() - 1);
      } else {
        v += 0.05 * (2 * rnd() - 1);
      }
      ch[i] = v;
    }
  }
  return [ch];
}

/** Konvertiert Kanäle in ArrayBuffer-WAV-Bytes (für Import-/Export-Tests). */
export function framesToInterleaved(channels) {
  const n = channels[0].length;
  const out = new Float32Array(n * channels.length);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < channels.length; c++) out[i * channels.length + c] = channels[c][i];
  }
  return out;
}

/** Erwarteter RMS eines uniformen Rauschens in [-a, a]: a/√3. */
export const uniformRms = (amp) => amp / Math.sqrt(3);

/** Erwarteter Crest Factor eines Sinus: √2 (≈3.01 dB). */
export const sineCrestDb = 20 * Math.log10(Math.sqrt(2));

/** dBFS eines linearen Werts. */
export const db = (v) => 20 * Math.log10(v);
