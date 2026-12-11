/* ============================================================================
 * Indieaner Mastering Studio — Mastering Decision Engine
 * ----------------------------------------------------------------------------
 * Deterministische Regel-Engine (keine KI). Jede Regel hat:
 *   ID, Beschreibung, Auslösebedingung, Priorität, Korrektur, Grenzwerte,
 *   Begründung. Alle Entscheidungen werden protokolliert (Decision Log)
 *   und gegen Vorher-/Nachher-Messwerte geprüft.
 *
 * Grundprinzip: konservativ arbeiten — bei Unsicherheit lieber keine
 * Korrektur. Peak-Sicherheitsregeln haben immer Vorrang vor
 * Lautheitsregeln.
 * ========================================================================== */

import { clamp, dbToGain } from './dsp-core.js';

/* ------------------------------------------------------------- Profile */

/** Profil-Parameter (echte DSP-Werte, kein reiner Lautstärkeregler). */
export const PROFILES = {
  neutral: {
    id: 'neutral', label: 'Neutral',
    description: 'Möglichst geringe Eingriffe, Erhalt der Dynamik, transparente Bearbeitung.',
    inputGainDb: 0, highpassHz: 25, eqBands: [],
    compressor: { thresholdDb: -18, ratio: 1.5, attackMs: 20, releaseMs: 200, kneeDb: 6, makeupDb: 0, bypass: false },
    transient: { amount: 0, bypass: true },
    stereoWidth: 1.0,
    limiter: { ceilingDb: -1.0, lookaheadMs: 1.5, releaseMs: 80, truePeak: true, bypass: false },
    outputGainDb: 0,
  },
  warm: {
    id: 'warm', label: 'Warm',
    description: 'Dezente tonale Verdichtung, kontrollierte Low-Mid-/Höhenbalance, sanfte Dynamik.',
    inputGainDb: 0, highpassHz: 30,
    eqBands: [
      { type: 'lowshelf', frequency: 120, gainDb: 1.5, q: 0.7071, bypass: false },
      { type: 'peaking', frequency: 250, gainDb: 1.0, q: 0.8, bypass: false },
      { type: 'highshelf', frequency: 10000, gainDb: -1.0, q: 0.7071, bypass: false },
    ],
    compressor: { thresholdDb: -20, ratio: 2, attackMs: 30, releaseMs: 250, kneeDb: 8, makeupDb: 1, bypass: false },
    transient: { amount: 0, bypass: true },
    stereoWidth: 1.0,
    limiter: { ceilingDb: -1.0, lookaheadMs: 1.5, releaseMs: 100, truePeak: true, bypass: false },
    outputGainDb: 0,
  },
  powerful: {
    id: 'powerful', label: 'Powerful',
    description: 'Kontrollierte Verdichtung, Transientenmanagement, höhere wahrgenommene Lautheit, True-Peak-Limiting.',
    inputGainDb: 0, highpassHz: 28,
    eqBands: [
      { type: 'lowshelf', frequency: 100, gainDb: 1.0, q: 0.7071, bypass: false },
      { type: 'peaking', frequency: 3000, gainDb: 1.5, q: 0.9, bypass: false },
      { type: 'highshelf', frequency: 8000, gainDb: 1.0, q: 0.7071, bypass: false },
    ],
    compressor: { thresholdDb: -16, ratio: 3, attackMs: 10, releaseMs: 150, kneeDb: 6, makeupDb: 2, bypass: false },
    transient: { amount: 0.25, bypass: false },
    stereoWidth: 1.05,
    limiter: { ceilingDb: -0.8, lookaheadMs: 2.0, releaseMs: 80, truePeak: true, bypass: false },
    outputGainDb: 0,
  },
};

/** Leeres Processing-Profil (Basis für manuelle Bearbeitung). */
export function defaultProfile() {
  return {
    inputGainDb: 0, highpassHz: 25, eqBands: [
      { type: 'peaking', frequency: 1000, gainDb: 0, q: 1, bypass: true },
    ],
    compressor: { thresholdDb: -18, ratio: 2, attackMs: 10, releaseMs: 150, kneeDb: 6, makeupDb: 0, bypass: true },
    transient: { amount: 0, bypass: true },
    stereoWidth: 1.0,
    limiter: { ceilingDb: -1.0, lookaheadMs: 1.5, releaseMs: 80, truePeak: true, bypass: false },
    outputGainDb: 0,
  };
}

/** Validiert ein Processing-Profil (Grenzwerte, endliche Werte). */
export function validateProfile(p) {
  const errors = [];
  const num = (v, lo, hi, name) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) { errors.push(`${name} ist keine endliche Zahl`); return 0; }
    if (v < lo || v > hi) { errors.push(`${name} außerhalb [${lo}, ${hi}]: ${v}`); return clamp(v, lo, hi); }
    return v;
  };
  p.inputGainDb = num(p.inputGainDb, -24, 24, 'Input Gain');
  p.outputGainDb = num(p.outputGainDb, -24, 24, 'Output Gain');
  p.highpassHz = num(p.highpassHz, 10, 200, 'Highpass');
  p.stereoWidth = num(p.stereoWidth, 0, 1.5, 'Stereo Width');
  for (const b of p.eqBands || []) {
    b.frequency = num(b.frequency, 20, 20000, 'EQ-Frequenz');
    b.gainDb = num(b.gainDb, -15, 15, 'EQ-Gain');
    b.q = num(b.q, 0.1, 10, 'EQ-Q');
  }
  const c = p.compressor;
  c.thresholdDb = num(c.thresholdDb, -60, 0, 'Compressor Threshold');
  c.ratio = num(c.ratio, 1, 20, 'Compressor Ratio');
  c.attackMs = num(c.attackMs, 0.1, 200, 'Compressor Attack');
  c.releaseMs = num(c.releaseMs, 10, 2000, 'Compressor Release');
  c.kneeDb = num(c.kneeDb, 0, 40, 'Compressor Knee');
  c.makeupDb = num(c.makeupDb, -24, 24, 'Compressor Makeup');
  const l = p.limiter;
  l.ceilingDb = num(l.ceilingDb, -12, 0, 'Limiter Ceiling');
  l.lookaheadMs = num(l.lookaheadMs, 0, 10, 'Limiter Lookahead');
  l.releaseMs = num(l.releaseMs, 10, 1000, 'Limiter Release');
  p.transient.amount = num(p.transient.amount, -1, 1, 'Transient Amount');
  return errors;
}

/* ------------------------------------------------------------ Regel-Engine */
/*
 * Regeldefinitionen. Priorität: höhere Zahl = wichtiger.
 * Peak-Sicherheit (Prio 90–100) schlägt Lautheit (Prio 40–60).
 * Jede Regel liefert: { fired, action, justification, before, after }
 */

export const RULES = [
  {
    id: 'R-PEAK-01', priority: 100,
    description: 'True Peak kritisch → keine unkontrollierte Gain-Anhebung',
    condition: (m) => m.peaks.truePeakDb > -1.5,
    apply: (m, p, log) => {
      const before = p.inputGainDb;
      p.inputGainDb = Math.min(p.inputGainDb, 0);
      if (m.peaks.truePeakDb > p.limiter.ceilingDb) {
        p.limiter.ceilingDb = Math.max(-3, m.peaks.truePeakDb - 1.5);
      }
      log.push({ rule: 'R-PEAK-01', before: `Input ${before.toFixed(1)} dB`, after: `Input ${p.inputGainDb.toFixed(1)} dB, Ceiling ${p.limiter.ceilingDb.toFixed(1)} dBTP`, justification: `True Peak ${m.peaks.truePeakDb.toFixed(1)} dBTP ist kritisch — Gain-Anhebung blockiert, Limiter-Decke abgesichert.` });
    },
  },
  {
    id: 'R-PEAK-02', priority: 95,
    description: 'Clipping im Original → Limiter-Decke senken, Warnung',
    condition: (m) => m.peaks.clippedSamples > 0,
    apply: (m, p, log) => {
      p.limiter.ceilingDb = Math.min(p.limiter.ceilingDb, -1.5);
      log.push({ rule: 'R-PEAK-02', before: `${m.peaks.clippedSamples} Clipping-Samples`, after: `Ceiling ${p.limiter.ceilingDb.toFixed(1)} dBTP`, justification: 'Original enthält Clipping — Mastering kann das nicht reparieren, verhindert aber weitere Übersteuerung.' });
    },
  },
  {
    id: 'R-LOUD-01', priority: 60,
    description: 'Zu leise + Headroom + Dynamik → kontrollierte Gain-Anhebung',
    condition: (m, ctx) => {
      const target = ctx.targetLufs ?? -14;
      const headroom = ctx.ceilingDb - m.peaks.truePeakDb;
      return m.loudness.integratedLufs !== null
        && m.loudness.integratedLufs < target - 3
        && headroom > 3
        && m.dynamics.dynamicRangeDb > 4;
    },
    apply: (m, p, log, ctx) => {
      const target = ctx.targetLufs ?? -14;
      const deficit = target - m.loudness.integratedLufs;
      const headroom = ctx.ceilingDb - m.peaks.truePeakDb;
      const raise = clamp(Math.min(deficit, headroom - 1.5), 0, 6);
      const before = p.inputGainDb;
      p.inputGainDb = clamp(p.inputGainDb + raise, -24, 24);
      log.push({ rule: 'R-LOUD-01', before: `Integrated ${m.loudness.integratedLufs.toFixed(1)} LUFS, Input ${before.toFixed(1)} dB`, after: `Input ${p.inputGainDb.toFixed(1)} dB (+${raise.toFixed(1)} dB)`, justification: `Ziel ${target} LUFS, Headroom ${headroom.toFixed(1)} dB, Dynamik ${m.dynamics.dynamicRangeDb.toFixed(1)} dB → Anhebung begrenzt auf ${raise.toFixed(1)} dB.` });
    },
  },
  {
    id: 'R-LOUD-02', priority: 55,
    description: 'Zu laut → Input-Gain absenken (Limiter als Schutz, nicht als Lautmacher)',
    condition: (m, ctx) => {
      const target = ctx.targetLufs ?? -14;
      return m.loudness.integratedLufs !== null && m.loudness.integratedLufs > target + 2;
    },
    apply: (m, p, log, ctx) => {
      const target = ctx.targetLufs ?? -14;
      const excess = m.loudness.integratedLufs - target;
      const cut = clamp(excess, 0, 8);
      const before = p.inputGainDb;
      p.inputGainDb = clamp(p.inputGainDb - cut, -24, 24);
      log.push({ rule: 'R-LOUD-02', before: `Integrated ${m.loudness.integratedLufs.toFixed(1)} LUFS`, after: `Input ${p.inputGainDb.toFixed(1)} dB (−${cut.toFixed(1)} dB)`, justification: `Über Ziel ${target} LUFS — Absenkung statt Limiter-Überlastung.` });
    },
  },
  {
    id: 'R-DYN-01', priority: 70,
    description: 'Bereits stark komprimiert (Crest klein) → Kompression reduzieren',
    condition: (m) => m.dynamics.crestDb < 7 && m.dynamics.dynamicRangeDb < 5,
    apply: (m, p, log) => {
      const before = `Ratio ${p.compressor.ratio}:1, Makeup ${p.compressor.makeupDb.toFixed(1)} dB`;
      p.compressor.ratio = Math.min(p.compressor.ratio, 1.5);
      p.compressor.makeupDb = Math.min(p.compressor.makeupDb, 0);
      log.push({ rule: 'R-DYN-01', before, after: `Ratio ${p.compressor.ratio}:1, Makeup ${p.compressor.makeupDb.toFixed(1)} dB`, justification: `Crest nur ${m.dynamics.crestDb.toFixed(1)} dB, DR ${m.dynamics.dynamicRangeDb.toFixed(1)} dB — weitere Verdichtung würde Pumping verstärken.` });
    },
  },
  {
    id: 'R-DYN-02', priority: 65,
    description: 'Sehr dynamisch → nur sanfte Kompression, Transienten erhalten',
    condition: (m) => m.dynamics.dynamicRangeDb > 12,
    apply: (m, p, log) => {
      const before = `Ratio ${p.compressor.ratio}:1, Attack ${p.compressor.attackMs} ms`;
      p.compressor.ratio = Math.min(p.compressor.ratio, 2);
      p.compressor.attackMs = Math.max(p.compressor.attackMs, 20);
      log.push({ rule: 'R-DYN-02', before, after: `Ratio ${p.compressor.ratio}:1, Attack ${p.compressor.attackMs} ms`, justification: `Dynamik ${m.dynamics.dynamicRangeDb.toFixed(1)} dB — sanfte Kompression mit langsamerem Angriff erhält Transienten.` });
    },
  },
  {
    id: 'R-EQ-01', priority: 50,
    description: 'Subbass überbetont → vorsichtiger Low-Shelf-Cut (max −3 dB)',
    condition: (m) => {
      const sub = m.spectrum.bands.find((b) => b.id === 'sub');
      return sub && sub.ratio > 0.18;
    },
    apply: (m, p, log) => {
      const sub = m.spectrum.bands.find((b) => b.id === 'sub');
      const cut = clamp((sub.ratio - 0.18) * 12, 0, 3);
      const band = p.eqBands.find((b) => b.type === 'lowshelf' && b.frequency < 150);
      if (band) band.gainDb = clamp(band.gainDb - cut, -3, 15);
      else p.eqBands.push({ type: 'lowshelf', frequency: 80, gainDb: -cut, q: 0.7071, bypass: false });
      log.push({ rule: 'R-EQ-01', before: `Sub-Anteil ${(sub.ratio * 100).toFixed(0)} %`, after: `Low-Shelf ${(-cut).toFixed(1)} dB @ 80 Hz`, justification: `Subbass-Anteil ${(sub.ratio * 100).toFixed(0)} % über Schwelle (18 %) — vorsichtige Korrektur, kein pauschaler Genre-EQ.` });
    },
  },
  {
    id: 'R-EQ-02', priority: 48,
    description: 'Low-Mid-Überbetonung → Peaking-Cut ~300 Hz (max −2.5 dB)',
    condition: (m) => {
      const lm = m.spectrum.bands.find((b) => b.id === 'lowmid');
      return lm && lm.ratio > 0.30;
    },
    apply: (m, p, log) => {
      const lm = m.spectrum.bands.find((b) => b.id === 'lowmid');
      const cut = clamp((lm.ratio - 0.30) * 10, 0, 2.5);
      p.eqBands.push({ type: 'peaking', frequency: 300, gainDb: -cut, q: 0.9, bypass: false });
      log.push({ rule: 'R-EQ-02', before: `Low-Mid-Anteil ${(lm.ratio * 100).toFixed(0)} %`, after: `Peaking ${(-cut).toFixed(1)} dB @ 300 Hz`, justification: `Low-Mid-Anteil ${(lm.ratio * 100).toFixed(0)} % über Schwelle (30 %) — mögliche Maskierung/Bass-Matsch.` });
    },
  },
  {
    id: 'R-EQ-03', priority: 46,
    description: 'Harte obere Mitten → Peaking-Cut ~3 kHz (max −2 dB)',
    condition: (m) => {
      const hm = m.spectrum.bands.find((b) => b.id === 'highmid');
      return hm && hm.ratio > 0.28;
    },
    apply: (m, p, log) => {
      const hm = m.spectrum.bands.find((b) => b.id === 'highmid');
      const cut = clamp((hm.ratio - 0.28) * 8, 0, 2);
      p.eqBands.push({ type: 'peaking', frequency: 3000, gainDb: -cut, q: 1.2, bypass: false });
      log.push({ rule: 'R-EQ-03', before: `High-Mid-Anteil ${(hm.ratio * 100).toFixed(0)} %`, after: `Peaking ${(-cut).toFixed(1)} dB @ 3 kHz`, justification: `High-Mid-Anteil ${(hm.ratio * 100).toFixed(0)} % — mögliche Härte/Nasalität.` });
    },
  },
  {
    id: 'R-EQ-04', priority: 44,
    description: 'Stumpf (Treble-Defizit) → High-Shelf-Boost (max +3 dB)',
    condition: (m) => {
      const tr = m.spectrum.bands.find((b) => b.id === 'treble');
      const air = m.spectrum.bands.find((b) => b.id === 'air');
      return tr && air && tr.ratio + air.ratio < 0.08 && m.spectrum.centroidHz < 2500;
    },
    apply: (m, p, log) => {
      const tr = m.spectrum.bands.find((b) => b.id === 'treble');
      const air = m.spectrum.bands.find((b) => b.id === 'air');
      const boost = clamp((0.08 - (tr.ratio + air.ratio)) * 30, 0, 3);
      p.eqBands.push({ type: 'highshelf', frequency: 9000, gainDb: boost, q: 0.7071, bypass: false });
      log.push({ rule: 'R-EQ-04', before: `Treble+Air ${(((tr.ratio + air.ratio)) * 100).toFixed(0)} %`, after: `High-Shelf +${boost.toFixed(1)} dB @ 9 kHz`, justification: `Höhen-Anteil unter 8 %, Centroid ${m.spectrum.centroidHz.toFixed(0)} Hz — dezente Öffnung.` });
    },
  },
  {
    id: 'R-ST-01', priority: 80,
    description: 'Stereo-Korrelation kritisch → keine Verbreiterung, ggf. einengen',
    condition: (m) => m.stereo.correlation < 0.2 && !m.stereo.isMono,
    apply: (m, p, log) => {
      const before = `Width ${p.stereoWidth.toFixed(2)}`;
      p.stereoWidth = Math.min(p.stereoWidth, 0.9);
      log.push({ rule: 'R-ST-01', before, after: `Width ${p.stereoWidth.toFixed(2)}`, justification: `Korrelation ${m.stereo.correlation.toFixed(2)} — Verbreiterung würde Phasenauslöschung verstärken. WARNUNG: Mono-Kompatibilität prüfen.` });
    },
  },
  {
    id: 'R-ST-02', priority: 40,
    description: 'Sehr schmales Stereobild + gute Korrelation → sanfte Verbreiterung (max 1.2)',
    condition: (m) => !m.stereo.isMono && m.stereo.correlation > 0.85 && m.stereo.midSideDb < -12,
    apply: (m, p, log) => {
      const before = `Width ${p.stereoWidth.toFixed(2)}`;
      p.stereoWidth = clamp(p.stereoWidth * 1.1, 0, 1.2);
      log.push({ rule: 'R-ST-02', before, after: `Width ${p.stereoWidth.toFixed(2)}`, justification: `Mid/Side ${m.stereo.midSideDb.toFixed(1)} dB, Korrelation ${m.stereo.correlation.toFixed(2)} — sanfte Öffnung ohne aggressive Verbreiterung.` });
    },
  },
  {
    id: 'R-MIX-01', priority: 62,
    description: 'MICA: perkussiv/transientenreich → Transient-Control aus, Angriff langsamer',
    condition: (m, ctx) => ctx.music && ctx.music.character.axes.find((a) => a.id === 'percussive')?.value > 65,
    apply: (m, p, log) => {
      const before = `Transient ${p.transient.amount}, Attack ${p.compressor.attackMs} ms`;
      p.transient.amount = 0; p.transient.bypass = true;
      p.compressor.attackMs = Math.max(p.compressor.attackMs, 15);
      log.push({ rule: 'R-MIX-01', before, after: `Transient aus, Attack ${p.compressor.attackMs} ms`, justification: 'MICA: perkussiver Charakter — Anschlagseigenschaften erhalten, keine zusätzliche Transient-Formung.' });
    },
  },
  {
    id: 'R-MIX-02', priority: 58,
    description: 'MICA: atmosphärisch/flächig → sanfte Dynamik, kein aggressives Limiting',
    condition: (m, ctx) => ctx.music && ctx.music.character.axes.find((a) => a.id === 'percussive')?.value < 30
      && ctx.music.character.axes.find((a) => a.id === 'rhythmic')?.value < 30,
    apply: (m, p, log) => {
      const before = `Ratio ${p.compressor.ratio}:1, Ceiling ${p.limiter.ceilingDb.toFixed(1)} dBTP`;
      p.compressor.ratio = Math.min(p.compressor.ratio, 1.8);
      p.limiter.ceilingDb = Math.min(p.limiter.ceilingDb, -1.2);
      log.push({ rule: 'R-MIX-02', before, after: `Ratio ${p.compressor.ratio}:1, Ceiling ${p.limiter.ceilingDb.toFixed(1)} dBTP`, justification: 'MICA: flächig/atmosphärisch — räumliche Wirkung durch aggressive Dynamikbearbeitung nicht gefährden.' });
    },
  },
  {
    id: 'R-MIX-03', priority: 57,
    description: 'MICA: basslastig → kein pauschaler Bass-Cut (nur R-EQ-01 bei Überbetonung)',
    condition: (m, ctx) => ctx.music && ctx.music.character.axes.find((a) => a.id === 'bassHeavy')?.value > 70,
    apply: (m, p, log) => {
      log.push({ rule: 'R-MIX-03', before: 'Basslastiger Charakter (MICA)', after: 'Keine pauschale Bass-Absenkung', justification: 'Basslastigkeit ist hier Charakter, nicht Fehler — nur bei echter Überbetonung (R-EQ-01) korrigieren.' });
    },
  },
];

/**
 * Wertet alle Regeln aus, ohne das Profil zu verändern.
 * Liefert pro Regel: { id, priority, description, triggered, evaluatedAt }.
 * Dient der Dokumentation ("Regel-Testfälle") und der Transparenz in der UI:
 * der Nutzer sieht, welche Regeln geprüft wurden und welche nicht ausgelöst haben.
 */
export function evaluateRules(analysis, options = {}) {
  const ctx = {
    targetLufs: options.targetLufs ?? -14,
    ceilingDb: options.ceilingDb ?? -1.0,
    music: options.music ?? null,
  };
  return [...RULES]
    .sort((a, b) => b.priority - a.priority)
    .map((rule) => {
      let triggered = false;
      let error = null;
      try { triggered = !!rule.condition(analysis, ctx); } catch (e) { error = e.message; }
      return {
        id: rule.id,
        priority: rule.priority,
        description: rule.description,
        triggered,
        error,
      };
    });
}

/**
 * Führt die Regel-Engine aus: wendet Regeln in Prioritätsreihenfolge an,
 * protokolliert jede Entscheidung. Gibt { profile, log, firedRules,
 * evaluatedRules, validationErrors }.
 */
export function runDecisionEngine(analysis, baseProfile, options = {}) {
  const profile = JSON.parse(JSON.stringify(baseProfile));
  const ctx = {
    targetLufs: options.targetLufs ?? -14,
    ceilingDb: options.ceilingDb ?? -1.0,
    music: options.music ?? null,
  };
  const log = [];
  const firedRules = [];
  const evaluatedRules = [];
  const sorted = [...RULES].sort((a, b) => b.priority - a.priority);
  for (const rule of sorted) {
    let fired = false;
    try { fired = rule.condition(analysis, ctx); } catch { fired = false; }
    evaluatedRules.push({ id: rule.id, priority: rule.priority, description: rule.description, triggered: !!fired });
    if (fired) {
      rule.apply(analysis, profile, log, ctx);
      firedRules.push(rule.id);
    }
  }
  // Intensität skaliert nur die vom Profil gesetzten Korrekturen
  const intensity = clamp(options.intensity ?? 100, 0, 100) / 100;
  if (intensity !== 1) {
    profile.inputGainDb *= intensity;
    profile.outputGainDb *= intensity;
    for (const b of profile.eqBands) b.gainDb *= intensity;
    profile.compressor.makeupDb *= intensity;
    profile.stereoWidth = 1 + (profile.stereoWidth - 1) * intensity;
    profile.transient.amount *= intensity;
    log.push({ rule: 'INTENSITY', before: '100 %', after: `${Math.round(intensity * 100)} %`, justification: 'Intensität skaliert Profil-Korrekturen (nicht Sicherheitsregeln).' });
  }
  const errors = validateProfile(profile);
  return { profile, log, firedRules, evaluatedRules, validationErrors: errors };
}

/* ------------------------------------------------------- Reference-Matching */

/**
 * Vergleicht Ziel- und Referenz-Analyse und erstellt begrenzte,
 * kontrollierte Korrekturvorschläge. Modi: 'analysis' | 'frequency' |
 * 'loudness' | 'stereo' | 'full'.
 */
export function referenceMatch(target, reference, mode = 'full', baseProfile = null) {
  const deltas = [];
  const suggestions = [];
  const bandDelta = (id) => {
    const t = target.spectrum.bands.find((b) => b.id === id);
    const r = reference.spectrum.bands.find((b) => b.id === id);
    return t && r ? t.db - r.db : 0;
  };
  const lufsDelta = (target.loudness.integratedLufs ?? 0) - (reference.loudness.integratedLufs ?? 0);
  const crestDelta = target.dynamics.crestDb - reference.dynamics.crestDb;
  const widthDelta = (target.stereo.midSideDb ?? 0) - (reference.stereo.midSideDb ?? 0);

  deltas.push({ metric: 'Integrated LUFS', target: target.loudness.integratedLufs, reference: reference.loudness.integratedLufs, delta: lufsDelta, unit: 'LU' });
  deltas.push({ metric: 'True Peak', target: target.peaks.truePeakDb, reference: reference.peaks.truePeakDb, delta: target.peaks.truePeakDb - reference.peaks.truePeakDb, unit: 'dBTP' });
  deltas.push({ metric: 'Crest Factor', target: target.dynamics.crestDb, reference: reference.dynamics.crestDb, delta: crestDelta, unit: 'dB' });
  deltas.push({ metric: 'Stereo Width (Mid/Side)', target: target.stereo.midSideDb, reference: reference.stereo.midSideDb, delta: widthDelta, unit: 'dB' });
  for (const b of target.spectrum.bands) {
    deltas.push({ metric: `Band ${b.label}`, target: b.db, reference: reference.spectrum.bands.find((x) => x.id === b.id)?.db, delta: bandDelta(b.id), unit: 'dB' });
  }

  const profile = baseProfile ? JSON.parse(JSON.stringify(baseProfile)) : defaultProfile();
  const log = [];

  if (mode === 'loudness' || mode === 'full') {
    if (Math.abs(lufsDelta) > 0.5) {
      const gain = clamp(-lufsDelta, -6, 6);
      profile.inputGainDb = clamp(profile.inputGainDb + gain, -24, 24);
      suggestions.push(`Loudness-Matching: Input-Gain ${gain >= 0 ? '+' : ''}${gain.toFixed(1)} dB (Delta ${lufsDelta.toFixed(1)} LU, begrenzt ±6 dB)`);
      log.push({ rule: 'REF-LOUD', before: `Delta ${lufsDelta.toFixed(1)} LU`, after: `Input ${profile.inputGainDb.toFixed(1)} dB`, justification: 'Referenz-Lautheit annähern — begrenzt, Charakter bleibt erhalten.' });
    }
  }
  if (mode === 'frequency' || mode === 'full') {
    // Sub/Bass-Delta → Low-Shelf (max ±3 dB), Treble-Delta → High-Shelf (max ±3 dB)
    const subDelta = bandDelta('sub');
    const bassDelta = bandDelta('bass');
    const lowDelta = (subDelta + bassDelta) / 2;
    if (Math.abs(lowDelta) > 1.5) {
      const g = clamp(-lowDelta * 0.5, -3, 3);
      profile.eqBands.push({ type: 'lowshelf', frequency: 100, gainDb: g, q: 0.7071, bypass: false });
      suggestions.push(`Frequenz-Matching: Low-Shelf ${g >= 0 ? '+' : ''}${g.toFixed(1)} dB @ 100 Hz (Delta ${lowDelta.toFixed(1)} dB, begrenzt ±3 dB)`);
    }
    const trDelta = bandDelta('treble');
    const airDelta = bandDelta('air');
    const highDelta = (trDelta + airDelta) / 2;
    if (Math.abs(highDelta) > 1.5) {
      const g = clamp(-highDelta * 0.5, -3, 3);
      profile.eqBands.push({ type: 'highshelf', frequency: 9000, gainDb: g, q: 0.7071, bypass: false });
      suggestions.push(`Frequenz-Matching: High-Shelf ${g >= 0 ? '+' : ''}${g.toFixed(1)} dB @ 9 kHz (Delta ${highDelta.toFixed(1)} dB, begrenzt ±3 dB)`);
    }
    const midDelta = bandDelta('mid');
    if (Math.abs(midDelta) > 2) {
      const g = clamp(-midDelta * 0.4, -2.5, 2.5);
      profile.eqBands.push({ type: 'peaking', frequency: 700, gainDb: g, q: 0.8, bypass: false });
      suggestions.push(`Frequenz-Matching: Peaking ${g >= 0 ? '+' : ''}${g.toFixed(1)} dB @ 700 Hz (Delta ${midDelta.toFixed(1)} dB, begrenzt ±2.5 dB)`);
    }
  }
  if (mode === 'stereo' || mode === 'full') {
    if (Math.abs(widthDelta) > 3 && target.stereo.correlation > 0.2) {
      const w = clamp(profile.stereoWidth - widthDelta * 0.02, 0.8, 1.3);
      profile.stereoWidth = w;
      suggestions.push(`Stereo-Matching: Width ${w.toFixed(2)} (Delta ${widthDelta.toFixed(1)} dB, Korrelation ${target.stereo.correlation.toFixed(2)} — nur bei sicherer Korrelation)`);
    } else if (target.stereo.correlation <= 0.2) {
      suggestions.push('Stereo-Matching blockiert: Korrelation zu kritisch — keine Verbreiterung.');
    }
  }
  if (mode === 'full' && Math.abs(crestDelta) > 3) {
    suggestions.push(`Dynamik-Hinweis: Crest-Delta ${crestDelta.toFixed(1)} dB — Kompression nur annähern, nicht kopieren (Charakter erhalten).`);
  }

  return {
    mode, deltas, suggestions, profile, log,
    disclaimer: 'Die Referenz ist ein klanglicher Vergleich, keine absolute Wahrheit. Korrekturen sind begrenzt und konservativ.',
  };
}
