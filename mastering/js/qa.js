/* ============================================================================
 * Indieaner Mastering Studio — Audio Quality Assurance (QA)
 * ----------------------------------------------------------------------------
 * Nach jeder Verarbeitung wird erneut analysiert und geprüft:
 *   True Peak, Sample Peak, Integrated LUFS, LRA, Clipping, DC-Offset,
 *   Stereo-Korrelation, Mono-Kompatibilität, Kanalbalance, Stille,
 *   NaN/Infinity, Exportintegrität.
 * Status: PASS | WARNING | FAIL — jeder mit Messwert + Begründung.
 * Nicht gemessen = FAIL (niemals "fehlerfrei" behaupten ohne Messung).
 * ========================================================================== */

import { analyzeAudio } from './analysis.js';

/**
 * Führt die QA-Prüfung auf einer Analyse aus.
 * `targets`: { lufs, truePeakDb } — Zielwerte für den Export.
 * Gibt { checks: [...], overall: 'PASS'|'WARNING'|'FAIL', measured: bool }.
 */
export function runQa(analysis, targets = {}) {
  const checks = [];
  const add = (id, label, status, value, reason) => checks.push({ id, label, status, value, reason });

  if (!analysis || !analysis.peaks) {
    add('QA-MEASURE', 'Messung durchgeführt', 'FAIL', '—', 'Keine Messwerte vorhanden — ohne Messung kein PASS möglich.');
    return { checks, overall: 'FAIL', measured: false };
  }

  const tp = analysis.peaks.truePeakDb;
  const ceiling = targets.truePeakDb ?? -1.0;
  if (!Number.isFinite(tp)) add('QA-TP', 'True Peak', 'FAIL', 'nicht gemessen', 'True-Peak-Messung fehlt.');
  else if (tp > ceiling) add('QA-TP', 'True Peak', 'FAIL', `${tp.toFixed(2)} dBTP`, `Über Decke ${ceiling.toFixed(1)} dBTP.`);
  else if (tp > ceiling - 0.5) add('QA-TP', 'True Peak', 'WARNING', `${tp.toFixed(2)} dBTP`, `Knapp unter Decke ${ceiling.toFixed(1)} dBTP (Abstand < 0,5 dB).`);
  else add('QA-TP', 'True Peak', 'PASS', `${tp.toFixed(2)} dBTP`, `Unter Decke ${ceiling.toFixed(1)} dBTP.`);

  const sp = analysis.peaks.samplePeakDb;
  if (!Number.isFinite(sp)) add('QA-SP', 'Sample Peak', 'FAIL', 'nicht gemessen', 'Sample-Peak-Messung fehlt.');
  else if (sp >= -0.05) add('QA-SP', 'Sample Peak', 'FAIL', `${sp.toFixed(2)} dBFS`, 'Nahe 0 dBFS — Clipping-Risiko.');
  else if (sp > -0.5) add('QA-SP', 'Sample Peak', 'WARNING', `${sp.toFixed(2)} dBFS`, 'Sehr hoher Sample Peak.');
  else add('QA-SP', 'Sample Peak', 'PASS', `${sp.toFixed(2)} dBFS`, 'Sicher unter 0 dBFS.');

  if (analysis.peaks.clippedSamples > 0) {
    add('QA-CLIP', 'Clipping', 'FAIL', `${analysis.peaks.clippedSamples} Samples`, 'Samples ≥ 0,999 — digitale Übersteuerung.');
  } else {
    add('QA-CLIP', 'Clipping', 'PASS', '0 Samples', 'Keine Clipping-Samples gefunden.');
  }

  if (analysis.peaks.nonFiniteSamples > 0) {
    add('QA-NAN', 'NaN/Infinity', 'FAIL', `${analysis.peaks.nonFiniteSamples} Samples`, 'Nicht-finite Werte im Signal — DSP-Fehler.');
  } else {
    add('QA-NAN', 'NaN/Infinity', 'PASS', '0 Samples', 'Alle Samples endlich.');
  }

  const lufs = analysis.loudness.integratedLufs;
  if (lufs === null || !Number.isFinite(lufs)) {
    add('QA-LUFS', 'Integrated LUFS', 'FAIL', 'nicht gemessen', 'Lautheitsmessung fehlt — kein PASS ohne Messung.');
  } else if (targets.lufs === undefined || targets.lufs === null) {
    add('QA-LUFS', 'Integrated LUFS', 'WARNING', `${lufs.toFixed(1)} LUFS`, 'Kein Zielwert definiert — Messung ohne Soll.');
  } else {
    // Bewertung der Zielabweichung: eine nicht vollständig erreichte
    // Lautheit ist ein HINWEIS (das Signal lässt sich z. B. wegen True-Peak-
    // Grenzen nicht weiter anheben), kein technischer Defekt. FAIL nur bei
    // grober Verfehlung (> 3 LU) — dann stimmt das Ziel oder die Kette nicht.
    const dev = Math.abs(lufs - targets.lufs);
    if (dev <= 0.5) add('QA-LUFS', 'Integrated LUFS', 'PASS', `${lufs.toFixed(1)} LUFS`, `Im Ziel ${targets.lufs} LUFS (±0,5).`);
    else if (dev <= 3) add('QA-LUFS', 'Integrated LUFS', 'WARNING', `${lufs.toFixed(1)} LUFS`, `Abweichung ${dev.toFixed(1)} LU vom Ziel ${targets.lufs} LUFS — Ziel nicht vollständig erreicht (z. B. durch True-Peak-Grenze).`);
    else add('QA-LUFS', 'Integrated LUFS', 'FAIL', `${lufs.toFixed(1)} LUFS`, `Abweichung ${dev.toFixed(1)} LU vom Ziel ${targets.lufs} LUFS — Ziel deutlich verfehlt.`);
  }

  const dc = analysis.peaks.dcOffsetDb;
  if (!Number.isFinite(dc)) add('QA-DC', 'DC-Offset', 'PASS', '—', 'Kein messbarer DC-Offset (Stille).');
  else if (dc < -60) add('QA-DC', 'DC-Offset', 'PASS', `${dc.toFixed(1)} dB`, 'Unter −60 dB.');
  else if (dc < -40) add('QA-DC', 'DC-Offset', 'WARNING', `${dc.toFixed(1)} dB`, 'Erhöhter DC-Offset — DC-Blocker empfohlen.');
  else add('QA-DC', 'DC-Offset', 'FAIL', `${dc.toFixed(1)} dB`, 'Starker DC-Offset — vor Export korrigieren.');

  if (analysis.stereo.isMono) {
    add('QA-STEREO', 'Stereo-Korrelation', 'PASS', 'Mono', 'Mono-Datei — Korrelation nicht anwendbar.');
  } else {
    const corr = analysis.stereo.correlation;
    if (corr < 0) add('QA-STEREO', 'Stereo-Korrelation', 'FAIL', corr.toFixed(2), 'Negative Korrelation — Phasenprobleme.');
    else if (corr < 0.1) add('QA-STEREO', 'Stereo-Korrelation', 'WARNING', corr.toFixed(2), 'Korrelation kritisch niedrig — Mono-Kompatibilität prüfen.');
    else add('QA-STEREO', 'Stereo-Korrelation', 'PASS', corr.toFixed(2), 'Ausreichende Korrelation.');
  }

  if (!analysis.stereo.isMono) {
    const bal = Math.abs(analysis.stereo.balanceDb);
    if (bal <= 1) add('QA-BAL', 'Kanalbalance', 'PASS', `${analysis.stereo.balanceDb.toFixed(1)} dB`, 'L/R ausgeglichen.');
    else if (bal <= 3) add('QA-BAL', 'Kanalbalance', 'WARNING', `${analysis.stereo.balanceDb.toFixed(1)} dB`, 'Deutliche L/R-Abweichung.');
    else add('QA-BAL', 'Kanalbalance', 'FAIL', `${analysis.stereo.balanceDb.toFixed(1)} dB`, 'Starke Kanal-Unbalance.');
  }

  if (analysis.dynamics.silenceRatio > 0.9) {
    add('QA-SILENCE', 'Signal / Stille', 'FAIL', `${(analysis.dynamics.silenceRatio * 100).toFixed(0)} % Stille`, 'Signal ist praktisch stumm.');
  } else if (analysis.dynamics.silenceRatio > 0.6) {
    add('QA-SILENCE', 'Signal / Stille', 'WARNING', `${(analysis.dynamics.silenceRatio * 100).toFixed(0)} % Stille`, 'Hoher Stille-Anteil — prüfen, ob beabsichtigt.');
  } else {
    add('QA-SILENCE', 'Signal / Stille', 'PASS', `${(analysis.dynamics.silenceRatio * 100).toFixed(0)} % Stille`, 'Signal vorhanden.');
  }

  if (analysis.loudness.lraLu === 0 && analysis.durationSec > 10) {
    add('QA-LRA', 'Loudness Range', 'WARNING', '0 LU', 'Keine messbare Dynamikvariation — möglicherweise überkomprimiert oder eintönig.');
  } else {
    add('QA-LRA', 'Loudness Range', 'PASS', `${analysis.loudness.lraLu.toFixed(1)} LU`, 'Dynamikvariation gemessen.');
  }

  const overall = checks.some((c) => c.status === 'FAIL') ? 'FAIL'
    : checks.some((c) => c.status === 'WARNING') ? 'WARNING' : 'PASS';
  return { checks, overall, measured: true, measuredAt: new Date().toISOString() };
}

/**
 * Prüft die Exportintegrität: WAV-Header, Sample-Anzahl, Re-Decode-Peak.
 * `wavBuffer` = exportierte WAV, `expected`: { sampleRate, frameCount, peakDb }.
 */
export function checkExportIntegrity(wavBuffer, expected, decodeWavFn) {
  const checks = [];
  try {
    const decoded = decodeWavFn(wavBuffer);
    checks.push({ id: 'EXP-HEADER', label: 'WAV-Header', status: 'PASS', value: `${decoded.sampleRate} Hz, ${decoded.bitDepth}-bit`, reason: 'Header lesbar, Format erkannt.' });
    if (decoded.sampleRate !== expected.sampleRate) {
      checks.push({ id: 'EXP-RATE', label: 'Sample-Rate', status: 'FAIL', value: `${decoded.sampleRate} Hz`, reason: `Erwartet ${expected.sampleRate} Hz.` });
    } else {
      checks.push({ id: 'EXP-RATE', label: 'Sample-Rate', status: 'PASS', value: `${decoded.sampleRate} Hz`, reason: 'Stimmt mit Exportziel überein.' });
    }
    if (Math.abs(decoded.frameCount - expected.frameCount) > 2) {
      checks.push({ id: 'EXP-LEN', label: 'Länge', status: 'FAIL', value: `${decoded.frameCount} Frames`, reason: `Erwartet ${expected.frameCount} Frames.` });
    } else {
      checks.push({ id: 'EXP-LEN', label: 'Länge', status: 'PASS', value: `${decoded.frameCount} Frames`, reason: 'Sample-Anzahl stimmt überein.' });
    }
    let peak = 0;
    for (const ch of decoded.channels) for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
    const peakDb = peak > 0 ? 20 * Math.log10(peak) : -Infinity;
    if (Number.isFinite(expected.peakDb) && Math.abs(peakDb - expected.peakDb) > 0.5) {
      checks.push({ id: 'EXP-PEAK', label: 'Re-Decode-Peak', status: 'WARNING', value: `${peakDb.toFixed(2)} dBFS`, reason: `Erwartet ${expected.peakDb.toFixed(2)} dBFS (Quantisierungsdifferenz möglich).` });
    } else {
      checks.push({ id: 'EXP-PEAK', label: 'Re-Decode-Peak', status: 'PASS', value: `${peakDb.toFixed(2)} dBFS`, reason: 'Re-Decode-Peak stimmt überein.' });
    }
  } catch (err) {
    checks.push({ id: 'EXP-HEADER', label: 'WAV-Header', status: 'FAIL', value: '—', reason: `Re-Decode fehlgeschlagen: ${err.message}` });
  }
  const overall = checks.some((c) => c.status === 'FAIL') ? 'FAIL'
    : checks.some((c) => c.status === 'WARNING') ? 'WARNING' : 'PASS';
  return { checks, overall };
}

/** Rendert + analysiert + QA in einem Schritt (für die UI-Pipeline). */
export function qaRenderedAudio(channels, sampleRate, targets) {
  const analysis = analyzeAudio(channels, sampleRate);
  const qa = runQa(analysis, targets);
  return { analysis, qa };
}
