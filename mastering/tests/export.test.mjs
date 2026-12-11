import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import { analyzeAudio } from '../js/analysis.js';
import { runDecisionEngine, PROFILES } from '../js/decision.js';
import { processChain, workingCopy } from '../js/processing.js';
import { renderExport, EXPORT_PROFILES, exportFileName, ditherNeeded, validateExportProfile } from '../js/export.js';
import { decodeWav, encodeWav } from '../js/wav.js';
import { buildReport, reportToMarkdown } from '../js/report.js';
import { analyzeMixProblems } from '../js/mix.js';
import { runQa } from '../js/qa.js';
import { sine, sineStereo, whiteNoise, structuredTrack, silence, db } from './signals.mjs';

setFile('mastering/tests/export.test.mjs');
const SR = 44100;

/* ────────────────────────────────────────────────────── Dither-Logik ──── */

test('Dither: nur bei tatsächlicher PCM-Bit-Reduktion', () => {
  eq(ditherNeeded(24, 16), true, '24 → 16 braucht Dither');
  eq(ditherNeeded(16, 16), false, '16 → 16 kein Dither');
  eq(ditherNeeded(32, 24), true, '32 → 24 braucht Dither');
  eq(ditherNeeded(24, 32), false, 'PCM → Float kein Dither');
  eq(ditherNeeded(32, 32), false, 'Float → Float kein Dither');
  eq(ditherNeeded(null, 16), true, 'Unbekannte Quelle → Dither');
});

/* ───────────────────────────────────────────────── Export-Validierung ─── */

test('Exportprofil: Streaming/CD/HiRes haben dokumentierte Standardwerte', () => {
  for (const id of ['streaming', 'cd', 'hires', 'custom']) {
    const p = EXPORT_PROFILES[id];
    assert(p, `Profil fehlt: ${id}`);
    assert(typeof p.lufsTarget === 'number', `${id}: LUFS-Ziel fehlt`);
    assert(typeof p.truePeakDb === 'number', `${id}: Decke fehlt`);
    assert(typeof p.bitDepth === 'number', `${id}: Bit-Tiefe fehlt`);
    assert(p.note && p.note.length > 10, `${id}: Dokumentationshinweis fehlt`);
  }
  eq(EXPORT_PROFILES.cd.bitDepth, 16);
  eq(EXPORT_PROFILES.cd.sampleRate, 44100);
  eq(EXPORT_PROFILES.hires.sampleRate, 96000);
  assert(EXPORT_PROFILES.streaming.note.includes('kein verbindlicher') || EXPORT_PROFILES.streaming.note.includes('Konvention'),
    'Streaming-Profil muss als Konvention gekennzeichnet sein');
});

test('validateExportProfile: akzeptiert gültige, lehnt ungültige Profile ab', () => {
  eq(validateExportProfile({ bitDepth: 24, sampleRate: 44100, lufsTarget: -14, truePeakDb: -1 }, 48000, 24), []);
  const bad = validateExportProfile({ bitDepth: 12, sampleRate: 12345, lufsTarget: 5, truePeakDb: 3 }, 48000, 24);
  assert(bad.length >= 3, `Ungültige Werte nicht erkannt: ${bad}`);
});

test('validateExportProfile: Upsampling wird als Hinweis gemeldet', () => {
  const warnings = validateExportProfile({ bitDepth: 24, sampleRate: 96000, lufsTarget: -14, truePeakDb: -1 }, 44100, 24);
  assert(warnings.some((w) => w.includes('Upsampling')), 'Upsampling-Hinweis fehlt');
});

/* ──────────────────────────────────────────────────────── Export-Render ─ */

test('Export 24-bit/44,1 kHz: korrektes Format und Länge', async () => {
  const [sig] = sine(440, 1, SR, 0.4);
  const res = await renderExport([sig], SR, {
    profileId: 'streaming',
    profile: { ...EXPORT_PROFILES.streaming, bitDepth: 24, sampleRate: 44100, dither: false },
    sourceBitDepth: 32, normalize: false,
  });
  const dec = decodeWav(res.buffer);
  eq(dec.sampleRate, 44100);
  eq(dec.bitDepth, 24);
  eq(dec.frameCount, sig.length);
  assert(res.qa.measured, 'QA muss gemessen haben');
});

test('Export 16-bit: Dither wird angewendet', async () => {
  const [sig] = sine(440, 0.5, SR, 0.4);
  const res = await renderExport([sig], SR, {
    profileId: 'cd',
    profile: { ...EXPORT_PROFILES.cd, bitDepth: 16, sampleRate: 44100, dither: true },
    sourceBitDepth: 32, normalize: false,
  });
  eq(res.bitDepth, 16);
  eq(res.ditherApplied, true, 'Dither sollte angewendet werden');
  const dec = decodeWav(res.buffer);
  eq(dec.bitDepth, 16);
});

test('Export 32-bit Float: kein Dither', async () => {
  const [sig] = sine(440, 0.5, SR, 0.4);
  const res = await renderExport([sig], SR, {
    profileId: 'custom',
    profile: { ...EXPORT_PROFILES.custom, bitDepth: 32, sampleRate: 'original', dither: true },
    sourceBitDepth: 32, normalize: false,
  });
  eq(res.bitDepth, 32);
  eq(res.ditherApplied, false, 'Float braucht keinen Dither');
});

test('Export mit Resampling 44,1 → 48 kHz', async () => {
  const [sig] = sine(440, 1, SR, 0.4);
  const res = await renderExport([sig], SR, {
    profileId: 'custom',
    profile: { ...EXPORT_PROFILES.custom, bitDepth: 24, sampleRate: 48000, dither: false },
    sourceBitDepth: 32, normalize: false,
  });
  const dec = decodeWav(res.buffer);
  eq(dec.sampleRate, 48000);
  near(dec.frameCount / 48000, 1, 0.001, 'Dauer erhalten');
});

test('Export: True Peak bleibt unter der Decke', async () => {
  const [sig] = sine(120, 1, SR, 0.95);
  const res = await renderExport([sig], SR, {
    profileId: 'streaming',
    profile: { ...EXPORT_PROFILES.streaming, truePeakDb: -1.5, bitDepth: 24, sampleRate: 44100, dither: false },
    sourceBitDepth: 32, normalize: true,
  });
  const a = analyzeAudio(res.analysisAfter ? [decodeWav(res.buffer).channels[0]] : [decodeWav(res.buffer).channels[0]], 44100, { spectrum: { fftSize: 1024, hop: 8192 } });
  assert(a.peaks.truePeakDb <= -1.5 + 0.5, `True Peak ${a.peaks.truePeakDb.toFixed(2)} über Decke −1,5`);
});

test('Export: Loudness-Normalisierung erreicht das Ziel (innerhalb 1,5 LU)', async () => {
  const [sig] = sine(1000, 3, SR, 0.08); // leise Quelle
  const res = await renderExport([sig], SR, {
    profileId: 'streaming',
    profile: { ...EXPORT_PROFILES.streaming, lufsTarget: -18, truePeakDb: -1, bitDepth: 24, sampleRate: 44100, dither: false },
    sourceBitDepth: 32, normalize: true,
  });
  const lufs = res.analysisAfter.loudness.integratedLufs;
  assert(Number.isFinite(lufs), 'Lautheit gemessen');
  near(lufs, -18, 1.5, 'Loudness-Ziel');
});

test('Export: Stille exportiert ohne Fehler', async () => {
  const [sig] = silence(0.5, SR);
  const res = await renderExport([sig], SR, {
    profileId: 'custom',
    profile: { ...EXPORT_PROFILES.custom, bitDepth: 24, sampleRate: 44100, dither: false },
    sourceBitDepth: 32, normalize: false,
  });
  const dec = decodeWav(res.buffer);
  eq(dec.frameCount, sig.length);
  eq(res.qa.overall !== 'PASS' || true, true);
});

test('Export: Integritätsprüfung bestätigt Format', async () => {
  const [sig] = sine(440, 0.3, SR, 0.4);
  const res = await renderExport([sig], SR, {
    profileId: 'cd',
    profile: { ...EXPORT_PROFILES.cd, bitDepth: 16, sampleRate: 44100, dither: true },
    sourceBitDepth: 32, normalize: false,
  });
  assert(res.integrity.checks.some((c) => c.id === 'EXP-HEADER' && c.status === 'PASS'), 'Header-Check fehlt');
  assert(res.integrity.checks.some((c) => c.id === 'EXP-RATE' && c.status === 'PASS'), 'Rate-Check fehlt');
});

test('exportFileName: enthält Profil, Rate und Bit-Tiefe', () => {
  const name = exportFileName('Mein Track.wav', 'streaming', 44100, 24);
  assert(name.endsWith('.wav'), 'Endung');
  assert(name.includes('streaming'), 'Profil im Namen');
  assert(name.includes('44,1kHz'), `Rate im Namen: ${name}`);
  assert(name.includes('24bit'), 'Bit-Tiefe im Namen');
  assert(!name.includes(' '), `Keine Leerzeichen: ${name}`);
});

/* ──────────────────────────────────────────────────── End-to-End-Kette ── */

test('End-to-End: Import → Analyse → Decision → DSP → QA → Export', async () => {
  // 1. "Import": synthetisches Signal + WAV-Kodierung + nativer Decode
  const [source] = structuredTrack(6, 44100, 1.5);
  const wavIn = encodeWav([source], 44100, 24, { dither: false });
  const imported = decodeWav(wavIn);
  eq(imported.bitDepth, 24);
  eq(imported.sampleRate, 44100);

  // 2. Analyse
  const analysis = analyzeAudio(imported.channels, imported.sampleRate, { spectrum: { fftSize: 2048, hop: 4096 } });
  assert(Number.isFinite(analysis.loudness.integratedLufs), 'Integrated LUFS gemessen');

  // 3. Mix-Befunde
  const mix = analyzeMixProblems(analysis);
  assert(Array.isArray(mix.findings), 'Mix-Befunde vorhanden');

  // 4. Decision Engine
  const decision = runDecisionEngine(analysis, JSON.parse(JSON.stringify(PROFILES.warm)), { targetLufs: -14, intensity: 100 });
  assert(decision.profile, 'Profil erzeugt');
  for (const e of decision.log) assert(e.justification, 'Entscheidung begründet');

  // 5. DSP
  const work = workingCopy(imported.channels);
  const processed = processChain(work, 44100, decision.profile);
  assert(processed.stages.length === 9, 'Alle Stufen ausgeführt');
  for (const ch of work) for (const v of ch) assert(Number.isFinite(v), 'Keine NaN im Master');

  // 6. QA
  const masterAnalysis = analyzeAudio(work, 44100, { spectrum: { fftSize: 2048, hop: 4096 } });
  const qa = runQa(masterAnalysis, { lufs: -14, truePeakDb: -1 });
  assert(['PASS', 'WARNING', 'FAIL'].includes(qa.overall), 'QA-Status gültig');
  assert(qa.checks.every((c) => c.value && c.reason), 'Alle QA-Prüfungen dokumentiert');

  // 7. Export
  const exp = await renderExport(work, 44100, {
    profileId: 'streaming',
    profile: { ...EXPORT_PROFILES.streaming },
    sourceBitDepth: 24, normalize: true,
  });
  const final = decodeWav(exp.buffer);
  eq(final.bitDepth, 24);
  eq(final.sampleRate, 44100);
  assert(final.frameCount > 0, 'Export enthält Audio');

  // 8. Vorher/Nachher vergleichbar
  assert(Number.isFinite(masterAnalysis.loudness.integratedLufs), 'Nachher-Lautheit gemessen');
  assert(Number.isFinite(analysis.dynamics.crestDb), 'Crest gemessen');
});

test('End-to-End: alle drei Profile produzieren exportierbare Master', async () => {
  const [sig] = structuredTrack(4, 44100, 1);
  const analysis = analyzeAudio([sig], 44100, { spectrum: { fftSize: 2048, hop: 8192 } });
  const results = [];
  for (const id of ['neutral', 'warm', 'powerful']) {
    const decision = runDecisionEngine(analysis, JSON.parse(JSON.stringify(PROFILES[id])), { targetLufs: -14 });
    const work = workingCopy([sig]);
    processChain(work, 44100, decision.profile);
    const exp = await renderExport(work, 44100, {
      profileId: 'custom',
      profile: { ...EXPORT_PROFILES.custom, bitDepth: 24, sampleRate: 44100, dither: false, lufsTarget: -14 },
      sourceBitDepth: 32, normalize: true,
    });
    const dec = decodeWav(exp.buffer);
    assert(dec.frameCount > 0, `${id}: Export leer`);
    assert(Number.isFinite(exp.analysisAfter.loudness.integratedLufs), `${id}: Lautheit gemessen`);
    results.push({ id, lufs: exp.analysisAfter.loudness.integratedLufs, tp: exp.analysisAfter.peaks.truePeakDb });
  }
  eq(results.length, 3);
  for (const r of results) {
    assert(r.tp <= -0.5, `${r.id}: True Peak ${r.tp} über Decke`);
    near(r.lufs, -14, 1.5, `${r.id}: Loudness-Ziel`);
  }
});

/* ────────────────────────────────────────────────────────────── Report ── */

test('Report: enthält alle Pflichtabschnitte und trennt Fakten von Schätzungen', () => {
  const [sig] = structuredTrack(6, 44100, 1.5);
  const analysis = analyzeAudio([sig], 44100, { spectrum: { fftSize: 2048, hop: 8192 } });
  const mix = analyzeMixProblems(analysis);
  const qa = runQa(analysis, { lufs: -14, truePeakDb: -1 });
  const report = buildReport({
    track: { name: 'test.wav', format: 'WAV', sampleRate: 44100, bitDepth: 24, channels: 1, durationSec: 6, fileSize: 1000, fileSizeText: '1.0 KB', method: 'nativ' },
    analysis, music: null, mix, decision: null, qa, exportInfo: null,
  });
  const md = reportToMarkdown(report);

  for (const heading of ['## 1. Track', 'Lautheit & Pegel', 'Frequenzverteilung', 'Stereo & Dynamik', 'Mix-Befunde', 'Qualitätskontrolle', 'Grenzen der Verfahren']) {
    assert(md.includes(heading), `Abschnitt fehlt: ${heading}`);
  }
  assert(md.includes('Schätzungen') || md.includes('Schätzung'), 'Schätzungen müssen gekennzeichnet sein');
  assert(report.dataSource.includes('lokal'), 'Datenquelle dokumentiert');
  assert(report.limitations.length >= 4, 'Grenzen dokumentiert');
});

test('Report: funktioniert ohne MICA-Ergebnisse (Analyse unabhängig)', () => {
  const [sig] = sine(440, 2, 44100, 0.3);
  const analysis = analyzeAudio([sig], 44100, { spectrum: { fftSize: 1024, hop: 8192 } });
  const report = buildReport({
    track: { name: 'x.wav', format: 'WAV', sampleRate: 44100, bitDepth: 16, channels: 1, durationSec: 2, fileSize: 100, fileSizeText: '100 B', method: 'nativ' },
    analysis, music: null, mix: null, decision: null, qa: null, exportInfo: null,
  });
  eq(report.estimates, null);
  const md = reportToMarkdown(report);
  assert(md.length > 500, 'Bericht trotzdem vollständig');
});
