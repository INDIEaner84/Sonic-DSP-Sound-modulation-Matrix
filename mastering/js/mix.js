/* ============================================================================
 * Indieaner Mastering Studio — Mix Intelligence (Problemerkennung)
 * ----------------------------------------------------------------------------
 * Erkennt mögliche Probleme im ursprünglichen Mix (nicht nur im Master):
 * Frequenz-, Dynamik-, Stereo- und technische Befunde. Jeder Befund enthält
 * Messwert, Bereich, Schweregrad, mögliche Ursache, Verbesserungsvorschlag
 * und die Kennzeichnung, ob er im Mastering korrigierbar ist oder eine
 * Bearbeitung der einzelnen Mix-Spuren erfordert.
 *
 * WICHTIG: Ein Mastering-Programm kann einen schlechten Mix nicht vollständig
 * reparieren — diese Unterscheidung ist Teil jedes Befunds.
 * ========================================================================== */

import { clamp } from './dsp-core.js';

/**
 * Analysiert Mix-Probleme aus einer technischen Analyse (+ optional MICA).
 * Gibt { findings: [...], summary } zurück.
 */
export function analyzeMixProblems(analysis, music = null) {
  const findings = [];
  const bands = Object.fromEntries(analysis.spectrum.bands.map((b) => [b.id, b.ratio]));
  const dyn = analysis.dynamics;
  const add = (id, category, severity, title, evidence, cause, suggestion, fixableInMastering, certainty = 'sicher') => {
    findings.push({ id, category, severity, title, evidence, cause, suggestion, fixableInMastering, certainty });
  };

  // --- Frequenzprobleme ---
  if (bands.sub > 0.20) {
    add('MIX-SUB', 'Frequenz', 'warning', 'Übermäßiger Subbass',
      `Sub-Anteil ${(bands.sub * 100).toFixed(0)} % (Schwelle 20 %)`,
      'Zu viel Energie unter 60 Hz — maskiert Bass, verschwendet Headroom, Probleme auf kleinen Lautsprechern.',
      'Low-Shelf-Cut (max −3 dB) oder Highpass im Mastering; nachhaltig: Sub-Anteil im Mix reduzieren.',
      true);
  }
  if (bands.lowmid > 0.32) {
    add('MIX-LOWMID', 'Frequenz', 'warning', 'Low-Mid-Überbetonung / Bassmaskierung',
      `Low-Mid-Anteil ${(bands.lowmid * 100).toFixed(0)} % (Schwelle 32 %)`,
      'Ansammlung 150–400 Hz — Matschigkeit, Maskierung von Bass und Mitten.',
      'Peaking-Cut ~300 Hz im Mastering möglich; sauberer: Instrumente im Mix entzerren.',
      true);
  }
  if (bands.highmid > 0.30) {
    add('MIX-HARSH', 'Frequenz', 'warning', 'Harte obere Mitten',
      `High-Mid-Anteil ${(bands.highmid * 100).toFixed(0)} % (Schwelle 30 %)`,
      'Überbetonung 1–4 kHz — Härte, Nasalität, Hörermüdung.',
      'Peaking-Cut ~3 kHz im Mastering; im Mix: Resonanzen der Einzelspuren suchen.',
      true);
  }
  if (bands.treble + bands.air < 0.06 && analysis.spectrum.centroidHz < 2200) {
    add('MIX-DULL', 'Frequenz', 'info', 'Fehlende Höhen / stumpfes Klangbild',
      `Treble+Air ${(((bands.treble + bands.air)) * 100).toFixed(0)} %, Centroid ${analysis.spectrum.centroidHz.toFixed(0)} Hz`,
      'Wenig Energie oberhalb 4 kHz — dumpfes, geschlossenes Klangbild.',
      'High-Shelf-Boost im Mastering (max +3 dB); im Mix: Höhen-Anteile/Hi-Hats prüfen.',
      true, 'Hypothese');
  }
  if (bands.mid < 0.08 && bands.highmid < 0.08) {
    add('MIX-HOLLOW', 'Frequenz', 'info', 'Fehlende Mitten',
      `Mid+High-Mid ${(((bands.mid + bands.highmid)) * 100).toFixed(0)} %`,
      'Wenig Energie 400 Hz–4 kHz — hohles, dünnes Klangbild.',
      'Im Mastering nur begrenzt korrigierbar (EQ hebt auch Rauschen an) — im Mix Mitten-Instrumente prüfen.',
      false, 'Hypothese');
  }

  // --- Dynamikprobleme ---
  if (dyn.crestDb < 6 && dyn.dynamicRangeDb < 4) {
    add('MIX-OVERCOMP', 'Dynamik', 'warning', 'Übermäßige Kompression',
      `Crest ${dyn.crestDb.toFixed(1)} dB, DR ${dyn.dynamicRangeDb.toFixed(1)} dB`,
      'Dynamik bereits stark reduziert — Transienten flach, Pumping-Risiko.',
      'Im Mastering keine weitere Verdichtung (Regel R-DYN-01); im Mix Kompression der Spuren/Summe reduzieren.',
      false);
  }
  if (analysis.peaks.clippedSamples > 0) {
    add('MIX-CLIP', 'Dynamik', 'critical', 'Clipping im Mix',
      `${analysis.peaks.clippedSamples} Samples ≥ 0,999`,
      'Digitale Übersteuerung — harmonische Verzerrung, nicht reparierbar.',
      'Im Mastering nur Pegel absenkbar; Clipping muss im Mix (vor dem Export) behoben werden.',
      false);
  }
  if (dyn.transientDensityPerSec > 8 && dyn.crestDb > 14) {
    add('MIX-PEAKDENSE', 'Dynamik', 'info', 'Hohe Peak-Dichte / starke Transienten',
      `${dyn.transientDensityPerSec.toFixed(1)} Transienten/s, Crest ${dyn.crestDb.toFixed(1)} dB`,
      'Viele laute Anschläge — Limiter muss stark arbeiten, Lautheit begrenzt.',
      'Im Mastering: Limiter-Decke mit Headroom; im Mix Transienten glätten.',
      true, 'Hypothese');
  }

  // --- Stereo-/Phasenprobleme ---
  if (!analysis.stereo.isMono && analysis.stereo.correlation < 0.1) {
    add('MIX-PHASE', 'Stereo', 'critical', 'Phasenauslöschung / Mono-Inkompatibilität',
      `Korrelation ${analysis.stereo.correlation.toFixed(2)}`,
      'Links/Rechts fast gegenphasig — in Mono droht Auslöschung wichtiger Anteile.',
      'Im Mastering: keine Verbreiterung, ggf. einengen; Ursache im Mix (Polarität/Laufzeiten) suchen.',
      false);
  }
  if (!analysis.stereo.isMono && Math.abs(analysis.stereo.balanceDb) > 3) {
    add('MIX-BALANCE', 'Stereo', 'warning', 'Kanal-Unbalance',
      `Balance ${analysis.stereo.balanceDb.toFixed(1)} dB`,
      'Deutliche L/R-Abweichung — Klangbild verschoben.',
      'Im Mastering korrigierbar (Balance-Ausgleich); im Mix Panorama prüfen.',
      true);
  }
  if (!analysis.stereo.isMono && analysis.stereo.midSideDb > 0) {
    add('MIX-WIDE', 'Stereo', 'info', 'Übermäßige Stereo-Verbreiterung',
      `Mid/Side ${analysis.stereo.midSideDb.toFixed(1)} dB (Side > Mid)`,
      'Mehr Side- als Mid-Energie — Mitte schwach, Mono-Probleme wahrscheinlich.',
      'Im Mastering: Width reduzieren; im Mix Side-Anteile prüfen.',
      true, 'Hypothese');
  }

  // --- Technische Probleme ---
  if (Number.isFinite(analysis.peaks.dcOffsetDb) && analysis.peaks.dcOffsetDb > -40) {
    add('MIX-DC', 'Technik', 'warning', 'DC-Offset',
      `${analysis.peaks.dcOffsetDb.toFixed(1)} dB`,
      'Gleichspannungsanteil — verschwendet Headroom, kann Lautsprecher belasten.',
      'Im Mastering per DC-Blocker/Highpass korrigierbar.',
      true);
  }
  if (analysis.peaks.nonFiniteSamples > 0) {
    add('MIX-NAN', 'Technik', 'critical', 'Nicht-finite Samples (NaN/Infinity)',
      `${analysis.peaks.nonFiniteSamples} Samples`,
      'Defekte Audiodaten oder DSP-Fehler — Datei beschädigt.',
      'Nicht korrigierbar — Originaldatei prüfen/erneut exportieren.',
      false);
  }
  if (dyn.silenceRatio > 0.5) {
    add('MIX-SILENCE', 'Technik', 'warning', 'Unerwartet viel Stille',
      `${(dyn.silenceRatio * 100).toFixed(0)} % Stille-Anteil`,
      'Lange stille Abschnitte — möglicherweise Exportfehler oder unbeabsichtigte Lücken.',
      'Prüfen, ob beabsichtigt; im Mastering nicht "reparierbar".',
      false, 'Hypothese');
  }

  // MICA-Verknüpfung: basslastiger Charakter ist kein Fehler
  if (music && music.character) {
    const bassAxis = music.character.axes.find((a) => a.id === 'bassHeavy');
    if (bassAxis && bassAxis.value > 70 && !findings.some((f) => f.id === 'MIX-SUB')) {
      add('MIX-BASSCHAR', 'Frequenz', 'info', 'Basslastiger Charakter (kein Fehler)',
        `Bass-Achse ${bassAxis.value.toFixed(0)}/100 (MICA)`,
        'Basslastigkeit ist hier musikalischer Charakter, nicht Überbetonung.',
        'Nicht pauschal im Bass absenken (Regel R-MIX-03).',
        true, 'Hypothese');
    }
  }

  const severityRank = { critical: 0, warning: 1, info: 2 };
  findings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  const fixable = findings.filter((f) => f.fixableInMastering).length;
  return {
    findings,
    summary: {
      total: findings.length,
      critical: findings.filter((f) => f.severity === 'critical').length,
      warning: findings.filter((f) => f.severity === 'warning').length,
      info: findings.filter((f) => f.severity === 'info').length,
      fixableInMastering: fixable,
      needsMixWork: findings.length - fixable,
    },
    disclaimer: 'Befunde aus Messwerten mit Schwellen — keine Hörurteile. "Sicher" = Schwelle klar überschritten; "Hypothese" = wahrscheinliche Deutung.',
  };
}
