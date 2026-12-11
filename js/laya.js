/* Sonic DSP — LAYA (Layer Decisions)
 *
 * LAYA entscheidet, welche Schicht der Oberfläche gerade Aufmerksamkeit bekommt
 * und welche Informationen in diesem Moment ausgeblendet werden dürfen.
 *
 * Das Modul ist absichtlich **rein** (keine DOM-, Audio- oder Zeitabhängigkeit):
 * Eingabe sind Fakten (Transport, Instrument, MIDI, Matrix …) plus eine
 * Aufmerksamkeits-Spur, Ausgabe ist eine Entscheidung pro Panel. Nur so ist die
 * Frage „was darf verschwinden" prüfbar statt Geschmackssache.
 *
 * Drei Stufen pro Panel:
 *   visible  — sichtbar (Panel-Körper offen)
 *   compact  — nur Kopfzeile, Körper eingeklappt (bleibt auffindbar)
 *   hidden   — ganz weg (nur über Modus ALL zurückzuholen)
 *
 * Grundsätze (unverhandelbar, damit nichts Wichtiges verschwindet):
 *   1. Essentials (Spuren, Tastatur, Projektleiste mit Speichern) sind immer sichtbar.
 *   2. Was gerade benutzt wurde, bleibt sichtbar (Aufmerksamkeits-Spur, TTL).
 *   3. Inhalt schlägt Platz: ein Panel mit Daten (gefüllte Matrix, Noten im Clip,
 *      geladene Bank, aktive Effekte) wird nie ganz ausgeblendet.
 *   4. Ausblenden ist immer begründet (`reason`) und umkehrbar (Modus ALL).
 *   5. Die Entscheidung ist deterministisch: gleiche Fakten + gleiche Zeit
 *      ergeben dieselbe Oberfläche.
 */

/** Aufmerksamkeit verfällt nach 20 s: danach zählt nur noch der Zustand. */
export const FOCUS_TTL = 20000;

export const LAYER_IDS = ['sound', 'time', 'song', 'perf', 'setup'];

export const LAYERS = [
  { id: 'sound', label: 'SOUND', hint: 'Oszillatoren, Filter, Hüllkurven, Matrix' },
  { id: 'time', label: 'ZEIT', hint: 'Spuren, Effekte, Loop' },
  { id: 'song', label: 'SONG', hint: 'Szenen, Kette, Projekt/Export' },
  { id: 'perf', label: 'SPIEL', hint: 'Tastatur, Pads, Ausgabe' },
  { id: 'setup', label: 'SETUP', hint: 'SF2, MIDI, Status' },
];

export const LAYER_LABEL = Object.fromEntries(LAYERS.map((l) => [l.id, l.label]));

/**
 * Panels in Hierarchie-Reihenfolge (links → mitte → rechts, dann Fußzeile).
 * `part: true` heißt: das Element ist ein Abschnitt innerhalb eines Panels,
 * dort gibt es kein „compact" — eingeklappt ist dort gleich ausgeblendet.
 */
export const PANELS = [
  { id: 'osc', layer: 'sound' },
  { id: 'lfo', layer: 'sound' },
  { id: 'play', layer: 'sound' },
  { id: 'filter', layer: 'sound' },
  { id: 'ampEnv', layer: 'sound' },
  { id: 'modEnv', layer: 'sound' },
  { id: 'tracks', layer: 'time', essential: true },
  { id: 'scenes', layer: 'song', part: true },
  { id: 'fx', layer: 'time', part: true },
  /* Speichern/Export ist ein Essential: LAYA darf nie den Weg zu den Daten kappen. */
  { id: 'project', layer: 'song', part: true, essential: true },
  { id: 'matrix', layer: 'sound' },
  { id: 'output', layer: 'perf' },
  { id: 'pads', layer: 'perf' },
  { id: 'sf2', layer: 'setup' },
  { id: 'midi', layer: 'setup' },
  { id: 'diag', layer: 'setup' },
  { id: 'clip', layer: 'time', part: true },
  { id: 'keys', layer: 'perf', essential: true },
];

export const MODES = ['auto', 'sound', 'time', 'song', 'perf', 'setup', 'all'];

/** Wie viele Panels je Dichtestufe höchstens offen sind (Essentials extra). */
export const LEVEL_BUDGET = { 1: 4, 2: 7, 3: 11 };

const PANEL_BY_ID = new Map(PANELS.map((p) => [p.id, p]));
const PANEL_ORDER = new Map(PANELS.map((p, i) => [p.id, i]));

/* --------------------------------------------------------------- Fakten */

/**
 * Normalisiert die Außenwelt auf das, was LAYA wirklich wissen muss.
 * Alles ist optional — fehlende Felder sind schlicht „nicht der Fall".
 */
export function layaFacts(input = {}) {
  const instrument = typeof input.instrument === 'string' ? input.instrument : 'synth';
  return {
    audio: input.audio === true,
    running: input.running === true,
    recording: input.recording === true,
    songEnabled: input.songEnabled === true,
    instrument,
    matrixCells: Math.max(0, Number(input.matrixCells) || 0),
    clipNotes: Math.max(0, Number(input.clipNotes) || 0),
    hasBank: input.hasBank === true,
    midiConnected: input.midiConnected === true,
    midiLearning: input.midiLearning === true,
    fxActive: input.fxActive === true,
    noteActivity: input.noteActivity === true,
  };
}

/* ---------------------------------------------------- Aufmerksamkeits-Spur */

/**
 * Kurzzeitgedächtnis der Benutzung: jedes berührte Panel bekommt einen
 * Zeitstempel, sein Gewicht fällt linear über `ttl` auf 0.
 */
export function createAttention({ ttl = FOCUS_TTL, max = 24 } = {}) {
  const marks = new Map();
  return {
    ttl,
    touch(id, now = 0) {
      if (!PANEL_BY_ID.has(id)) return 0;
      marks.delete(id);
      marks.set(id, now);
      while (marks.size > max) {
        const oldest = marks.keys().next().value;
        marks.delete(oldest);
      }
      return now;
    },
    weight(id, now = 0) {
      if (!marks.has(id)) return 0;
      const age = Math.max(0, now - marks.get(id));
      if (age >= ttl) return 0;
      return 1 - age / ttl;
    },
    /** Panel mit dem höchsten noch gültigen Gewicht (oder null). */
    current(now = 0) {
      let best = null;
      let bestWeight = 0;
      for (const [id] of marks) {
        const w = this.weight(id, now);
        if (w > bestWeight) {
          best = id;
          bestWeight = w;
        }
      }
      return best;
    },
    keys() {
      return [...marks.keys()];
    },
    clear() {
      marks.clear();
    },
    snapshot() {
      return Object.fromEntries(marks);
    },
  };
}

/* ------------------------------------------------------------ Grundgewichte */

function layerWeights(facts) {
  if (!facts.audio) {
    /* Vor dem Start wird gepatcht; SETUP rückt über den Diagnose-Zuschlag nach. */
    return { sound: 100, setup: 88, song: 76, time: 70, perf: 58 };
  }
  if (facts.recording) {
    return { time: 100, perf: 86, song: 78, sound: 66, setup: 50 };
  }
  if (facts.running) {
    return { time: 96, perf: 84, song: 80, sound: 70, setup: 50 };
  }
  return { sound: 100, perf: 88, time: 84, song: 70, setup: 50 };
}

/**
 * Zuschläge aus dem Zustand. `signal: true` heißt zusätzlich: dieses Panel
 * trägt gerade Inhalt und darf deshalb nicht ausgeblendet werden (Grundsatz 3).
 */
function panelState(id, facts) {
  const out = { bonus: 0, signal: false };
  if (id === 'matrix' && facts.matrixCells > 0) {
    out.bonus += 18;
    out.signal = true;
  }
  if (id === 'pads') {
    if (facts.instrument === 'drums') out.bonus += 30;
    if (facts.noteActivity) out.bonus += 6;
  }
  if (id === 'sf2' && (facts.instrument === 'sf2' || facts.hasBank)) {
    out.bonus += 28;
    if (facts.hasBank) out.signal = true;
  }
  if (id === 'midi' && (facts.midiConnected || facts.midiLearning)) {
    out.bonus += facts.midiLearning ? 40 : 22;
    out.signal = true;
  }
  /* Ohne Audio ist die Diagnose der einzige Ort, der den Zustand erklärt —
   * sie bekommt Gewicht, ist aber kein „Inhalt" im Sinne von Grundsatz 3. */
  if (id === 'diag' && !facts.audio) out.bonus += 26;
  if (id === 'clip' && facts.clipNotes > 0) {
    out.bonus += 14;
    out.signal = true;
  }
  if (id === 'fx' && facts.fxActive) {
    out.bonus += 14;
    out.signal = true;
  }
  if (id === 'project' && facts.songEnabled) out.bonus += 12;
  if (id === 'scenes' && facts.songEnabled) out.bonus += 20;
  if (id === 'keys' && facts.noteActivity) out.bonus += 8;
  return out;
}

const ATTENTION_BONUS = 60;

/**
 * Kernentscheidung.
 *
 * @param {object} opts
 * @param {'auto'|'sound'|'time'|'song'|'perf'|'setup'|'all'} [opts.mode]
 * @param {1|2|3} [opts.level] Dichte (1 = fokussiert, 3 = fast alles)
 * @param {number} [opts.now] Zeit in ms (gleiche Zeit ⇒ gleiche Entscheidung)
 * @param {object} [opts.facts] siehe `layaFacts`
 * @param {ReturnType<createAttention>} [opts.attention]
 */
export function decideLaya({ mode = 'auto', level = 2, now = 0, facts, attention = null } = {}) {
  const safeMode = MODES.includes(mode) ? mode : 'auto';
  const safeLevel = LEVEL_BUDGET[level] ? level : 2;
  const f = layaFacts(facts);

  const base = layerWeights(f);
  const focusLayer = safeMode === 'auto' || safeMode === 'all' ? null : safeMode;

  const scored = PANELS.map((panel) => {
    const attentionWeight = attention ? attention.weight(panel.id, now) : 0;
    const state = panelState(panel.id, f);
    let weight = base[panel.layer] || 0;
    weight += state.bonus;
    weight += attentionWeight * ATTENTION_BONUS;
    if (focusLayer && panel.layer === focusLayer) weight += 1000;
    if (panel.essential) weight += 500;
    return {
      ...panel,
      weight,
      attentionWeight,
      pinned: attentionWeight > 0,
      signal: state.signal,
    };
  });

  /* Schicht-Rangfolge.
   *
   * Bewusst **nicht** die Summe der Panel-Gewichte: eine Schicht mit sieben Panels
   * würde sonst jede andere allein durch ihre Anzahl schlagen. Stattdessen zählt
   * das Grundgewicht der Schicht (was der Zustand nahelegt) plus der Durchschnitt
   * der Zuschläge ihrer Panels (was der Nutzer dort gerade tut) — und Essentials
   * bleiben außen vor, weil sie immer sichtbar sind. */
  const layerScore = new Map(LAYER_IDS.map((id) => [id, base[id] || 0]));
  for (const layerId of LAYER_IDS) {
    const own = scored.filter((p) => p.layer === layerId && !p.essential);
    if (!own.length) continue;
    const extras = own.map((p) => p.weight - (base[layerId] || 0) - (p.essential ? 500 : 0));
    const mean = extras.reduce((a, b) => a + b, 0) / own.length;
    const pinned = own.filter((p) => p.pinned).length;
    layerScore.set(layerId, (layerScore.get(layerId) || 0) + mean + pinned * 10);
  }
  const layerOrder = [...LAYER_IDS].sort(
    (a, b) => layerScore.get(b) - layerScore.get(a) || LAYER_IDS.indexOf(a) - LAYER_IDS.indexOf(b)
  );
  const primaryLayer = focusLayer || layerOrder[0] || 'sound';
  /* Die drei vordersten Schichten bleiben erreichbar (eingeklappt), der Rest nicht. */
  const compactLayers = new Set(layerOrder.slice(0, 3).concat(primaryLayer));

  const byWeight = [...scored].sort(
    (a, b) => b.weight - a.weight || PANEL_ORDER.get(a.id) - PANEL_ORDER.get(b.id)
  );

  const budget = safeMode === 'all' ? Infinity : LEVEL_BUDGET[safeLevel];
  const open = new Set();
  for (const panel of byWeight) {
    /* Essentials, berührte und inhaltstragende Panels sind gesetzt (Grundsatz 1–3). */
    if (panel.essential || panel.pinned || panel.signal) open.add(panel.id);
  }
  let used = [...open].filter((id) => !PANEL_BY_ID.get(id).essential).length;
  /* Ist eine Schicht ausdrücklich im Fokus, wird nur diese aufgefüllt — sonst
   * würde das Budget noch fremde Panels mit offen halten („Fokus" wäre dann
   * nur ein Etikett). */
  const allowFill = !focusLayer;
  for (const panel of byWeight) {
    if (used >= budget) break;
    if (panel.essential || open.has(panel.id)) continue;
    if (!allowFill && panel.layer !== focusLayer) continue;
    open.add(panel.id);
    used += 1;
  }

  const panels = PANELS.map((panel) => {
    const score = scored.find((s) => s.id === panel.id);
    let state;
    let reason;

    if (panel.essential) {
      state = 'visible';
      reason = 'immer sichtbar';
    } else if (open.has(panel.id)) {
      state = 'visible';
      if (score.pinned) reason = 'zuletzt benutzt';
      else if (focusLayer) reason = `${LAYER_LABEL[focusLayer]} im Fokus`;
      else reason = `${LAYER_LABEL[panel.layer]} im Fokus`;
    } else if (!panel.part && compactLayers.has(panel.layer) && safeMode !== 'all') {
      state = 'compact';
      reason = 'eingeklappt · Klick öffnet';
    } else {
      state = 'hidden';
      reason = `ausgeblendet · ${LAYER_LABEL[panel.layer]} nicht im Fokus`;
    }

    return {
      id: panel.id,
      layer: panel.layer,
      part: panel.part === true,
      state,
      visible: state === 'visible',
      compact: state === 'compact',
      hidden: state === 'hidden',
      pinned: score.pinned,
      hasContent: score.signal,
      weight: Math.round(score.weight * 10) / 10,
      reason,
    };
  });

  const hidden = panels.filter((p) => p.state === 'hidden').map((p) => p.id);
  const compact = panels.filter((p) => p.state === 'compact').map((p) => p.id);
  const visible = panels.filter((p) => p.state === 'visible').map((p) => p.id);
  const current = attention ? attention.current(now) : null;

  const context = f.recording ? 'Aufnahme' : f.running ? 'Transport läuft' : f.audio ? 'Audio an' : 'Audio aus';
  const summary = [
    `${LAYER_LABEL[primaryLayer]} im Fokus`,
    context,
    hidden.length ? `${hidden.length} ausgeblendet` : 'alles sichtbar',
  ].join(' · ');

  return {
    mode: safeMode,
    level: safeLevel,
    now,
    facts: f,
    primaryLayer,
    layerOrder,
    layerScores: Object.fromEntries(layerOrder.map((id) => [id, Math.round(layerScore.get(id))])),
    panels,
    visible,
    compact,
    hidden,
    currentPanel: current,
    summary,
  };
}

/** Kurzfassung für Statuszeilen/Tests: „ZEIT · 6 sichtbar · 4 eingeklappt · 3 weg". */
export function describeLaya(decision) {
  return `${LAYER_LABEL[decision.primaryLayer] || '–'} · ${decision.visible.length} sichtbar · ${decision.compact.length} eingeklappt · ${decision.hidden.length} weg`;
}
