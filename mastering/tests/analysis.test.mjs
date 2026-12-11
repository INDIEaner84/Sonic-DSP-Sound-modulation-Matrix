import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import {
  analyzeLoudness, truePeak, analyzeStereo, analyzeDynamics, analyzeAudio,
  bandEnergies, averageSpectrum, fftMagnitude, percentile, mixToMono, BANDS,
} from '../js/analysis.js';
import { sine, sineStereo, whiteNoise, pinkNoise, impulse, silence, dc, db, sineCrestDb } from './signals.mjs';

setFile('mastering/tests/analysis.test.mjs');
const SR = 48000;

/* ───────────────────────────────────────────────────────────────── FFT ── */

test('FFT: Sinus bei exakt einer Bin-Frequenz liefert Peak in dieser Bin', () => {
  const N = 1024;
  const bin = 64; // exakt
  const frame = new Float32Array(N);
  for (let i = 0; i < N; i++) frame[i] = Math.sin(2 * Math.PI * bin * i / N);
  const mag = fftMagnitude(frame);
  let maxBin = 0, maxVal = 0;
  for (let k = 1; k < mag.length; k++) if (mag[k] > maxVal) { maxVal = mag[k]; maxBin = k; }
  eq(maxBin, bin, 'Peak-Bin');
});

test('FFT: Parsevals Theorem (Energie bei Rechteckimpuls)', () => {
  const N = 512;
  const frame = new Float32Array(N);
  frame[0] = 1;
  const mag = fftMagnitude(frame);
  // Energiesumme der einseitigen Magnituden * 2/N² ≈ Signalenergie
  // Einseitiges Spektrum: Bin 0 und Nyquist nur einmal, alle anderen doppelt
  let energy = mag[0] * mag[0] + mag[mag.length - 1] * mag[mag.length - 1];
  for (let k = 1; k < mag.length - 1; k++) energy += 2 * mag[k] * mag[k];
  energy /= (N * N);
  near(energy, 1 / N, 1e-6, 'Parseval-Energie');
});

/* ──────────────────────────────────────────────────────────── Loudness ── */

test('Loudness: Sinus −20 dBFS (Peak 0,1) entspricht K-gewichtet ≈ −23,0 LUFS', () => {
  // BS.1770: 1 kHz voll ausgesteuert (Peak 1.0) ≈ 0 LUFS.
  // Peak 0.1 → −20 dBFS. K-Gewichtung bei 1 kHz ≈ 0 dB → ca. −23 LUFS bei Sinus-RMS −23 dB.
  const [sig] = sine(1000, 5, SR, 0.1);
  const l = analyzeLoudness([sig], SR);
  const rmsDb = db(0.1 / Math.SQRT2); // −23,01 dBFS RMS
  // K-Gewichtung addiert bei 1 kHz etwa +0.7 dB (Kanal-Summierung −0.691 + 0.7 ≈ 0)
  assert(Number.isFinite(l.integratedLufs), 'Integrated muss gemessen werden');
  near(l.integratedLufs, rmsDb + 0.7, 1.5, 'Integrated LUFS eines 1-kHz-Sinus');
});

test('Loudness: doppelte Amplitude = +6 LU', () => {
  const [a] = sine(1000, 4, SR, 0.1);
  const [b] = sine(1000, 4, SR, 0.2);
  const la = analyzeLoudness([a], SR).integratedLufs;
  const lb = analyzeLoudness([b], SR).integratedLufs;
  near(lb - la, 6.02, 0.3, 'Pegeldifferenz 6 dB');
});

test('Loudness: Stille wird korrekt gegatet (null LUFS, keine NaN)', () => {
  const [sig] = silence(5, SR);
  const l = analyzeLoudness([sig], SR);
  assert(l.integratedLufs === null || !Number.isFinite(l.integratedLufs), `Stille muss null/unendlich liefern: ${l.integratedLufs}`);
  assert(Number.isFinite(l.lraLu), 'LRA muss eine Zahl sein');
});

test('Loudness: LRA ist bei konstantem Pegel klein, bei Dynamik größer', () => {
  const [constSig] = sine(1000, 10, SR, 0.2);
  const lConst = analyzeLoudness([constSig], SR);

  // Dynamisches Signal: 5 s leise, 5 s laut
  const dyn = new Float32Array(10 * SR);
  for (let i = 0; i < 5 * SR; i++) dyn[i] = 0.02 * Math.sin(2 * Math.PI * 1000 * i / SR);
  for (let i = 5 * SR; i < 10 * SR; i++) dyn[i] = 0.5 * Math.sin(2 * Math.PI * 1000 * i / SR);
  const lDyn = analyzeLoudness([dyn], SR);

  assert(lConst.lraLu < 1, `LRA bei konstantem Signal sollte klein sein: ${lConst.lraLu}`);
  assert(lDyn.lraLu > 10, `LRA bei Dynamik sollte groß sein: ${lDyn.lraLu}`);
});

test('Loudness: Stereo-Sinus gleicher Amplitude ist ~3 dB lauter als Mono (Summierung)', () => {
  const [m] = sine(1000, 4, SR, 0.1);
  const st = sineStereo(1000, 4, SR, 0.1, 0); // identisch in beiden Kanälen
  const lMono = analyzeLoudness([m], SR).integratedLufs;
  const lStereo = analyzeLoudness(st, SR).integratedLufs;
  near(lStereo - lMono, 3.01, 0.5, 'Stereosumme (+3 dB)');
});

test('Loudness: Short-Term-Werte liegen in plausiblem Bereich', () => {
  const [sig] = sine(1000, 8, SR, 0.3);
  const l = analyzeLoudness([sig], SR);
  assert(l.shortTerm.length > 0, 'Short-Term-Werte vorhanden');
  for (const s of l.shortTerm) {
    assert(Number.isFinite(s.lufs), 'Short-Term endlich');
    near(s.lufs, l.integratedLufs, 1.5, 'Short-Term nahe Integrated bei konstantem Signal');
  }
});

/* ─────────────────────────────────────────────────────────── True Peak ── */

test('True Peak: Sinus mit Peak 0,5 → True Peak ≈ −6 dBTP', () => {
  const [sig] = sine(1000, 1, SR, 0.5);
  const tp = truePeak([sig]);
  near(tp.db, db(0.5), 0.5, 'True Peak eines 1-kHz-Sinus');
});

test('True Peak ≥ Sample Peak (Oversampling-Erkennung)', () => {
  const [sig] = sine(11025, 0.5, SR, 0.9); // nahe Nyquist → inter-sample peaks
  const tp = truePeak([sig]);
  let sp = 0;
  for (const v of sig) sp = Math.max(sp, Math.abs(v));
  assert(tp.linear >= sp - 1e-6, `True Peak ${tp.linear} < Sample Peak ${sp}`);
});

test('True Peak: Stille → −Infinity dB', () => {
  const [sig] = silence(0.5, SR);
  const tp = truePeak([sig]);
  eq(tp.db, -Infinity);
  eq(tp.linear, 0);
});

/* ─────────────────────────────────────────────────────────────── Stereo ─ */

test('Stereo: identische Kanäle → Korrelation 1, kein Side-Anteil', () => {
  const [sig] = sine(440, 1, SR, 0.5);
  const st = analyzeStereo([new Float32Array(sig), new Float32Array(sig)]);
  near(st.correlation, 1, 1e-6, 'Korrelation');
  eq(st.midSideDb, -Infinity);
  assert(st.monoCompatible, 'mono-kompatibel');
});

test('Stereo: 90°-Phasenschiebung → Korrelation ≈ 0', () => {
  const st = analyzeStereo(sineStereo(440, 1, SR, 0.5, 90));
  near(st.correlation, 0, 0.02, 'Korrelation bei 90°');
  assert(st.phaseWarning, 'Phasenwarnung erwartet');
});

test('Stereo: 180° gegenphasig → Korrelation ≈ −1', () => {
  const st = analyzeStereo(sineStereo(440, 1, SR, 0.5, 180));
  near(st.correlation, -1, 0.02, 'Korrelation bei 180°');
  assert(!st.monoCompatible, 'nicht mono-kompatibel');
});

test('Stereo: 45° Phasenschiebung → Korrelation ≈ cos(45°) = 0,707', () => {
  const st = analyzeStereo(sineStereo(440, 1, SR, 0.5, 45));
  near(st.correlation, Math.cos(Math.PI / 4), 0.02, 'Korrelation bei 45°');
});

test('Stereo: Mono-Erkennung', () => {
  const [sig] = sine(440, 0.5, SR, 0.3);
  const st = analyzeStereo([sig]);
  assert(st.isMono, 'Einkanal-Signal muss als Mono erkannt werden');
  eq(st.correlation, 1);
});

test('Stereo: Links lastig → positive Balance', () => {
  const n = SR;
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = 0.4 * Math.sin(2 * Math.PI * 440 * i / SR); R[i] = 0.2 * Math.sin(2 * Math.PI * 440 * i / SR); }
  const st = analyzeStereo([L, R]);
  near(st.balanceDb, 6.02, 0.2, 'Balance L/R bei halber Amplitude rechts');
});

/* ────────────────────────────────────────────────────────────── Dynamik ─ */

test('Dynamik: Sinus hat Crest ≈ 3,01 dB', () => {
  const [sig] = sine(1000, 1, SR, 0.5);
  const d = analyzeDynamics([sig], SR);
  near(d.crestDb, sineCrestDb, 0.15, 'Crest Factor');
});

test('Dynamik: Stille → Stille-Anteil ≈ 1', () => {
  const [sig] = silence(2, SR);
  const d = analyzeDynamics([sig], SR);
  near(d.silenceRatio, 1, 0.02, 'Stille-Anteil');
});

test('Dynamik: Klickfolge hat Transienten', () => {
  const n = 4 * SR;
  const sig = new Float32Array(n);
  for (let t = 0; t < 4; t++) sig[Math.round(t * SR) ] = 0.8;
  const d = analyzeDynamics([sig], SR);
  // Spitzen erzeugen hohen Crest
  assert(d.crestDb > 10, `Crest bei Klicks sollte hoch sein: ${d.crestDb}`);
});

test('Dynamik: Dynamikumfang bei konstantem Signal klein, bei Wechsel groß', () => {
  const [constSig] = sine(1000, 4, SR, 0.3);
  const dConst = analyzeDynamics([constSig], SR);
  const dyn = new Float32Array(4 * SR);
  for (let i = 0; i < 2 * SR; i++) dyn[i] = 0.005 * Math.sin(2 * Math.PI * 440 * i / SR);
  for (let i = 2 * SR; i < 4 * SR; i++) dyn[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / SR);
  const dDyn = analyzeDynamics([dyn], SR);
  assert(dDyn.dynamicRangeDb > dConst.dynamicRangeDb, `Dynamikbereich: ${dDyn.dynamicRangeDb} vs ${dConst.dynamicRangeDb}`);
});

/* ──────────────────────────────────────────────────────────── Spektrum ── */

test('Bandenergien: 40-Hz-Sinus liegt im Subband', () => {
  const [sig] = sine(40, 2, SR, 0.5);
  const spec = averageSpectrum([sig], SR, { fftSize: 4096, hop: 4096 });
  const bands = bandEnergies(spec);
  const sub = bands.find((b) => b.id === 'sub');
  assert(sub.ratio > 0.85, `Sub-Anteil zu gering: ${sub.ratio}. Bänder: ${JSON.stringify(bands.map((b) => [b.id, +b.ratio.toFixed(3)]))}`);
});

test('Bandenergien: 8-kHz-Sinus liegt im Treble-Band', () => {
  const [sig] = sine(8000, 2, SR, 0.5);
  const spec = averageSpectrum([sig], SR, { fftSize: 4096, hop: 4096 });
  const bands = bandEnergies(spec);
  const treble = bands.find((b) => b.id === 'treble');
  assert(treble.ratio > 0.8, `Treble-Anteil zu gering: ${treble.ratio}`);
});

test('Bandenergien: Summe aller Anteile ≈ 1', () => {
  const [sig] = whiteNoise(1, SR, 0.3);
  const spec = averageSpectrum([sig], SR, { fftSize: 2048, hop: 2048 });
  const bands = bandEnergies(spec);
  const sum = bands.reduce((s, b) => s + b.ratio, 0);
  near(sum, 1, 1e-6, 'Summe der Bandanteile');
});

test('Spektrum: Pinkes Rauschen hat mehr Tiefton- als Hochtonenergie', () => {
  const [sig] = pinkNoise(3, SR, 0.3);
  const spec = averageSpectrum([sig], SR, { fftSize: 2048, hop: 4096 });
  const bands = bandEnergies(spec);
  const low = bands.filter((b) => ['sub', 'bass', 'lowmid'].includes(b.id)).reduce((s, b) => s + b.ratio, 0);
  const high = bands.filter((b) => ['treble', 'air'].includes(b.id)).reduce((s, b) => s + b.ratio, 0);
  assert(low > high * 2, `Pink: Low ${low.toFixed(3)} vs High ${high.toFixed(3)}`);
});

test('Spektrum: Weißes Rauschen ist flacher als pinkes', () => {
  const [w] = whiteNoise(3, SR, 0.3, 5);
  const [p] = pinkNoise(3, SR, 0.3, 5);
  const sw = averageSpectrum([w], SR, { fftSize: 2048, hop: 4096 });
  const sp = averageSpectrum([p], SR, { fftSize: 2048, hop: 4096 });
  const bw = bandEnergies(sw), bp = bandEnergies(sp);
  const ratioLowHighW = bw.slice(0, 3).reduce((s, b) => s + b.ratio, 0) / Math.max(1e-9, bw.slice(5).reduce((s, b) => s + b.ratio, 0));
  const ratioLowHighP = bp.slice(0, 3).reduce((s, b) => s + b.ratio, 0) / Math.max(1e-9, bp.slice(5).reduce((s, b) => s + b.ratio, 0));
  assert(ratioLowHighP > ratioLowHighW, `Pink (${ratioLowHighP.toFixed(1)}) sollte tieflastiger sein als Weiß (${ratioLowHighW.toFixed(1)})`);
});

test('Spektrum: Centroid eines 1-kHz-Sinus liegt bei ~1 kHz', () => {
  const [sig] = sine(1000, 2, SR, 0.5);
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 4096, hop: 4096 } });
  near(a.spectrum.centroidHz, 1000, 60, 'Spektraler Centroid');
});

/* ──────────────────────────────────────────────────── Gesamtanalyse ───── */

test('analyzeAudio: liefert vollständiges Protokoll mit allen Feldern', () => {
  const [sig] = sine(440, 2, SR, 0.3);
  const a = analyzeAudio([sig], SR);
  for (const key of ['sampleRate', 'channels', 'durationSec', 'loudness', 'spectrum', 'peaks', 'stereo', 'dynamics']) {
    assert(key in a, `Feld fehlt: ${key}`);
  }
  eq(a.sampleRate, SR);
  eq(a.channels, 1);
  near(a.durationSec, 2, 0.01, 'Dauer');
  assert(a.spectrum.bands.length === 7, '7 Bänder');
  assert(a.spectrum.curve.length > 0, 'Spektrumkurve vorhanden');
  assert(typeof a.method === 'string' && a.method.length > 10, 'Methode dokumentiert');
});

test('percentile: mathematisch korrekt', () => {
  const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  eq(percentile(arr, 0), 1);
  eq(percentile(arr, 100), 10);
  near(percentile(arr, 50), 5.5, 1e-9);
});

test('mixToMono: mittelt Kanäle', () => {
  const L = new Float32Array([1, 1, 1]);
  const R = new Float32Array([0, 0, 0]);
  const m = mixToMono([L, R]);
  eq(Array.from(m), [0.5, 0.5, 0.5]);
});

test('analyzeAudio erkennt DC-Offset', () => {
  const [sig] = dc(1, SR, 0.2);
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 2048, hop: 2048 } });
  near(a.peaks.dcOffsetDb, db(0.2), 0.5, 'DC-Offset-Pegel');
  assert(a.peaks.truePeakDb < 0, 'True Peak ≤ 0');
});

test('analyzeAudio erkennt Clipping-Samples', () => {
  const n = SR;
  const sig = new Float32Array(n);
  for (let i = 0; i < n; i++) sig[i] = Math.max(-1, Math.min(1, 2.5 * Math.sin(2 * Math.PI * 440 * i / SR)));
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 2048, hop: 2048 } });
  assert(a.peaks.clippedSamples > 0, `Clipping nicht erkannt: ${a.peaks.clippedSamples}`);
});
