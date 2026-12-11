/* ============================================================================
 * Indieaner Mastering Studio — Applikation
 * ----------------------------------------------------------------------------
 * Verdrahtet UI, Import, Analyse, Decision Engine, DSP-Engine, Referenz-
 * Matching, QA, Export, Storage und PWA.
 *
 * Datenfluss (verbindlich, Analyse berührt nie direkt Audiodaten):
 *   Import → Dekodierung → Analyse → Messwerte/QA → Decision Engine
 *   → Processing-Profil → DSP-Engine → erneute Analyse → QA → Export
 * ========================================================================== */

import { analyzeAudio, BANDS } from './analysis.js';
import { analyzeMusic, NOTE_NAMES } from './music.js';
import { runDecisionEngine, referenceMatch, PROFILES, defaultProfile, validateProfile, RULES } from './decision.js';
import { processChain, workingCopy, runMasteringChain, correctLoudness } from './processing.js';
import { analyzeMixProblems } from './mix.js';
import { runQa } from './qa.js';
import { renderExport, EXPORT_PROFILES, exportFileName, downloadBuffer, ditherNeeded } from './export.js';
import { decodeAudioFile, describeImport, estimateMemory, browserDecoderAvailable } from './import.js';
import { loadSettings, saveSettings, saveProject, listProjects, deleteProject, savePreset, listPresets, deletePreset, storageStatus, requestPersistence, clearEmbeddedAudio, exportBackup, importBackup } from './storage.js';
import { buildReport, reportToMarkdown, downloadText, downloadBytes, packProject, unpackProject, PROJECT_FILE_EXT } from './report.js';
import { Player, loudnessMatch } from './player.js';
import { createTutorial } from './tutorial.js';
import {
  drawWaveform, computeWaveformPeaks, drawSpectrum, drawLoudness, drawDynamics,
  drawCorrelation, drawBeatGrid, drawStructure, drawChroma, drawGainReduction,
  setupCanvas, formatTime, formatTimeShort, canvasTimeAt,
} from './charts.js';

/* ═══════════════════════════════════════════════════════════ State ═══════ */

const state = {
  track: null,          // { name, format, sampleRate, bitDepth, channels, durationSec, ... }
  audio: null,          // { channels: Float32Array[], sampleRate, peaks }
  analysis: null,
  music: null,
  mix: null,
  qaInput: null,
  ref: null,            // { audio, analysis, track }
  refMatch: null,
  master: null,         // { profile, channels, analysis, qa, decision, stages, gainReductionDb }
  variants: {},         // { neutral|warm|powerful: master }
  profileId: 'neutral',
  profile: null,        // aktuell editierbares Profil
  decision: null,
  settings: null,
  source: 'original',   // 'original' | 'master'
  playVariant: null,
  exportInfo: null,
  view: 'studio',
  busy: false,
  musicLimitSec: 360,
};

const $ = (id) => document.getElementById(id);
const player = new Player();
let wavePeaks = null;
let structSelection = null;

/* ══════════════════════════════════════════════════════ Utilities ═══════ */

function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('is-error', isError);
  el.classList.add('is-shown');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('is-shown'), 3200);
}

const fmt = (v, d = 1, unit = '') => (Number.isFinite(v) ? `${v.toFixed(d)}${unit}` : '—');
const pctTxt = (v) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)} %` : '—');

function setBusy(on, text = '') {
  state.busy = on;
  document.body.style.cursor = on ? 'progress' : '';
  if (text) $('statusLine').textContent = text;
}

const nextFrame = () => new Promise((r) => setTimeout(r, 0));

function fmtBytes(b) {
  if (!Number.isFinite(b)) return '—';
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1048576).toFixed(1)} MB`;
}

/* ══════════════════════════════════════════════════════ Navigation ══════ */

const VIEWS = ['studio', 'analyse', 'mastering', 'reference', 'music', 'lernen', 'projects', 'presets', 'settings'];

function showView(name) {
  if (!VIEWS.includes(name)) return;
  state.view = name;
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle('is-active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('is-active', v.id === `view-${name}`));
  if (name === 'projects') renderProjects();
  if (name === 'presets') renderPresets();
  if (name === 'settings') renderSettings();
  if (name === 'analyse') renderAnalysis();
  if (name === 'mastering') renderMastering();
  if (name === 'reference') renderReference();
  if (name === 'lernen') renderTutorial();
  if (name === 'music') renderMusic();
  if (name === 'studio') renderStudio();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ═══════════════════════════════════════════════════════════ Import ══════ */

async function handleFile(file, isReference = false) {
  if (!file) return;
  if (state.busy) { toast('Bitte warte, bis die laufende Verarbeitung abgeschlossen ist.', true); return; }
  try {
    setBusy(true, isReference ? 'Referenz wird importiert …' : 'Datei wird importiert …');
    if (isReference) $('refEmpty').textContent = 'Referenz wird dekodiert …';

    const mem = estimateMemory(file.size, file.size / 176400, 2);
    if (mem.warning) toast(mem.warning, true);

    const decoded = await decodeAudioFile(file, (msg) => setBusy(true, msg));
    await nextFrame();

    if (isReference) {
      setBusy(true, 'Referenz wird analysiert …');
      const spectrumOpts = decoded.channels[0].length / decoded.sampleRate > 120
        ? { fftSize: 4096, hop: 8192 } : { fftSize: 2048, hop: 2048 };
      const refAnalysis = analyzeAudio(decoded.channels, decoded.sampleRate, { spectrum: spectrumOpts });
      state.ref = { audio: decoded, analysis: refAnalysis, track: describeImport(decoded, file) };
      setBusy(false);
      toast(`Referenz geladen: ${state.ref.track.name}`);
      renderReference();
      showView('reference');
      return;
    }

    // Original-Kontext zurücksetzen
    player.stop();
    state.master = null;
    state.variants = {};
    state.music = null;
    state.mix = null;
    state.refMatch = null;
    state.exportInfo = null;

    state.audio = { channels: decoded.channels, sampleRate: decoded.sampleRate };
    state.track = describeImport(decoded, file);
    wavePeaks = computeWaveformPeaks(decoded.channels, 1400);

    setBusy(true, 'Technische Analyse läuft …');
    await nextFrame();
    const spectrumOpts = state.track.durationSec > 120 ? { fftSize: 4096, hop: 8192 } : { fftSize: 2048, hop: 2048 };
    state.analysis = analyzeAudio(decoded.channels, decoded.sampleRate, { spectrum: spectrumOpts });

    setBusy(true, 'Mix-Befunde werden ermittelt …');
    await nextFrame();
    state.mix = analyzeMixProblems(state.analysis, null);
    state.qaInput = runQa(state.analysis, { lufs: state.settings?.targetLufs, truePeakDb: state.settings?.truePeakDb ?? -1 });
    state.profile = structuredClone(PROFILES[state.profileId]);
    state.decision = runDecisionEngine(state.analysis, structuredClone(state.profile), {
      targetLufs: state.settings?.targetLufs ?? -14,
      ceilingDb: state.settings?.truePeakDb ?? -1,
      music: null, intensity: 100,
    });

    // Anzeige freischalten
    $('studioBody').hidden = false;
    $('dropzone').style.display = 'none';
    $('trackStrip').hidden = false;
    $('stripName').textContent = state.track.name;
    $('stripFormat').textContent = `${state.track.format} · ${state.track.sampleRate} Hz`;
    $('stripLufs').textContent = `${fmt(state.analysis.loudness.integratedLufs, 1)} LUFS`;
    $('analyseEmpty').hidden = true;
    $('analyseBody').hidden = false;
    $('masteringEmpty').hidden = true;
    $('masteringBody').hidden = false;
    $('refBody').hidden = !state.audio;
    $('refEmpty').hidden = true;
    $('musicBody').hidden = false;
    $('musicEmpty').hidden = true;
    $('exportBtn').disabled = true;
    $('saveProjectBtn').disabled = false;

    // Player auf Original — Wiedergabe ist optional: fehlt die Web-Audio-API,
    // bleibt Analyse/Mastering/Export vollständig nutzbar.
    try {
      player.setAudio(decoded.channels, decoded.sampleRate);
    } catch (playbackErr) {
      console.warn('Wiedergabe nicht verfügbar:', playbackErr.message);
      toast('Wiedergabe nicht verfügbar (Web Audio API fehlt) — Analyse, Mastering und Export funktionieren weiterhin.', true);
    }
    state.source = 'original';

    renderStudio();
    renderAnalysis();
    setBusy(false);
    toast(`Importiert: ${state.track.name} (${fmtBytes(state.track.fileSize)})`);

    if (state.settings?.autoAnalyzeMusic !== false) {
      await runMusicAnalysis(true);
    }
  } catch (err) {
    console.error(err);
    setBusy(false);
    toast(`Import fehlgeschlagen: ${err.message}`, true);
  }
}

/* ═══════════════════════════════════════════════════════ Studio View ═════ */

function metricRow(label, value, cls = '', sub = '') {
  return `<div class="metric"><span class="metric-label">${label}${sub ? `<span class="metric-sub">${sub}</span>` : ''}</span><span class="metric-value ${cls}">${value}</span></div>`;
}

function renderStudio() {
  if (!state.analysis) return;
  const a = state.analysis;
  const lufs = a.loudness.integratedLufs;
  const tp = a.peaks.truePeakDb;
  const rows = [
    metricRow('Integrated LUFS', fmt(lufs, 1), lufs > -9 ? 'is-warn' : ''),
    metricRow('True Peak', fmt(tp, 2, ' dBTP'), tp > -1 ? 'is-bad' : 'is-ok'),
    metricRow('Sample Peak', fmt(a.peaks.samplePeakDb, 2, ' dBFS')),
    metricRow('LRA', fmt(a.loudness.lraLu, 1, ' LU')),
    metricRow('Crest Factor', fmt(a.dynamics.crestDb, 1, ' dB')),
    metricRow('RMS', fmt(a.peaks.rmsDb, 1, ' dBFS')),
    metricRow('Korrelation', a.stereo.isMono ? 'Mono' : fmt(a.stereo.correlation, 2), !a.stereo.isMono && a.stereo.correlation < 0.1 ? 'is-warn' : ''),
    metricRow('Dauer', formatTimeShort(a.durationSec)),
  ];
  $('studioMetrics').innerHTML = rows.join('');

  drawWaveform($('waveCanvas'), wavePeaks, { progress: 0, color: '#5eead4', dimColor: '#2a3444' });
  updateTime(0, a.durationSec);
  $('masterBtn').disabled = false;
  $('compareBtn').disabled = false;
}

function updateTime(cur, dur) {
  $('timeLabel').textContent = `${formatTimeShort(cur)} / ${formatTimeShort(dur)}`;
  $('progressFill').style.width = `${dur > 0 ? (cur / dur) * 100 : 0}%`;
}

/* ══════════════════════════════════════════════════ Master-Varianten ═════ */

function currentChannelsForSource() {
  if (state.playVariant && state.variants[state.playVariant]) return state.variants[state.playVariant].channels;
  if (state.source === 'master' && state.master) return state.master.channels;
  return state.audio.channels;
}

async function runMastering(opts = {}) {
  if (!state.audio || state.busy) return;
  const profileId = opts.profileId || state.profileId;
  const intensity = opts.intensity ?? Number($('intensity').value);
  const targetLufs = opts.targetLufs ?? Number($('targetLufsStudio').value);
  const ceiling = state.settings?.truePeakDb ?? -1;

  try {
    setBusy(true, `Mastering „${PROFILES[profileId].label}“ läuft …`);
    await nextFrame();

    const base = structuredClone(PROFILES[profileId]);
    const decision = runDecisionEngine(state.analysis, base, {
      targetLufs, ceilingDb: ceiling, music: state.music, intensity,
    });
    state.decision = decision;
    state.profileId = profileId;
    state.profile = structuredClone(decision.profile);

    const t0 = performance.now();
    const work = workingCopy(state.audio.channels);
    await nextFrame();
    // Kette + Lautheits-Nachregelung (R-LOUD-03) + Endanalyse
    const spectrumOpts = state.track.durationSec > 120 ? { fftSize: 4096, hop: 8192 } : { fftSize: 2048, hop: 2048 };
    const result = runMasteringChain(work, state.audio.sampleRate, decision.profile, {
      targetLufs, spectrum: spectrumOpts,
    });
    const elapsed = Math.round(performance.now() - t0);
    if (result.correction?.log) decision.log.push(result.correction.log);
    const mAnalysis = result.analysis;
    const mQa = runQa(mAnalysis, { lufs: targetLufs, truePeakDb: ceiling });

    const master = {
      profileId, intensity, targetLufs, ceiling,
      profile: decision.profile,
      channels: result.channels,
      analysis: mAnalysis,
      qa: mQa,
      decision,
      stages: result.stages,
      gainReductionDb: result.gainReductionDb,
      gainReductionHop: result.gainReductionHop,
      elapsedMs: elapsed,
      peaks: computeWaveformPeaks(result.channels, 1400),
    };
    state.master = master;
    state.variants[profileId] = master;
    state.source = 'master';

    $('exportBtn').disabled = false;
    $('srcMaster').disabled = false;
    setBusy(false);
    $('statusLine').textContent = `${PROFILES[profileId].label} fertig · ${elapsed} ms · ${mQa.overall}`;

    renderStudio();
    renderMastering();
    renderAnalysis();
    renderAB();
    player.setAudio(master.channels, state.audio.sampleRate);
    updateSourceButtons();
    toast(`Mastering fertig (${elapsed} ms) — QA: ${mQa.overall}`, mQa.overall === 'FAIL');
  } catch (err) {
    console.error(err);
    setBusy(false);
    toast(`Mastering fehlgeschlagen: ${err.message}`, true);
  }
}

async function runAllProfiles() {
  if (!state.audio || state.busy) return;
  const ids = ['neutral', 'warm', 'powerful'];
  state.variants = {};
  for (const id of ids) {
    if (state.busy) state.busy = false; // erlaube sequenzielle Läufe
    await runMastering({ profileId: id });
    await nextFrame();
  }
  renderAB();
  toast('Alle drei Profile berechnet — A/B-Vergleich verfügbar');
}

/* ═══════════════════════════════════════════════════════════ A/B ═════════ */

function renderAB() {
  const entries = [];
  if (state.analysis) {
    entries.push({ key: 'original', label: 'Original', analysis: state.analysis, channels: state.audio.channels });
  }
  for (const id of ['neutral', 'warm', 'powerful']) {
    const v = state.variants[id];
    if (v) entries.push({ key: id, label: PROFILES[id].label, analysis: v.analysis, channels: v.channels });
  }
  if (entries.length < 2) { $('abGrid').innerHTML = '<p class="fineprint">Berechne mindestens einen Master für den A/B-Vergleich.</p>'; return; }

  // Lautheitsangleichung auf den LEISESTEN Kandidaten
  const lufsValues = entries.map((e) => e.analysis.loudness.integratedLufs).filter(Number.isFinite);
  const minLufs = lufsValues.length ? Math.min(...lufsValues) : null;
  const match = $('abMatch').checked;

  $('abGrid').innerHTML = entries.map((e) => {
    const lufs = e.analysis.loudness.integratedLufs;
    const tp = e.analysis.peaks.truePeakDb;
    const gain = match && Number.isFinite(minLufs) && Number.isFinite(lufs) ? minLufs - lufs : 0;
    const active = (state.playVariant === e.key) || (e.key === 'original' && state.playVariant === null && state.source === 'original');
    return `<div class="ab-card">
      <h4>${e.label}</h4>
      <div class="ab-meter"><div style="width:${Math.max(0, Math.min(100, ((lufs ?? -30) + 30) / 30 * 100))}%"></div></div>
      <div class="ab-stats">
        <span>${fmt(lufs, 1)} LUFS</span>
        <span>${fmt(tp, 2)} dBTP</span>
        <span>${fmt(e.analysis.dynamics.crestDb, 1)} dB Crest</span>
        ${match && Math.abs(gain) > 0.05 ? `<span style="color:var(--warm)">Abhör-Gain ${gain.toFixed(1)} dB</span>` : ''}
      </div>
      <button class="btn btn-sm btn-block" data-ab="${e.key}">${active ? '▶ läuft' : '▶ abhören'}</button>
    </div>`;
  }).join('');

  $('abGrid').querySelectorAll('button[data-ab]').forEach((btn) => {
    btn.addEventListener('click', () => playAbEntry(btn.dataset.ab, entries, minLufs, match));
  });
  $('abGainLabel').textContent = match && Number.isFinite(minLufs) ? `Vergleichspegel: −${Math.max(0, ...entries.map((e) => (e.analysis.loudness.integratedLufs ?? minLufs) - minLufs)).toFixed(1)} dB max` : '';
}

function playAbEntry(key, entries, minLufs, match) {
  const entry = entries.find((e) => e.key === key);
  if (!entry) return;
  const wasPlaying = player.isPlaying;
  const pos = player.currentSec || 0;
  if (key === 'original') {
    state.playVariant = null;
    state.source = 'original';
    player.setAudio(state.audio.channels, state.audio.sampleRate);
  } else {
    state.playVariant = key;
    state.source = 'master';
    player.setAudio(entry.channels, state.audio.sampleRate);
  }
  const lufs = entry.analysis.loudness.integratedLufs;
  const gain = match && Number.isFinite(minLufs) && Number.isFinite(lufs) ? minLufs - lufs : 0;
  player.setGainDb(Math.max(-24, Math.min(0, gain)));
  player.seek(Math.min(pos, player.durationSec - 0.05));
  if (wasPlaying || true) player.play(Math.min(pos, player.durationSec - 0.05));
  updateSourceButtons();
  renderAB();
  drawWaveform($('waveCanvas'), key === 'original' ? wavePeaks : entries.find((e) => e.key === key)?.masterPeaks || computeWaveformPeaks(entry.channels, 1400), { progress: 0, color: '#5eead4' });
}

function updateSourceButtons() {
  $('srcOriginal').classList.toggle('is-active', state.source === 'original');
  $('srcMaster').classList.toggle('is-active', state.source === 'master');
  $('srcMaster').disabled = !state.master;
  $('stripLufs').textContent = `${fmt((state.source === 'master' && state.master ? state.master.analysis : state.analysis).loudness.integratedLufs, 1)} LUFS`;
}

/* ═══════════════════════════════════════════════════════ Analyse View ═══ */

function renderAnalysis() {
  if (!state.analysis) return;
  const a = state.analysis;

  const cards = [
    ['Integrated', fmt(a.loudness.integratedLufs, 1), 'LUFS'],
    ['True Peak', fmt(a.peaks.truePeakDb, 2), 'dBTP'],
    ['Loudness Range', fmt(a.loudness.lraLu, 1), 'LU'],
    ['Crest Factor', fmt(a.dynamics.crestDb, 1), 'dB'],
    ['RMS', fmt(a.peaks.rmsDb, 1), 'dBFS'],
    ['Korrelation', a.stereo.isMono ? 'Mono' : fmt(a.stereo.correlation, 2), ''],
    ['Spectrum Centroid', fmt(a.spectrum.centroidHz, 0), 'Hz'],
    ['Stille-Anteil', pctTxt(a.dynamics.silenceRatio), ''],
  ];
  $('analysisCards').innerHTML = cards.map(([l, v, u]) =>
    `<div class="card"><div class="card-label">${l}</div><div class="card-value">${v}<span class="card-unit">${u}</span></div></div>`).join('');

  drawSpectrum($('spectrumCanvas'), a.spectrum.curve, a.spectrum.binHz, { bands: BANDS.map((b) => ({ lowHz: b.lo, highHz: b.hi })) });
  $('bandList').innerHTML = a.spectrum.bands.map((b) => `
    <div class="band-row">
      <span class="band-name">${b.label}</span>
      <div class="band-bar"><div style="width:${Math.min(100, b.ratio * 260).toFixed(1)}%"></div></div>
      <span class="band-val">${pctTxt(b.ratio)}</span>
    </div>`).join('');

  drawLoudness($('lufsCanvas'), a.loudness.shortTerm, a.loudness.momentary, {
    durationSec: a.durationSec, targetLufs: Number($('targetLufsStudio').value),
  });
  drawDynamics($('dynCanvas'), a.loudness.shortTerm, { durationSec: a.durationSec });

  $('dynFacts').innerHTML = [
    ['Dynamikumfang', `${fmt(a.dynamics.dynamicRangeDb, 1)} dB`, 'P10–P95 der Kurzzeit-RMS'],
    ['Transienten', `${a.dynamics.transientCount}`, `${fmt(a.dynamics.transientDensityPerSec, 1)}/s`],
    ['Crest', `${fmt(a.dynamics.crestDb, 1)} dB`, 'Peak zu RMS'],
    ['Clipping', `${a.peaks.clippedSamples}`, 'Samples ≥ 0,999'],
    ['DC-Offset', `${fmt(a.peaks.dcOffsetDb, 1)} dB`, ''],
    ['Stille', pctTxt(a.dynamics.silenceRatio), '< −60 dBFS'],
  ].map(([l, v, h]) => `<div class="fact"><div class="fact-label">${l}</div><div class="fact-value">${v}</div><div class="fact-hint">${h}</div></div>`).join('');

  $('stereoFacts').innerHTML = a.stereo.isMono ? '<div class="fact"><div class="fact-label">Kanalformat</div><div class="fact-value">Mono</div><div class="fact-hint">Stereoanalyse nicht anwendbar</div></div>' : [
    ['Korrelation', fmt(a.stereo.correlation, 2), a.stereo.phaseWarning ? 'kritisch' : 'unkritisch'],
    ['Mid/Side', fmt(a.stereo.midSideDb, 1) + ' dB', 'Side relativ zu Mid'],
    ['Balance', fmt(a.stereo.balanceDb, 1) + ' dB', 'L/R'],
    ['Mono-kompatibel', a.stereo.monoCompatible ? 'ja' : 'nein', ''],
  ].map(([l, v, h]) => `<div class="fact"><div class="fact-label">${l}</div><div class="fact-value">${v}</div><div class="fact-hint">${h}</div></div>`).join('');

  // Korrelationsverlauf aus Momentary-Blöcken neu berechnen (echte Daten)
  drawCorrelation($('corrCanvas'), correlationSeries(a), { emptyText: 'Mono — Korrelation nicht anwendbar' });

  renderMixFindings();
  renderQa($('qaInput'), state.qaInput, 'Eingangsmessung');
}

function correlationSeries(a) {
  if (a.stereo.isMono || !state.audio) return [];
  const ch = state.audio.channels;
  const sr = state.audio.sampleRate;
  const win = Math.round(0.25 * sr);
  const series = [];
  for (let start = 0; start + win <= ch[0].length; start += win * 2) {
    let sLL = 0, sRR = 0, sLR = 0;
    for (let i = start; i < start + win; i++) {
      const l = ch[0][i], r = ch[1][i];
      sLL += l * l; sRR += r * r; sLR += l * r;
    }
    const d = Math.sqrt(sLL * sRR);
    series.push({ v: d > 1e-20 ? sLR / d : 1 });
  }
  return series.slice(0, 600);
}

function renderMixFindings() {
  if (!state.mix) return;
  const m = state.mix;
  $('mixSummary').textContent = `${m.summary.total} Befunde · ${m.summary.fixableInMastering} im Mastering korrigierbar · ${m.summary.needsMixWork} Mix-Ebene`;
  if (m.findings.length === 0) {
    $('mixFindings').innerHTML = '<p class="fineprint">Keine Auffälligkeiten über den Schwellenwerten. Abweichungen sind nicht automatisch Fehler.</p>';
    return;
  }
  $('mixFindings').innerHTML = m.findings.map((f) => `
    <div class="finding sev-${f.severity}" data-freq="${f.id}">
      <div class="finding-head">
        <span class="finding-title">${f.title}</span>
        <span class="finding-tag">${f.severity}</span>
        <span class="finding-tag">${f.certainty}</span>
        <span class="finding-tag">${f.fixableInMastering ? 'im Mastering bedingt korrigierbar' : 'Mix-Ebene nötig'}</span>
      </div>
      <div class="finding-body">
        <span class="finding-measure">${f.evidence}</span>
        <span><strong>Ursache</strong> ${f.cause}</span>
        <span><strong>Vorschlag</strong> ${f.suggestion}</span>
      </div>
    </div>`).join('');
}

function renderQa(container, qa, title = '') {
  if (!qa) { container.innerHTML = ''; return; }
  const banner = `<div class="qa-banner ${qa.overall.toLowerCase()}">${qa.overall === 'PASS' ? '✓' : qa.overall === 'WARNING' ? '!' : '✕'} ${title} ${qa.overall}${qa.measured === false ? ' — keine Messung' : ''}</div>`;
  const rows = qa.checks.map((c) => `
    <div class="qa-row qa-${c.status.toLowerCase()}">
      <span class="qa-dot"></span>
      <span><span class="qa-label">${c.label}</span><span class="qa-reason">${c.reason}</span></span>
      <span class="qa-value">${c.value}</span>
    </div>`).join('');
  container.innerHTML = banner + rows;
}

/* ═══════════════════════════════════════════════════════ Mastering View ═ */

const MODULE_DEFS = [
  { id: 'inputGain', label: 'Input Gain' },
  { id: 'highpass', label: 'Highpass' },
  { id: 'eq', label: 'Parametric EQ' },
  { id: 'compressor', label: 'Compressor' },
  { id: 'transient', label: 'Transient Control' },
  { id: 'stereo', label: 'Stereo Width' },
  { id: 'limiter', label: 'Limiter' },
  { id: 'outputGain', label: 'Output Gain' },
];

function renderMastering() {
  if (!state.audio || !state.profile) return;
  $('masteringBody').hidden = false;
  $('masteringEmpty').hidden = true;
  renderChain();
  drawWaveform($('deskWave'), wavePeaks, { progress: 0 });
  drawGainReduction($('grCanvas'), state.master?.gainReductionDb, 0.0058);
  $('deskStageInfo').textContent = state.master
    ? `${PROFILES[state.master.profileId].label} · ${state.master.elapsedMs} ms · ${state.master.stages.filter((s) => !s.bypassed).length} aktive Module`
    : 'Unverarbeitet';
  $('masterMetrics').innerHTML = state.master ? masterMetricRows(state.master.analysis) : metricRow('Status', 'noch nicht verarbeitet');
  renderDecisionLog();
  if (state.master) renderQa($('qaMaster'), state.master.qa, 'Ausgang');
  else $('qaMaster').innerHTML = '<p class="fineprint">QA erscheint nach der Verarbeitung.</p>';
}

function masterMetricRows(a) {
  return [
    metricRow('Integrated LUFS', fmt(a.loudness.integratedLufs, 1)),
    metricRow('True Peak', fmt(a.peaks.truePeakDb, 2, ' dBTP'), a.peaks.truePeakDb > -0.9 ? 'is-warn' : 'is-ok'),
    metricRow('Sample Peak', fmt(a.peaks.samplePeakDb, 2, ' dBFS')),
    metricRow('LRA', fmt(a.loudness.lraLu, 1, ' LU')),
    metricRow('Crest', fmt(a.dynamics.crestDb, 1, ' dB')),
    metricRow('Korrelation', a.stereo.isMono ? 'Mono' : fmt(a.stereo.correlation, 2)),
    metricRow('Clipping', `${a.peaks.clippedSamples}`),
  ].join('');
}

function renderChain() {
  const p = state.profile;
  const html = MODULE_DEFS.map((def) => {
    const on = moduleActive(p, def.id);
    return `<div class="module ${on ? 'is-on' : ''}" data-module="${def.id}">
      <button class="module-head" aria-expanded="false"><span class="dot"></span>${def.label}<span class="chev">▶</span></button>
      <div class="module-body">${moduleBody(p, def.id)}</div>
    </div>`;
  }).join('');
  const host = $('chainModules');
  host.innerHTML = html;

  host.querySelectorAll('.module-head').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mod = btn.closest('.module');
      mod.classList.toggle('is-open');
      btn.setAttribute('aria-expanded', mod.classList.contains('is-open') ? 'true' : 'false');
    });
  });
  wireChainInputs();
}

function moduleActive(p, id) {
  switch (id) {
    case 'inputGain': return Math.abs(p.inputGainDb) > 0.01;
    case 'highpass': return p.highpassHz >= 12;
    case 'eq': return (p.eqBands || []).some((b) => !b.bypass && Math.abs(b.gainDb) > 0.01);
    case 'compressor': return !p.compressor.bypass && p.compressor.ratio > 1;
    case 'transient': return !p.transient.bypass && Math.abs(p.transient.amount) > 0.01;
    case 'stereo': return state.audio && state.audio.channels.length > 1 && Math.abs(p.stereoWidth - 1) > 0.005;
    case 'limiter': return !p.limiter.bypass;
    case 'outputGain': return Math.abs(p.outputGainDb) > 0.01;
    default: return false;
  }
}

function paramRow(label, key, value, min, max, step, unit = '') {
  return `<div class="param">
    <span class="param-label">${label}</span>
    <span class="param-val" data-out="${key}">${formatParam(value, unit)}</span>
    <input type="range" data-param="${key}" min="${min}" max="${max}" step="${step}" value="${value}" aria-label="${label}">
  </div>`;
}
function formatParam(v, unit) {
  if (!Number.isFinite(v)) return '—';
  const s = Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2).replace(/0$/, '').replace(/\.$/, '');
  return `${s}${unit ? ' ' + unit : ''}`;
}

function moduleBody(p, id) {
  switch (id) {
    case 'inputGain':
      return paramRow('Gain', 'inputGainDb', p.inputGainDb, -24, 24, 0.1, 'dB') + monoCheck();
    case 'highpass':
      return paramRow('Frequenz', 'highpassHz', p.highpassHz, 10, 200, 1, 'Hz') +
        '<p class="fineprint">Entfernt Subsonik unterhalb der Grenzfrequenz. 25 Hz ist ein sicherer Standard.</p>';
    case 'eq': {
      const bands = (p.eqBands || []).map((b, i) => `
        <div class="eq-band">
          <select data-eq-type="${i}" aria-label="Filtertyp Band ${i + 1}">
            ${['peaking', 'lowshelf', 'highshelf', 'highpass', 'lowpass'].map((t) => `<option value="${t}" ${b.type === t ? 'selected' : ''}>${eqTypeLabel(t)}</option>`).join('')}
          </select>
          <div class="band-params">
            <div><label>Freq</label><input type="number" data-eq-freq="${i}" value="${b.frequency}" min="20" max="20000" step="1"></div>
            <div><label>Gain</label><input type="number" data-eq-gain="${i}" value="${b.gainDb}" min="-15" max="15" step="0.1"></div>
            <div><label>Q</label><input type="number" data-eq-q="${i}" value="${b.q}" min="0.1" max="10" step="0.05"></div>
          </div>
          <label class="mono-chk" style="grid-column:1/-1"><input type="checkbox" data-eq-bypass="${i}" ${b.bypass ? 'checked' : ''}> Bypass</label>
        </div>`).join('');
      return `<div id="eqBands">${bands || '<p class="fineprint">Keine Bänder.</p>'}</div>
        <button class="btn btn-sm btn-block" data-add-eq>+ Band hinzufügen</button>`;
    }
    case 'compressor': {
      const c = p.compressor;
      return `<label class="mono-chk"><input type="checkbox" data-comp-bypass ${c.bypass ? 'checked' : ''}> Bypass</label>` +
        paramRow('Threshold', 'c.thresholdDb', c.thresholdDb, -60, 0, 0.5, 'dB') +
        paramRow('Ratio', 'c.ratio', c.ratio, 1, 20, 0.1, ':1') +
        paramRow('Attack', 'c.attackMs', c.attackMs, 0.1, 200, 0.5, 'ms') +
        paramRow('Release', 'c.releaseMs', c.releaseMs, 10, 2000, 5, 'ms') +
        paramRow('Knee', 'c.kneeDb', c.kneeDb, 0, 40, 1, 'dB') +
        paramRow('Makeup', 'c.makeupDb', c.makeupDb, -24, 24, 0.5, 'dB') +
        (state.master?.gainReductionDb?.length
          ? `<p class="fineprint">Max. Gain Reduction: ${Math.min(...state.master.gainReductionDb).toFixed(1)} dB</p>` : '');
    }
    case 'transient': {
      const t = p.transient;
      return `<label class="mono-chk"><input type="checkbox" data-tr-bypass ${t.bypass ? 'checked' : ''}> Bypass</label>` +
        paramRow('Amount', 'tr.amount', t.amount, -1, 1, 0.01, '') +
        '<p class="fineprint">Positiv = mehr Anschlag, negativ = weicher. Konservativ ausgelegt (max. ±6 dB im 2-kHz-Bereich).</p>';
    }
    case 'stereo':
      return (state.audio && state.audio.channels.length < 2)
        ? '<p class="fineprint">Mono-Datei — Stereo-Verarbeitung nicht anwendbar.</p>'
        : paramRow('Width', 'stereoWidth', p.stereoWidth, 0, 1.5, 0.01, '') +
          `<p class="fineprint">1,00 = unverändert · 0,00 = Mono · max. 1,50. Keine aggressive Verbreiterung.</p>` +
          monoCheck();
    case 'limiter': {
      const l = p.limiter;
      return `<label class="mono-chk"><input type="checkbox" data-lim-bypass ${l.bypass ? 'checked' : ''}> Bypass</label>` +
        paramRow('Ceiling', 'l.ceilingDb', l.ceilingDb, -12, 0, 0.1, 'dBFS') +
        paramRow('Lookahead', 'l.lookaheadMs', l.lookaheadMs, 0, 10, 0.1, 'ms') +
        paramRow('Release', 'l.releaseMs', l.releaseMs, 10, 1000, 5, 'ms') +
        `<label class="mono-chk"><input type="checkbox" data-lim-tp ${l.truePeak ? 'checked' : ''}> True-Peak-Erkennung (4× Oversampling)</label>`;
    }
    case 'outputGain':
      return paramRow('Gain', 'outputGainDb', p.outputGainDb, -24, 24, 0.1, 'dB') +
        '<p class="fineprint">Achtung: Output Gain nach dem Limiter kann die Decke wieder überschreiten — die QA prüft das.</p>';
    default:
      return '';
  }
}

function eqTypeLabel(t) {
  return { peaking: 'Bell', lowshelf: 'Low-Shelf', highshelf: 'High-Shelf', highpass: 'Highpass', lowpass: 'Lowpass' }[t] || t;
}
function monoCheck() {
  return `<label class="mono-chk"><input type="checkbox" data-monocheck> Mono-Check (Abhöre mono)</label>`;
}

function setNested(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  o[parts[parts.length - 1]] = value;
}

function wireChainInputs() {
  const host = $('chainModules');

  host.querySelectorAll('input[data-param]').forEach((inp) => {
    const sync = () => {
      const v = Number(inp.value);
      setNested(state.profile, inp.dataset.param, v);
      const out = host.querySelector(`[data-out="${inp.dataset.param}"]`);
      if (out) out.textContent = formatParam(v, inp.dataset.param.includes('Ms') ? 'ms' : inp.dataset.param.includes('Db') ? 'dB' : '');
      updateModuleLights();
    };
    inp.addEventListener('input', sync);
  });

  const bindToggle = (attr, apply) => {
    host.querySelectorAll(`input[${attr}]`).forEach((inp) => {
      inp.addEventListener('change', () => { apply(inp.checked); updateModuleLights(); });
    });
  };
  bindToggle('data-comp-bypass', (c) => { state.profile.compressor.bypass = c; });
  bindToggle('data-tr-bypass', (c) => { state.profile.transient.bypass = c; });
  bindToggle('data-lim-bypass', (c) => { state.profile.limiter.bypass = c; });
  bindToggle('data-lim-tp', (c) => { state.profile.limiter.truePeak = c; });

  host.querySelectorAll('[data-eq-type]').forEach((sel) => {
    sel.addEventListener('change', () => {
      state.profile.eqBands[Number(sel.dataset.eqType)].type = sel.value;
      updateModuleLights();
    });
  });
  host.querySelectorAll('[data-eq-freq]').forEach((inp) => {
    inp.addEventListener('input', () => { state.profile.eqBands[Number(inp.dataset.eqFreq)].frequency = Number(inp.value); updateModuleLights(); });
  });
  host.querySelectorAll('[data-eq-gain]').forEach((inp) => {
    inp.addEventListener('input', () => { state.profile.eqBands[Number(inp.dataset.eqGain)].gainDb = Number(inp.value); updateModuleLights(); });
  });
  host.querySelectorAll('[data-eq-q]').forEach((inp) => {
    inp.addEventListener('input', () => { state.profile.eqBands[Number(inp.dataset.eqQ)].q = Number(inp.value); updateModuleLights(); });
  });
  host.querySelectorAll('[data-eq-bypass]').forEach((inp) => {
    inp.addEventListener('change', () => { state.profile.eqBands[Number(inp.dataset.eqBypass)].bypass = inp.checked; updateModuleLights(); });
  });
  host.querySelectorAll('[data-add-eq]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.profile.eqBands.length >= 8) { toast('Maximal 8 EQ-Bänder.', true); return; }
      state.profile.eqBands.push({ type: 'peaking', frequency: 1000, gainDb: 0, q: 1, bypass: false });
      renderChain();
      host.querySelector('[data-module="eq"]').classList.add('is-open');
    });
  });
  host.querySelectorAll('[data-monocheck]').forEach((inp) => {
    inp.addEventListener('change', () => {
      player.setMono ? player.setMono(inp.checked) : toast('Mono-Check: Verarbeitung siehe Stereo-Modul (Width 0).');
      if (inp.checked) toast('Mono-Check aktiv — Abhöre wird in Mono simuliert (Width 0 im Export nicht gesetzt).');
    });
  });
  updateModuleLights();
}

function updateModuleLights() {
  document.querySelectorAll('.module').forEach((mod) => {
    mod.classList.toggle('is-on', moduleActive(state.profile, mod.dataset.module));
  });
}

function renderDecisionLog() {
  const host = $('decisionLog');
  const d = state.decision;
  if (!d) { host.innerHTML = '<p class="fineprint">Noch keine Entscheidungen.</p>'; return; }
  const fired = d.log.map((e) => `
    <div class="log-entry">
      <div class="log-rule">${e.rule}</div>
      <div class="log-body">${e.before} → ${e.after}</div>
      <div class="log-just">${e.justification}</div>
    </div>`).join('');

  const checked = (d.evaluatedRules || []).length
    ? `<details style="margin-top:8px">
         <summary class="fineprint" style="cursor:pointer">Regelprüfung: ${(d.evaluatedRules || []).filter((r) => r.triggered).length} von ${d.evaluatedRules.length} Regeln ausgelöst</summary>
         <div style="margin-top:6px">${d.evaluatedRules.map((r) => `
           <div class="log-entry" style="border-left-color:${r.triggered ? 'var(--accent)' : 'var(--line)'};opacity:${r.triggered ? 1 : 0.55}">
             <div class="log-rule">${r.id} <span style="color:var(--text-3);font-weight:400">Prio ${r.priority}</span></div>
             <div class="log-body">${r.description}</div>
             <div class="log-just">${r.triggered ? 'ausgelöst' : 'nicht ausgelöst — Bedingung nicht erfüllt'}</div>
           </div>`).join('')}</div>
       </details>`
    : '';

  if (d.log.length === 0) {
    host.innerHTML = `<p class="fineprint">Keine Regel hat ausgelöst — das Material benötigt keine automatische Korrektur. Das ist ein gültiges Ergebnis.</p>${checked}`;
    return;
  }
  host.innerHTML = fired + checked;
}

/* ═══════════════════════════════════════════════════════ Reference View ══ */

function renderReference() {
  if (!state.audio) return;
  $('refBody').hidden = false;
  $('refEmpty').hidden = true;

  if (!state.ref) {
    $('refTrackInfo').innerHTML = '<p class="fineprint">Noch keine Referenz geladen. Die Referenz ist ein klanglicher Vergleich, keine absolute Wahrheit — der Referenzmodus ist auch ohne Referenz vollständig nutzbar (deaktiviert).</p>';
    $('refRunBtn').disabled = true;
    $('refDeltas').innerHTML = '';
    $('refSuggestions').innerHTML = '';
    $('refApplyBtn').hidden = true;
    return;
  }
  const t = state.ref.track;
  const ra = state.ref.analysis;
  $('refTrackInfo').innerHTML = `
    <div><strong>${t.name}</strong></div>
    <div>${t.format} · ${t.sampleRate} Hz · ${t.channels} Kanäle · ${formatTimeShort(t.durationSec)}</div>
    <div>${fmt(ra.loudness.integratedLufs, 1)} LUFS · ${fmt(ra.peaks.truePeakDb, 2)} dBTP · Crest ${fmt(ra.dynamics.crestDb, 1)} dB</div>`;
  $('refRunBtn').disabled = false;
}

async function runReferenceMatch() {
  if (!state.ref || !state.analysis) return;
  const mode = $('refMode').value;
  try {
    setBusy(true, 'Referenzvergleich läuft …');
    await nextFrame();
    const res = referenceMatch(state.analysis, state.ref.analysis, mode, structuredClone(state.profile));
    state.refMatch = res;

    const rows = [`<div class="delta-row head"><span>Metrik</span><span>Ziel</span><span>Referenz</span><span>Delta</span></div>`];
    for (const d of res.deltas) {
      const cls = Math.abs(d.delta) > 1.5 ? (d.delta > 0 ? 'pos' : 'neg') : '';
      rows.push(`<div class="delta-row">
        <span class="delta-metric">${d.metric}</span>
        <span class="delta-num">${Number.isFinite(d.target) ? d.target.toFixed(2) : '—'}</span>
        <span class="delta-num">${Number.isFinite(d.reference) ? d.reference.toFixed(2) : '—'}</span>
        <span class="delta-num ${cls}">${Number.isFinite(d.delta) ? (d.delta > 0 ? '+' : '') + d.delta.toFixed(2) : '—'}</span>
      </div>`);
    }
    $('refDeltas').innerHTML = rows.join('');

    $('refSuggestions').innerHTML = res.suggestions.length
      ? res.suggestions.map((s) => `<div class="log-entry"><div class="log-body">${s}</div></div>`).join('') + `<p class="fineprint">${res.disclaimer}</p>`
      : `<p class="fineprint">Keine Korrektur vorgeschlagen — die Abweichungen liegen innerhalb der Toleranz oder die Korrektur wäre riskant. ${res.disclaimer}</p>`;
    $('refApplyBtn').hidden = false;
    setBusy(false);
  } catch (err) {
    console.error(err);
    setBusy(false);
    toast(`Referenzvergleich fehlgeschlagen: ${err.message}`, true);
  }
}

/* ═══════════════════════════════════════════════════════ Music View ═════ */

async function runMusicAnalysis(quiet = false) {
  if (!state.audio || !state.analysis) return;
  if (state.busy && !quiet) { toast('Bitte warten — es läuft bereits eine Verarbeitung.', true); return; }
  try {
    setBusy(true, 'Music Intelligence analysiert …');
    await nextFrame();
    const sr = state.audio.sampleRate;
    const totalFrames = state.audio.channels[0].length;
    const limitFrames = Math.min(totalFrames, Math.floor(state.musicLimitSec * sr));
    const sliced = state.audio.channels.map((ch) => ch.subarray(0, limitFrames));
    const truncated = limitFrames < totalFrames;

    const music = analyzeMusic(sliced, sr, state.analysis);
    music.truncated = truncated;
    music.analyzedSec = limitFrames / sr;
    state.music = music;

    // Mix-Befunde mit MICA-Kontext neu bewerten (Charakter statt Fehler)
    state.mix = analyzeMixProblems(state.analysis, music);
    renderAnalysis();

    setBusy(false);
    renderMusic();
    if (!quiet) toast('Music Intelligence abgeschlossen');
  } catch (err) {
    console.error(err);
    setBusy(false);
    toast(`Musikanalyse fehlgeschlagen: ${err.message}`, true);
  }
}

/** Notiz zur Akkord-Sicherheit nur zeigen, wenn sie etwas aussagt. */
function uncertaintyNoteNeeded(unsureCount) {
  return unsureCount > 0;
}

function renderMusic() {
  if (!state.audio) return;
  $('musicBody').hidden = false;
  $('musicEmpty').hidden = true;
  const m = state.music;
  const a = state.analysis;

  if (!m) {
    $('structList').innerHTML = '<p class="fineprint">Noch keine Musikanalyse. Klicke „Analyse (neu) starten“.</p>';
    $('tempoFacts').innerHTML = '';
    $('keyFacts').innerHTML = '';
    $('instrumentList').innerHTML = '<p class="fineprint">Noch keine Analyse.</p>';
    $('characterAxes').innerHTML = '';
    $('moodHints').innerHTML = '';
    $('chordList').innerHTML = '';
    $('reportPreview').textContent = '';
    drawStructure($('structCanvas'), [], a?.durationSec);
    drawBeatGrid($('beatCanvas'), [], [], a?.durationSec);
    drawChroma($('chromaCanvas'), new Array(12).fill(0), NOTE_NAMES);
    return;
  }

  // Struktur
  const sections = m.structure.sections;
  drawStructure($('structCanvas'), sections, a.durationSec, {});
  $('structList').innerHTML = sections.map((s, i) => `
    <button class="struct-chip ${structSelection === i ? 'is-active' : ''}" data-section="${i}">
      <span class="sc-label">${s.label}</span>
      <span class="sc-time">${formatTimeShort(s.startSec)} – ${formatTimeShort(s.endSec)}</span>
    </button>`).join('');
  $('structList').querySelectorAll('[data-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.section);
      structSelection = idx;
      const sec = sections[idx];
      player.play(sec.startSec);
      renderMusic();
      toast(`${sec.label}: ${formatTimeShort(sec.startSec)} – ${formatTimeShort(sec.endSec)}`);
    });
  });
  $('structCanvas').onclick = (ev) => {
    const t = canvasTimeAt($('structCanvas'), ev.clientX, a.durationSec);
    player.play(t);
  };

  // Tempo
  const tempo = m.tempo;
  $('tempoFacts').innerHTML = [
    ['BPM (Top-Hypothese)', tempo.hypotheses[0] ? `${tempo.hypotheses[0].bpm}` : '—', tempo.hypotheses[0] ? `Konfidenz ${(tempo.hypotheses[0].confidence * 100).toFixed(0)} %` : 'Keine Hypothese'],
    ['Weitere Hypothesen', tempo.hypotheses.slice(1).map((h) => `${h.bpm} BPM`).join(', ') || '—', 'halb/doppelt möglich'],
    ['Beats erkannt', `${m.beatCount}`, 'Kammsuche-Phase'],
    ['Onsets', `${m.onsetCount}`, 'Spectral Flux'],
    ['Regelmäßigkeit', `${(m.rhythmicRegularity * 100).toFixed(0)} %`, 'Varianz der Intervalle'],
    ['Taktmaß', 'nicht bestimmt', 'aus Perkussion nicht zuverlässig ableitbar'],
  ].map(([l, v, h]) => `<div class="fact"><div class="fact-label">${l}</div><div class="fact-value">${v}</div><div class="fact-hint">${h}</div></div>`).join('');
  drawBeatGrid($('beatCanvas'), m.onsets, m.beats, a.durationSec);

  // Tonart
  const k = m.key;
  const margin = k.runnerUp ? k.correlation - k.runnerUp.correlation : 1;
  // Der Abstand zum Zweitplatzierten entscheidet, ob die Aussage belastbar ist.
  const keyVerdict = margin < 0.03
    ? ['eng', 'Zweitplatzierter liegt fast gleichauf — Tonart unsicher']
    : margin < 0.08
      ? ['mittel', 'klarer Vorsprung, aber nicht eindeutig']
      : ['deutlich', 'klarer Vorsprung vor dem Zweitplatzierten'];
  $('keyFacts').innerHTML = [
    ['Tonart (Schätzung)', k.key, `Konfidenz ${(k.confidence * 100).toFixed(0)} %`],
    ['Zweitplatzierter', k.runnerUp?.key ?? '—', `Korrelation ${(k.runnerUp?.correlation ?? 0).toFixed(2)}`],
    ['Abstand zum Zweiten', `${(margin * 100).toFixed(1)} pp`, `${keyVerdict[0]} — ${keyVerdict[1]}`],
    ['Modus', k.mode === 'major' ? 'Dur' : 'Moll', 'Krumhansl-Profil'],
    ['Chroma-Methode', 'Zero-Padding ×4', 'Tal-Prominenz 10 dB, parabolische Interpolation'],
    ['Akkordwechsel', `${m.chords.length}`, '2-s-Fenster, Top-3-Kandidaten'],
  ].map(([l, v, h]) => `<div class="fact"><div class="fact-label">${l}</div><div class="fact-value">${v}</div><div class="fact-hint">${h}</div></div>`).join('');

  // Chroma
  const avg = new Array(12).fill(0);
  // Aus Akkorden können wir kein Chroma rekonstruieren → aus Analyse-Bändern nicht möglich.
  // Wir zeigen die Tonklassenverteilung aus den Akkordkandidaten-Konfidenzen NICHT als Chroma.
  // Stattdessen: echtes Chroma aus der Key-Analyse-Korrelation ableiten ist unzulässig.
  // Daher verwenden wir die gespeicherte Chroma-Spitze, falls verfügbar.
  if (m.key && m.key.chroma) {
    for (let i = 0; i < 12; i++) avg[i] = m.key.chroma[i] || 0;
  }
  drawChroma($('chromaCanvas'), m.key.chroma || new Array(12).fill(0), NOTE_NAMES);

  // Akkorde: nur eindeutige Symbole zeigen, unsichere Segmente als solche.
  // Bei reinen Sinus-Akkorden (z. B. Synth-Pads ohne Obertonreihe) verschmelzen
  // benachbarte Teilentöne zu einem Peak — der Akkord ist dann nicht bestimmbar.
  // Das wird benannt, nicht übergangen.
  const chordItems = m.chords.slice(0, 60).map((c, i) => {
    const unsafe = c.confidence < 0.35;
    return `<button class="chord-chip${unsafe ? ' chord-chip--unsafe' : ''}" data-chord="${i}"
      title="${formatTimeShort(c.startSec)} – ${formatTimeShort(c.endSec)} · Konfidenz ${(c.confidence * 100).toFixed(0)} %${unsafe ? ' · unsicher' : ''}">
      ${c.chord}<span class="chord-conf">${(c.confidence * 100).toFixed(0)}</span>
    </button>`;
  }).join('');
  const unsureCount = m.chords.filter((c) => c.confidence < 0.35).length;
  $('chordList').innerHTML = chordItems || '<p class="fineprint">Keine Akkorde geschätzt.</p>';
  if (m.chords.length) {
    const note = unsureCount === 0
      ? `Alle ${m.chords.length} Segmente über der Konfidenzschwelle 35 %.`
      : `${unsureCount} von ${m.chords.length} Segmenten unter 35 % Konfidenz (gedimmt) — dort ist der Akkord nicht sicher bestimmbar, meist wegen fehlender Obertonreihe (Synth-Pads) oder dichter Mischung.`;
    // Vorherige Notiz entfernen (renderMusic läuft bei jedem Ansichtswechsel)
    const prevNote = document.getElementById('chordNote');
    if (prevNote) prevNote.remove();
    if (uncertaintyNoteNeeded(unsureCount)) {
      $('chordList').insertAdjacentHTML('afterend', `<p class="fineprint" id="chordNote">${note}</p>`);
    }
  }
  $('chordList').querySelectorAll('[data-chord]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const c = m.chords[Number(btn.dataset.chord)];
      player.play(c.startSec);
    });
  });

  // Instrumente
  const inst = m.instruments;
  $('instrumentList').innerHTML = inst.hypotheses.length
    ? inst.hypotheses.map((h) => `
      <div class="instr-row">
        <span>${h.instrument}</span>
        <div class="instr-conf"><div style="width:${(h.confidence * 100).toFixed(0)}%"></div></div>
        <span class="instr-pct">${(h.confidence * 100).toFixed(0)} %</span>
      </div>`).join('') + `<p class="fineprint">${inst.disclaimer}</p>`
    : `<p class="fineprint">Keine Klangquelle sicher identifizierbar — Ergebnis: <strong>unbekannt</strong>. ${inst.disclaimer}</p>`;

  // Charakter
  $('characterAxes').innerHTML = m.character.axes.map((ax) => `
    <div class="axis">
      <span class="axis-label">${ax.label}</span>
      <span class="axis-val">${ax.value.toFixed(0)}</span>
      <div class="axis-track"><div class="axis-fill" style="width:${ax.value.toFixed(1)}%"></div></div>
    </div>`).join('');

  $('moodHints').innerHTML = m.character.moodHints.length
    ? `<div class="mood"><div class="mood-title">Heuristische Einschätzung (nicht objektiv)</div>
       ${m.character.moodHints.map((h) => `<p>• ${h}</p>`).join('')}
       <div class="mood-note">${m.character.moodDisclaimer}</div></div>`
    : `<div class="mood"><div class="mood-title">Heuristische Einschätzung</div><p>Keine eindeutigen Muster für eine Deutung — bewusst keine Aussage.</p><div class="mood-note">${m.character.moodDisclaimer}</div></div>`;

  renderReportPreview();
}

function renderReportPreview() {
  if (!state.analysis) return;
  const report = buildReport({
    track: state.track,
    analysis: state.analysis,
    music: state.music,
    mix: state.mix,
    decision: state.decision ? {
      profileId: state.profileId, intensity: Number($('intensity').value),
      firedRules: state.decision.firedRules, log: state.decision.log, suggestions: [],
    } : null,
    qa: state.master?.qa || state.qaInput,
    exportInfo: state.exportInfo,
  });
  state.report = report;
  const md = reportToMarkdown(report);
  state.reportMd = md;
  $('reportPreview').textContent = md.slice(0, 4000) + (md.length > 4000 ? '\n\n… (vollständiger Bericht im Export)' : '');
}

/* ═══════════════════════════════════════════════════════════ Export ═════ */

async function doExport() {
  if (!state.audio) return;
  const channels = state.master ? state.master.channels : state.audio.channels;
  const profileId = $('exportProfile').value;
  const profile = { ...EXPORT_PROFILES[profileId] };
  profile.truePeakDb = Number($('expCeiling').value);
  profile.dither = $('expDither').checked;
  if (profileId === 'custom') {
    const rateSel = $('expRate').value;
    profile.sampleRate = rateSel === 'original' ? 'original' : Number(rateSel);
    profile.bitDepth = Number($('expBits').value);
  }
  // Ziel-Lautheit: das Exportprofil definiert seinen eigenen Zielwert
  // (Streaming/CD/HiRes). Nur im Custom-Profil gilt der Studio-Regler.
  if (profileId === 'custom') profile.lufsTarget = Number($('targetLufsStudio').value);

  try {
    setBusy(true, 'Export läuft …');
    await nextFrame();
    const res = await renderExport(channels, state.audio.sampleRate, {
      profileId, profile,
      sourceSampleRate: state.audio.sampleRate,
      sourceBitDepth: state.track.bitDepth ?? 32,
      normalize: $('expNormalize').checked,
      onProgress: (p) => setBusy(true, `Export: ${p.phase} (${Math.round(p.progress * 100)} %)`),
    });
    const filename = exportFileName(state.track.name, profileId, res.sampleRate, res.bitDepth);
    downloadBuffer(res.buffer, filename);
    state.exportInfo = {
      filename, sampleRate: res.sampleRate, bitDepth: res.bitDepth,
      lufs: res.analysisAfter.loudness.integratedLufs,
      truePeak: res.analysisAfter.peaks.truePeakDb,
      appliedGainDb: res.appliedGainDb, ditherApplied: res.ditherApplied, qa: res.qa.overall,
    };
    const iq = res.integrity;
    $('exportResult').innerHTML = `
      <div class="result-block">
        <h4>Export abgeschlossen</h4>
        <div class="fact-grid">
          <div class="fact"><div class="fact-label">Datei</div><div class="fact-value" style="font-size:11px">${filename}</div></div>
          <div class="fact"><div class="fact-label">Format</div><div class="fact-value">${res.bitDepth === 32 ? '32-bit Float' : res.bitDepth + '-bit PCM'} / ${res.sampleRate} Hz</div></div>
          <div class="fact"><div class="fact-label">Integrated</div><div class="fact-value">${fmt(res.analysisAfter.loudness.integratedLufs, 1)} LUFS</div></div>
          <div class="fact"><div class="fact-label">Lautheitsziel</div><div class="fact-value">${res.profile.lufsTarget} LUFS</div></div>
          <div class="fact"><div class="fact-label">True Peak</div><div class="fact-value">${fmt(res.analysisAfter.peaks.truePeakDb, 2)} dBTP</div></div>
          <div class="fact"><div class="fact-label">Loudness-Gain</div><div class="fact-value">${res.appliedGainDb >= 0 ? '+' : ''}${res.appliedGainDb.toFixed(1)} dB</div></div>
          <div class="fact"><div class="fact-label">Dither</div><div class="fact-value">${res.ditherApplied ? 'TPDF angewendet' : 'nicht nötig'}</div></div>
        </div>
        <div style="margin-top:10px">
          <div class="qa-banner ${res.qa.overall.toLowerCase()}">Export-QA: ${res.qa.overall}</div>
          <div class="qa-list">${res.qa.checks.map((c) => `
            <div class="qa-row qa-${c.status.toLowerCase()}"><span class="qa-dot"></span>
            <span><span class="qa-label">${c.label}</span><span class="qa-reason">${c.reason}</span></span>
            <span class="qa-value">${c.value}</span></div>`).join('')}</div>
          <div class="qa-banner ${iq.overall.toLowerCase()}" style="margin-top:8px">Export-Integrität: ${iq.overall}</div>
          <div class="qa-list">${iq.checks.map((c) => `
            <div class="qa-row qa-${c.status.toLowerCase()}"><span class="qa-dot"></span>
            <span><span class="qa-label">${c.label}</span><span class="qa-reason">${c.reason}</span></span>
            <span class="qa-value">${c.value}</span></div>`).join('')}</div>
        </div>
      </div>`;
    renderReportPreview();
    setBusy(false);
    toast(`Export: ${filename}`);
  } catch (err) {
    console.error(err);
    setBusy(false);
    toast(`Export fehlgeschlagen: ${err.message}`, true);
  }
}

/* ══════════════════════════════════════════════════════ Projekte ════════ */

async function renderProjects() {
  const host = $('projectList');
  try {
    const projects = await listProjects();
    host.innerHTML = projects.length ? projects.map((p) => `
      <div class="list-item">
        <div class="li-main">
          <div class="li-title">${p.name || 'Unbenannt'}</div>
          <div class="li-sub">${p.trackName || '—'} · ${new Date(p.savedAt).toLocaleString('de-DE')} · ${p.masterProfile || 'kein Master'}</div>
        </div>
        <button class="btn btn-sm" data-load="${p.id}">Laden</button>
        <button class="btn btn-sm btn-ghost" data-del="${p.id}">Löschen</button>
      </div>`).join('') : '<p class="fineprint">Noch keine Projekte gespeichert. Importiere eine Datei und klicke im Studio auf „Projekt speichern“.</p>';
    host.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      await deleteProject(b.dataset.del);
      toast('Projekt gelöscht');
      renderProjects();
    }));
    host.querySelectorAll('[data-load]').forEach((b) => b.addEventListener('click', async () => {
      const p = projects.find((x) => x.id === b.dataset.load);
      if (!p) return;
      state.profileId = p.masterProfile || 'neutral';
      state.profile = p.profile || structuredClone(PROFILES[state.profileId]);
      toast(`Projekt „${p.name}“ geladen — Audio muss erneut importiert werden (kein Voll-PCM in der DB)${p.embeddedAudio ? ' bzw. eingebettetes Audio vorhanden' : ''}.`);
      showView('studio');
    }));
  } catch (err) {
    host.innerHTML = `<p class="fineprint">Projekte konnten nicht geladen werden: ${err.message}</p>`;
  }
  renderStorage();
}

async function renderStorage() {
  const s = await storageStatus();
  $('storageInfo').innerHTML = [
    ['Belegt (Browser)', s.usageBytes !== null ? fmtBytes(s.usageBytes) : 'nicht verfügbar', ''],
    ['Quota', s.quotaBytes !== null ? fmtBytes(s.quotaBytes) : '—', ''],
    ['Persistent', s.persisted ? 'ja' : 'nein', 'vor automatischer Löschung geschützt'],
    ['Projekte', `${s.breakdown.projects ?? 0}`, ''],
    ['Presets', `${s.breakdown.presets ?? 0}`, ''],
    ['Eingebettetes Audio', `${s.breakdown.embeddedAudio ?? 0}`, s.dbUsageBytes ? fmtBytes(s.dbUsageBytes) : '—'],
  ].map(([l, v, h]) => `<div class="fact"><div class="fact-label">${l}</div><div class="fact-value">${v}</div><div class="fact-hint">${h}</div></div>`).join('');
}

async function saveCurrentProject() {
  if (!state.audio) return;
  try {
    const proj = {
      name: `${state.track.name} — ${new Date().toLocaleDateString('de-DE')}`,
      trackName: state.track.name,
      masterProfile: state.master?.profileId || null,
      profile: state.profile,
      intensity: Number($('intensity').value),
      targetLufs: Number($('targetLufsStudio').value),
      trackMeta: state.track,
      analysisSnapshot: {
        lufs: state.analysis.loudness.integratedLufs,
        truePeak: state.analysis.peaks.truePeakDb,
        lra: state.analysis.loudness.lraLu,
        crest: state.analysis.dynamics.crestDb,
        bands: state.analysis.spectrum.bands.map((b) => ({ id: b.id, ratio: b.ratio })),
      },
      masterSnapshot: state.master ? {
        lufs: state.master.analysis.loudness.integratedLufs,
        truePeak: state.master.analysis.peaks.truePeakDb,
        qa: state.master.qa.overall,
      } : null,
      decisionLog: state.decision?.log ?? [],
      embeddedAudio: false,
    };
    const saved = await saveProject(proj);
    toast(`Projekt gespeichert: ${saved.name}`);
    renderProjects();
  } catch (err) {
    toast(`Speichern fehlgeschlagen: ${err.message}`, true);
  }
}

/* ════════════════════════════════════════════════════════ Presets ═══════ */

async function renderPresets() {
  const host = $('presetList');
  try {
    const presets = await listPresets();
    host.innerHTML = presets.length ? presets.map((p) => `
      <div class="list-item">
        <div class="li-main">
          <div class="li-title">${p.name}</div>
          <div class="li-sub">Basis: ${p.baseProfile || '—'} · ${new Date(p.savedAt).toLocaleDateString('de-DE')}</div>
        </div>
        <button class="btn btn-sm" data-apply="${p.id}">Anwenden</button>
        <button class="btn btn-sm btn-ghost" data-pdel="${p.id}">Löschen</button>
      </div>`).join('') : '<p class="fineprint">Noch keine Presets gespeichert.</p>';
    host.querySelectorAll('[data-apply]').forEach((b) => b.addEventListener('click', () => {
      const p = presets.find((x) => x.id === b.dataset.apply);
      if (!p?.profile) return;
      state.profile = structuredClone(p.profile);
      state.profileId = p.baseProfile || state.profileId;
      renderChain();
      toast(`Preset „${p.name}“ angewendet`);
      showView('mastering');
    }));
    host.querySelectorAll('[data-pdel]').forEach((b) => b.addEventListener('click', async () => {
      await deletePreset(b.dataset.pdel);
      toast('Preset gelöscht');
      renderPresets();
    }));
  } catch (err) {
    host.innerHTML = `<p class="fineprint">Presets konnten nicht geladen werden: ${err.message}</p>`;
  }
}

/* ══════════════════════════════════════════════════════ Einstellungen ═══ */

function renderSettings() {
  if (!state.settings) return;
  const s = state.settings;
  $('setExportProfile').value = s.exportProfile || 'streaming';
  $('setLufs').value = s.targetLufs ?? -14;
  $('setCeiling').value = s.truePeakDb ?? -1;
  $('setDither').checked = s.dither !== false;
  $('setAbMatch').checked = s.abLoudnessMatch !== false;
  $('setMusicAuto').checked = s.autoAnalyzeMusic !== false;
  $('targetLufsStudio').value = s.targetLufs ?? -14;
  $('targetLufsOut').textContent = `${(s.targetLufs ?? -14).toFixed(1)} LUFS`;
  $('exportProfile').value = s.exportProfile || 'streaming';
  $('expCeiling').value = Number(s.truePeakDb ?? -1).toFixed(1);
  $('expDither').checked = s.dither !== false;
  synthExportNote();
}

async function persistSettings() {
  state.settings = await saveSettings({
    // tutorialProgress NICHT mitschreiben: saveSettings mergt, aber ein
    // explizites Feld hier würde den gespeicherten Fortschritt überschreiben.
    exportProfile: $('setExportProfile').value,
    targetLufs: Number($('setLufs').value),
    truePeakDb: Number($('setCeiling').value),
    dither: $('setDither').checked,
    abLoudnessMatch: $('setAbMatch').checked,
    autoAnalyzeMusic: $('setMusicAuto').checked,
  });
  $('settingsStatus').textContent = 'Einstellungen gespeichert.';
  setTimeout(() => { $('settingsStatus').textContent = ''; }, 2500);
  $('abMatch').checked = state.settings.abLoudnessMatch !== false;
  synthExportNote();
}

/* ══════════════════════════════════════════════════════════ Lernmodus ══ */

let tutorial = null;

/**
 * Startet den Lernmodus. Der Fortschritt liegt in den Einstellungen
 * (IndexedDB), damit er einen Reload überlebt — ohne dass Audiodaten
 * gespeichert werden.
 */
function renderTutorial() {
  if (tutorial) { tutorial.render(); return; }
  tutorial = createTutorial($('tutorialRoot'), {
    store: {
      get: () => state.settings,
      set: async (patch) => {
        try {
          state.settings = await saveSettings(patch);
        } catch { /* Fortschritt ist Komfort */ }
      },
    },
    onPlay: (channels, sampleRate) => {
      // Hörprobe geht in denselben Player wie das Mastering — keine zweite
      // Audio-Pipeline, keine zweite Lautstärkekalibrierung.
      try {
        player.setAudio(channels, sampleRate);
        state.source = 'original';
        player.play(0);
        $('playBtn').textContent = '❚❚';
        toast('Hörprobe läuft — im Studio-Tab ist dieselbe Wiedergabe sichtbar');
      } catch (err) {
        toast(`Wiedergabe nicht möglich: ${err.message}`, true);
      }
    },
    toast,
  });
  tutorial.start();
}

/* ══════════════════════════════════════════════════════ Export-Hinweise ══ */

function synthExportNote() {
  const id = $('exportProfile').value;
  const prof = EXPORT_PROFILES[id];
  const noteEl = $('exportNote');
  if (!prof) return;
  $('customExportFields').hidden = id !== 'custom';
  const rate = id === 'custom' ? $('expRate').value : prof.sampleRate;
  const bits = id === 'custom' ? Number($('expBits').value) : prof.bitDepth;
  const needD = ditherNeeded(state.track?.bitDepth ?? 32, bits) && $('expDither').checked;
  noteEl.innerHTML = `${prof.description}<br>
    <span style="color:var(--text-2)">${prof.note}</span><br>
    Ziel: ${prof.lufsTarget ?? Number($('targetLufsStudio').value)} LUFS · Decke ${Number($('expCeiling').value).toFixed(1)} dBTP ·
    ${rate === 'original' ? `Original (${state.track?.sampleRate ?? '—'} Hz)` : rate + ' Hz'} · ${bits === 32 ? '32-bit Float' : bits + '-bit PCM'} ·
    Dither: ${bits === 32 ? 'nicht anwendbar (Float)' : needD ? 'TPDF aktiv' : 'keine Bit-Reduktion → aus'}`;
}

/* ════════════════════════════════════════════════════════ Playback-UI ═══ */

function wireTransport() {
  $('playBtn').addEventListener('click', () => {
    if (!state.audio) return;
    player.toggle();
    $('playBtn').textContent = player.isPlaying ? '❚❚' : '▶';
  });
  $('stopBtn').addEventListener('click', () => {
    player.stop();
    $('playBtn').textContent = '▶';
    updateTime(0, state.audio?.durationSec || 0);
  });
  player.onTick = (cur, dur) => {
    updateTime(cur, dur);
    const peaks = state.source === 'master' && state.master ? (state.playVariant ? state.variants[state.playVariant]?.peaks : state.master.peaks) : wavePeaks;
    if (state.view === 'studio') drawWaveform($('waveCanvas'), peaks, { progress: dur > 0 ? cur / dur : 0 });
    if (state.view === 'mastering') drawWaveform($('deskWave'), state.source === 'master' && state.master ? state.master.peaks : wavePeaks, { progress: dur > 0 ? cur / dur : 0 });
  };
  player.onEnded = () => { $('playBtn').textContent = '▶'; };

  $('waveCanvas').addEventListener('click', (ev) => {
    if (!state.audio) return;
    player.seek(canvasTimeAt($('waveCanvas'), ev.clientX, player.durationSec || state.audio.durationSec));
  });
  $('deskWave').addEventListener('click', (ev) => {
    if (!state.audio) return;
    player.seek(canvasTimeAt($('deskWave'), ev.clientX, player.durationSec || state.audio.durationSec));
  });

  $('srcOriginal').addEventListener('click', () => {
    if (!state.audio) return;
    state.source = 'original';
    state.playVariant = null;
    const pos = player.currentSec;
    player.setAudio(state.audio.channels, state.audio.sampleRate);
    player.setGainDb(0);
    player.seek(Math.min(pos, player.durationSec - 0.05));
    updateSourceButtons(); renderAB();
    drawWaveform($('waveCanvas'), wavePeaks, { progress: 0 });
  });
  $('srcMaster').addEventListener('click', () => {
    if (!state.master) return;
    state.source = 'master';
    state.playVariant = null;
    const pos = player.currentSec;
    player.setAudio(state.master.channels, state.audio.sampleRate);
    player.setGainDb(0);
    player.seek(Math.min(pos, player.durationSec - 0.05));
    updateSourceButtons(); renderAB();
    drawWaveform($('waveCanvas'), state.master.peaks, { progress: 0 });
  });
  $('abMatch').addEventListener('change', renderAB);
}

/* ═══════════════════════════════════════════════════════════ Wiring ═════ */

function wireGlobal() {
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showView(t.dataset.view)));
  document.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => showView(b.dataset.goto)));

  // Dropzone
  const dz = $('dropzone');
  dz.addEventListener('click', (e) => { if (e.target === dz || e.target.closest('.dz-inner')) { /* Buttons haben eigene Handler */ } });
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('is-over'); }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('is-over'); }));
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer?.files?.[0];
    if (f) handleFile(f, false);
  });
  $('pickFileBtn').addEventListener('click', (e) => { e.stopPropagation(); $('fileInput').click(); });
  $('pickRefBtn').addEventListener('click', (e) => { e.stopPropagation(); $('refInput').click(); });
  $('fileInput').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) handleFile(f, false); e.target.value = ''; });
  $('refInput').addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) handleFile(f, true); e.target.value = ''; });

  // Studio-Steuerung
  $('intensity').addEventListener('input', () => { $('intensityOut').textContent = `${$('intensity').value} %`; });
  $('targetLufsStudio').addEventListener('input', () => { $('targetLufsOut').textContent = `${Number($('targetLufsStudio').value).toFixed(1)} LUFS`; });
  $('profileSelect').addEventListener('change', () => {
    state.profileId = $('profileSelect').value;
    state.profile = structuredClone(PROFILES[state.profileId]);
    renderChain();
  });
  $('masterBtn').addEventListener('click', () => runMastering());
  $('compareBtn').addEventListener('click', () => runAllProfiles());
  $('resetProfileBtn').addEventListener('click', () => {
    state.profile = structuredClone(PROFILES[state.profileId]);
    renderChain();
    toast('Profil auf Standard zurückgesetzt');
  });
  $('applyChainBtn').addEventListener('click', applyManualChain);

  // Export
  $('exportProfile').addEventListener('change', synthExportNote);
  $('expRate').addEventListener('change', synthExportNote);
  $('expBits').addEventListener('change', synthExportNote);
  $('expCeiling').addEventListener('input', synthExportNote);
  $('expDither').addEventListener('change', synthExportNote);
  $('exportBtn').addEventListener('click', doExport);
  $('saveProjectBtn').addEventListener('click', saveCurrentProject);

  // Reference
  $('refPickBtn').addEventListener('click', () => $('refInput').click());
  $('refRunBtn').addEventListener('click', runReferenceMatch);
  $('refApplyBtn').addEventListener('click', () => {
    if (!state.refMatch) return;
    state.profile = structuredClone(state.refMatch.profile);
    renderChain();
    toast('Referenz-Profil übernommen — im Mastering-Desk prüfen und anwenden.');
    showView('mastering');
  });

  // Music
  $('musicRunBtn').addEventListener('click', () => runMusicAnalysis());
  $('reportMdBtn').addEventListener('click', () => {
    if (!state.reportMd) return;
    downloadText(state.reportMd, `${(state.track?.name || 'track').replace(/\.[a-z0-9]+$/i, '')}_analyse.md`, 'text/markdown');
  });
  $('reportJsonBtn').addEventListener('click', () => {
    if (!state.report) return;
    downloadText(JSON.stringify(state.report, null, 2), `${(state.track?.name || 'track').replace(/\.[a-z0-9]+$/i, '')}_analyse.json`, 'application/json');
  });

  // Projects
  $('refreshProjectsBtn').addEventListener('click', renderProjects);
  $('persistBtn').addEventListener('click', async () => {
    const ok = await requestPersistence();
    toast(ok ? 'Persistenter Speicher aktiv' : 'Persistenter Speicher wurde nicht gewährt', !ok);
    renderStorage();
  });
  $('clearAudioBtn').addEventListener('click', async () => {
    const n = await clearEmbeddedAudio();
    toast(`${n} eingebettete Audio-Datensätze gelöscht`);
    renderStorage();
  });
  $('backupBtn').addEventListener('click', async () => {
    try {
      const data = await exportBackup();
      // gzip-komprimiert: Analysen und Protokolle sind JSON mit vielen Zahlen,
      // gzip holt dort typisch 80–90 % heraus. Der Dateiname endet auf .gz,
      // damit das Betriebssystem die Datei richtig behandelt.
      const packed = packProject(data);
      const stamp = new Date().toISOString().slice(0, 10);
      downloadBytes(packed.bytes, `mastering-backup-${stamp}${PROJECT_FILE_EXT}`,
        'application/gzip');
      toast(`Backup gespeichert: ${(packed.rawBytes / 1024).toFixed(0)} kB → `
        + `${(packed.bytes.length / 1024).toFixed(0)} kB (${packed.meta.savedPercent} % kleiner)`);
    } catch (err) {
      toast(`Backup fehlgeschlagen: ${err.message}`, true);
    }
  });

  $('restoreBtn').addEventListener('click', () => $('restoreInput').click());
  $('restoreInput').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = ''; // gleiche Datei erneut wählbar machen
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = unpackProject(bytes);
      if (!parsed.ok) {
        toast(`Backup nicht lesbar: ${parsed.errors[0]}`, true);
        return;
      }
      const count = await importBackup(parsed.project);
      toast(`Backup ${parsed.compressed ? '(gzip) ' : ''}eingelesen: ${count.projects} Projekte, `
        + `${count.presets} Presets`);
      renderProjects();
      renderSettings();
      renderStorage();
    } catch (err) {
      toast(`Backup-Import fehlgeschlagen: ${err.message}`, true);
    }
  });

  // Presets
  $('savePresetBtn').addEventListener('click', async () => {
    const name = $('presetName').value.trim();
    if (!name) { toast('Bitte einen Preset-Namen eingeben.', true); return; }
    if (!state.profile) { toast('Kein Profil geladen.', true); return; }
    await savePreset({ name, profile: state.profile, baseProfile: state.profileId, rules: state.decision?.firedRules ?? [] });
    $('presetName').value = '';
    toast(`Preset gespeichert: ${name}`);
    renderPresets();
  });

  // Settings
  $('saveSettingsBtn').addEventListener('click', persistSettings);
  $('resetAppBtn').addEventListener('click', async () => {
    state.settings = await saveSettings({ targetLufs: -14, truePeakDb: -1, dither: true, abLoudnessMatch: true, autoAnalyzeMusic: true, exportProfile: 'streaming' });
    renderSettings();
    toast('Einstellungen zurückgesetzt');
  });

  // Help-Dialog
  const dlg = $('helpDialog');
  $('helpBtn').addEventListener('click', () => { dlg.showModal(); $('helpBtn').setAttribute('aria-expanded', 'true'); });
  $('helpClose').addEventListener('click', () => { dlg.close(); $('helpBtn').setAttribute('aria-expanded', 'false'); });
  dlg.addEventListener('close', () => $('helpBtn').setAttribute('aria-expanded', 'false'));

  // Keyboard
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea' || e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key.toLowerCase()) {
      case ' ':
        e.preventDefault();
        if (state.audio) { player.toggle(); $('playBtn').textContent = player.isPlaying ? '❚❚' : '▶'; }
        break;
      case 'a':
        if (state.master) {
          if (state.source === 'original') $('srcMaster').click(); else $('srcOriginal').click();
        }
        break;
      case 'm': runMastering(); break;
      case 'e': if (state.audio) showView('studio'); $('exportBtn').focus(); break;
      case 'escape': if (dlg.open) dlg.close(); break;
      default:
        if (/^[1-9]$/.test(e.key)) showView(VIEWS[Number(e.key) - 1]);
    }
  });

  window.addEventListener('resize', debounce(() => {
    if (state.view === 'studio' && state.audio) drawWaveform($('waveCanvas'), wavePeaks, { progress: player.durationSec ? player.currentSec / player.durationSec : 0 });
    if (state.view === 'analyse') renderAnalysis();
    if (state.view === 'mastering') renderMastering();
    if (state.view === 'music') renderMusic();
  }, 220));
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

async function applyManualChain() {
  if (!state.audio || state.busy) return;
  const errors = validateProfile(state.profile);
  if (errors.length) { toast(`Profil ungültig: ${errors[0]}`, true); return; }
  try {
    setBusy(true, 'Manuelle Kette wird ausgeführt …');
    await nextFrame();
    const t0 = performance.now();
    const work = workingCopy(state.audio.channels);
    const specOpts = state.track.durationSec > 120 ? { fftSize: 4096, hop: 8192 } : { fftSize: 2048, hop: 2048 };
    const targetLufsManual = Number($('targetLufsStudio').value);
    const result = runMasteringChain(work, state.audio.sampleRate, state.profile, { targetLufs: targetLufsManual, spectrum: specOpts });
    const elapsed = Math.round(performance.now() - t0);
    setBusy(true, 'Ausgangsanalyse & QA …');
    await nextFrame();
    const mAnalysis = result.analysis;
    const mQa = runQa(mAnalysis, { lufs: targetLufsManual, truePeakDb: state.settings?.truePeakDb ?? -1 });
    const manualLog = [{ rule: 'MANUAL', before: 'manuelle Bearbeitung', after: 'Kette ausgeführt', justification: 'Parameter wurden manuell gesetzt; keine automatische Regelentscheidung.' }];
    if (result.correction?.log) manualLog.push(result.correction.log);
    const master = {
      profileId: state.profileId, intensity: Number($('intensity').value),
      profile: structuredClone(state.profile),
      channels: result.channels, analysis: mAnalysis, qa: mQa,
      decision: { profile: state.profile, log: manualLog, firedRules: ['MANUAL'] },
      stages: result.stages, gainReductionDb: result.gainReductionDb,
      elapsedMs: elapsed, peaks: computeWaveformPeaks(result.channels, 1400),
    };
    state.master = master;
    state.variants[state.profileId] = master;
    state.decision = master.decision;
    state.source = 'master';
    player.setAudio(master.channels, state.audio.sampleRate);
    $('exportBtn').disabled = false;
    $('srcMaster').disabled = false;
    setBusy(false);
    $('chainStatus').textContent = `Kette ausgeführt · ${elapsed} ms · QA ${mQa.overall}`;
    renderMastering(); renderAB(); renderAnalysis(); updateSourceButtons();
    toast(`Kette ausgeführt (${elapsed} ms) — QA: ${mQa.overall}`, mQa.overall === 'FAIL');
  } catch (err) {
    console.error(err);
    setBusy(false);
    toast(`Verarbeitung fehlgeschlagen: ${err.message}`, true);
  }
}

/* ══════════════════════════════════════════════════════════ PWA ═════════ */

let installPrompt = null;

function wirePwa() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch((err) => {
        console.warn('Service Worker-Registrierung fehlgeschlagen:', err.message);
      });
    });
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    $('installBtn').hidden = false;
  });
  $('installBtn').addEventListener('click', async () => {
    if (!installPrompt) { toast('Installation über das Browser-Menü möglich.'); return; }
    installPrompt.prompt();
    const res = await installPrompt.userChoice;
    if (res.outcome === 'accepted') toast('App wird installiert');
    installPrompt = null;
    $('installBtn').hidden = true;
  });
  const setOffline = () => { $('offlineBadge').hidden = navigator.onLine; };
  window.addEventListener('online', setOffline);
  window.addEventListener('offline', setOffline);
  setOffline();

  if (!browserDecoderAvailable()) {
    console.warn('Kein decodeAudioData verfügbar — nur WAV-Import möglich.');
  }
}

/* ══════════════════════════════════════════════════════════ Init ════════ */

async function init() {
  try {
    state.settings = await loadSettings();
  } catch {
    state.settings = { targetLufs: -14, truePeakDb: -1, abLoudnessMatch: true, autoAnalyzeMusic: true, exportProfile: 'streaming' };
  }
  state.profile = structuredClone(PROFILES.neutral);
  // Standard-Exportprofil aus den Einstellungen anwenden
  if (state.settings?.exportProfile) $('exportProfile').value = state.settings.exportProfile;
  $('expDither').checked = state.settings?.dither !== false;
  $('expCeiling').value = Number(state.settings?.truePeakDb ?? -1).toFixed(1);
  wireGlobal();
  wireTransport();
  wirePwa();
  renderSettings();
  $('abMatch').checked = state.settings.abLoudnessMatch !== false;
  $('targetLufsStudio').value = state.settings.targetLufs ?? -14;
  $('targetLufsOut').textContent = `${Number(state.settings.targetLufs ?? -14).toFixed(1)} LUFS`;
  synthExportNote();
  renderChain();
  renderProjects();
  renderPresets();

  // Regelübersicht in der Konsole dokumentierbar (Debug/Transparenz)
  console.info(`[Mastering] ${RULES.length} dokumentierte Regeln aktiv:`, RULES.map((r) => `${r.id} (Prio ${r.priority})`).join(', '));
  console.info('[Mastering] Alle Verarbeitung lokal, deterministisch, ohne KI/ML.');
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

// Für Tests / Debug im Browser
if (typeof window !== 'undefined') {
  window.__mastering = { state, player, runMastering, runMusicAnalysis, doExport, analyzeAudio, analyzeMusic, runDecisionEngine, referenceMatch, processChain, analyzeMixProblems, runQa };
}
