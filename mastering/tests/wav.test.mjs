import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import { encodeWav, decodeWav, detectFormat, formatBytes } from '../js/wav.js';
import { sine, sineStereo, whiteNoise, silence, impulse } from './signals.mjs';

setFile('mastering/tests/wav.test.mjs');
const SR = 44100;

test('WAV Roundtrip 24-bit: Werte bleiben innerhalb der Quantisierung', () => {
  const [sig] = sine(440, 0.1, SR, 0.5);
  const buf = encodeWav([sig], SR, 24, { dither: false });
  const dec = decodeWav(buf);
  eq(dec.sampleRate, SR);
  eq(dec.bitDepth, 24);
  eq(dec.channels.length, 1);
  let maxErr = 0;
  for (let i = 0; i < sig.length; i++) maxErr = Math.max(maxErr, Math.abs(dec.channels[0][i] - sig[i]));
  assert(maxErr < 1 / 8388607, `24-bit-Fehler zu groß: ${maxErr}`);
});

test('WAV Roundtrip 16-bit: Fehler < 1 LSB', () => {
  const [sig] = sine(440, 0.1, SR, 0.5);
  const buf = encodeWav([sig], SR, 16, { dither: false });
  const dec = decodeWav(buf);
  eq(dec.bitDepth, 16);
  let maxErr = 0;
  for (let i = 0; i < sig.length; i++) maxErr = Math.max(maxErr, Math.abs(dec.channels[0][i] - sig[i]));
  assert(maxErr <= 1 / 32767 + 1e-9, `16-bit-Fehler zu groß: ${maxErr}`);
});

test('WAV 32-bit Float: bitgenau (keine Quantisierung)', () => {
  const [sig] = sine(440, 0.05, SR, 0.6);
  const buf = encodeWav([sig], SR, 32, { dither: false });
  const dec = decodeWav(buf);
  eq(dec.bitDepth, 32);
  for (let i = 0; i < sig.length; i++) {
    assert(Math.abs(dec.channels[0][i] - sig[i]) < 1e-6, `Float-Differenz bei ${i}`);
  }
});

test('WAV Stereo: Kanäle bleiben getrennt', () => {
  const st = sineStereo(440, 0.05, SR, 0.4, 90);
  const buf = encodeWav(st, SR, 24, { dither: false });
  const dec = decodeWav(buf);
  eq(dec.channels.length, 2);
  for (let i = 0; i < 100; i++) {
    assert(Math.abs(dec.channels[0][i] - st[0][i]) < 1e-5, 'Linker Kanal');
    assert(Math.abs(dec.channels[1][i] - st[1][i]) < 1e-5, 'Rechter Kanal');
  }
});

test('WAV: Sample-Anzahl und Dauer bleiben erhalten', () => {
  const [sig] = sine(440, 0.25, SR, 0.3);
  const dec = decodeWav(encodeWav([sig], SR, 16, { dither: false }));
  eq(dec.frameCount, sig.length);
  near(dec.frameCount / dec.sampleRate, 0.25, 1e-6);
});

test('WAV: Header ist korrekt geschrieben (RIFF/WAVE/fmt/data)', () => {
  const [sig] = sine(440, 0.01, SR, 0.3);
  const buf = encodeWav([sig], SR, 24, { dither: false });
  const view = new DataView(buf);
  const str = (o, l) => String.fromCharCode(...new Uint8Array(buf, o, l));
  eq(str(0, 4), 'RIFF');
  eq(str(8, 4), 'WAVE');
  eq(str(12, 4), 'fmt ');
  eq(view.getUint16(20, true), 1, 'PCM-Format-ID');
  eq(view.getUint16(22, true), 1, 'Kanäle');
  eq(view.getUint32(24, true), SR, 'Sample-Rate');
  eq(view.getUint16(34, true), 24, 'Bit-Tiefe');
  eq(view.getUint32(4, true), buf.byteLength - 8, 'RIFF-Größe');
});

test('WAV 32-bit Float: Format-ID 3 (IEEE Float) im Header', () => {
  const [sig] = sine(440, 0.01, SR, 0.3);
  const buf = encodeWav([sig], SR, 32, { dither: false });
  const view = new DataView(buf);
  eq(view.getUint16(20, true), 3, 'IEEE-Float-Format-ID');
});

test('WAV: Stille kodiert und dekodiert fehlerfrei', () => {
  const [sig] = silence(0.1, SR);
  const dec = decodeWav(encodeWav([sig], SR, 24, { dither: false }));
  for (const v of dec.channels[0]) eq(v, 0);
});

test('WAV: Clipping-Werte werden auf [-1, 1] begrenzt', () => {
  const sig = new Float32Array([1.5, -2.0, 0.5]);
  const dec = decodeWav(encodeWav([sig], SR, 16, { dither: false }));
  for (const v of dec.channels[0]) assert(Math.abs(v) <= 1, `Wert außerhalb: ${v}`);
});

test('detectFormat erkennt WAV an Magic Bytes', () => {
  const [sig] = sine(440, 0.01, SR, 0.3);
  const buf = encodeWav([sig], SR, 16, { dither: false });
  eq(detectFormat(buf), 'WAV');
});

test('detectFormat erkennt FLAC/MP3/OGG Header', () => {
  const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0]).buffer;
  eq(detectFormat(flac), 'FLAC');
  const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0]).buffer;
  eq(detectFormat(ogg), 'OGG');
  const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0]).buffer; // ID3
  eq(detectFormat(mp3), 'MP3');
  const mp3frame = new Uint8Array([0xff, 0xfb, 0x90, 0x00]).buffer;
  eq(detectFormat(mp3frame), 'MP3');
});

test('decodeWav: beschädigte Datei wirft Fehler', () => {
  let threw = false;
  try { decodeWav(new ArrayBuffer(10)); } catch { threw = true; }
  assert(threw, 'Zu kurze Datei muss Fehler werfen');

  const notWav = new Uint8Array(100).buffer;
  threw = false;
  try { decodeWav(notWav); } catch { threw = true; }
  assert(threw, 'Kein RIFF/WAVE muss Fehler werfen');
});

test('WAV: verschiedene Sample-Rates (44,1 / 48 / 96 kHz)', () => {
  for (const rate of [44100, 48000, 96000]) {
    const [sig] = sine(1000, 0.05, rate, 0.4);
    const dec = decodeWav(encodeWav([sig], rate, 24, { dither: false }));
    eq(dec.sampleRate, rate, `Rate ${rate}`);
    eq(dec.frameCount, sig.length);
  }
});

test('WAV: Mono und Stereo', () => {
  const [mono] = sine(440, 0.05, SR, 0.3);
  eq(decodeWav(encodeWav([mono], SR, 16)).channels.length, 1);
  const st = sineStereo(440, 0.05, SR, 0.3, 30);
  eq(decodeWav(encodeWav(st, SR, 16)).channels.length, 2);
});

test('WAV: Impuls bleibt an Position und Höhe (24-bit)', () => {
  const [sig] = impulse(0.1, SR, 0.05);
  const expectedIdx = Math.round(0.05 * SR);
  const dec = decodeWav(encodeWav([sig], SR, 24, { dither: false }));
  near(dec.channels[0][expectedIdx], 1, 1e-6, 'Impuls-Pegel');
  near(dec.channels[0][expectedIdx + 10], 0, 1e-9, 'Nach Impuls still');
});

test('formatBytes: lesbare Ausgabe', () => {
  eq(formatBytes(500), '500 B');
  eq(formatBytes(2048), '2.0 KB');
  eq(formatBytes(5 * 1048576), '5.0 MB');
});
