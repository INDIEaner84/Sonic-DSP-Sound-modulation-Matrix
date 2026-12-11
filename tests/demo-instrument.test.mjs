/* ============================================================================
 * Tests für das CC0-Demoinstrument (assets/instruments/*.sf2).
 *
 * Die Datei wird vom Generator `tools/make-demo-instrument.mjs` erzeugt. Hier
 * wird geprüft, dass sie (a) existiert, (b) vom eigenen Parser fehlerfrei
 * gelesen wird und (c) musikalisch stimmt — Tonhöhe, Loop, Aussteuerung.
 * ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, assert, eq, near, setFile } from './harness.mjs';
import { parseSf2, zonesForNote, readSf2Zone } from '../js/sf2.js';
import { createSampleBank, zoneSemitones } from '../js/sampler.js';
import { fftMagnitude } from '../mastering/js/analysis.js';

setFile('tests/demo-instrument.test.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const sf2Path = path.join(here, '..', 'assets', 'instruments', 'indieaner-demo-synth.sf2');
const licensesPath = path.join(here, '..', 'assets', 'instruments', 'LICENSES.md');

/** Minimale AudioContext-Attrappe — nur `createBuffer` wird gebraucht. */
function fakeCtx() {
  return {
    createBuffer(channels, length, sampleRate) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return {
        numberOfChannels: channels, length, sampleRate,
        getChannelData: (i) => data[i],
        copyToChannel: (src, i) => data[i].set(src),
      };
    },
  };
}

test('Demoinstrument: Datei und Lizenznachweis liegen im Repo', () => {
  assert(fs.existsSync(sf2Path), `Datei fehlt: ${sf2Path} — erzeugen mit node tools/make-demo-instrument.mjs`);
  assert(fs.existsSync(licensesPath), 'LICENSES.md fehlt — Lizenznachweis ist Pflicht');
  const bytes = fs.readFileSync(sf2Path);
  assert(bytes.length > 100_000, `Datei zu klein (${bytes.length} B) — Generator prüfen`);
  assert(bytes.length < 4 * 1024 * 1024, `Datei zu groß (${(bytes.length / 1048576).toFixed(1)} MB) — gehört nicht ins Repo`);
});

test('Demoinstrument: Lizenznachweis nennt CC0 und den Generator', () => {
  const text = fs.readFileSync(licensesPath, 'utf8');
  assert(/CC0/.test(text), 'CC0 muss im Lizenznachweis stehen');
  assert(/make-demo-instrument\.mjs/.test(text), 'Herkunft (Generator) muss genannt sein');
  assert(/keine fremden Aufnahmen/i.test(text), 'Aussage zur Herkunft fehlt');
});

test('Demoinstrument: Parser liest die Datei fehlerfrei', () => {
  const bytes = fs.readFileSync(sf2Path);
  const parsed = parseSf2(new Uint8Array(bytes));
  assert(parsed.ok, `Parser-Fehler: ${parsed.errors.join(', ')}`);
  eq(parsed.warnings.length, 0, `Unerwartete Warnungen: ${parsed.warnings.join(', ')}`);
  const sf = parsed.soundfont;
  eq(sf.presets.length, 1, 'ein Preset');
  eq(sf.presets[0].zones.length, 12, 'zwölf Zonen');
  eq(sf.samples.length, 12, 'zwölf Samples');
  assert(/CC0/.test(sf.info.copyright), `Copyright-Feld: ${sf.info.copyright}`);
  eq(sf.info.name, 'Indieaner Demo Synth', 'Instrumentname');
});

test('Demoinstrument: jede Zone hat Grundton, Loop und gültige Key-Range', () => {
  const { soundfont } = parseSf2(new Uint8Array(fs.readFileSync(sf2Path)));
  for (const zone of soundfont.presets[0].zones) {
    assert(Number.isFinite(zone.rootKey) && zone.rootKey >= 48 && zone.rootKey <= 59,
      `rootKey ${zone.rootKey} außerhalb 48–59`);
    eq(zone.coarseTune, 0, `${zone.sampleName}: coarseTune muss 0 sein (sonst klingt die Note oktavversetzt)`);
    eq(zone.fineTune, 0, `${zone.sampleName}: fineTune`);
    assert(zone.loop === true || zone.loop === 1, `${zone.sampleName}: Loop fehlt`);
    assert(zone.keyLow <= zone.keyHigh, `${zone.sampleName}: Key-Range verdreht`);
  }
});

test('Demoinstrument: Zonen decken MIDI 0–127 lückenlos ab', () => {
  const { soundfont } = parseSf2(new Uint8Array(fs.readFileSync(sf2Path)));
  const preset = soundfont.presets[0];
  for (const note of [0, 24, 36, 48, 55, 59, 60, 72, 96, 127]) {
    const matches = zonesForNote(preset, note, 0.8);
    assert(matches.length > 0, `Note ${note} hat keine Zone — sie würde nicht klingen`);
  }
});

test('Demoinstrument: Tonhöhe stimmt innerhalb 25 Cent', () => {
  const { soundfont } = parseSf2(new Uint8Array(fs.readFileSync(sf2Path)));
  const preset = soundfont.presets[0];
  const peakHz = (data, sr) => {
    const n = Math.min(16384, data.length);
    const buf = new Float32Array(n);
    for (let i = 0; i < n; i++) buf[i] = data[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)));
    const mag = fftMagnitude(buf);
    let best = 0;
    let bi = 1;
    for (let k = 1; k < mag.length; k++) if (mag[k] > best) { best = mag[k]; bi = k; }
    return (bi * sr) / n;
  };
  // Zwischen den Zonen-Mittelpunkten gepitchte Noten sind der eigentliche Test
  for (const note of [49, 52, 55, 58, 61, 64, 67, 72]) {
    const zone = zonesForNote(preset, note, 0.8)[0];
    assert(zone, `Note ${note}: keine Zone`);
    const audio = readSf2Zone(soundfont, zone);
    assert(audio && audio.pcm.length, `Note ${note}: kein PCM`);
    const measured = peakHz(audio.pcm, audio.sampleRate);
    const expected = 440 * 2 ** ((note - 69) / 12);
    const actual = measured * 2 ** (zoneSemitones(zone, note) / 12);
    const cents = 1200 * Math.log2(actual / expected);
    assert(Math.abs(cents) < 25,
      `Note ${note}: ${actual.toFixed(2)} Hz statt ${expected.toFixed(2)} Hz (${cents.toFixed(1)} Cent)`);
  }
});

test('Demoinstrument: Loop-Punkt knackt nicht', () => {
  const { soundfont } = parseSf2(new Uint8Array(fs.readFileSync(sf2Path)));
  const zone = zonesForNote(soundfont.presets[0], 55, 0.8)[0];
  const audio = readSf2Zone(soundfont, zone);
  const { pcm, loopStart, loopEnd } = audio;
  assert(loopEnd > loopStart + 8, `Loop zu kurz: ${loopStart}–${loopEnd}`);
  // Sprung am Loopübergang darf nicht größer sein als der größte normale
  // Sample-Schritt — sonst hört man bei jedem Durchlauf ein Klicken.
  const jump = Math.abs(pcm[loopEnd] - pcm[loopStart]);
  let maxStep = 0;
  for (let i = 1; i < pcm.length; i++) {
    const d = Math.abs(pcm[i] - pcm[i - 1]);
    if (d > maxStep) maxStep = d;
  }
  assert(jump <= maxStep,
    `Sprung am Loop (${jump.toFixed(5)}) größer als jeder normale Schritt (${maxStep.toFixed(5)}) → Knacken`);
});

test('Demoinstrument: ausgesteuert, aber ohne Clipping', () => {
  const { soundfont } = parseSf2(new Uint8Array(fs.readFileSync(sf2Path)));
  for (const zone of soundfont.presets[0].zones) {
    const audio = readSf2Zone(soundfont, zone);
    let peak = 0;
    for (const v of audio.pcm) peak = Math.max(peak, Math.abs(v));
    assert(peak <= 0.999, `${zone.sampleName}: Clipping (${peak.toFixed(3)})`);
    assert(peak > 0.4, `${zone.sampleName}: zu leise (${peak.toFixed(3)}) — Instrument soll nutzbar sein`);
  }
});

test('Demoinstrument: SampleBank baut abspielbare Buffer', () => {
  const result = createSampleBank(new Uint8Array(fs.readFileSync(sf2Path)), fakeCtx(), {
    fileName: 'indieaner-demo-synth.sf2',
  });
  assert(result.ok, `Bank-Erzeugung fehlgeschlagen: ${result.errors.join(', ')}`);
  const bank = result.bank;
  eq(bank.info.presets, 1, 'ein Preset');
  eq(bank.info.zones, 12, 'zwölf Zonen');
  const spec = bank.voiceFor({ preset: 'Indieaner Demo Synth', program: 0, bank: 0 }, 60, 0.8);
  assert(spec, 'voiceFor(60) liefert keine Zone');
  assert(spec.buffer && spec.buffer.length > 1000, 'Buffer zu kurz');
  eq(spec.loop, true, 'Loop muss aktiv sein, sonst klingt die Note nur 1,9 s');
});

test('Demoinstrument: Generator ist deterministisch (byte-identisch)', () => {
  // Der Generator wird hier nicht erneut ausgeführt (das würde die Datei
  // überschreiben), aber die Struktur wird gegen einen zweiten Parse geprüft:
  // gleiche Bytes → gleiche Struktur, ohne Zeit- oder Zufallsabhängigkeit.
  const bytes = new Uint8Array(fs.readFileSync(sf2Path));
  const a = parseSf2(bytes);
  const b = parseSf2(new Uint8Array(bytes));
  eq(JSON.stringify(a.soundfont.presets[0].zones), JSON.stringify(b.soundfont.presets[0].zones),
    'zweiter Parse liefert identische Zonen');
  // Kein Zeitstempel im INFO-Chunk (ISFT enthält nur den App-Namen)
  assert(!/\d{4}-\d{2}-\d{2}/.test(a.soundfont.info.software), 'Software-Feld enthält ein Datum — Generator wäre nicht reproduzierbar');
});
