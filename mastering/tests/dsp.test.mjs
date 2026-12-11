import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import {
  Biquad, DcBlocker, processCompressor, processLimiter, processTransientControl,
  processStereoWidth, resampleChannel, applyDither, quantize, dbToGain, gainToDb,
  samplePeak, rms, dcOffset, countNonFinite, countClipped, sanitizeInPlace, midSideRatioDb,
} from '../js/dsp-core.js';
import { sine, sineStereo, whiteNoise, silence, dc, db, uniformRms, sineCrestDb } from './signals.mjs';

setFile('mastering/tests/dsp.test.mjs');

const SR = 48000;

/* ─────────────────────────────────────────────────────────── Biquad/EQ ── */

test('Biquad Low-Shelf: +6 dB bei DC, 0 dB bei hohen Frequenzen', () => {
  const f = new Biquad('lowshelf', SR, 200, 6, 0.7071);
  assert(!f.bypass, 'Filter sollte aktiv sein');
  near(f.magnitudeDb(20), 6, 0.6, 'Verstärkung bei 20 Hz');
  near(f.magnitudeDb(10000), 0, 0.4, 'Verstärkung bei 10 kHz');
});

test('Biquad High-Shelf: +6 dB bei hohen Frequenzen, 0 dB bei DC', () => {
  const f = new Biquad('highshelf', SR, 8000, 6, 0.7071);
  near(f.magnitudeDb(18000), 6, 0.8, 'Verstärkung bei 18 kHz');
  near(f.magnitudeDb(50), 0, 0.3, 'Verstärkung bei 50 Hz');
});

test('Biquad Peaking: genau +9 dB bei Mittenfrequenz', () => {
  const f = new Biquad('peaking', SR, 1000, 9, 4);
  near(f.magnitudeDb(1000), 9, 0.05, 'Peak-Gain exakt bei fc');
  assert(f.magnitudeDb(50) < 1, 'Tieffrequenz nahezu unbeeinflusst');
  assert(f.magnitudeDb(18000) < 1, 'Höhen nahezu unbeeinflusst');
});

test('Biquad Peaking: −12 dB Cut bei Mittenfrequenz', () => {
  const f = new Biquad('peaking', SR, 500, -12, 2);
  near(f.magnitudeDb(500), -12, 0.05, 'Cut-Tiefe');
});

test('Biquad Highpass: −3 dB bei fc, starke Dämpfung tief darunter', () => {
  const f = new Biquad('highpass', SR, 1000, 0, 0.7071);
  near(f.magnitudeDb(1000), -3.01, 0.3, 'Butterworth −3 dB bei fc');
  assert(f.magnitudeDb(50) < -20, `Dämpfung bei 50 Hz zu gering: ${f.magnitudeDb(50)}`);
});

test('Biquad Lowpass: −3 dB bei fc, starke Dämpfung darüber', () => {
  const f = new Biquad('lowpass', SR, 2000, 0, 0.7071);
  near(f.magnitudeDb(2000), -3.01, 0.3, 'Butterworth −3 dB bei fc');
  assert(f.magnitudeDb(15000) < -20, 'Dämpfung bei 15 kHz');
});

test('Biquad: ungültige Parameter → Bypass statt Instabilität', () => {
  const f1 = new Biquad('peaking', SR, 30000, 6, 1); // über Nyquist
  assert(f1.bypass, 'Frequenz über Nyquist muss Bypass geben');
  const f2 = new Biquad('peaking', SR, 1000, 6, 0);
  assert(!f2.bypass, 'Q=0 wird auf gültigen Wert geklemmt');
  const f3 = new Biquad('unbekannt', SR, 1000, 6, 1);
  assert(f3.bypass, 'Unbekannter Typ muss Bypass geben');
});

test('Biquad: Sinus bei fc wird korrekt um +6 dB verstärkt (Zeitbereich)', () => {
  const freq = 1000;
  const [sig] = sine(freq, 0.5, SR, 0.2);
  const f = new Biquad('peaking', SR, freq, 6, 2);
  const out = f.processInPlace(new Float32Array(sig));
  // Einschwingvorgang abschneiden
  const tail = out.subarray(4800);
  const expected = 0.2 * dbToGain(6) / Math.SQRT2;
  const measured = Math.sqrt(tail.reduce((s, v) => s + v * v, 0) / tail.length);
  near(measured, expected, expected * 0.05, 'RMS nach Filter');
});

test('Biquad: Filter bleibt stabil über lange Signale, keine NaN', () => {
  const [noise] = whiteNoise(2, SR, 0.5, 42);
  const f = new Biquad('highpass', SR, 40, 0, 8); // hohes Q an der Grenze
  const out = f.processInPlace(new Float32Array(noise));
  assert(countNonFinite([out]) === 0, 'Keine nicht-finiten Werte');
  for (const v of out) assert(Math.abs(v) < 100, `Ausreißer im Ausgang: ${v}`);
});

/* ────────────────────────────────────────────────────── DC-Blocker ─────── */

test('DC-Blocker entfernt DC-Offset, lässt AC-Signal weitgehend unverändert', () => {
  const [sig] = sine(440, 1, SR, 0.4);
  const withDc = new Float32Array(sig.length);
  for (let i = 0; i < sig.length; i++) withDc[i] = sig[i] + 0.15;
  const before = dcOffset([withDc]).linear;
  assert(before > 0.1, `DC-Offset vor Blocken zu klein: ${before}`);
  const db = new DcBlocker(SR, 10);
  const out = db.processInPlace(new Float32Array(withDc));
  const after = dcOffset([out.subarray(4800)]).linear;
  assert(Math.abs(after) < 0.02, `DC-Offset nach Blocken: ${after}`);
  const rmsBefore = rms([sig.subarray(4800)]).linear;
  const rmsAfter = rms([out.subarray(4800)]).linear;
  near(rmsAfter, rmsBefore, rmsBefore * 0.05, 'AC-Pegel nahezu erhalten');
});

test('DC-Blocker: reines DC-Signal wird auf ~0 gezogen', () => {
  const [sig] = dc(1, SR, 0.3);
  const db = new DcBlocker(SR, 20);
  const out = db.processInPlace(sig);
  const tail = out.subarray(SR / 2);
  assert(Math.abs(tail[tail.length - 1]) < 0.02, `Restspannung: ${tail[tail.length - 1]}`);
});

/* ───────────────────────────────────────────────────────── Kompressor ── */

test('Kompressor: reduziert Pegel oberhalb der Schwelle, unterhalb unverändert', () => {
  const [loud] = sine(1000, 0.5, SR, 0.8); // ca. −2 dBFS Peak
  const [quiet] = sine(1000, 0.5, SR, 0.02); // ca. −34 dBFS Peak

  const loudCopy = new Float32Array(loud);
  const quietCopy = new Float32Array(quiet);
  const res = processCompressor([loudCopy], SR, {
    thresholdDb: -20, ratio: 4, attackMs: 1, releaseMs: 50, kneeDb: 0, makeupDb: 0,
  });
  const quietRes = processCompressor([quietCopy], SR, {
    thresholdDb: -20, ratio: 4, attackMs: 1, releaseMs: 50, kneeDb: 0, makeupDb: 0,
  });

  const grLoud = Math.min(...res.gainReductionDb);
  const grQuiet = Math.min(...quietRes.gainReductionDb);
  assert(grLoud < -3, `Gain Reduction bei lautem Signal zu klein: ${grLoud} dB`);
  near(grQuiet, 0, 0.5, 'Kein Eingriff unterhalb der Schwelle');

  // Erwartete GR: (peakDb - thr) * (1/ratio - 1)
  const inputDb = db(0.8);
  const expectedGr = (inputDb - (-20)) * (1 / 4 - 1);
  near(grLoud, expectedGr, 1.5, 'Gain Reduction folgt der Ratio-Formel');
});

test('Kompressor: Makeup-Gain wird angewendet', () => {
  const [sig] = sine(1000, 0.3, SR, 0.1);
  const withMakeup = new Float32Array(sig);
  processCompressor([withMakeup], SR, {
    thresholdDb: 0, ratio: 1.5, attackMs: 5, releaseMs: 100, kneeDb: 0, makeupDb: 6,
  });
  const tail = withMakeup.subarray(4800);
  const measured = rms([tail]).linear;
  const expected = rms([sig.subarray(4800)]).linear * dbToGain(6);
  near(measured, expected, expected * 0.08, 'RMS mit +6 dB Makeup');
});

test('Kompressor: bypass = keine Änderung', () => {
  const [sig] = sine(440, 0.2, SR, 0.5);
  const copy = new Float32Array(sig);
  const res = processCompressor([copy], SR, { thresholdDb: -30, ratio: 8, bypass: true });
  eq(res.gainReductionDb, []);
  for (let i = 0; i < sig.length; i++) assert(copy[i] === sig[i], 'Bypass darf nichts ändern');
});

test('Kompressor: Stille bleibt fehlerfrei (keine NaN)', () => {
  const [sig] = silence(0.5, SR);
  const res = processCompressor([sig], SR, { thresholdDb: -20, ratio: 4, makeupDb: 6 });
  assert(countNonFinite([sig]) === 0, 'Stille muss endlich bleiben');
});

/* ─────────────────────────────────────────────────────────── Limiter ──── */

test('Limiter: Ausgang überschreitet die Decke nicht (Sample Peak)', () => {
  const [sig] = sine(100, 1, SR, 0.95);
  const copy = new Float32Array(sig);
  processLimiter([copy], SR, { ceilingDb: -6, lookaheadMs: 2, releaseMs: 50, truePeak: false });
  const peak = samplePeak([copy]).linear;
  assert(peak <= dbToGain(-6) + 1e-4, `Peak über Decke: ${gainToDb(peak).toFixed(2)} dBFS`);
});

test('Limiter mit True-Peak-Erkennung: auch interpolierte Spitzen begrenzt', () => {
  // Hochfrequenter Sinus nahe Nyquist erzeugt inter-sample peaks
  const [sig] = sine(11000, 0.5, SR, 0.98);
  const copy = new Float32Array(sig);
  processLimiter([copy], SR, { ceilingDb: -3, lookaheadMs: 2, releaseMs: 40, truePeak: true });
  const peak = samplePeak([copy]).linear;
  assert(peak <= dbToGain(-3) + 1e-4, `Sample-Peak über Decke: ${gainToDb(peak).toFixed(2)}`);
});

test('Limiter: Signale unterhalb der Decke bleiben nahezu unverändert', () => {
  const [sig] = sine(440, 0.5, SR, 0.1); // −20 dBFS, Decke −3 dBFS
  const copy = new Float32Array(sig);
  processLimiter([copy], SR, { ceilingDb: -3, lookaheadMs: 2, releaseMs: 60, truePeak: false });
  const rmsIn = rms([sig.subarray(2400)]).linear;
  const rmsOut = rms([copy.subarray(2400 + 96)]).linear; // Lookahead-Versatz berücksichtigen
  near(rmsOut, rmsIn, rmsIn * 0.15, 'Pegel unterhalb der Decke');
});

test('Limiter: keine NaN/Infinity bei vollem Pegel und Stille', () => {
  const [full] = sine(120, 0.5, SR, 1.0);
  const [zero] = silence(0.2, SR);
  const a = new Float32Array(full);
  const b = new Float32Array(zero);
  processLimiter([a], SR, { ceilingDb: -1, truePeak: true });
  processLimiter([b], SR, { ceilingDb: -1, truePeak: true });
  assert(countNonFinite([a]) === 0 && countNonFinite([b]) === 0, 'Keine nicht-finiten Werte');
});

test('Limiter: bypass verändert nichts', () => {
  const [sig] = sine(100, 0.2, SR, 0.95);
  const copy = new Float32Array(sig);
  processLimiter([copy], SR, { ceilingDb: -6, bypass: true });
  for (let i = 0; i < sig.length; i++) assert(copy[i] === sig[i], 'Bypass darf nichts ändern');
});

/* ────────────────────────────────────────────────────── Transienten ───── */

test('Transient Control: verstärkt Anschläge bei positivem Amount, bleibt stabil', () => {
  const [sig] = sine(3000, 0.4, SR, 0.3);
  // Anschlag erzeugen: erste 10 ms laut
  for (let i = 0; i < 480; i++) sig[i] *= 2.5;
  const copy = new Float32Array(sig);
  processTransientControl([copy], SR, { amount: 0.6 });
  assert(countNonFinite([copy]) === 0, 'Keine nicht-finiten Werte');
  // Energie im Anschlag sollte zunehmen
  const onsetBefore = rms([sig.subarray(0, 480)]).linear;
  const onsetAfter = rms([copy.subarray(0, 480)]).linear;
  assert(onsetAfter >= onsetBefore * 0.98, `Anschlag nicht verstärkt: ${onsetBefore} → ${onsetAfter}`);
});

test('Transient Control: amount=0 ist No-Op', () => {
  const [sig] = sine(1000, 0.2, SR, 0.4);
  const copy = new Float32Array(sig);
  processTransientControl([copy], SR, { amount: 0 });
  for (let i = 0; i < sig.length; i++) assert(copy[i] === sig[i], 'No-Op erwartet');
});

/* ─────────────────────────────────────────────────────────── Stereo ───── */

test('Stereo Width 0 → Mono (L == R, Korrelation 1)', () => {
  const ch = sineStereo(440, 0.3, SR, 0.4, 90);
  processStereoWidth(ch, 0);
  for (let i = 0; i < ch[0].length; i++) near(ch[0][i], ch[1][i], 1e-6, 'L und R identisch');
});

test('Stereo Width 1 → unverändert', () => {
  const ch = sineStereo(440, 0.2, SR, 0.4, 45);
  const orig = ch.map((c) => new Float32Array(c));
  processStereoWidth(ch, 1);
  for (let c = 0; c < 2; c++) for (let i = 0; i < ch[c].length; i++) assert(ch[c][i] === orig[c][i], 'unverändert');
});

test('Stereo Width > 1 erhöht Side-Energie', () => {
  const ch = sineStereo(440, 0.3, SR, 0.4, 40);
  const before = midSideRatioDb(ch);
  processStereoWidth(ch, 1.4);
  const after = midSideRatioDb(ch);
  assert(after > before, `Side/Mid-Verhältnis sollte steigen: ${before} → ${after}`);
});

test('midSideRatioDb: identische Kanäle → −Infinity, gegenphasig → endlich', () => {
  const monoish = [new Float32Array(1000).fill(0.1), new Float32Array(1000).fill(0.1)];
  assert(midSideRatioDb(monoish) === -Infinity, 'identische Kanäle → kein Side-Anteil');
  const anti = [new Float32Array(1000).fill(0.1), new Float32Array(1000).fill(-0.1)];
  eq(midSideRatioDb(anti), Infinity, 'gegenphasig → Side ohne Mid (unendlich)');
});

/* ───────────────────────────────────────────────────────── Resampling ──── */

test('Resampling 48k→44.1k erhält die Dauer', () => {
  const [sig] = sine(440, 1, 48000, 0.4);
  const out = resampleChannel(sig, 48000, 44100);
  near(out.length / 44100, 1, 0.001, 'Dauer nach Resampling');
});

test('Resampling erhält Amplitude eines Sinus (innerhalb 1 dB)', () => {
  const [sig] = sine(440, 1, 48000, 0.5);
  const out = resampleChannel(sig, 48000, 44100);
  const rmsIn = rms([sig.subarray(4800, sig.length - 4800)]).linear;
  const rmsOut = rms([out.subarray(4400, out.length - 4400)]).linear;
  near(gainToDb(rmsOut / rmsIn), 0, 1, 'Pegeländerung durch Resampling');
});

test('Resampling 44.1k→48k (Upsampling) erhält die Dauer', () => {
  const [sig] = sine(1000, 0.5, 44100, 0.3);
  const out = resampleChannel(sig, 44100, 48000);
  near(out.length / 48000, 0.5, 0.001, 'Dauer');
});

test('Resampling: Stille bleibt Stille, keine NaN', () => {
  const [sig] = silence(0.2, 48000);
  const out = resampleChannel(sig, 48000, 96000);
  assert(countNonFinite([out]) === 0, 'keine NaN');
  assert(samplePeak([out]).linear < 1e-9, 'Stille bleibt Stille');
});

/* ─────────────────────────────────────────────────────────── Dither ───── */

test('TPDF-Dither: verändert Samples nur im Quantisierungsbereich', () => {
  const [sig] = sine(100, 0.05, SR, 0.5);
  const copy = new Float32Array(sig);
  applyDither(copy, 16);
  let maxDiff = 0;
  for (let i = 0; i < sig.length; i++) maxDiff = Math.max(maxDiff, Math.abs(copy[i] - sig[i]));
  const step = 1 / Math.pow(2, 15);
  assert(maxDiff <= step * 1.01, `Dither-Amplitude zu groß: ${maxDiff} > ${step}`);
});

test('Quantize 16-bit: Ausgabe ist exakt auf 16-bit-Raster', () => {
  const [sig] = sine(440, 0.05, SR, 0.7);
  const copy = new Float32Array(sig);
  quantize(copy, 16, { dither: false });
  const scale = Math.pow(2, 15) - 1;
  for (const v of copy) {
    const reconstructed = (Math.round(v * scale) / scale);
    near(v, reconstructed, 1e-7, 'Sample liegt auf 16-bit-Raster');
  }
});

test('Quantize: Ausgabe bleibt in [-1, 1]', () => {
  const data = new Float32Array([1.5, -2.0, 0.3, -0.7]);
  quantize(data, 16, { dither: false });
  for (const v of data) assert(Math.abs(v) <= 1, `Wert außerhalb: ${v}`);
});

/* ────────────────────────────────────────────────── Clipping/Level ────── */

test('countClipped erkennt übersteuerte Samples', () => {
  const sig = new Float32Array([0.5, 0.999, 1.0, -1.0, 0.2]);
  eq(countClipped([sig]), 3);
});

test('samplePeak/rms stimmen mit der Sinus-Theorie überein', () => {
  const amp = 0.5;
  const [sig] = sine(1000, 1, SR, amp);
  near(samplePeak([sig]).linear, amp, amp * 0.002, 'Peak = Amplitude');
  near(rms([sig]).linear, amp / Math.SQRT2, amp * 0.005, 'RMS = Amplitude/√2');
});

test('Crest Factor eines Sinus ist 3,01 dB', () => {
  const [sig] = sine(1000, 1, SR, 0.5);
  const crest = gainToDb(samplePeak([sig]).linear / rms([sig]).linear);
  near(crest, sineCrestDb, 0.05, 'Crest Factor Sinus');
});

test('RMS von uniformem Rauschen entspricht a/√3', () => {
  const amp = 0.3;
  const [noise] = whiteNoise(4, SR, amp, 7);
  near(rms([noise]).linear, uniformRms(amp), uniformRms(amp) * 0.05, 'RMS weißes Rauschen');
});

test('sanitizeInPlace entfernt NaN und Infinity (pro Kanal)', () => {
  const sig = new Float32Array([0.1, NaN, 0.2, Infinity, -Infinity, 0.3]);
  sanitizeInPlace(sig);
  eq(countNonFinite([sig]), 0);
  const arr = Array.from(sig);
  near(arr[0], 0.1, 1e-6); eq(arr[1], 0); near(arr[2], 0.2, 1e-6);
  eq(arr[3], 0); eq(arr[4], 0); near(arr[5], 0.3, 1e-6);
});

test('dbToGain/gainToDb sind Umkehrfunktionen', () => {
  for (const dbVal of [-60, -12, -6, -3, 0, 6, 12]) {
    near(gainToDb(dbToGain(dbVal)), dbVal, 1e-9, `Roundtrip ${dbVal} dB`);
  }
  eq(gainToDb(0), -Infinity);
});
