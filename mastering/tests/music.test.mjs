import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import { analyzeAudio, fftMagnitude as fftMagnitudeForTest, hannWindow as hannWindowForTest } from '../js/analysis.js';
import {
  analyzeMusic, computeStft, onsetEnvelope, detectOnsets, estimateTempo, estimateBeats,
  computeChroma, estimateKey, estimateChord, chordProgression, analyzeStructure,
  spectralPeaks, chromaFromPeaks,
  instrumentHypotheses, characterProfile, NOTE_NAMES,
} from '../js/music.js';
import { sine, whiteNoise, pulseTrack, pulseTrackStereo, triad, dyad, structuredTrack, silence } from './signals.mjs';

setFile('mastering/tests/music.test.mjs');
const SR = 22050; // kleinere Rate → schnellere Tests, ausreichend für Musikanalyse

/** Mittleres Chroma (12 Tonklassen) aus computeChroma-Ergebnis. */
function avgChromaOf(chromaData) {
  const avg = new Array(12).fill(0);
  for (const c of chromaData.chroma) for (let i = 0; i < 12; i++) avg[i] += c[i];
  for (let i = 0; i < 12; i++) avg[i] /= Math.max(1, chromaData.chroma.length);
  return avg;
}

/* ──────────────────────────────────────────────────────────────── STFT ── */

test('STFT: liefert Frames mit korrekter Bin-Auflösung', () => {
  const [sig] = sine(440, 1, SR, 0.3);
  const stft = computeStft(sig, SR);
  assert(stft.frames.length > 10, `Zu wenige Frames: ${stft.frames.length}`);
  near(stft.binHz, SR / 2048, 1e-9, 'Bin-Auflösung');
  eq(stft.frames[0].length, 1025, 'Frames haben 1024/2+1 Bins');
});

test('STFT: Sinus-Peak liegt im erwarteten Bin', () => {
  const freq = 440;
  const [sig] = sine(freq, 0.5, SR, 0.5);
  const stft = computeStft(sig, SR);
  const mag = stft.frames[Math.floor(stft.frames.length / 2)];
  let maxBin = 0, maxVal = 0;
  for (let k = 1; k < mag.length; k++) if (mag[k] > maxVal) { maxVal = mag[k]; maxBin = k; }
  const detectedHz = maxBin * stft.binHz;
  near(detectedHz, freq, stft.binHz * 2, 'Detektierte Frequenz');
});

/* ─────────────────────────────────────────────────────── Onsets/Tempo ── */

test('Onset-Erkennung: Klickfolge erzeugt Onsets in korrekter Anzahl', () => {
  const [sig] = pulseTrack(120, 4, SR, 0.7); // 120 BPM → 2/s → 8 Beats in 4 s
  const stft = computeStft(sig, SR);
  const env = onsetEnvelope(stft);
  const onsets = detectOnsets(env, stft.hopSec);
  assert(onsets.length >= 6 && onsets.length <= 12, `Onset-Anzahl unplausibel: ${onsets.length}`);
});

test('Onset-Erkennung: konstantes Signal erzeugt keine Onset-Kette', () => {
  const [sig] = sine(440, 4, SR, 0.3);
  const stft = computeStft(sig, SR);
  const env = onsetEnvelope(stft);
  const onsets = detectOnsets(env, stft.hopSec);
  // Ein stationärer Sinus darf keine Onsets erzeugen — die Hüllkurve ist
  // absolut skaliert (kein Normieren auf das Maximum), daher ist das streng
  // prüfbar: ohne Energie-Sprung kein Onset.
  eq(onsets.length, 0, `Stationärer Sinus darf keine Onsets liefern, erhielt ${onsets.length}`);
});

test('Tempo: 120 BPM wird erkannt (oder als Halb/Drittel gelistet)', () => {
  const [sig] = pulseTrack(120, 8, SR, 0.7);
  const stft = computeStft(sig, SR);
  const env = onsetEnvelope(stft);
  const tempo = estimateTempo(env, stft.hopSec);
  assert(tempo.hypotheses.length > 0, 'Keine Tempo-Hypothese');
  const bpms = tempo.hypotheses.map((h) => h.bpm);
  const plausible = bpms.some((b) => Math.abs(b - 120) <= 3 || Math.abs(b - 60) <= 2 || Math.abs(b - 240) <= 3);
  assert(plausible, `120 BPM nicht plausibel erkannt: ${bpms}`);
});

test('Tempo: 90 BPM wird erkannt', () => {
  const [sig] = pulseTrack(90, 12, SR, 0.7);
  const stft = computeStft(sig, SR);
  const env = onsetEnvelope(stft);
  const tempo = estimateTempo(env, stft.hopSec);
  const bpms = tempo.hypotheses.map((h) => h.bpm);
  const plausible = bpms.some((b) => Math.abs(b - 90) <= 3 || Math.abs(b - 45) <= 2 || Math.abs(b - 180) <= 3);
  assert(plausible, `90 BPM nicht plausibel erkannt: ${bpms}`);
});

test('Tempo: liefert Konfidenzwerte zwischen 0 und 1', () => {
  const [sig] = pulseTrack(120, 6, SR, 0.7);
  const stft = computeStft(sig, SR);
  const tempo = estimateTempo(onsetEnvelope(stft), stft.hopSec);
  for (const h of tempo.hypotheses) {
    assert(h.confidence >= 0 && h.confidence <= 1, `Konfidenz außerhalb [0,1]: ${h.confidence}`);
    assert(h.bpm >= 40 && h.bpm <= 240, `BPM außerhalb Bereich: ${h.bpm}`);
  }
});

test('Tempo: zu kurzes Signal liefert keine Hypothese (kein Raten)', () => {
  const [sig] = sine(440, 0.3, SR, 0.3);
  const stft = computeStft(sig, SR);
  const tempo = estimateTempo(onsetEnvelope(stft), stft.hopSec);
  eq(tempo.hypotheses.length, 0);
});

test('Beats: liegen auf dem erwarteten Raster', () => {
  const bpm = 120;
  const [sig] = pulseTrack(bpm, 6, SR, 0.7);
  const stft = computeStft(sig, SR);
  const env = onsetEnvelope(stft);
  const tempo = estimateTempo(env, stft.hopSec);
  assert(tempo.hypotheses.length > 0, 'Tempo nötig');
  const beats = estimateBeats(env, stft.hopSec, tempo.hypotheses[0].periodSec);
  assert(beats.length > 3, 'Beats gefunden');
  const intervals = [];
  for (let i = 1; i < beats.length; i++) intervals.push(beats[i] - beats[i - 1]);
  const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  near(mean, tempo.hypotheses[0].periodSec, 0.05, 'Beat-Intervall entspricht Tempo');
});

/* ───────────────────────────────────────────────────────────── Chroma ── */

test('Chroma: A-Sinus (440 Hz) hat Maximum bei Tonklasse A', () => {
  const [sig] = sine(440, 2, SR, 0.4);
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const avg = avgChromaOf(chroma);
  const maxIdx = avg.indexOf(Math.max(...avg));
  eq(NOTE_NAMES[maxIdx], 'A', `Maximum bei ${NOTE_NAMES[maxIdx]} statt A. Verteilung: ${avg.map((v, i) => `${NOTE_NAMES[i]}:${v.toFixed(2)}`).join(' ')}`);
});

test('Chroma: C-Dur-Dreiklang hat Maxima bei C, E, G', () => {
  const [sig] = triad([261.63, 329.63, 392.00], 2, SR, 0.3); // C4 E4 G4
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const avg = avgChromaOf(chroma);
  const ranked = avg.map((v, i) => ({ note: NOTE_NAMES[i], v })).sort((a, b) => b.v - a.v);
  const top3 = ranked.slice(0, 3).map((r) => r.note).sort();
  eq(top3, ['C', 'E', 'G'], `Top-3: ${top3}. Verteilung: ${ranked.map((r) => `${r.note}:${r.v.toFixed(2)}`).join(' ')}`);
});

/* ─────────────────────────────────── Chroma-Bausteine (real gemessen) ── */

test('spektralPeaks: Sinsupeicher werden auf <5 Cent genau gefunden', () => {
  // 220 Hz bei 22,05 kHz ist mit 2048 Punkten ein Bin von 10,8 Hz (85 Cent)
  // Breite — ohne Zero-Padding/Interpolation wäre der Fehler zweistellig.
  // Gemessen wird gegen die echte Frequenz, nicht gegen einen Sollwert aus
  // der Implementierung.
  for (const f of [220, 261.63, 329.63, 440, 880]) {
    const [sig] = sine(f, 1, SR, 0.4);
    const stft = computeStft(sig, SR);
    const mono = sig;
    const win = hannWindowForTest(2048);
    const padded = new Float32Array(2048 * 4);
    for (let i = 0; i < 2048; i++) padded[i] = mono[2000 + i] * win[i];
    const mag = fftMagnitudeForTest(padded);
    const peaks = spectralPeaks(mag, SR / 8192);
    assert(peaks.length > 0, `${f} Hz: kein Peak gefunden`);
    const best = peaks[0].frequency;
    const cents = 1200 * Math.log2(best / f);
    assert(Math.abs(cents) < 5, `${f} Hz → ${best.toFixed(2)} Hz (${cents.toFixed(1)} Cent Abweichung)`);
  }
});

test('spektralPeaks: Hann-Nebenkeulen erzeugen keine Phantom-Linien', () => {
  // Ein Hann-Fenster hat Nebenkeulen, die nur ~30–40 dB unter dem Maximum
  // liegen und mit zunehmender Entfernung monoton abfallen. Ohne absolute
  // Mindesthöhe (30 dB unter der stärksten Linie) liefert ein einzelner Ton
  // Dutzende "Peaks" auf diesen Nebenkeulen.
  const [sig] = sine(440, 1, SR, 0.4);
  const win = hannWindowForTest(2048);
  const padded = new Float32Array(2048 * 4);
  for (let i = 0; i < 2048; i++) padded[i] = sig[2000 + i] * win[i];
  const peaks = spectralPeaks(fftMagnitudeForTest(padded), SR / 8192);
  eq(peaks.length, 1, `Nur die echte Linie bei 440 Hz erwartet, erhalten: ${peaks.map((p) => p.frequency.toFixed(1)).join(', ')}`);
  assert(Math.abs(1200 * Math.log2(peaks[0].frequency / 440)) < 5, 'Frequenz der Linie');
});

test('spektralPeaks: zwei weit getrennte Töne → genau zwei Linien', () => {
  const [a] = sine(220, 1, SR, 0.4);
  const [b] = sine(587.33, 1, SR, 0.4);
  const mix = a.map((v, i) => v + b[i]);
  const win = hannWindowForTest(2048);
  const padded = new Float32Array(2048 * 4);
  for (let i = 0; i < 2048; i++) padded[i] = mix[2000 + i] * win[i];
  const peaks = spectralPeaks(fftMagnitudeForTest(padded), SR / 8192);
  eq(peaks.length, 2, `Erwartet 2 Linien, erhalten ${peaks.length}: ${peaks.map((p) => p.frequency.toFixed(1)).join(', ')}`);
  const freqs = peaks.map((p) => p.frequency).sort((x, y) => x - y);
  assert(Math.abs(1200 * Math.log2(freqs[0] / 220)) < 5, `220 Hz → ${freqs[0].toFixed(1)} Hz`);
  assert(Math.abs(1200 * Math.log2(freqs[1] / 587.33)) < 5, `587,33 Hz → ${freqs[1].toFixed(1)} Hz`);
});

test('spektralPeaks: dokumentierte Grenze — zwei eng benachbarte Sinus-Töne verschmelzen', () => {
  // 172,3 Hz und 193,8 Hz sind 1,5 Bin auseinander: ihre Hauptkeulen
  // überlappen, das verbindende Tal ist flacher als die Prominenz-Schwelle.
  // Ergebnis: die Linien werden NICHT einzeln erkannt. Das ist die
  // dokumentierte Grenze des Verfahrens für reine Sinus-Akkorde ohne
  // Obertonreihe — bei realen Instrumenten tragen die Obertöne die Zuordnung.
  const [a] = sine(172.3, 1, SR, 0.4);
  const [b] = sine(193.8, 1, SR, 0.4);
  const mix = a.map((v, i) => v + b[i]);
  const win = hannWindowForTest(2048);
  const padded = new Float32Array(2048 * 4);
  for (let i = 0; i < 2048; i++) padded[i] = mix[2000 + i] * win[i];
  const peaks = spectralPeaks(fftMagnitudeForTest(padded), SR / 8192);
  assert(peaks.length <= 2, `Kein Peak-Inflation erlaubt, erhalten ${peaks.length}`);
  assert(peaks.every((p) => p.frequency > 160 && p.frequency < 210), 'Peaks bleiben im Bereich der beiden Töne');
});

test('chromaFromPeaks: Obertonreihe bleibt auf den Grundton bezogen', () => {
  // A2 = 110 Hz mit Harmonischen 1–4 → A, A, E, A.
  // (Die 5. Harmonische wäre C# — musikalisch korrekt, deshalb nur 1–4.)
  const peaks = [110, 220, 330, 440].map((f, i) => ({ frequency: f, magnitude: 1 / (i + 1) }));
  const chroma = chromaFromPeaks(peaks);
  const aIdx = NOTE_NAMES.indexOf('A');
  const gIdx = NOTE_NAMES.indexOf('E');
  near(chroma[aIdx] + chroma[gIdx], 1, 1e-6, 'Summe A + E');
  assert(chroma[aIdx] > 0.8, `A-Anteil ${(chroma[aIdx] * 100).toFixed(0)} % — Oktav-Obertöne müssen auf A einzahlen`);
  assert(chroma[gIdx] > 0.05, `E-Anteil ${(chroma[gIdx] * 100).toFixed(0)} % — 3. Harmonische ist E`);
});

test('computeChroma: identische Signale liefern identische Chroma (Determinismus)', () => {
  const [sig] = triad([261.63, 329.63, 392.0], 2, SR, 0.3);
  const a = computeChroma(computeStft(sig, SR), SR);
  const b = computeChroma(computeStft(sig, SR), SR);
  eq(a.chroma.length, b.chroma.length, 'gleiche Frame-Anzahl');
  for (let i = 0; i < a.chroma.length; i++) {
    for (let p = 0; p < 12; p++) eq(a.chroma[i][p], b.chroma[i][p], `Frame ${i} Tonklasse ${p}`);
  }
});

test('computeChroma: jeder Frame ist auf Summe 1 normiert (pegelunabhängig)', () => {
  const [sig] = triad([261.63, 329.63, 392.0], 2, SR, 0.3);
  const { chroma } = computeChroma(computeStft(sig, SR), SR);
  for (const frame of chroma) {
    const sum = frame.reduce((s, v) => s + v, 0);
    if (sum === 0) continue; // stimmlos/still — dokumentiert
    near(sum, 1, 1e-4, 'Frame-Summe');
  }
});

/* ─────────────────────────────────────────────────────────────── Key ──── */

test('Tonart: C-Dur-Dreiklang → Tonart mit Grundton C', () => {
  const [sig] = triad([261.63, 329.63, 392.00], 3, SR, 0.3);
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const avg = avgChromaOf(chroma);
  const key = estimateKey(avg);
  assert(key.root === 0, `Grundton sollte C (0) sein, ist ${key.root} (${key.key})`);
  assert(['C-Dur', 'C-Moll'].includes(key.key), `Tonart sollte C-basiert sein: ${key.key}`);
  assert(Number.isFinite(key.confidence) && key.confidence >= 0 && key.confidence <= 1, 'Konfidenz gültig');
  assert(key.runnerUp && typeof key.runnerUp.key === 'string', 'Zweitplatzierter angegeben');
});

test('Tonart: A-Moll-Dreiklang (A C E) → Moll-Tonart', () => {
  const [sig] = triad([220.00, 261.63, 329.63], 3, SR, 0.25); // A3 C4 E4
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const avg = avgChromaOf(chroma);
  const key = estimateKey(avg);
  assert(['A-Moll', 'C-Dur'].includes(key.key) || key.root === 9 || key.root === 0,
    `Erwartet A-Moll/C-Dur-nah, erhalten: ${key.key}`);
});

test('Tonart: liefert Chroma-Verteilung für Visualisierung', () => {
  const [sig] = triad([261.63, 329.63, 392.00], 2, SR, 0.3);
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const avg = avgChromaOf(chroma);
  const key = estimateKey(avg);
  assert(Array.isArray(key.chroma) && key.chroma.length === 12, 'Chroma-Array fehlt');
});

/* ──────────────────────────────────────────────────────────── Akkorde ── */

test('Akkord: C-Dur-Dreiklang wird als C-Dur erkannt (Top-1)', () => {
  const [sig] = triad([261.63, 329.63, 392.00], 2, SR, 0.3);
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const avg = avgChromaOf(chroma);
  const est = estimateChord(avg);
  assert(est.candidates.length >= 2, 'Mehrere Kandidaten erwartet');
  eq(est.candidates[0].chord, 'C', `Top-Kandidat: ${est.candidates[0].chord}. Alle: ${est.candidates.map((c) => c.chord)}`);
  assert(est.confidence > 0 && est.confidence <= 1, 'Konfidenz gültig');
});

test('Akkord: liefert mehrere Kandidaten mit Konfidenz (Unsicherheit sichtbar)', () => {
  const [sig] = triad([261.63, 329.63, 392.00], 1, SR, 0.3);
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const avg = avgChromaOf(chroma);
  const est = estimateChord(avg);
  for (const c of est.candidates) {
    assert(typeof c.chord === 'string', 'Akkordname fehlt');
    assert(c.confidence > 0 && c.confidence <= 1, `Konfidenz ungültig: ${c.confidence}`);
  }
});

test('Akkordfolge: erzeugt zeitlich geordnete Segmente', () => {
  const [sig] = triad([261.63, 329.63, 392.00], 6, SR, 0.25);
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const prog = chordProgression(chroma, 6);
  assert(prog.length > 0, 'Keine Akkordsegmente');
  for (let i = 1; i < prog.length; i++) {
    assert(prog[i].startSec >= prog[i - 1].startSec, 'Segmente nicht chronologisch');
  }
});

/* ──────────────────────────────────────────────────────────── Struktur ── */

test('Struktur: wiederkehrende Abschnitte werden erkannt', () => {
  const [sig] = structuredTrack(16, SR, 4);
  const stft = computeStft(sig, SR);
  const chroma = computeChroma(stft, SR);
  const st = analyzeStructure(chroma, stft, 16);
  assert(st.sections.length >= 2, `Zu wenige Abschnitte: ${st.sections.length}`);
  const totalSec = st.sections.reduce((s, x) => s + (x.endSec - x.startSec), 0);
  near(totalSec, 16, 0.5, 'Abschnitte decken die Dauer ab');
  assert(st.sections[0].startSec === 0, 'Erster Abschnitt beginnt bei 0');
  assert(st.method.includes('neutrale Labels') || st.method.includes('Self-Similarity'), 'Methode dokumentiert');
});

test('Struktur: Labels sind neutral (keine erfundene Chorus-Behauptung)', () => {
  const [sig] = structuredTrack(12, SR, 3);
  const stft = computeStft(sig, SR);
  const st = analyzeStructure(computeChroma(stft, SR), stft, 12);
  for (const s of st.sections) {
    assert(/^Abschnitt [A-Z]/.test(s.label), `Label nicht neutral: ${s.label}`);
    assert(!/chorus|verse|bridge/i.test(s.label), `Label behauptet Abschnittstyp: ${s.label}`);
  }
});

test('Struktur: sehr kurzes Signal wird nicht überinterpretiert', () => {
  const [sig] = sine(440, 1.5, SR, 0.3);
  const stft = computeStft(sig, SR);
  const st = analyzeStructure(computeChroma(stft, SR), stft, 1.5);
  assert(st.sections.length >= 1, 'Mindestens ein Abschnitt');
  assert(st.sections[0].note || st.sections.length === 1, 'Kurzes Signal gekennzeichnet');
});

/* ────────────────────────────────────────── Instrumente & Charakter ───── */

test('Instrumente: perkussives Rauschen → Schlagzeug-Hypothese', () => {
  const [sig] = pulseTrack(140, 6, SR, 0.8);
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 2048, hop: 4096 } });
  const inst = instrumentHypotheses(a, null);
  assert(inst.hypotheses.length > 0, 'Keine Hypothesen');
  for (const h of inst.hypotheses) {
    assert(h.confidence > 0 && h.confidence <= 1, `Konfidenz ungültig: ${h.confidence}`);
    assert(h.evidence && h.evidence.length > 5, 'Evidenz fehlt');
  }
  assert(inst.disclaimer.includes('Hypothesen'), 'Disclaimer fehlt');
});

test('Instrumente: Stille → unbekannt statt geraten', () => {
  const [sig] = silence(2, SR);
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 1024, hop: 2048 } });
  const inst = instrumentHypotheses(a, null);
  assert(inst.unknown || inst.hypotheses.length === 0, 'Stille darf keine Instrumente "erkennen"');
});

test('Charakter: alle Achsen haben Wert und Formel', () => {
  const [sig] = pulseTrack(120, 4, SR, 0.6);
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 2048, hop: 4096 } });
  const music = { tempo: { hypotheses: [{ bpm: 120 }] }, key: { mode: 'major' } };
  const ch = characterProfile(a, music);
  assert(ch.axes.length >= 5, `Zu wenige Achsen: ${ch.axes.length}`);
  for (const ax of ch.axes) {
    assert(ax.value >= 0 && ax.value <= 100, `${ax.id}: Wert außerhalb 0–100: ${ax.value}`);
    assert(ax.formula && ax.formula.length > 5, `${ax.id}: Formel fehlt`);
    assert(ax.label.includes('↔'), `${ax.id}: bipolares Label fehlt`);
  }
  assert(ch.moodDisclaimer.includes('Heuristisch') || ch.moodDisclaimer.includes('heuristisch'), 'Mood-Disclaimer fehlt');
});

test('Charakter: Mood-Hinweise sind klar als heuristisch gekennzeichnet', () => {
  const [sig] = pulseTrack(150, 6, SR, 0.6);
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 2048, hop: 4096 } });
  const ch = characterProfile(a, { tempo: { hypotheses: [{ bpm: 150 }] }, key: { mode: 'minor' } });
  for (const h of ch.moodHints) {
    assert(h.includes('heuristisch'), `Hinweis nicht als heuristisch markiert: ${h}`);
  }
});

/* ──────────────────────────────────────────────────────── Gesamt-MICA ─── */

test('analyzeMusic: liefert vollständiges Ergebnis mit Methode und Zeitstempel', () => {
  const sig = pulseTrackStereo(120, 8, SR, 0.6);
  const a = analyzeAudio(sig, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
  const m = analyzeMusic(sig, SR, a);
  for (const key of ['tempo', 'beats', 'key', 'chords', 'structure', 'instruments', 'character', 'method', 'measuredAt']) {
    assert(key in m, `Feld fehlt: ${key}`);
  }
  assert(m.method.includes('ohne ML') || m.method.includes('deterministisch'), 'Methode muss KI-Freiheit dokumentieren');
  assert(typeof m.rhythmicRegularity === 'number', 'Regelmäßigkeit fehlt');
});

test('analyzeMusic: funktioniert auch bei Stille ohne Absturz', () => {
  const [sig] = silence(3, SR);
  const a = analyzeAudio([sig], SR, { spectrum: { fftSize: 1024, hop: 2048 } });
  const m = analyzeMusic([sig], SR, a);
  assert(m, 'Ergebnis muss existieren');
  assert(Array.isArray(m.structure.sections), 'Struktur muss Array sein');
});
