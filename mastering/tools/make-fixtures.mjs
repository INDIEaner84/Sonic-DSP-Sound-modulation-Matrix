/**
 * Testdatensatz-Generator für das Mastering Studio.
 *
 * Erzeugt reproduzierbare WAV-Dateien mit bekannten Eigenschaften
 * (Tempo, Tonart, Dynamik, Struktur, Stereobreite) in `mastering/tests/fixtures/`.
 * Damit lassen sich Analyse und Mastering ohne fremde Musikdateien
 * nachvollziehbar prüfen — keine urheberrechtlich geschützten Inhalte.
 *
 *   node mastering/tools/make-fixtures.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWav } from '../js/wav.js';
import { analyzeAudio } from '../js/analysis.js';
import { analyzeMusic } from '../js/music.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(here, '..', 'tests', 'fixtures');
fs.mkdirSync(outDir, { recursive: true });

const SR = 44100;

/* Deterministischer RNG (LCG) — gleiche Dateien bei jedem Lauf. */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * Erzeugt einen "Song" aus Akkorden, Bass, Puls und optionalem Rauschen.
 * `spec`: { bpm, bars, rootMidi, minor, chords: [semitones...], brightness, density }
 */
function synthSong(spec) {
  const {
    bpm = 120, bars = 8, beatsPerBar = 4,
    chords = [[0, 4, 7], [0, 4, 7], [5, 9, 12], [7, 11, 14]],
    rootMidi = 57, brightness = 0.5, density = 0.6, noise = 0.02, stereo = 0.0,
    sectionGain = null, seed = 1,
  } = spec;
  const rnd = makeRng(seed);
  const beatSec = 60 / bpm;
  const totalSec = bars * beatsPerBar * beatSec;
  const n = Math.round(totalSec * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);

  const barSec = beatsPerBar * beatSec;
  for (let bar = 0; bar < bars; bar++) {
    const chord = chords[bar % chords.length];
    const t0 = bar * barSec;
    const i0 = Math.round(t0 * SR);
    const i1 = Math.min(n, Math.round((t0 + barSec) * SR));
    // Gain pro Takt (für Strukturwechsel)
    const secIdx = Math.floor(bar / Math.max(1, Math.round(bars / 4)));
    const gain = sectionGain ? (sectionGain[secIdx % sectionGain.length]) : 1;

    for (let i = i0; i < i1; i++) {
      const t = i / SR;
      const tc = t - t0;
      let v = 0;

      // Akkord-Pad (leicht verstimmter Chorus für Breite)
      for (let c = 0; c < chord.length; c++) {
        const f = midiToHz(rootMidi + chord[c]);
        const detune = 1 + (c % 2 === 0 ? 0.0012 : -0.0012);
        const env = 0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, tc / barSec));
        v += 0.10 * env * Math.sin(2 * Math.PI * f * t * detune);
        if (stereo > 0) v += 0.06 * stereo * env * Math.sin(2 * Math.PI * f * t * (1 + stereo * 0.002));
      }

      // Bass auf jedem Beat
      const beatPhase = (tc % beatSec) / beatSec;
      const bassEnv = Math.exp(-beatPhase * 3.2);
      const bassF = midiToHz(rootMidi - 24 + chord[0]);
      v += 0.22 * bassEnv * Math.sin(2 * Math.PI * bassF * t);

      // Puls/Percussion (density bestimmt Anteil der Beats mit Klick)
      const beatIdx = Math.floor(tc / beatSec);
      if (rnd() < density * 0.9) {
        const clickEnv = Math.exp(-beatPhase * 42);
        v += 0.14 * clickEnv * (rnd() * 2 - 1);
      }

      // Höhen-Anteil (brightness)
      v += brightness * 0.05 * Math.sin(2 * Math.PI * midiToHz(rootMidi + 36) * t);

      // Rauschen
      v += noise * (rnd() * 2 - 1);

      const gv = v * gain;
      L[i] = gv * (1 + stereo * 0.08);
      R[i] = gv * (1 - stereo * 0.08);
    }
  }
  // Sanftes Ausblenden am Ende (kein Klick)
  const fade = Math.min(n, Math.round(0.05 * SR));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    L[n - fade + i] *= g;
    R[n - fade + i] *= g;
  }
  // Echte Mono-Datei, wenn keine Stereobreite angefordert ist
  if (stereo === 0) {
    const mono = new Float32Array(n);
    for (let i = 0; i < n; i++) mono[i] = (L[i] + R[i]) / 2;
    return [mono];
  }
  return [L, R];
}

const fixtures = [
  {
    file: 'song-120bpm-a-minor-stereo.wav',
    bitDepth: 24,
    note: '120 BPM, A-Moll-Akkordfolge Am–Am–F–G, mittlere Dichte, Stereobreite',
    spec: { expectedKey: 'A-Moll', bpm: 120, bars: 8, rootMidi: 57, chords: [[0, 3, 7], [0, 3, 7], [8, 12, 15], [10, 14, 17]], density: 0.7, brightness: 0.5, stereo: 0.6, seed: 11 },
  },
  {
    file: 'song-90bpm-c-major-mono.wav',
    bitDepth: 16,
    note: '90 BPM, C-Dur, Mono, geringe Dichte',
    spec: { expectedKey: 'C-Dur', bpm: 90, bars: 8, rootMidi: 60, chords: [[0, 4, 7], [5, 9, 12], [7, 11, 14], [0, 4, 7]], density: 0.35, brightness: 0.35, stereo: 0, noise: 0.004, seed: 22 },
  },
  {
    file: 'song-140bpm-e-minor-loud.wav',
    bitDepth: 24,
    note: '140 BPM, E-Moll (Em–C–G–D), hohe Dichte, laut',
    spec: { expectedKey: 'E-Moll', bpm: 140, bars: 8, rootMidi: 52, chords: [[0, 3, 7], [8, 12, 15], [3, 7, 10], [10, 14, 17]], density: 0.95, brightness: 0.7, stereo: 0.4, noise: 0.04, seed: 33, sectionGain: [1, 1, 1, 1] },
  },
  {
    file: 'song-structured-intro-verse-chorus.wav',
    bitDepth: 24,
    note: 'Strukturwechsel: leise (Intro) → mittel → dicht (Chorus) → leise (Outro)',
    spec: { expectedKey: 'G-Dur', bpm: 110, bars: 16, rootMidi: 55, chords: [[0, 4, 7], [0, 4, 7], [5, 9, 12], [7, 11, 14]], density: 0.6, brightness: 0.5, stereo: 0.5, seed: 44, sectionGain: [0.35, 0.7, 1.0, 0.45] },
  },
  {
    file: 'song-dynamic-96bpm-32bars.wav',
    bitDepth: 24,
    note: '96 BPM, 32 Takte, starke Dynamikvariation (LRA-Test)',
    spec: { expectedKey: 'D-Moll', ambiguousMode: true, expectedKeyNote: 'Dm–Fm–Am–C: Grundton D eindeutig, Modus durch das chromatische Fm mehrdeutig', bpm: 96, bars: 32, rootMidi: 50, chords: [[0, 3, 7], [5, 8, 12], [7, 10, 14], [0, 3, 7]], density: 0.5, brightness: 0.45, stereo: 0.35, noise: 0.004, seed: 55, sectionGain: [0.25, 0.5, 1.0, 0.6] },
  },
];

console.log('Erzeuge Testdatensatz in', outDir);

const index = [];
for (const fx of fixtures) {
  const channels = synthSong(fx.spec);
  const buf = encodeWav(channels, SR, fx.bitDepth, { dither: fx.bitDepth < 32 });
  const file = path.join(outDir, fx.file);
  fs.writeFileSync(file, Buffer.from(buf));

  // Erwartungswerte aus derselben Pipeline, die auch die App nutzt
  const a = analyzeAudio(channels, SR, { spectrum: { fftSize: 2048, hop: 4096 } });
  let m = null;
  try { m = analyzeMusic(channels, SR, a); } catch (e) { m = { error: e.message }; }

  const meta = {
    file: fx.file,
    note: fx.note,
    bytes: buf.byteLength,
    sampleRate: SR,
    bitDepth: fx.bitDepth,
    channels: channels.length,
    durationSec: +(channels[0].length / SR).toFixed(2),
    expected: {
      integratedLufs: a.loudness.integratedLufs !== null ? +a.loudness.integratedLufs.toFixed(2) : null,
      lraLu: +a.loudness.lraLu.toFixed(2),
      truePeakDb: +a.peaks.truePeakDb.toFixed(2),
      samplePeakDb: +a.peaks.samplePeakDb.toFixed(2),
      crestDb: +a.dynamics.crestDb.toFixed(2),
      correlation: a.stereo.isMono ? null : +a.stereo.correlation.toFixed(3),
      bands: Object.fromEntries(a.spectrum.bands.map((b) => [b.id, +b.ratio.toFixed(3)])),
    },
    // Der Datensatz hält die aus dem Generator AUFGEPRÄGTE Tonart fest, nicht
    // die Detektor-Ausgabe — sonst würde der Test die Analyse gegen sich selbst
    // prüfen. `detectedKey` steht daneben als Messprotokoll; weicht er ab, ist
    // genau das die Information, die man sehen will.
    musicEstimates: m && !m.error ? {
      bpmHypotheses: m.tempo.hypotheses.map((h) => h.bpm),
      imposedKey: fx.spec.expectedKey,
      ambiguousMode: fx.spec.ambiguousMode === true,
      expectedKeyNote: fx.spec.expectedKeyNote ?? null,
      detectedKey: m.key.key,
      keyConfidence: +m.key.confidence.toFixed(2),
      sections: m.structure.sections.length,
      instruments: m.instruments.hypotheses.map((h) => h.instrument),
    } : null,
    spec: fx.spec,
  };
  index.push(meta);
  console.log(`  ✓ ${fx.file.padEnd(42)} ${(buf.byteLength / 1048576).toFixed(2)} MB · ${meta.expected.integratedLufs} LUFS · ${meta.musicEstimates?.bpmHypotheses.join('/') ?? '—'} BPM · ${meta.musicEstimates?.detectedKey ?? '—'}${meta.musicEstimates && meta.musicEstimates.detectedKey !== meta.musicEstimates.imposedKey ? ` (aufgeprägt: ${meta.musicEstimates.imposedKey})` : ''}`);
}

fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ generatedAt: new Date().toISOString(), sampleRate: SR, fixtures: index }, null, 2));
console.log(`\n${index.length} Dateien + index.json geschrieben. Gesamt: ${(index.reduce((s, f) => s + f.bytes, 0) / 1048576).toFixed(2)} MB`);
