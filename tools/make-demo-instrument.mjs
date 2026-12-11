/* ============================================================================
 * Indieaner Mastering Studio — CC0-Demoinstrument (Generator)
 * ----------------------------------------------------------------------------
 * Erzeugt das SF2-Demoinstrument `assets/instruments/indieaner-demo-synth.sf2`
 * vollständig aus Code — **keine fremden Samples, keine fremde Aufnahme**.
 *
 * Warum synthetisch und nicht ein CC0-Samplepaket?
 *   CC0-Pakete (VSCO 2 CE, VCSL) sind lizenzrechtlich unbedenklich, aber
 *   111 MB–3,2 GB groß. Ein einzelnes Instrument daraus herauszuschneiden
 *   hieße, eine fremde Aufnahme ins Repo zu legen, deren Herkunft und
 *   Bearbeitungsstand dokumentiert werden müssten. Ein selbst erzeugtes
 *   Wellenform-Paket ist dagegen ohne jeden Vorbehalt CC0: Es gibt keinen
 *   Urheber außer dem Generator, und der Generator liegt im Repo.
 *
 * Aufruf:  node tools/make-demo-instrument.mjs
 * Ausgabe: assets/instruments/indieaner-demo-synth.sf2  (+ LICENSES.md)
 *
 * Das Instrument ist ein bewusst einfaches, aber musikalisches Wellenform-
 * Instrument: 12 Zonen mit je einer eigenen Note, additiv synthetisiert mit
 * Grundton + Obertonreihe + leichtem Chorus. Es ist kein Konzertflügel —
 * und behauptet es auch nicht. Es dient dazu, den SF2-Weg ohne Nutzer-Datei
 * abnehmbar zu machen.
 * ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'assets', 'instruments');

const SR = 32000;          // 32 kHz genügt für ein Wellenform-Instrument und
                           // hält die Datei klein (SF2 erlaubt beliebige Raten)
const AMP = 0.62;          // Aussteuerung in 16-Bit (ca. −4 dBFS)
const ATTACK_SEC = 0.004;
const DECAY_SEC = 1.2;     // Ausschwingen bis zum Loop-Punkt
const LOOP_SEC = 0.45;     // Loop-Länge im gehaltenen Teil
const RELEASE_SEC = 0.25;  // wird in der Hüllkurve des Samples vorgehalten

/* ──────────────────────────────── Bausteine ───────────────────────────── */

class Writer {
  constructor() { this.bytes = []; }
  u8(v) { this.bytes.push(v & 0xff); return this; }
  u16(v) { return this.u8(v).u8(v >> 8); }
  u32(v) { return this.u16(v & 0xffff).u16((v >>> 16) & 0xffff); }
  ascii(text, length) {
    for (let i = 0; i < length; i++) this.u8(text.charCodeAt(i) || 0);
    return this;
  }
  raw(array) { for (const b of array) this.u8(b); return this; }
  get data() { return Uint8Array.from(this.bytes); }
}

function chunk(id, data) {
  const w = new Writer();
  w.ascii(id, 4);
  w.u32(data.length);
  w.raw(data);
  if (data.length % 2) w.u8(0); // RIFF verlangt gerade Längen
  return w.data;
}

function list(type, chunks) {
  const w = new Writer();
  w.ascii(type, 4);
  for (const c of chunks) w.raw(c);
  return chunk('LIST', w.data);
}

function textChunk(id, value) {
  const w = new Writer();
  for (const ch of String(value)) w.u8(ch.charCodeAt(0));
  w.u8(0);
  return chunk(id, w.data);
}

/**
 * Ein Ton: Grundton + Obertonreihe + zwei leicht verstimmte Stimmen (Chorus).
 * Das gibt dem Instrument einen Chorklang statt eines nackten Sinus, ohne
 * dass es nach etwas Bestimmtem klingen muss.
 */
function renderTone(freq, { seconds, harmonics, detuneCents = 6, stereo = false }) {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const detune = 2 ** (detuneCents / 1200);
  const totalHarm = harmonics.reduce((s, h) => s + h.gain, 0);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let v = 0;
    for (let h = 0; h < harmonics.length; h++) {
      const { mult, gain, phase } = harmonics[h];
      const f = freq * mult;
      if (f > SR * 0.45) break; // keine Aliasing-Anteile
      v += gain * Math.sin(2 * Math.PI * f * t + (phase ?? 0));
    }
    v /= totalHarm;
    // Chorus: zweite und dritte Stimme leicht verstimmter
    v += 0.35 * Math.sin(2 * Math.PI * freq * detune * t);
    v += 0.22 * Math.sin(2 * Math.PI * freq * (2 - (detune - 1)) * t);
    out[i] = v / 1.57;
  }
  return out;
}

/** Hüllkurve: kurzer Attack, langsames Ausschwingen bis in den Loop-Bereich. */
function applyEnvelope(buf, { attackSec, sustainLevel }) {
  const a = Math.round(attackSec * SR);
  const n = buf.length;
  for (let i = 0; i < n; i++) {
    let env;
    if (i < a) env = i / a;
    else {
      // exponentielles Ausschwingen auf den Sustain-Pegel
      const p = (i - a) / (n - a);
      env = 1 - (1 - sustainLevel) * Math.pow(p, 0.55);
    }
    buf[i] *= env;
  }
  return buf;
}

/**
 * Crossfade am Loop-Punkt: das Ende wird in den Anfang überblendet, damit der
 * Sprung beim Loopen nicht knackt. Ohne diese Überblendung hört man bei jedem
 * Loop-Durchlauf ein Klicken — bei 32 kHz als breitbandiger Knack deutlich.
 */
function smoothLoop(buf, loopStart, loopEnd) {
  const len = loopEnd - loopStart;
  const fade = Math.min(Math.round(0.02 * SR), Math.floor(len * 0.25));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    // Ende in den Anfang einblenden
    buf[loopEnd - fade + i] =
      buf[loopEnd - fade + i] * (1 - g) + buf[loopStart + i] * g;
  }
  return buf;
}

function toPcm16(samples) {
  const w = new Writer();
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const scale = peak > 0 ? (AMP * 32767) / peak : 0;
  for (const v of samples) {
    let s = Math.round(v * scale);
    if (s > 32767) s = 32767;
    if (s < -32768) s = -32768;
    w.u16(s & 0xffff);
  }
  return w.data;
}

/* ──────────────────────────────── Instrument ───────────────────────────── */

// Obertonreihe: kräftiger Grundton, ungerade und gerade Obertöne abgestuft.
// Ergibt einen weichen, chorartigen Klang — kein Versuch, ein echtes
// Instrument nachzubilden.
const HARMONICS = [
  { mult: 1, gain: 1.0, phase: 0 },
  { mult: 2, gain: 0.42, phase: 0.4 },
  { mult: 3, gain: 0.26, phase: 1.1 },
  { mult: 4, gain: 0.16, phase: 0.2 },
  { mult: 5, gain: 0.10, phase: 1.6 },
  { mult: 6, gain: 0.07, phase: 0.9 },
  { mult: 8, gain: 0.04, phase: 2.1 },
];

/** MIDI-Note → Frequenz. */
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

function buildDemoSf2() {
  // 12 Zonen: C3 (48) bis B3 (59). Innerhalb einer Zone wird gepitcht —
  // zwölf Zonen halten die Datei klein und decken eine Oktave ab.
  const lowNote = 48;
  const zones = [];
  for (let i = 0; i < 12; i++) {
    const midi = lowNote + i;
    const freq = hz(midi);
    const sustainSec = DECAY_SEC + LOOP_SEC;
    const tone = renderTone(freq, { seconds: sustainSec + RELEASE_SEC, harmonics: HARMONICS });
    applyEnvelope(tone, { attackSec: ATTACK_SEC, sustainLevel: 0.82 });
    const loopStart = Math.round(DECAY_SEC * SR);
    const loopEnd = Math.round((DECAY_SEC + LOOP_SEC) * SR);
    smoothLoop(tone, loopStart, loopEnd);
    // Ausklingen nach dem Loop (wird beim Loslassen genutzt)
    const relStart = loopEnd;
    for (let i = relStart; i < tone.length; i++) {
      tone[i] *= Math.exp(-(i - relStart) / (0.08 * SR));
    }
    zones.push({
      name: `Demo ${midi}`,
      midi,
      keyLow: i === 0 ? 0 : midi,
      keyHigh: i === 11 ? 127 : midi,
      pcm: toPcm16(tone),
      frames: tone.length,
      loopStart,
      loopEnd,
    });
  }
  return assembleSf2(zones);
}

function assembleSf2(zones) {
  /* ---- INFO ---- */
  const info = list('INFO', [
    textChunk('ifil', ''), // wird unten ersetzt
    textChunk('INAM', 'Indieaner Demo Synth'),
    textChunk('IENG', 'Indieaner (Generator: tools/make-demo-instrument.mjs)'),
    textChunk('ICOP', 'CC0 1.0 Universal (Public Domain Dedication)'),
    textChunk('ISFT', 'Indieaner Mastering Studio'),
    textChunk('ICMT', 'Synthetisch erzeugt. Keine fremden Samples.'),
  ]);
  // ifil ist ein BINARY-Chunk (major/minor), kein Text — korrekt neu bauen
  const infoFixed = list('INFO', [
    chunk('ifil', Uint8Array.from([2, 0, 1, 0])), // SF2.01
    textChunk('INAM', 'Indieaner Demo Synth'),
    textChunk('IENG', 'Indieaner (Generator: tools/make-demo-instrument.mjs)'),
    textChunk('ICOP', 'CC0 1.0 Universal (Public Domain Dedication)'),
    textChunk('ISFT', 'Indieaner Mastering Studio'),
    textChunk('ICMT', 'Synthetisch erzeugt. Keine fremden Samples.'),
  ]);
  void info;

  /* ---- sdta ---- */
  const pcmParts = [];
  let frameAt = 0;
  const headers = zones.map((z) => {
    const start = frameAt;
    frameAt += z.frames;
    pcmParts.push(z.pcm);
    return {
      name: z.name,
      start,
      end: start + z.frames,
      startLoop: start + z.loopStart,
      endLoop: start + z.loopEnd,
      sampleRate: SR,
      originalPitch: z.midi,
      pitchCorrection: 0,
      keyLow: z.keyLow,
      keyHigh: z.keyHigh,
    };
  });
  const pcmBytes = Uint8Array.from(pcmParts.flatMap((p) => [...p]));
  const sdta = list('sdta', [chunk('smpl', pcmBytes)]);

  /* ---- pdta.phdr / pbag / pgen ---- */
  const phdr = new Writer();
  const pbag = new Writer();
  const pgen = new Writer();
  phdr
    .ascii('Indieaner Demo Synth', 20)
    .u16(0)   // preset
    .u16(0)   // bank
    .u16(0)   // preset bag index
    .u32(0)   // library
    .u32(0)   // genre
    .u32(0);  // morphology
  pbag.u16(0).u16(0);
  pgen.u16(41).u16(0); // instrument = 0
  phdr.ascii('EOP', 20).u16(0).u16(0).u16(1).u32(0).u32(0).u32(0);
  pbag.u16(1).u16(0);
  pgen.u16(0).u16(0);
  const pmod = new Writer().u16(0).u16(0).u16(0).u16(0).u16(0);

  /* ---- pdta.inst / ibag / igen (eine Zone je Sample) ---- */
  const inst = new Writer();
  const ibag = new Writer();
  const igen = new Writer();
  let genIndex = 0;
  let bagIndex = 0;
  inst.ascii('Demo Instrument', 20).u16(0);
  zones.forEach((z, i) => {
    ibag.u16(genIndex).u16(0);
    bagIndex++;
    // 43 = keyRange, 53 = sampleID, 54 = sampleModes (1 = Loop kontinuierlich)
    igen.u16(43).u16((z.keyLow & 0xff) | ((z.keyHigh & 0xff) << 8));
    genIndex++;
    igen.u16(53).u16(i);
    genIndex++;
    igen.u16(54).u16(1);
    genIndex++;
    // 58 = overridingRootKey (Grundton der Zone). scaleTuning (Generator 56)
    // wird NICHT geschrieben: laut SF2-Spezifikation ist der Standard bereits
    // 100 Cent/Halbton. Ein versehentlich geschriebener Wert hier landet im
    // Parser als coarseTune (Generator 51) — dann klingt die Note 8 Oktaven
    // zu tief. Genau das war beim ersten Generatorlauf der Fall.
    igen.u16(58).u16(z.midi);
    genIndex++;
  });
  igen.u16(0).u16(0);
  inst.ascii('EOI', 20).u16(bagIndex);
  ibag.u16(genIndex).u16(0);
  const imod = new Writer().u16(0).u16(0).u16(0).u16(0).u16(0);

  /* ---- pdta.shdr ---- */
  const shdr = new Writer();
  headers.forEach((h) => {
    shdr
      .ascii(h.name, 20)
      .u32(h.start).u32(h.end)
      .u32(h.startLoop).u32(h.endLoop)
      .u32(h.sampleRate)
      .u8(h.originalPitch)
      .u8(h.pitchCorrection)
      .u16(0)  // sampleLink
      .u16(1); // sampleType: mono
  });
  shdr.ascii('EOS', 20).u32(0).u32(0).u32(0).u32(0).u32(0).u8(0).u8(0).u16(0).u16(0);

  const pdta = list('pdta', [
    chunk('phdr', phdr.data),
    chunk('pbag', pbag.data),
    chunk('pmod', pmod.data),
    chunk('pgen', pgen.data),
    chunk('inst', inst.data),
    chunk('ibag', ibag.data),
    chunk('imod', imod.data),
    chunk('igen', igen.data),
    chunk('shdr', shdr.data),
  ]);

  const body = Uint8Array.from([
    ...new TextEncoder().encode('sfbk'),
    ...infoFixed,
    ...sdta,
    ...pdta,
  ]);
  const riff = new Writer();
  riff.ascii('RIFF', 4);
  riff.u32(body.length);
  riff.raw(body);
  return riff.data;
}

/* ──────────────────────────────── Ausgabe ──────────────────────────────── */

const bytes = buildDemoSf2();
fs.mkdirSync(outDir, { recursive: true });
const target = path.join(outDir, 'indieaner-demo-synth.sf2');
fs.writeFileSync(target, bytes);

const licenses = `# Indieaner Demo Synth — Lizenznachweis

| Feld | Wert |
| --- | --- |
| Datei | \`indieaner-demo-synth.sf2\` |
| Größe | ${(bytes.length / 1024).toFixed(1)} kB |
| Format | SoundFont 2.01 (16-Bit-PCM, mono, ${SR} Hz) |
| Inhalt | 12 Zonen, MIDI 48–59 (C3–B3), additiv synthetisiert |
| **Lizenz** | **CC0 1.0 Universal (Public Domain Dedication)** |
| Urheber | keiner — maschinell erzeugt |
| Herkunft | \`tools/make-demo-instrument.mjs\` in diesem Repository |

## Warum CC0 rechtlich sauber ist

Die Datei enthält **keine fremden Aufnahmen und keine fremden Samples**.
Jeder Sample-Wert entsteht im Generator aus Sinus-Oszillatoren
(\`renderTone\`) und einer Hüllkurve (\`applyEnvelope\`). Es gibt keinen
Urheber außer dem Generator selbst, und der liegt offen im Repo.

Damit ist die Datei ohne Namensnennung, ohne Copyleft und ohne
Weiterlizenzierungsfrage nutzbar — auch kommerziell. Zum Vergleich: Ein
Ausschnitt aus VSCO 2 CE oder VCSL wäre ebenfalls CC0, aber es wäre eine
fremde Aufnahme im Repo, deren Bearbeitungsstand dokumentiert werden müsste.

## Reproduzierbar

\`\`\`bash
node tools/make-demo-instrument.mjs
\`\`\`

Der Generator ist deterministisch: derselbe Code erzeugt byte-identische
Ausgabe. Es gibt keinen Zufall und keine Zeitabhängigkeit.

## Was dieses Instrument nicht ist

Es ist **kein Konzertflügel und kein Nachbau eines realen Instruments**. Es
ist ein weicher Chorklang, ausreichend um den SF2-Weg der App zu zeigen und
abzunehmen. Wer echte Instrumente braucht, lädt eine eigene \`.sf2\`-Datei —
die App liest jede gültige SoundFont-Datei.
`;
fs.writeFileSync(path.join(outDir, 'LICENSES.md'), licenses);

const frames = bytes.length;
console.log(`✓ ${path.relative(repoRoot, target)}`);
console.log(`  ${(frames / 1024).toFixed(1)} kB · 12 Zonen · ${SR} Hz · 16-Bit mono`);
console.log(`  Peak-Aussteuerung: ${(AMP * 100).toFixed(0)} % (${(20 * Math.log10(AMP)).toFixed(1)} dBFS)`);
