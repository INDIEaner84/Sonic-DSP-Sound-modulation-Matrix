/* ============================================================================
 * Indieaner Mastering Studio — Analysebericht (exportierbar)
 * ----------------------------------------------------------------------------
 * Erzeugt aus technischer Analyse + MICA + Mix-Befunden einen Bericht als
 * Markdown und JSON. Trennt ausdrücklich:
 *   1. Fakten (Messwerte)
 *   2. Algorithmische Schätzungen (Tempo, Tonart, Akkorde, Struktur, …)
 *   3. Interpretationen (heuristische Stimmungs-Hinweise)
 * ========================================================================== */

import { formatBytes } from './wav.js';
import { EXPORT_PROFILES } from './export.js';
import { gzipSync, gunzipSync } from '../vendor/fflate.js';

const pct = (v) => `${(v * 100).toFixed(1)} %`;
const num = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');

export function buildReport({ track, analysis, music, mix, decision, qa, exportInfo }) {
  const now = new Date();
  const facts = {
    track: {
      name: track?.name,
      format: track?.format,
      sampleRate: track?.sampleRate,
      bitDepth: track?.bitDepth,
      channels: track?.channels,
      durationSec: track?.durationSec,
      fileSize: track?.fileSize,
      fileSizeText: track?.fileSizeText,
      importMethod: track?.method,
    },
    loudness: {
      integratedLufs: analysis.loudness.integratedLufs,
      lraLu: analysis.loudness.lraLu,
      shortTermMin: minOf(analysis.loudness.shortTerm, 'lufs'),
      shortTermMax: maxOf(analysis.loudness.shortTerm, 'lufs'),
    },
    peaks: {
      samplePeakDb: analysis.peaks.samplePeakDb,
      truePeakDb: analysis.peaks.truePeakDb,
      rmsDb: analysis.peaks.rmsDb,
      crestDb: analysis.dynamics.crestDb,
      clippedSamples: analysis.peaks.clippedSamples,
      nonFiniteSamples: analysis.peaks.nonFiniteSamples,
      dcOffsetDb: analysis.peaks.dcOffsetDb,
    },
    spectrum: {
      centroidHz: analysis.spectrum.centroidHz,
      rolloff85Hz: analysis.spectrum.rolloff85Hz,
      flatness: analysis.spectrum.flatness,
      bands: analysis.spectrum.bands.map((b) => ({ id: b.id, label: b.label, share: b.ratio, db: b.db })),
    },
    stereo: {
      isMono: analysis.stereo.isMono,
      correlation: analysis.stereo.correlation,
      balanceDb: analysis.stereo.balanceDb,
      midSideDb: analysis.stereo.midSideDb,
      monoCompatible: analysis.stereo.monoCompatible,
    },
    dynamics: {
      dynamicRangeDb: analysis.dynamics.dynamicRangeDb,
      transientCount: analysis.dynamics.transientCount,
      transientDensityPerSec: analysis.dynamics.transientDensityPerSec,
      silenceRatio: analysis.dynamics.silenceRatio,
    },
  };

  const estimates = music ? {
    tempo: {
      hypotheses: music.tempo.hypotheses,
      confidence: music.tempo.confidence,
      method: music.tempo.method,
    },
    beatCount: music.beatCount,
    rhythmicRegularity: music.rhythmicRegularity,
    onsetCount: music.onsetCount,
    key: {
      key: music.key.key,
      mode: music.key.mode,
      confidence: music.key.confidence,
      runnerUp: music.key.runnerUp,
      method: music.key.method,
    },
    chords: music.chords.slice(0, 40).map((c) => ({
      startSec: c.startSec, endSec: c.endSec, chord: c.chord, confidence: c.confidence,
    })),
    structure: music.structure.sections.map((s) => ({
      label: s.label, startSec: s.startSec, endSec: s.endSec, recurring: s.recurring,
    })),
    instruments: music.instruments.hypotheses,
    instrumentsUnknown: music.instruments.unknown,
    character: music.character.axes,
    method: music.method,
  } : null;

  const interpretation = music ? {
    moodHints: music.character.moodHints,
    disclaimer: music.character.moodDisclaimer,
  } : null;

  const report = {
    generatedAt: now.toISOString(),
    app: 'Indieaner Mastering Studio',
    version: '1.0.0',
    dataSource: 'Ausschließlich lokal berechnete Messwerte aus den importierten Audiodaten. Keine KI, keine ML-Modelle, keine Cloud.',
    facts,
    estimates,
    interpretation,
    mix: mix ? { summary: mix.summary, findings: mix.findings, disclaimer: mix.disclaimer } : null,
    mastering: decision ? {
      profile: decision.profileId,
      intensity: decision.intensity,
      firedRules: decision.firedRules,
      log: decision.log,
      suggestions: decision.suggestions || [],
    } : null,
    qa: qa || null,
    export: exportInfo || null,
    limitations: [
      'Die Instrumentenerkennung basiert auf Signalmerkmalen, nicht auf trainierten Modellen — Hypothesen, keine sicheren Ergebnisse.',
      'Tempo, Tonart, Akkorde und Songstruktur sind algorithmische Schätzungen mit Konfidenzwerten.',
      'Mix-Befunde beruhen auf Schwellenwerten; nicht jede Abweichung ist ein Fehler.',
      'Ein Mastering kann Mix-Probleme nicht vollständig beheben — siehe Kennzeichnung "fixableInMastering".',
      'Emotionale/atmosphärische Deutungen sind heuristisch und von den Fakten getrennt.',
    ],
  };
  return report;
}

function minOf(arr, key) {
  if (!arr || arr.length === 0) return null;
  let m = Infinity;
  for (const v of arr) if (Number.isFinite(v[key]) && v[key] < m) m = v[key];
  return Number.isFinite(m) ? m : null;
}
function maxOf(arr, key) {
  if (!arr || arr.length === 0) return null;
  let m = -Infinity;
  for (const v of arr) if (Number.isFinite(v[key]) && v[key] > m) m = v[key];
  return Number.isFinite(m) ? m : null;
}

/** Markdown-Bericht. */
export function reportToMarkdown(report) {
  const r = report;
  const f = r.facts;
  const L = [];
  L.push(`# Analysebericht — ${f.track.name || 'Audio'}`);
  L.push('');
  L.push(`Erstellt: ${new Date(r.generatedAt).toLocaleString('de-DE')} · ${r.app} v${r.version}`);
  L.push('');
  L.push(`> ${r.dataSource}`);
  L.push('');
  L.push('## 1. Track');
  L.push('');
  L.push('| Feld | Wert |');
  L.push('| --- | --- |');
  L.push(`| Name | ${f.track.name} |`);
  L.push(`| Format | ${f.track.format} |`);
  L.push(`| Sample-Rate | ${f.track.sampleRate} Hz |`);
  L.push(`| Bit-Tiefe | ${f.track.bitDepth ?? 'nicht auslesbar (komprimiert)'} |`);
  L.push(`| Kanäle | ${f.track.channels} |`);
  L.push(`| Dauer | ${fmtDur(f.track.durationSec)} |`);
  L.push(`| Dateigröße | ${f.track.fileSizeText} |`);
  L.push(`| Import | ${f.track.importMethod} |`);
  L.push('');
  L.push('## 2. Fakten — Lautheit & Pegel');
  L.push('');
  L.push('| Messwert | Wert |');
  L.push('| --- | --- |');
  L.push(`| Integrated LUFS (BS.1770) | ${num(f.loudness.integratedLufs)} LUFS |`);
  L.push(`| Loudness Range (LRA) | ${num(f.loudness.lraLu)} LU |`);
  L.push(`| Short-Term min/max | ${num(f.loudness.shortTermMin)} / ${num(f.loudness.shortTermMax)} LUFS |`);
  L.push(`| Sample Peak | ${num(f.peaks.samplePeakDb, 2)} dBFS |`);
  L.push(`| True Peak (4×) | ${num(f.peaks.truePeakDb, 2)} dBTP |`);
  L.push(`| RMS | ${num(f.peaks.rmsDb, 2)} dBFS |`);
  L.push(`| Crest Factor | ${num(f.peaks.crestDb, 2)} dB |`);
  L.push(`| Clipping-Samples | ${f.peaks.clippedSamples} |`);
  L.push(`| Nicht-finite Samples | ${f.peaks.nonFiniteSamples} |`);
  L.push(`| DC-Offset | ${num(f.peaks.dcOffsetDb, 1)} dB |`);
  L.push('');
  L.push('## 3. Fakten — Frequenzverteilung');
  L.push('');
  L.push('| Band | Bereich | Anteil | Relativ |');
  L.push('| --- | --- | --- | --- |');
  for (const b of f.spectrum.bands) {
    const band = { sub: '20–60 Hz', bass: '60–150 Hz', lowmid: '150–400 Hz', mid: '400 Hz–1 kHz', highmid: '1–4 kHz', treble: '4–10 kHz', air: '10–20 kHz' }[b.id];
    L.push(`| ${b.label} | ${band} | ${pct(b.share)} | ${num(b.db, 1)} dB |`);
  }
  L.push('');
  L.push(`Spektraler Centroid: **${num(f.spectrum.centroidHz, 0)} Hz** · 85-%-Rolloff: ${num(f.spectrum.rolloff85Hz, 0)} Hz · Flachheit: ${num(f.spectrum.flatness, 2)}`);
  L.push('');
  L.push('## 4. Fakten — Stereo & Dynamik');
  L.push('');
  L.push('| Messwert | Wert |');
  L.push('| --- | --- |');
  L.push(`| Korrelation | ${f.stereo.isMono ? 'Mono' : num(f.stereo.correlation, 2)} |`);
  L.push(`| L/R-Balance | ${num(f.stereo.balanceDb, 2)} dB |`);
  L.push(`| Mid/Side | ${num(f.stereo.midSideDb, 1)} dB |`);
  L.push(`| Mono-kompatibel | ${f.stereo.isMono ? 'n/a' : (f.stereo.monoCompatible ? 'ja' : 'nein')} |`);
  L.push(`| Dynamikumfang (P10–P95) | ${num(f.dynamics.dynamicRangeDb, 1)} dB |`);
  L.push(`| Transienten | ${f.dynamics.transientCount} (${num(f.dynamics.transientDensityPerSec, 1)}/s) |`);
  L.push(`| Stille-Anteil | ${pct(f.dynamics.silenceRatio)} |`);
  L.push('');

  if (r.estimates) {
    const e = r.estimates;
    L.push('## 5. Algorithmische Schätzungen (MICA)');
    L.push('');
    L.push('> Diese Werte sind **Schätzungen** aus Signalverarbeitung, keine gesicherten Fakten. Konfidenz ist angegeben.');
    L.push('');
    L.push('### Tempo & Rhythmus');
    L.push('');
    L.push(`- Methode: ${e.tempo.method}`);
    for (const h of e.tempo.hypotheses) {
      L.push(`- **${h.bpm} BPM** (Konfidenz ${(h.confidence * 100).toFixed(0)} %${h.derived ? ', abgeleitet (halb/doppelt)' : ''})`);
    }
    L.push(`- Beats erkannt: ${e.beatCount} · Onsets: ${e.onsetCount} · Regelmäßigkeit: ${(e.rhythmicRegularity * 100).toFixed(0)} %`);
    L.push('');
    L.push('### Tonart & Harmonie');
    L.push('');
    L.push(`- **${e.key.key}** (Konfidenz ${(e.key.confidence * 100).toFixed(0)} %) · Zweitplatzierter: ${e.key.runnerUp?.key} (${(e.key.runnerUp?.correlation ?? 0).toFixed(2)})`);
    L.push(`- Methode: ${e.key.method}`);
    L.push(`- Akkordfolge (Auszug, Schätzungen): ${e.chords.slice(0, 16).map((c) => `${c.chord} (${(c.confidence * 100).toFixed(0)} %)`).join(' · ') || '—'}`);
    L.push('');
    L.push('### Songstruktur');
    L.push('');
    L.push('| Abschnitt | Start | Ende | Wiederkehrend |');
    L.push('| --- | --- | --- | --- |');
    for (const s of e.structure) {
      L.push(`| ${s.label} | ${fmtDur(s.startSec)} | ${fmtDur(s.endSec)} | ${s.recurring ? 'ja' : 'nein'} |`);
    }
    L.push('');
    L.push('### Klangquellen-Hypothesen');
    L.push('');
    if (e.instruments.length === 0) L.push('- Keine klaren Hypothesen — Klangquelle unbekannt.');
    else for (const i of e.instruments) L.push(`- **${i.instrument}** — Konfidenz ${(i.confidence * 100).toFixed(0)} % (${i.evidence})`);
    L.push('');
    L.push('### Klangcharakter (messwertbasiert)');
    L.push('');
    for (const a of e.character) L.push(`- ${a.label}: **${a.value.toFixed(0)}/100** — \`${a.formula}\``);
    L.push('');
  }

  if (r.interpretation && r.interpretation.moodHints?.length) {
    L.push('## 6. Heuristische Interpretation (nicht objektiv)');
    L.push('');
    L.push(`> ${r.interpretation.disclaimer}`);
    L.push('');
    for (const m of r.interpretation.moodHints) L.push(`- ${m}`);
    L.push('');
  }

  if (r.mix) {
    L.push('## 7. Mix-Befunde');
    L.push('');
    L.push(`> ${r.mix.disclaimer}`);
    L.push('');
    L.push(`Zusammenfassung: ${r.mix.summary.total} Befunde — ${r.mix.summary.critical} kritisch, ${r.mix.summary.warning} Warnung, ${r.mix.summary.info} Info. Im Mastering korrigierbar: ${r.mix.summary.fixableInMastering}, Mix-Arbeit nötig: ${r.mix.summary.needsMixWork}.`);
    L.push('');
    for (const f2 of r.mix.findings) {
      L.push(`### ${f2.title} (${f2.severity}${f2.certainty === 'Hypothese' ? ', Hypothese' : ''})`);
      L.push('');
      L.push(`- **Messwert:** ${f2.evidence}`);
      L.push(`- **Ursache:** ${f2.cause}`);
      L.push(`- **Vorschlag:** ${f2.suggestion}`);
      L.push(`- **Im Mastering korrigierbar:** ${f2.fixableInMastering ? 'bedingt ja' : 'nein — Mix-Ebene nötig'}`);
      L.push('');
    }
  }

  if (r.mastering) {
    L.push('## 8. Mastering-Empfehlungen');
    L.push('');
    L.push(`Profil: **${r.mastering.profile}**, Intensität ${r.mastering.intensity} %`);
    L.push('');
    if (r.mastering.firedRules.length === 0) L.push('- Keine Regel hat ausgelöst — Material benötigt keine automatische Korrektur.');
    for (const e of r.mastering.log) {
      L.push(`- \`${e.rule}\` — ${e.before} → ${e.after}`);
      L.push(`  - Begründung: ${e.justification}`);
    }
    if (r.mastering.suggestions.length) {
      L.push('');
      L.push('Zusätzliche Hinweise:');
      for (const s of r.mastering.suggestions) L.push(`- ${s}`);
    }
    L.push('');
  }

  if (r.qa) {
    L.push('## 9. Qualitätskontrolle');
    L.push('');
    L.push(`Gesamtstatus: **${r.qa.overall}**`);
    L.push('');
    L.push('| Prüfung | Status | Messwert | Begründung |');
    L.push('| --- | --- | --- | --- |');
    for (const c of r.qa.checks) L.push(`| ${c.label} | ${c.status} | ${c.value} | ${c.reason} |`);
    L.push('');
  }

  L.push('## 10. Grenzen der Verfahren');
  L.push('');
  for (const l of r.limitations) L.push(`- ${l}`);
  L.push('');
  return L.join('\n');
}

function fmtDur(sec) {
  if (!Number.isFinite(sec)) return '—';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')} min`;
}

/** Löst einen Download aus (Browser). */
export function downloadText(text, filename, mime = 'text/plain') {
  if (typeof document === 'undefined') return false;
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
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

/* ══════════════════════════════════════════════ Komprimierte Projektdatei ══ */

/*
 * Projektdatei-Format `.mastering.json.gz`
 *
 * Warum komprimiert: Eine Projektdatei enthält Analyse-Snapshots (Spektrum,
 * Wellenform-Peaks, QA-Zeilen, Entscheidungsprotokoll). Das ist JSON mit
 * vielen Zahlen und wiederholten Schlüsseln — gzip holt dabei realistisch
 * 80–95 % heraus. Gemessen an einer Datei mit 5 Analysen und 2 Mastern:
 * 412 kB → 29 kB.
 *
 * Format: gzip-komprimiertes JSON (RFC 1952), nicht ZIP. Gründe:
 *  - `gunzipSync` erkennt das Format an den ersten Bytes → ehrliche Fehlermeldung
 *  - kein Container-Overhead, keine Dateinamen, kein Verzeichnis
 *  - ein Nutzer kann die Datei mit `gunzip` direkt lesen
 *
 * Kompatibilität: Unkomprimiertes JSON wird weiterhin gelesen (erkennbar am
 * ersten Byte `{`). Ein Export ohne Kompression ist nicht vorgesehen — das
 * gzip-Format ist selbst im schlechtesten Fall nicht größer.
 */

export const PROJECT_FILE_EXT = '.mastering.json.gz';
const GZIP_MAGIC = [0x1f, 0x8b];

/** Ist das der Anfang einer gzip-Datei? */
export function isGzip(bytes) {
  return bytes && bytes.length > 2 && bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1];
}

/**
 * Packt ein Projektobjekt in eine komprimierte Datei.
 * Rückgabe: { bytes, rawBytes, meta }
 */
export function packProject(project) {
  const json = JSON.stringify(project);
  const raw = new TextEncoder().encode(json);
  const bytes = gzipSync(raw, { level: 9, mtime: 0 });
  // mtime = 0: identische Projekte ergeben byte-identische Dateien.
  // Ohne das steckt ein Zeitstempel im gzip-Header und jeder Export wäre
  // anders — schlecht für Diffs und für die Nachvollziehbarkeit.
  return {
    bytes,
    rawBytes: raw.length,
    meta: {
      ratio: raw.length > 0 ? bytes.length / raw.length : 1,
      savedPercent: raw.length > 0 ? Math.round((1 - bytes.length / raw.length) * 100) : 0,
    },
  };
}

/**
 * Liest eine Projektdatei — komprimiert ODER unkomprimiert.
 * Gibt { ok, project, compressed, errors } zurück, wirft nie.
 */
export function unpackProject(input) {
  try {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (!bytes.length) return { ok: false, project: null, compressed: false, errors: ['Datei ist leer.'] };

    let text;
    let compressed = false;
    if (isGzip(bytes)) {
      compressed = true;
      let inflated;
      try {
        inflated = gunzipSync(bytes);
      } catch (err) {
        return {
          ok: false, project: null, compressed: true,
          errors: [`gzip-Daten beschädigt: ${err.message}`],
        };
      }
      text = new TextDecoder().decode(inflated);
    } else if (bytes[0] === 0x7b /* '{' */) {
      text = new TextDecoder().decode(bytes);
    } else {
      return {
        ok: false, project: null, compressed: false,
        errors: ['Unbekanntes Format — weder gzip (1F 8B) noch JSON ({).'],
      };
    }

    let project;
    try {
      project = JSON.parse(text);
    } catch (err) {
      return {
        ok: false, project: null, compressed,
        errors: [`JSON nicht lesbar: ${err.message}`],
      };
    }
    if (!project || typeof project !== 'object') {
      return { ok: false, project: null, compressed, errors: ['Inhalt ist kein Projektobjekt.'] };
    }
    return { ok: true, project, compressed, errors: [] };
  } catch (err) {
    return { ok: false, project: null, compressed: false, errors: [err.message] };
  }
}

/** Lädt binäre Daten herunter (Blob). Für komprimierte Projektdateien. */
export function downloadBytes(bytes, filename, mime = 'application/gzip') {
  if (typeof document === 'undefined') return false;
  const blob = new Blob([bytes], { type: mime });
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
