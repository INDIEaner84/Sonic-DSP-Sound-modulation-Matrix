/* ============================================================================
 * Indieaner Mastering Studio — Export Engine
 * ----------------------------------------------------------------------------
 * Exportiert WAV 16/24-bit PCM oder 32-bit Float bei Original-/44,1-/48-/96-kHz.
 * - Resampling mit Sinc-Interpolation + Anti-Alias-Bandbegrenzung
 * - TPDF-Dither NUR bei tatsächlicher PCM-Bit-Tiefenreduktion
 * - optionales Loudness-Ziel: Gain-Anpassung + erneutes Limiting vor Export
 * - abschließende QA (true peak, Länge, Integrität) als Teil des Exports
 *
 * Exportprofile sind konfigurierbare Qualitätsprofile — keine behaupteten
 * Normen. Werte sind dokumentiert und vom Nutzer änderbar.
 * ========================================================================== */

import { resampleChannel, processLimiter, quantize, clamp, dbToGain, midSideRatioDb, sanitizeChannels } from './dsp-core.js';
import { encodeWav, decodeWav } from './wav.js';
import { analyzeAudio } from './analysis.js';
import { runQa, checkExportIntegrity } from './qa.js';

/** Dokumentierte Standard-Exportprofile (alle Werte veränderbar). */
export const EXPORT_PROFILES = {
  streaming: {
    id: 'streaming',
    label: 'Streaming (Qualitätsprofil)',
    description: 'Breit kompatibles Profil für Streaming-Plattformen. Kein verbindlicher Plattform-Standard — Zielwerte sind Konventionen.',
    lufsTarget: -14, truePeakDb: -1.0, sampleRate: 44100, bitDepth: 24, dither: true,
    note: 'Konvention vieler Streaming-Dienste: ca. −14 LUFS, ≤ −1 dBTP. Dienste normalisieren selbst — höhere Lautheit bringt keinen Vorteil.',
  },
  cd: {
    id: 'cd',
    label: 'CD (16-bit / 44,1 kHz)',
    description: 'Red-Book-kompatibel: 44,1 kHz, 16-bit PCM, kein Sample über 0 dBFS.',
    lufsTarget: -12, truePeakDb: -0.3, sampleRate: 44100, bitDepth: 16, dither: true,
    note: 'Dither ist bei 16-bit Pflicht, wenn von höherer Bittiefe reduziert wird.',
  },
  hires: {
    id: 'hires',
    label: 'High Resolution (96 kHz / 24-bit)',
    description: 'Hohe Abtastrate für Archiv/High-Res-Distribution. Bit-Tiefe 24-bit PCM.',
    lufsTarget: -14, truePeakDb: -1.0, sampleRate: 96000, bitDepth: 24, dither: true,
    note: 'Höhere Sample-Rate verbessert nicht automatisch die Klangqualität — nur sinnvoll bei hochauflösendem Ausgangsmaterial.',
  },
  custom: {
    id: 'custom',
    label: 'Custom',
    description: 'Eigene Zielwerte: Integrated LUFS, True-Peak-Decke, Sample-Rate, Bit-Tiefe.',
    lufsTarget: -14, truePeakDb: -1.0, sampleRate: 'original', bitDepth: 24, dither: true,
    note: 'Frei konfigurierbar. QA prüft gegen die hier gesetzten Werte.',
  },
};

export const SAMPLE_RATES = ['original', 44100, 48000, 96000];
export const BIT_DEPTHS = [16, 24, 32];

/** Validiert ein Exportprofil; liefert Fehlerliste (leer = ok). */
export function validateExportProfile(profile, sourceSampleRate, sourceBitDepth) {
  const errors = [];
  if (![16, 24, 32].includes(profile.bitDepth)) errors.push(`Bit-Tiefe ${profile.bitDepth} nicht unterstützt (16/24/32).`);
  if (profile.sampleRate !== 'original' && !SAMPLE_RATES.includes(profile.sampleRate)) {
    errors.push(`Sample-Rate ${profile.sampleRate} nicht unterstützt.`);
  }
  if (typeof profile.lufsTarget !== 'number' || profile.lufsTarget > 0 || profile.lufsTarget < -30) {
    errors.push('LUFS-Ziel muss zwischen −30 und 0 liegen.');
  }
  if (typeof profile.truePeakDb !== 'number' || profile.truePeakDb > 0 || profile.truePeakDb < -12) {
    errors.push('True-Peak-Decke muss zwischen −12 und 0 dBTP liegen.');
  }
  const targetRate = profile.sampleRate === 'original' ? sourceSampleRate : profile.sampleRate;
  if (targetRate > sourceSampleRate) {
    errors.push(`Upsampling ${sourceSampleRate} → ${targetRate} Hz erzeugt keine zusätzliche Information (erlaubt, aber ohne Qualitätsgewinn).`);
  }
  if (profile.bitDepth >= (sourceBitDepth ?? 32)) {
    // kein Fehler, nur Hinweis: Dither wird nicht angewendet
  }
  return errors;
}

/**
 * Prüft, ob Dither nötig ist: nur bei PCM-Reduktion gegenüber der Quelle.
 */
export function ditherNeeded(sourceBitDepth, targetBitDepth) {
  if (targetBitDepth === 32) return false; // Float: kein Dither
  if (!sourceBitDepth) return true; // unbekannte Quelle (komprimiert) → Float-Intern, Dither sinnvoll
  return targetBitDepth < sourceBitDepth;
}

/**
 * Rendert den Export.
 * `channels` = verarbeitete Master-Kanäle (werden NICHT verändert)
 * `opts`: { profile, sourceSampleRate, sourceBitDepth, normalize (bool), random, onProgress }
 * Gibt { wav, buffer, sampleRate, bitDepth, appliedGainDb, qa, integrity, analysisBefore, analysisAfter } zurück.
 */
export async function renderExport(channels, sourceSampleRate, opts = {}) {
  const profile = { ...EXPORT_PROFILES[opts.profileId || 'streaming'], ...(opts.profile || {}) };
  const onProgress = opts.onProgress || (() => {});
  const targetRate = profile.sampleRate === 'original' ? sourceSampleRate : profile.sampleRate;

  // 1) Arbeitskopie — Original bleibt unverändert
  onProgress({ phase: 'Arbeitskopie', progress: 0.05 });
  let work = channels.map((ch) => new Float32Array(ch));
  const analysisBefore = analyzeAudio(channels, sourceSampleRate, { spectrum: { fftSize: 2048, hop: 4096 } });

  // 2) Loudness-Ziel anfahren (optional, Standard: an)
  let appliedGainDb = 0;
  const normalize = opts.normalize !== false;
  if (normalize && Number.isFinite(profile.lufsTarget)) {
    const lufs = analysisBefore.loudness.integratedLufs;
    if (lufs !== null && Number.isFinite(lufs)) {
      // Begrenzt auf ±12 dB — Export ist keine neue Mischung
      appliedGainDb = clamp(profile.lufsTarget - lufs, -12, 12);
      if (Math.abs(appliedGainDb) > 0.1) {
        const g = dbToGain(appliedGainDb);
        for (const ch of work) for (let i = 0; i < ch.length; i++) {
          const v = ch[i] * g;
          ch[i] = Number.isFinite(v) ? v : 0;
        }
      }
    }
  }
  onProgress({ phase: 'Loudness-Ziel', progress: 0.3 });

  // 3) Limiter erneut anwenden, damit die Decke nach Gain sicher gilt
  processLimiter(work, sourceSampleRate, {
    ceilingDb: profile.truePeakDb,
    lookaheadMs: 2.0,
    releaseMs: 80,
    truePeak: true,
  });
  onProgress({ phase: 'Limiter', progress: 0.55 });

  // 4) Resampling
  if (targetRate !== sourceSampleRate) {
    work = work.map((ch) => resampleChannel(ch, sourceSampleRate, targetRate));
  }
  onProgress({ phase: 'Resampling', progress: 0.7 });

  // 5) Dither nur bei echter PCM-Reduktion
  const needDither = ditherNeeded(opts.sourceBitDepth ?? 32, profile.bitDepth);
  if (profile.bitDepth !== 32 && (needDither && profile.dither !== false)) {
    for (const ch of work) quantize(ch, profile.bitDepth, { dither: true, random: opts.random });
  }
  // Sicherheitsnetz: Quantisierung mit ±1 % Headroom — verhindert, dass
  // Dither-Spitzen beim Rundungsrand auf 1,0 klettern (Inter-Sample-Clipping).
  sanitizeChannels(work);
  onProgress({ phase: 'Quantisierung', progress: 0.85 });

  // 6) Kodieren
  const buffer = encodeWav(work, targetRate, profile.bitDepth, {
    dither: false, // bereits geschehen (encodeWav würde sonst doppelt dittern)
    random: opts.random,
  });
  onProgress({ phase: 'WAV schreiben', progress: 0.95 });

  // 7) QA auf dem tatsächlichen Export (re-decode → Integrität)
  const analysisAfter = analyzeAudio(
    work.map((ch) => ch),
    targetRate,
    { spectrum: { fftSize: 2048, hop: 4096 } },
  );
  const qa = runQa(analysisAfter, { lufs: profile.lufsTarget, truePeakDb: profile.truePeakDb });
  const integrity = checkExportIntegrity(buffer, {
    sampleRate: targetRate,
    frameCount: work[0].length,
    peakDb: analysisAfter.peaks.samplePeakDb,
  }, decodeWav);
  onProgress({ phase: 'QA', progress: 1 });

  return {
    buffer,
    sampleRate: targetRate,
    bitDepth: profile.bitDepth,
    appliedGainDb,
    ditherApplied: profile.bitDepth !== 32 && needDither && profile.dither !== false,
    profile,
    analysisAfter,
    qa,
    integrity,
    midSideDb: midSideRatioDb(work),
  };
}

/** Dateiname für den Export. */
export function exportFileName(trackName, profileId, sampleRate, bitDepth) {
  const base = (trackName || 'master')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/[^\w\-.]+/g, '_')   // keine Leerzeichen/Sonderzeichen im Dateinamen
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '') || 'master';
  const bits = bitDepth === 32 ? '32float' : `${bitDepth}bit`;
  return `${base}_master_${profileId}_${(sampleRate / 1000).toString().replace('.', ',')}kHz_${bits}.wav`;
}

/** Download im Browser auslösen. */
export function downloadBuffer(buffer, filename) {
  if (typeof document === 'undefined') return false;
  const blob = new Blob([buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return true;
}
