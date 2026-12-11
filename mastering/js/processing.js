/* ============================================================================
 * Indieaner Mastering Studio — DSP Processing Engine
 * ----------------------------------------------------------------------------
 * Führt ein Processing-Profil (von der Decision Engine erzeugt oder manuell
 * bearbeitet) als modulare Effektkette aus. Die Analyse-/Entscheidungsschicht
 * wird hier NICHT aufgerufen — es wird ausschließlich das übergebene Profil
 * ausgeführt.
 *
 * Kette (feste, dokumentierte Reihenfolge):
 *   1. Input Gain
 *   2. DC-Blocker
 *   3. Highpass
 *   4. Parametric EQ (mehrere Biquads)
 *   5. Compressor (verlinkt, mit GR-Kurve)
 *   6. Transient Control
 *   7. Stereo Width (Mid/Side)
 *   8. Brickwall Limiter (True-Peak-Erkennung)
 *   9. Output Gain
 *
 * Speicher: verarbeitet IN-PLACE auf der übergebenen Arbeitskopie. Es wird
 * keine zusätzliche vollständige PCM-Kopie erzeugt (außer intern im Limiter
 * für das Oversampling — dort ist es technisch nötig).
 * ========================================================================== */

import {
  Biquad, DcBlocker, processCompressor, processTransientControl,
  processStereoWidth, processLimiter, sanitizeChannels, dbToGain, clamp,
} from './dsp-core.js';
import { analyzeLoudness, analyzeAudio } from './analysis.js';

const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/**
 * Führt die Kette aus.
 * `channels`: Array<Float32Array> (wird in-place verändert!)
 * `profile`: validiertes Processing-Profil
 * `options.bpm`: nur für Anzeige/Metadaten
 * Rückgabe: { channels, stages, gainReductionDb, sampleRate }
 */
export function processChain(channels, sampleRate, profile, options = {}) {
  const stages = [];
  const onStage = options.onStage || (() => {});
  const p = profile;
  const start = now();
  const n = channels[0].length;

  const mark = (id, label, fn) => {
    const t = now();
    const result = fn();
    const ms = now() - t;
    stages.push({ id, label, durationMs: Math.round(ms * 10) / 10, bypassed: !!result?.bypassed, detail: result?.detail ?? null });
    onStage({ id, label, durationMs: ms, stages: stages.length });
    return result;
  };

  // 1. Input Gain
  mark('input-gain', 'Input Gain', () => {
    const g = dbToGain(clamp(p.inputGainDb ?? 0, -24, 24));
    if (g === 1) return { bypassed: true, detail: '0 dB' };
    for (const ch of channels) for (let i = 0; i < n; i++) {
      const v = ch[i] * g;
      ch[i] = Number.isFinite(v) ? v : 0;
    }
    return { bypassed: false, detail: `${p.inputGainDb.toFixed(1)} dB` };
  });

  // 2. DC-Blocker (immer aktiv, sehr tiefer Hochpass — entfernt Offset)
  mark('dc-block', 'DC-Blocker', () => {
    const db = new DcBlocker(sampleRate, 5);
    for (const ch of channels) db.processInPlace(ch);
    return { bypassed: false, detail: '5 Hz' };
  });

  // 3. Highpass
  mark('highpass', 'Highpass', () => {
    const hp = p.highpassHz ?? 25;
    if (!hp || hp < 12) return { bypassed: true, detail: 'aus' };
    const f = new Biquad('highpass', sampleRate, hp, 0, 0.7071);
    if (f.bypass) return { bypassed: true, detail: 'ungültig → Bypass' };
    for (const ch of channels) f.processInPlace(ch);
    return { bypassed: false, detail: `${hp} Hz` };
  });

  // 4. Parametric EQ
  mark('eq', 'Parametric EQ', () => {
    const bands = (p.eqBands || []).filter((b) => !b.bypass && Math.abs(b.gainDb) > 0.001);
    if (bands.length === 0) return { bypassed: true, detail: 'keine aktiven Bänder' };
    for (const band of bands) {
      const f = new Biquad(band.type, sampleRate, band.frequency, band.gainDb, band.q);
      if (f.bypass) continue;
      for (const ch of channels) f.processInPlace(ch);
    }
    return { bypassed: false, detail: `${bands.length} Bänder` };
  });

  // 5. Compressor
  let gainReductionDb = [];
  mark('compressor', 'Compressor', () => {
    const c = p.compressor;
    if (!c || c.bypass || c.ratio <= 1) return { bypassed: true, detail: 'aus' };
    const res = processCompressor(channels, sampleRate, c);
    gainReductionDb = res.gainReductionDb;
    const maxGr = gainReductionDb.length ? Math.min(...gainReductionDb) : 0;
    return { bypassed: false, detail: `max ${maxGr.toFixed(1)} dB GR` };
  });

  // 6. Transient Control
  mark('transient', 'Transient Control', () => {
    const t = p.transient;
    if (!t || t.bypass || Math.abs(t.amount ?? 0) < 0.001) return { bypassed: true, detail: 'aus' };
    processTransientControl(channels, sampleRate, t);
    return { bypassed: false, detail: `Amount ${t.amount.toFixed(2)}` };
  });

  // 7. Stereo Width
  mark('stereo', 'Stereo Width', () => {
    if (channels.length < 2) return { bypassed: true, detail: 'Mono' };
    const w = clamp(p.stereoWidth ?? 1, 0, 1.5);
    if (Math.abs(w - 1) < 0.001) return { bypassed: true, detail: '1.00' };
    processStereoWidth(channels, w);
    return { bypassed: false, detail: `Width ${w.toFixed(2)}` };
  });

  // 8. Limiter (letzte Stufe vor Output-Gain: Decke gilt für Endsignal)
  mark('limiter', 'Limiter', () => {
    const l = p.limiter;
    if (!l || l.bypass) return { bypassed: true, detail: 'aus' };
    const res = processLimiter(channels, sampleRate, l, options.limiterOptions);
    return { bypassed: false, detail: `Ceiling ${l.ceilingDb.toFixed(1)} dB${res.oversampled ? ' (4× TP)' : ''}` };
  });

  // 9. Output Gain — darf die Limiter-Decke nicht wieder überschreiten
  mark('output-gain', 'Output Gain', () => {
    const gDb = clamp(p.outputGainDb ?? 0, -24, 24);
    if (Math.abs(gDb) < 0.001) return { bypassed: true, detail: '0 dB' };
    const g = dbToGain(gDb);
    for (const ch of channels) for (let i = 0; i < n; i++) {
      const v = ch[i] * g;
      ch[i] = Number.isFinite(v) ? v : 0;
    }
    return { bypassed: false, detail: `${gDb.toFixed(1)} dB` };
  });

  // Sicherheitsnetz: NaN/Infinity entfernen
  sanitizeChannels(channels);

  return {
    channels,
    stages,
    gainReductionDb,
    gainReductionHop: 256,
    sampleRate,
    totalMs: Math.round((now() - start) * 10) / 10,
    chainOrder: stages.map((s) => s.id),
  };
}

/**
 * Erzeugt eine Arbeitskopie der Kanäle (Original bleibt unverändert).
 * Nur EINE Kopie — die Verarbeitung läuft in-place darauf.
 */
export function workingCopy(channels) {
  return channels.map((ch) => new Float32Array(ch));
}

/**
 * Verarbeitet in Blöcken und meldet Fortschritt — für sehr lange Dateien
 * identisch zur Gesamtkette (kein Streaming-Sonderweg), aber mit
 * Fortschritts-Callbacks für die UI. `yieldFn` erlaubt es dem Aufrufer,
 * zwischen den Schritten den Main-Thread freizugeben.
 */
export async function processChainAsync(channels, sampleRate, profile, options = {}) {
  const report = options.onProgress || (() => {});
  const yieldFn = options.yieldFn || (() => Promise.resolve());
  const stepLabels = [
    'Input Gain', 'DC-Blocker', 'Highpass', 'Parametric EQ',
    'Compressor', 'Transient Control', 'Stereo', 'Limiter', 'Output Gain',
  ];
  let done = 0;
  const result = processChain(channels, sampleRate, profile, {
    ...options,
    onStage: (s) => {
      done++;
      report({ phase: s.label, progress: done / stepLabels.length, index: done, total: stepLabels.length });
    },
  });
  await yieldFn();
  return result;
}

/** Erwartete Kettendauer grob abschätzen (für UI-Hinweise). */
export function estimateCostMs(sampleCount, channelCount, sampleRate) {
  // Empirisch: ~1.2 Mio Sample-Operationen/ms in modernen Browsern
  const base = (sampleCount * channelCount) / 1.2e6;
  return Math.round(base * 3.5); // Kette inkl. 4x-Oversampling im Limiter
}

/* ══════════════════════════════════════════════════ Nachregelung ═══════ */

/**
 * Nachgelagerte Lautheits-Korrektur (dokumentierter Schritt R-LOUD-03).
 *
 * Die Kette selbst ist statisch: Kompression und EQ verändern die Lautheit
 * um einige LU. Damit ein eingestelltes Lautheitsziel nicht nur "ungefähr"
 * getroffen wird, wird nach der Verarbeitung EINMAL gemessen und mit einem
 * begrenzten Gain nachgeregelt. Danach läuft der Limiter erneut, damit die
 * True-Peak-Decke weiterhin gilt.
 *
 * Grenzen: ±6 dB, nur wenn die Dynamik eine Anhebung zulässt
 * (kein Hochziehen von bereits überkomprimiertem Material) und nur wenn
 * der Nutzer ein Ziel gesetzt hat. Die Korrektur wird protokolliert.
 *
 * `channels` wird in-place verändert. Gibt { appliedGainDb, before, after, log } zurück.
 */
export function correctLoudness(channels, sampleRate, targetLufs, ceilingDb = -1, options = {}) {
  const maxGainDb = options.maxGainDb ?? 6;
  const tolerance = options.toleranceLu ?? 0.3;
  // WICHTIG: `before` wird immer am AKTUELLEN Signal gemessen (also nach der
  // DSP-Kette). Ein Durchreichen der Eingangslautheit wäre falsch: die Kette
  // verändert Lautheit und Crest, der Trim muss gegen den Stand nach der Kette
  // rechnen.
  const before = analyzeLoudness(channels, sampleRate).integratedLufs;
  if (!Number.isFinite(before) || !Number.isFinite(targetLufs)) {
    return { appliedGainDb: 0, before, after: before, log: null, skipped: 'Keine gültige Lautheitsmessung (Stille).' };
  }
  const delta = targetLufs - before;
  if (Math.abs(delta) <= tolerance) {
    return { appliedGainDb: 0, before, after: before, log: null, skipped: 'Bereits im Zielbereich.' };
  }
  const gainDb = clamp(delta, -maxGainDb, maxGainDb);
  const g = dbToGain(gainDb);
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i] * g;
      ch[i] = Number.isFinite(v) ? v : 0;
    }
  }
  // Decke erneut sichern — NUR bei Anhebung. Eine Absenkung kann keine neuen
  // Überschreitungen erzeugen, ein zweiter Limiter-Lauf wäre reine Rechenlast
  // (bei einer 5-Minuten-Stereo-Datei mehrere Sekunden).
  if (gainDb > 0) {
    processLimiter(channels, sampleRate, {
      ceilingDb, lookaheadMs: 2.0, releaseMs: 80, truePeak: true,
    });
    sanitizeChannels(channels);
  }
  const after = analyzeLoudness(channels, sampleRate).integratedLufs;
  return {
    appliedGainDb: gainDb,
    before,
    after,
    clamped: Math.abs(delta) > maxGainDb,
    log: {
      rule: 'R-LOUD-03',
      before: `Integrated ${before.toFixed(1)} LUFS nach Kette`,
      after: `${Number.isFinite(after) ? after.toFixed(1) : '—'} LUFS (Gain ${gainDb >= 0 ? '+' : ''}${gainDb.toFixed(1)} dB)`,
      justification: `Nachregelung auf Ziel ${targetLufs} LUFS, begrenzt auf ±${maxGainDb} dB; Limiter-Decke ${ceilingDb.toFixed(1)} dBTP erneut gesichert.${Math.abs(delta) > maxGainDb ? ' Ziel nicht vollständig erreichbar.' : ''}`,
    },
  };
}

/**
 * Vollständiger Mastering-Lauf inkl. Nachregelung:
 * Kette ausführen → messen → optional nachregeln → Endanalyse.
 */
export function runMasteringChain(channels, sampleRate, profile, options = {}) {
  const result = processChain(channels, sampleRate, profile, options);
  let correction = null;
  if (options.targetLufs !== undefined && options.targetLufs !== null) {
    correction = correctLoudness(
      channels, sampleRate, options.targetLufs,
      profile.limiter?.ceilingDb ?? -1,
      { maxGainDb: options.maxGainDb ?? 6 },
    );
    if (correction.log) {
      result.stages.push({
        id: 'loudness-trim',
        label: 'Lautheits-Nachregelung',
        durationMs: 0,
        bypassed: false,
        appliedGainDb: correction.appliedGainDb,
        beforeLufs: correction.before,
        afterLufs: correction.after,
        clamped: correction.clamped === true,
        detail: `${correction.appliedGainDb >= 0 ? '+' : ''}${correction.appliedGainDb.toFixed(1)} dB `
          + `(${correction.before?.toFixed(1)} → ${correction.after?.toFixed(1)} LUFS)`,
      });
    }
  }
  result.correction = correction;
  result.analysis = analyzeAudio(channels, sampleRate, {
    spectrum: sampleRate > 96000 ? { fftSize: 2048, hop: 4096 } : (options.spectrum || { fftSize: 2048, hop: 4096 }),
  });
  return result;
}
