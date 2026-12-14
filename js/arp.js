/* Sonic DSP — Arpeggiator und Skalen/Akkorde
 *
 * Reine Logik ohne DOM und ohne Audio: aus gedrückten Noten und einer Uhr
 * (Ticks) entsteht eine Folge von „Note an / Note aus"-Schritten. Die Clock
 * setzt diese Schritte in echte Noten um.
 *
 * Zwei getrennte Bausteine, damit jeder für sich prüfbar ist:
 *   - SKALEN/AKKORDE: welche Noten gehören zu einem Akkord / werden auf eine
 *     Tonleiter geschnappt (beim Spielen und für den Arp)?
 *   - ARP-LAUF: Reihenfolge der gedrückten Noten in einem Raster (1/8, 1/16,
 *     1/32), mit Richtung und Oktavbereich.
 */

export const SCALES = [
  { id: 'major', label: 'DUR', steps: [0, 2, 4, 5, 7, 9, 11] },
  { id: 'minor', label: 'MOL', steps: [0, 2, 3, 5, 7, 8, 10] },
  { id: 'penta', label: 'PENTA', steps: [0, 3, 5, 7, 10] },
  { id: 'dorian', label: 'DOR', steps: [0, 2, 3, 5, 7, 9, 10] },
  { id: 'blues', label: 'BLUES', steps: [0, 3, 5, 6, 7, 10] },
];

export const SCALE_IDS = SCALES.map((s) => s.id);
export const SCALE_BY_ID = Object.fromEntries(SCALES.map((s) => [s.id, s]));

/** Nah an der Tonleiter: Note auf den nächsten erlaubten Ton rasten. */
export function snapToScale(note, { root = 0, scale = 'major' } = {}) {
  const def = SCALE_BY_ID[scale];
  if (!def) return note;
  const rootOffset = ((Math.round(root) % 12) + 12) % 12;
  const rel = ((Math.round(note) - rootOffset) % 12 + 12) % 12;
  const set = def.steps;
  /* Nächster Schritt im Klassenring; bei Gleichstand der tiefere Ton. */
  let best = null;
  for (let d = 0; d <= 6; d++) {
    const down = ((rel - d) % 12 + 12) % 12;
    if (set.includes(down)) {
      best = -d;
      break;
    }
    const up = (rel + d) % 12;
    if (set.includes(up)) {
      best = d;
      break;
    }
  }
  if (best === null) return note;
  return Math.max(0, Math.min(127, Math.round(note) + best));
}

export const CHORDS = [
  { id: 'maj', label: 'MAJ', intervals: [0, 4, 7] },
  { id: 'min', label: 'MIN', intervals: [0, 3, 7] },
  { id: 'maj7', label: 'MAJ7', intervals: [0, 4, 7, 11] },
  { id: 'min7', label: 'MIN7', intervals: [0, 3, 7, 10] },
  { id: 'sus4', label: 'SUS4', intervals: [0, 5, 7] },
  { id: 'pow5', label: 'PWR', intervals: [0, 7] },
];

export const CHORD_IDS = CHORDS.map((c) => c.id);

/** Akkordtöne zu einer Grundnote (auf Wunsch auf eine Tonleiter geschnappt). */
export function chordNotes(rootNote, { type = 'min', scale = null, scaleRoot = 0 } = {}) {
  const def = CHORDS.find((c) => c.id === type) || CHORDS[1];
  const out = def.intervals.map((iv) => Math.max(0, Math.min(127, Math.round(rootNote) + iv)));
  if (scale) return out.map((n) => snapToScale(n, { root: scaleRoot, scale }));
  return out;
}

export const ARP_MODES = ['up', 'down', 'updown', 'random', 'asplayed'];
export const ARP_RATES = [
  { id: '1/8', ticks: 240 },
  { id: '1/16', ticks: 120 },
  { id: '1/32', ticks: 60 },
];
export const ARP_RATE_IDS = ARP_RATES.map((r) => r.id);
export const ARP_DEFAULTS = {
  enabled: false,
  mode: 'up',
  rate: '1/16',
  gate: 0.6, // Anteil der Rasterlänge, der die Note klingt (0.1 … 1)
  octaves: 1, // 1 … 3
  chord: '', // '' = einzelne Noten, sonst Akkordtyp
};

export const ARP_LIMITS = {
  minGate: 0.1,
  maxGate: 1,
  minOctaves: 1,
  maxOctaves: 3,
  maxHeld: 16,
};

export const arpRateTicks = (rate) => (ARP_RATES.find((r) => r.id === rate) || ARP_RATES[1]).ticks;

/**
 * Erzeugt die Arp-Folge für einen Takt (oder eine beliebige Tick-Länge).
 *
 * @param {object} o
 * @param {number[]} o.held gedrückte Noten (Reihenfolge = Anschlag)
 * @param {number} [o.from] Start-Tick
 * @param {number} [o.to] Ende-Tick (exklusiv)
 * @param {object} [o.arp] Einstellungen (siehe ARP_DEFAULTS)
 * @param {() => number} [o.rand] Zufallsquelle (0…1), für deterministische Tests
 * @returns {{tick:number, dur:number, note:number, vel:number, step:number}[]}
 */
export function arpSequence({ held = [], from = 0, to = 0, arp = {}, rand = Math.random } = {}) {
  const cfg = { ...ARP_DEFAULTS, ...(arp || {}) };
  const notes = [];
  const seen = new Set();
  for (const n of held || []) {
    if (!Number.isFinite(n) || seen.has(n)) continue;
    seen.add(n);
    notes.push(n);
    if (notes.length >= ARP_LIMITS.maxHeld) break;
  }
  if (!notes.length || to <= from) return [];

  const rate = arpRateTicks(cfg.rate);
  const gate = Math.min(ARP_LIMITS.maxGate, Math.max(ARP_LIMITS.minGate, Number(cfg.gate) || 0.6));
  const octaves = Math.min(ARP_LIMITS.maxOctaves, Math.max(ARP_LIMITS.minOctaves, Math.round(cfg.octaves) || 1));
  const mode = ARP_MODES.includes(cfg.mode) ? cfg.mode : 'up';

  /* Pool: Noten über die Oktaven, je nach Modus sortiert. */
  let pool = [];
  const base = mode === 'asplayed' ? notes.slice() : notes.slice().sort((a, b) => a - b);
  for (let o = 0; o < octaves; o++) {
    for (const n of base) pool.push(Math.min(127, n + o * 12));
  }
  if (mode === 'down') pool = pool.slice().reverse();
  let cursor = 0;
  let dir = 1;

  const out = [];
  const first = Math.ceil(from / rate) * rate;
  let step = 0;
  for (let tick = first; tick < to; tick += rate, step += 1) {
    let note;
    if (mode === 'random') {
      note = pool[Math.floor((rand() * pool.length) % pool.length)];
    } else if (mode === 'updown') {
      note = pool[cursor];
      if (pool.length > 1) {
        cursor += dir;
        if (cursor >= pool.length - 1) {
          cursor = pool.length - 1;
          dir = -1;
        } else if (cursor <= 0) {
          cursor = 0;
          dir = 1;
        }
      }
    } else {
      note = pool[cursor % pool.length];
      cursor += 1;
    }
    const dur = Math.max(1, Math.round(rate * gate));
    out.push({ tick, dur: Math.min(dur, to - tick), note, vel: 0.86, step });
  }
  return out;
}
