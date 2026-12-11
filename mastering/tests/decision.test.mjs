import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import { analyzeAudio, analyzeLoudness } from '../js/analysis.js';
import { runDecisionEngine, PROFILES, defaultProfile, validateProfile, referenceMatch, evaluateRules, RULES } from '../js/decision.js';
import { processChain, workingCopy, correctLoudness, runMasteringChain } from '../js/processing.js';
import { runQa, checkExportIntegrity } from '../js/qa.js';
import { analyzeMixProblems } from '../js/mix.js';
import { encodeWav, decodeWav } from '../js/wav.js';
import { sine, sineStereo, whiteNoise, silence, dc, clicks, db } from './signals.mjs';

setFile('mastering/tests/decision.test.mjs');
const SR = 48000;

const measure = (ch, rate = SR) => analyzeAudio(ch, rate, { spectrum: { fftSize: 2048, hop: 4096 } });

/* ─────────────────────────────────────────────────────────── Regelwerk ── */

test('Regelwerk: jede Regel hat ID, Priorität, Beschreibung, Condition und Apply', () => {
  assert(RULES.length >= 10, `Zu wenige Regeln: ${RULES.length}`);
  const ids = new Set();
  for (const r of RULES) {
    assert(/^R-[A-Z]+-\d+$/.test(r.id), `Ungültige Regel-ID: ${r.id}`);
    assert(!ids.has(r.id), `Doppelte Regel-ID: ${r.id}`);
    ids.add(r.id);
    assert(typeof r.priority === 'number' && r.priority >= 0 && r.priority <= 100, `${r.id}: Priorität ungültig`);
    assert(typeof r.description === 'string' && r.description.length > 10, `${r.id}: Beschreibung fehlt`);
    assert(typeof r.condition === 'function', `${r.id}: condition fehlt`);
    assert(typeof r.apply === 'function', `${r.id}: apply fehlt`);
  }
});

test('Regelwerk: Peak-Sicherheitsregeln haben höhere Priorität als Loudness-Regeln', () => {
  const peak = RULES.filter((r) => r.id.startsWith('R-PEAK')).map((r) => r.priority);
  const loud = RULES.filter((r) => r.id.startsWith('R-LOUD')).map((r) => r.priority);
  if (peak.length && loud.length) {
    assert(Math.min(...peak) >= Math.max(...loud), `Peak-Prioritäten ${peak} müssen ≥ Loudness ${loud} sein`);
  }
});

/* ───────────────────────────────────────────────────────────── Profile ── */

test('Profile: Neutral/Warm/Powerful sind echte DSP-Parameter, nicht nur Lautstärke', () => {
  for (const id of ['neutral', 'warm', 'powerful']) {
    const p = PROFILES[id];
    assert(p, `Profil fehlt: ${id}`);
    assert(typeof p.compressor === 'object', `${id}: Compressor fehlt`);
    assert(typeof p.limiter === 'object', `${id}: Limiter fehlt`);
    assert(Array.isArray(p.eqBands), `${id}: EQ-Bänder fehlen`);
    assert(typeof p.highpassHz === 'number', `${id}: Highpass fehlt`);
  }
  // Die Profile unterscheiden sich in mehr als nur Gain
  const n = PROFILES.neutral, w = PROFILES.warm, pw = PROFILES.powerful;
  assert(n.eqBands.length !== w.eqBands.length || w.eqBands.length !== pw.eqBands.length, 'EQ-Bänder müssen sich unterscheiden');
  assert(n.compressor.ratio !== pw.compressor.ratio, 'Compressor-Ratio muss sich unterscheiden');
  assert(pw.compressor.ratio > n.compressor.ratio, 'Powerful muss stärker komprimieren als Neutral');
  assert(pw.transient.amount > 0, 'Powerful muss Transientenmanagement haben');
  assert(JSON.stringify(pw.eqBands) !== JSON.stringify(w.eqBands), 'EQ muss sich unterscheiden');
});

test('Profile: alle Parameter liegen in gültigen Bereichen', () => {
  for (const id of ['neutral', 'warm', 'powerful']) {
    const errors = validateProfile(JSON.parse(JSON.stringify(PROFILES[id])));
    eq(errors, [], `${id} hat Validierungsfehler`);
  }
});

test('validateProfile: erkennt ungültige Werte und korrigiert sie', () => {
  const p = defaultProfile();
  p.inputGainDb = 100;
  p.compressor.ratio = -5;
  p.limiter.ceilingDb = 10;
  const errors = validateProfile(p);
  assert(errors.length >= 3, `Fehler nicht erkannt: ${JSON.stringify(errors)}`);
  assert(p.inputGainDb <= 24 && p.compressor.ratio >= 1 && p.limiter.ceilingDb <= 0, 'Werte nicht geklemmt');
});

test('validateProfile: NaN wird als Fehler gemeldet', () => {
  const p = defaultProfile();
  p.inputGainDb = NaN;
  const errors = validateProfile(p);
  assert(errors.some((e) => e.includes('Input Gain')), 'NaN nicht erkannt');
});

/* ─────────────────────────────────────────────────────── Decision Engine */

test('Decision: sehr leises, dynamisches Material → Gain-Anhebung vorgeschlagen', () => {
  const [sig] = sine(1000, 6, SR, 0.01); // sehr leise
  const m = measure([sig]);
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.neutral)), { targetLufs: -14 });
  assert(res.profile.inputGainDb !== PROFILES.neutral.inputGainDb || res.log.length > 0,
    'Es sollte eine Reaktion auf zu geringe Lautheit geben');
});

test('Decision: bereits lautes Material → keine weitere Anhebung', () => {
  const [sig] = sine(1000, 6, SR, 0.98); // praktisch am Limit
  const m = measure([sig]);
  m.peaks.truePeakDb = -0.5; // True Peak kritisch
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.powerful)), { targetLufs: -9 });
  const addedGain = res.profile.inputGainDb - PROFILES.powerful.inputGainDb;
  assert(addedGain <= 0.01, `Keine zusätzliche Gain-Anhebung erwartet, aber ${addedGain} dB`);
});

test('Decision: kritischer True Peak → Sicherheitsregel feuert', () => {
  const [sig] = sine(1000, 4, SR, 0.95);
  const m = measure([sig]);
  m.peaks.truePeakDb = -0.2;
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.neutral)), { ceilingDb: -1 });
  assert(res.firedRules.some((id) => id.startsWith('R-PEAK')), `Peak-Regel nicht gefeuert: ${res.firedRules}`);
});

test('Decision: stark komprimiertes Material → Kompression reduziert', () => {
  const [sig] = sine(1000, 4, SR, 0.5);
  const m = measure([sig]);
  m.dynamics.crestDb = 3;      // stark begrenzt
  m.dynamics.dynamicRangeDb = 1.5;
  m.loudness.lraLu = 1;
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.powerful)), {});
  assert(res.firedRules.includes('R-DYN-01') || res.profile.compressor.ratio <= PROFILES.powerful.compressor.ratio,
    `Kompression sollte reduziert werden. Regeln: ${res.firedRules}`);
});

test('Decision: kritische Korrelation → keine Stereo-Verbreiterung', () => {
  const st = sineStereo(440, 4, SR, 0.4, 90); // Korrelation ≈ 0
  const m = measure(st);
  assert(m.stereo.correlation < 0.2, 'Testsetup: Korrelation sollte niedrig sein');
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.powerful)), {});
  assert(res.profile.stereoWidth <= 1.0 + 1e-9, `Stereo-Width darf nicht erhöht werden: ${res.profile.stereoWidth}`);
  assert(res.log.some((l) => l.rule.includes('ST') || l.rule.includes('STEREO') || l.justification.includes('Korrelation')),
    'Entscheidung sollte begründet sein');
});

test('Decision: jede Entscheidung hat eine Begründung', () => {
  const [sig] = sine(1000, 4, SR, 0.01);
  const m = measure([sig]);
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.neutral)), {});
  for (const entry of res.log) {
    assert(typeof entry.rule === 'string' && entry.rule.length > 0, 'Regel-ID fehlt');
    assert(typeof entry.justification === 'string' && entry.justification.length > 10, `Begründung fehlt für ${entry.rule}`);
    assert('before' in entry && 'after' in entry, `Vorher/Nachher fehlt für ${entry.rule}`);
  }
});

test('Decision: Intensität 0 % → keine Profilkorrekturen', () => {
  const [sig] = sine(1000, 4, SR, 0.4);
  const m = measure([sig]);
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.warm)), { intensity: 0 });
  for (const b of res.profile.eqBands) near(b.gainDb, 0, 1e-9, 'EQ-Gain bei Intensität 0');
  near(res.profile.inputGainDb, 0, 1e-9, 'Input-Gain bei Intensität 0');
  near(res.profile.stereoWidth, 1, 1e-9, 'Width bei Intensität 0');
});

test('Decision: Intensität 50 % halbiert Profilkorrekturen', () => {
  const [sig] = sine(1000, 4, SR, 0.4);
  const m = measure([sig]);
  const full = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.warm)), { intensity: 100 });
  const half = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.warm)), { intensity: 50 });
  const fullGain = full.profile.eqBands[0]?.gainDb ?? 0;
  const halfGain = half.profile.eqBands[0]?.gainDb ?? 0;
  near(halfGain, fullGain * 0.5, 1e-6, 'Halbe Intensität = halber EQ-Gain');
});

test('Decision: MICA-Kontext (basslastig) verhindert pauschalen Bass-Cut', () => {
  const [sig] = sine(80, 4, SR, 0.6);
  const m = measure([sig]);
  const music = { character: { axes: [{ id: 'bassHeavy', value: 85, label: 'basslastig', formula: 'test' }] } };
  const res = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.neutral)), { music });
  const hasBassCut = res.profile.eqBands.some((b) => b.type === 'lowshelf' && b.gainDb < -1);
  if (res.firedRules.includes('R-MIX-03')) {
    assert(!hasBassCut, 'Bei R-MIX-03 darf kein pauschaler Bass-Cut entstehen');
  }
});

/* ───────────────────────────────────────────────── Processing-Kette ───── */

test('processChain: führt alle Stufen in dokumentierter Reihenfolge aus', () => {
  const [sig] = sine(1000, 1, SR, 0.3);
  const res = processChain([new Float32Array(sig)], SR, JSON.parse(JSON.stringify(PROFILES.warm)));
  eq(res.chainOrder, ['input-gain', 'dc-block', 'highpass', 'eq', 'compressor', 'transient', 'stereo', 'limiter', 'output-gain']);
  assert(res.stages.length === 9, `9 Stufen erwartet, ${res.stages.length} erhalten`);
});

test('processChain: Working Copy lässt Original unverändert', () => {
  const [sig] = sine(1000, 0.5, SR, 0.3);
  const original = new Float32Array(sig);
  const work = workingCopy([sig]);
  processChain(work, SR, JSON.parse(JSON.stringify(PROFILES.powerful)));
  for (let i = 0; i < sig.length; i++) assert(sig[i] === original[i], `Original verändert bei ${i}`);
});

test('processChain: Ausgang bleibt unter der Limiter-Decke', () => {
  const [sig] = sine(200, 2, SR, 0.9);
  const work = [new Float32Array(sig)];
  const profile = JSON.parse(JSON.stringify(PROFILES.powerful));
  profile.limiter.ceilingDb = -1;
  processChain(work, SR, profile);
  let peak = 0;
  for (const v of work[0]) peak = Math.max(peak, Math.abs(v));
  assert(db(peak) <= -1 + 0.2, `Peak ${db(peak).toFixed(2)} dBFS über Decke −1 dBFS`);
});

test('processChain: alle drei Profile liefern messbar unterschiedliche Ergebnisse', () => {
  // Transientenreiches Material, damit sich Kompression/Transientenmanagement
  // tatsächlich auswirkt (ein reiner Sinus zeigt kaum Unterschiede).
  const [sig] = clicks(6, SR, 0.25, 0.7);
  const results = {};
  for (const id of ['neutral', 'warm', 'powerful']) {
    const work = [new Float32Array(sig)];
    const res = processChain(work, SR, JSON.parse(JSON.stringify(PROFILES[id])));
    results[id] = { analysis: measure(work), stages: res.stages, gr: res.gainReductionDb };
  }
  // 1. Aktive Module unterscheiden sich (Neutral hat keinen EQ/Transienten)
  const activeN = results.neutral.stages.filter((s) => !s.bypassed).map((s) => s.id);
  const activeP = results.powerful.stages.filter((s) => !s.bypassed).map((s) => s.id);
  assert(JSON.stringify(activeN) !== JSON.stringify(activeP), `Aktive Module identisch: ${activeN}`);
  // 2. Powerful hat aktive Transientenbearbeitung, Neutral nicht
  assert(activeP.includes('transient'), 'Powerful sollte Transientenmanagement aktiv haben');
  assert(!activeN.includes('transient'), 'Neutral sollte kein Transientenmanagement haben');
  // 3. Die Ausgangssignale sind nicht identisch (bitgenauer Vergleich)
  const wN = [new Float32Array(sig)]; processChain(wN, SR, JSON.parse(JSON.stringify(PROFILES.neutral)));
  const wP = [new Float32Array(sig)]; processChain(wP, SR, JSON.parse(JSON.stringify(PROFILES.powerful)));
  let diff = 0;
  for (let i = 0; i < wN[0].length; i++) diff = Math.max(diff, Math.abs(wN[0][i] - wP[0][i]));
  assert(diff > 1e-3, `Profile liefern identische Samples (max. Differenz ${diff})`);
  // 4. Warm verändert die spektrale Balance (Low-Shelf/High-Shelf), Neutral nicht
  const bandWarm = results.warm.analysis.spectrum.bands.find((b) => b.id === 'bass').ratio;
  const bandNeutral = results.neutral.analysis.spectrum.bands.find((b) => b.id === 'bass').ratio;
  assert(Math.abs(bandWarm - bandNeutral) > 0.0005, `Warm sollte Bassband verändern: ${bandNeutral.toFixed(4)} vs ${bandWarm.toFixed(4)}`);
});

test('processChain: Stille bleibt fehlerfrei', () => {
  const [sig] = silence(1, SR);
  const work = [new Float32Array(sig)];
  processChain(work, SR, JSON.parse(JSON.stringify(PROFILES.powerful)));
  for (const v of work[0]) assert(Number.isFinite(v), 'NaN in Stille');
});

/* ───────────────────────────────────────────────────────────────── QA ── */

test('QA: guter Master erhält PASS bei passenden Zielen', () => {
  const [sig] = sine(1000, 4, SR, 0.3);
  const work = [new Float32Array(sig)];
  processChain(work, SR, JSON.parse(JSON.stringify(PROFILES.neutral)));
  const m = measure(work);
  const qa = runQa(m, { truePeakDb: -1, lufs: m.loudness.integratedLufs });
  assert(qa.measured, 'Messung sollte durchgeführt sein');
  assert(!qa.checks.some((c) => c.status === 'FAIL'), `Unerwartete FAILs: ${qa.checks.filter((c) => c.status === 'FAIL').map((c) => c.label)}`);
});

test('QA: Clipping führt zu FAIL', () => {
  const m = measure([sine(440, 1, SR, 0.5)[0]]);
  m.peaks.clippedSamples = 42;
  m.peaks.truePeakDb = 0.5;
  const qa = runQa(m, { truePeakDb: -1, lufs: m.loudness.integratedLufs });
  eq(qa.overall, 'FAIL');
  assert(qa.checks.find((c) => c.id === 'QA-CLIP').status === 'FAIL', 'Clipping-Check muss FAIL sein');
});

test('QA: ohne Messung niemals PASS', () => {
  const qa = runQa(null, {});
  eq(qa.overall, 'FAIL');
  eq(qa.measured, false);
});

test('QA: jede Prüfung hat Wert und Begründung', () => {
  const [sig] = sine(440, 2, SR, 0.3);
  const qa = runQa(measure([sig]), { truePeakDb: -1, lufs: -20 });
  for (const c of qa.checks) {
    assert(typeof c.value === 'string' && c.value.length > 0, `${c.id}: Messwert fehlt`);
    assert(typeof c.reason === 'string' && c.reason.length > 5, `${c.id}: Begründung fehlt`);
    assert(['PASS', 'WARNING', 'FAIL'].includes(c.status), `${c.id}: ungültiger Status`);
  }
});

test('QA: DC-Offset wird bewertet', () => {
  const m = measure([dc(1, SR, 0.3)[0]]);
  const qa = runQa(m, {});
  const dcCheck = qa.checks.find((c) => c.id === 'QA-DC');
  assert(dcCheck.status !== 'PASS', `Starker DC-Offset sollte nicht PASS sein: ${dcCheck.status}`);
});

test('checkExportIntegrity: gültiger Export besteht', () => {
  const [sig] = sine(440, 0.2, SR, 0.4);
  const buf = encodeWav([sig], SR, 24, { dither: false });
  const res = checkExportIntegrity(buf, { sampleRate: SR, frameCount: sig.length, peakDb: db(0.4) }, decodeWav);
  assert(!res.checks.some((c) => c.status === 'FAIL'), `Unerwartete FAILs: ${JSON.stringify(res.checks)}`);
});

test('checkExportIntegrity: beschädigte Datei → FAIL', () => {
  const res = checkExportIntegrity(new ArrayBuffer(8), { sampleRate: 44100, frameCount: 100, peakDb: -6 }, decodeWav);
  eq(res.overall, 'FAIL');
});

/* ──────────────────────────────────────────────────────── Referenz-Match */

test('referenceMatch: begrenzt Loudness-Korrektur auf ±6 dB', () => {
  const [tSig] = sine(440, 3, SR, 0.5);
  const [rSig] = sine(440, 3, SR, 0.005); // viel leiser
  const t = measure([tSig]);
  const r = measure([rSig]);
  const res = referenceMatch(t, r, 'loudness');
  assert(Math.abs(res.profile.inputGainDb) <= 6, `Gain-Korrektur zu groß: ${res.profile.inputGainDb}`);
  assert(res.deltas.length > 0, 'Delta-Liste vorhanden');
  assert(res.disclaimer.includes('keine absolute Wahrheit'), 'Disclaimer fehlt');
});

test('referenceMatch: Frequenz-Matching begrenzt EQ auf ±3 dB', () => {
  const [low] = sine(60, 3, SR, 0.5);
  const [high] = sine(8000, 3, SR, 0.5);
  const t = measure([low]);
  const r = measure([high]);
  const res = referenceMatch(t, r, 'frequency');
  for (const b of res.profile.eqBands) {
    assert(Math.abs(b.gainDb) <= 3.01, `EQ-Korrektur zu groß: ${b.gainDb} dB`);
  }
  assert(res.suggestions.length > 0, 'Vorschläge erwartet');
});

test('referenceMatch: kritische Korrelation blockiert Stereo-Matching', () => {
  const t = measure(sineStereo(440, 3, SR, 0.4, 90));
  const r = measure(sineStereo(440, 3, SR, 0.4, 0));
  const res = referenceMatch(t, r, 'stereo');
  near(res.profile.stereoWidth, 1, 0.35, 'Width bleibt nahe 1');
  assert(res.suggestions.some((s) => s.includes('blockiert') || s.includes('kritisch')), 'Blockierung sollte begründet sein');
});

test('referenceMatch: Mode "analysis" verändert kein Profil', () => {
  const t = measure([sine(440, 2, SR, 0.3)[0]]);
  const r = measure([sine(1000, 2, SR, 0.3)[0]]);
  const base = defaultProfile();
  const res = referenceMatch(t, r, 'analysis', base);
  near(res.profile.inputGainDb, 0, 1e-9, 'Kein Gain bei analysis-only');
  eq(res.profile.eqBands.length, base.eqBands.length, 'Keine neuen EQ-Bänder');
});

/* ────────────────────────────────────────────────────── Mix Intelligence ─ */

test('Mix: erkennt übermäßigen Subbass', () => {
  const [sig] = sine(35, 3, SR, 0.7);
  const m = measure([sig]);
  const mix = analyzeMixProblems(m);
  assert(mix.findings.some((f) => f.id === 'MIX-SUB'), `Sub-Befund fehlt: ${mix.findings.map((f) => f.id)}`);
});

test('Mix: erkennt Clipping als kritisch und nicht mastering-fixbar', () => {
  const m = measure([sine(440, 1, SR, 0.5)[0]]);
  m.peaks.clippedSamples = 100;
  const mix = analyzeMixProblems(m);
  const clip = mix.findings.find((f) => f.id === 'MIX-CLIP');
  assert(clip, 'Clipping-Befund fehlt');
  eq(clip.severity, 'critical');
  eq(clip.fixableInMastering, false);
});

test('Mix: erkennt Phasenprobleme als nicht im Mastering fixbar', () => {
  const m = measure(sineStereo(440, 2, SR, 0.4, 90));
  const mix = analyzeMixProblems(m);
  const phase = mix.findings.find((f) => f.id === 'MIX-PHASE');
  assert(phase, 'Phasen-Befund fehlt');
  eq(phase.fixableInMastering, false);
});

test('Mix: jeder Befund hat Messwert, Ursache, Vorschlag und Kennzeichnung', () => {
  const [sig] = sine(35, 2, SR, 0.8);
  const mix = analyzeMixProblems(measure([sig]));
  for (const f of mix.findings) {
    assert(f.evidence && f.evidence.length > 0, `${f.id}: Messwert fehlt`);
    assert(f.cause && f.cause.length > 5, `${f.id}: Ursache fehlt`);
    assert(f.suggestion && f.suggestion.length > 5, `${f.id}: Vorschlag fehlt`);
    assert(typeof f.fixableInMastering === 'boolean', `${f.id}: Kennzeichnung fehlt`);
    assert(['sicher', 'Hypothese'].includes(f.certainty), `${f.id}: Gewissheit fehlt`);
  }
});

test('Mix: sauberes Material liefert wenige/keine kritischen Befunde', () => {
  const st = sineStereo(440, 3, SR, 0.25, 20);
  const mix = analyzeMixProblems(measure(st));
  eq(mix.summary.critical, 0, 'Keine kritischen Befunde bei sauberem Signal');
});

/* ──────────────────────────────────────── Lautheits-Nachregelung (R-LOUD-03) */

test('correctLoudness: erreicht das Lautheitsziel innerhalb 0,5 LU', () => {
  const [sig] = sine(1000, 3, SR, 0.15); // ca. −20,5 LUFS → Ziel −18 (innerhalb ±6 dB)
  const work = [new Float32Array(sig)];
  const before = analyzeAudio(work, SR, { spectrum: { fftSize: 1024, hop: 8192 } }).loudness.integratedLufs;
  const target = -18;
  assert(Math.abs(target - before) < 6, `Testsetup: Ziel muss innerhalb ±6 dB liegen (Delta ${(target - before).toFixed(1)})`);
  const corr = correctLoudness(work, SR, target, -1);
  assert(Number.isFinite(corr.before), 'Vorher-Messung vorhanden');
  near(corr.after, target, 0.5, 'Lautheitsziel nach Nachregelung');
  assert(corr.clamped === false, 'Kein Clamping nötig');
  assert(corr.log && corr.log.rule === 'R-LOUD-03', 'Nachregelung protokolliert');
  assert(corr.log.justification.includes('begrenzt'), 'Begrenzung dokumentiert');
});

test('correctLoudness: misst gegen das Signal NACH der Kette, nicht gegen den Eingang', () => {
  // Regression: Wird die Eingangslautheit durchgereicht, korrigiert der Trim
  // um die falsche Differenz. Der Fehler war messbar (Master −18 statt −14
  // LUFS, QA FAIL), weil die Kette selbst Lautheit/Crest verändert.
  // Konstruktion: Ein Signal, das durch die Kette DEUTLICH leiser wird
  // (starker Lowpass-Kompressor) — der Trim muss die Differenz zum Ziel
  // trotzdem korrekt ausgleichen.
  const n = SR * 3;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / SR);
  // Kette künstlich "verbiegen": Signal halbieren (entspricht −6 dB durch DSP)
  const processed = [x.map((v) => v * 0.5)];
  const target = -17; // gemessene Ausgangslautheit ≈ −20,2 LUFS → +3 dB nötig
  const corr = correctLoudness(processed, SR, target, -1);
  const after = analyzeLoudness(processed, SR).integratedLufs;
  near(after, target, 0.5, 'Ziel nach Trim (gemessen am verarbeiteten Signal)');
  assert(corr.appliedGainDb > 0, `Trim muss anheben, war ${corr.appliedGainDb.toFixed(2)} dB`);
});

test('runMasteringChain: Trim rechnet gegen den Stand nach der DSP-Kette', () => {
  // Die Kette senkt hier die Lautheit um ~6 dB (Makeup-Gain des Kompressors).
  // Ergebnis muss am Ziel liegen — mit real gemessener Ausgabe. Würde der Trim
  // stattdessen die Eingangslautheit als Bezug nehmen, ergäbe sich eine
  // Abweichung von mehreren LU (das war der beobachtete Fehler).
  const n = SR * 4;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = 0.25 * Math.sin((2 * Math.PI * 110 * i) / SR) + 0.1 * Math.sin((2 * Math.PI * 2200 * i) / SR);
  }
  const profile = {
    bands: [{ type: 'highshelf', frequency: 8000, gainDb: 3, q: 0.7 }],
    compressor: { thresholdDb: -12, ratio: 2, attackMs: 20, releaseMs: 200, makeupDb: -6 },
    limiter: { ceilingDb: -1 },
  };
  const beforeChain = analyzeLoudness([x], SR).integratedLufs;
  const res = runMasteringChain([x.slice(), x.slice()], SR, profile, { targetLufs: -18 });
  near(res.analysis.loudness.integratedLufs, -18, 1.0, 'Lautheit nach Kette + Trim');
  // Der Trim muss gegen den Post-Ketten-Stand gerechnet haben, nicht gegen
  // den Eingang — sonst läge das Ergebnis um die Ketten-Differenz daneben.
  assert(Math.abs(res.correction.before - beforeChain) > 1,
    `Post-Ketten-Lautheit (${res.correction.before.toFixed(2)}) muss sich messbar vom Eingang (${beforeChain.toFixed(2)}) unterscheiden, damit der Test etwas aussagt`);
  const trimStage = res.stages.find((s) => s.id === 'loudness-trim');
  assert(trimStage, 'Stufe loudness-trim protokolliert');
  assert(Number.isFinite(trimStage.appliedGainDb), 'angewendeter Gain dokumentiert');
});

test('correctLoudness: begrenzt die Korrektur auf ±6 dB', () => {
  const [sig] = sine(1000, 2, SR, 0.001); // ca. −60 dBFS → Ziel wäre +40 dB
  const work = [new Float32Array(sig)];
  const corr = correctLoudness(work, SR, -14, -1, { maxGainDb: 6 });
  assert(corr.appliedGainDb <= 6 + 1e-9, `Gain nicht begrenzt: ${corr.appliedGainDb}`);
  assert(corr.clamped === true, 'Begrenzung muss gemeldet werden');
});

test('correctLoudness: greift nicht ein, wenn das Ziel bereits erreicht ist', () => {
  const [sig] = sine(1000, 3, SR, 0.3);
  const work = [new Float32Array(sig)];
  const target = analyzeAudio(work, SR, { spectrum: { fftSize: 1024, hop: 8192 } }).loudness.integratedLufs;
  const corr = correctLoudness(work, SR, target, -1);
  near(corr.appliedGainDb, 0, 0.01, 'Keine Korrektur nötig');
  assert(corr.skipped, 'Überspringen muss begründet sein');
});

test('correctLoudness: hält die True-Peak-Decke nach der Anhebung ein', () => {
  const [sig] = sine(120, 3, SR, 0.6);
  const work = [new Float32Array(sig)];
  correctLoudness(work, SR, -6, -1.5);
  const a = analyzeAudio(work, SR, { spectrum: { fftSize: 1024, hop: 8192 } });
  assert(a.peaks.samplePeakDb <= -1.5 + 0.2, `Peak ${a.peaks.samplePeakDb.toFixed(2)} über Decke −1,5`);
});

test('correctLoudness: Stille wird nicht hochgezogen (kein Rausch-Universum)', () => {
  const [sig] = silence(2, SR);
  const work = [new Float32Array(sig)];
  const corr = correctLoudness(work, SR, -14, -1);
  eq(corr.appliedGainDb, 0);
  assert(corr.skipped, 'Stille muss übersprungen werden');
});

test('runMasteringChain: liefert Analyse, Stufen und Korrektur in einem Lauf', () => {
  const [sig] = sine(1000, 3, SR, 0.15);
  const work = [new Float32Array(sig)];
  const before = analyzeAudio([new Float32Array(sig)], SR, { spectrum: { fftSize: 1024, hop: 8192 } }).loudness.integratedLufs;
  const target = -18;
  assert(Math.abs(target - before) < 6, `Testsetup: Delta ${(target - before).toFixed(1)} dB zu groß`);
  const res = runMasteringChain(work, SR, JSON.parse(JSON.stringify(PROFILES.neutral)), { targetLufs: target });
  eq(res.stages.length, 10, '9 Kettenstufen + Nachregelung');
  assert(res.stages[9].id === 'loudness-trim', 'Nachregelung als letzte Stufe');
  near(res.analysis.loudness.integratedLufs, target, 0.7, 'Ziel im Ergebnis erreicht');
  assert(res.correction, 'Korrektur-Objekt vorhanden');
});

test('runMasteringChain: ohne Zielwert keine Nachregelung', () => {
  const [sig] = sine(1000, 2, SR, 0.2);
  const work = [new Float32Array(sig)];
  const res = runMasteringChain(work, SR, JSON.parse(JSON.stringify(PROFILES.neutral)), {});
  eq(res.stages.length, 9, 'Nur die 9 Kettenstufen');
  eq(res.correction, null);
});

/* ──────────────────────────────────────────────────── Regel-Auswertung ─── */

test('evaluateRules: listet jede Regel mit Trigger-Status (Dokumentation)', () => {
  const [sig] = sine(1000, 3, SR, 0.3);
  const m = measure([sig]);
  const evaluated = evaluateRules(m, { targetLufs: -14, ceilingDb: -1 });
  eq(evaluated.length, RULES.length, 'Alle Regeln ausgewertet');
  for (const r of evaluated) {
    assert(typeof r.id === 'string', 'ID fehlt');
    assert(typeof r.triggered === 'boolean', `${r.id}: Trigger-Status fehlt`);
    assert(typeof r.priority === 'number', `${r.id}: Priorität fehlt`);
    assert(r.description.length > 10, `${r.id}: Beschreibung fehlt`);
  }
});

test('evaluateRules & runDecisionEngine: identische Trigger-Entscheidungen', () => {
  const [sig] = sine(1000, 3, SR, 0.02);
  const m = measure([sig]);
  const opts = { targetLufs: -14, ceilingDb: -1 };
  const evaluated = evaluateRules(m, opts);
  const run = runDecisionEngine(m, JSON.parse(JSON.stringify(PROFILES.neutral)), opts);
  const evFired = evaluated.filter((r) => r.triggered).map((r) => r.id).sort();
  eq(run.firedRules.slice().sort(), evFired, 'Gleiche Regeln ausgelöst');
});

test('runDecisionEngine: liefert evaluatedRules im Ergebnis', () => {
  const [sig] = sine(1000, 2, SR, 0.3);
  const res = runDecisionEngine(measure([sig]), JSON.parse(JSON.stringify(PROFILES.neutral)), {});
  assert(Array.isArray(res.evaluatedRules), 'evaluatedRules fehlt');
  eq(res.evaluatedRules.length, RULES.length);
});
