/* Sonic DSP — Punkte, Rangliste, Ausgleich
 * ----------------------------------------------------------------------------
 * Reine Funktionen. Kein DOM, kein Audio.
 *
 * Grundsätze (transparent und nachrechenbar):
 *  1. Punkte entstehen aus **messbaren** Größen: richtige Note, Timing,
 *     Trefferquote. Kein Zufall, kein „Gefühl".
 *  2. Jeder Punkt hat eine Quelle. `breakdown` liefert die Summanden, damit die
 *     UI sie zeigen kann — es gibt keine unsichtbaren Boni.
 *  3. Ausgleich (Handicap) ist ein **separater** Posten, nie in die Basis
 *     eingerechnet. So bleibt die Wertung ehrlich: man sieht, was gespielt
 *     wurde und was ausgeglichen wurde.
 *  4. Gleichstand hat definierte Regeln, keine zufällige Reihenfolge.
 */

/** Punkte für einen einzelnen Treffer, abhängig vom Modus. */
export const MODE_POINTS = {
  melodyMemory: { label: 'Melody Memory', perHit: 100, timingBonus: 50, penalty: 0 },
  speed: { label: 'Speed Challenge', perHit: 100, timingBonus: 100, penalty: 0 },
  rhythm: { label: 'Rhythm Duel', perHit: 80, timingBonus: 120, penalty: -20 },
  reverse: { label: 'Reverse Melody', perHit: 120, timingBonus: 40, penalty: 0 },
  callResponse: { label: 'Call and Response', perHit: 90, timingBonus: 60, penalty: 0 },
  team: { label: 'Team Challenge', perHit: 100, timingBonus: 50, penalty: 0 },
};

export const MODE_IDS = Object.keys(MODE_POINTS);
export const clampMode = (m) => (MODE_POINTS[m] ? m : 'melodyMemory');

/**
 * Punkte für einen Versuch.
 *
 * @param {object} o
 * @param {string} o.mode
 * @param {object} o.evaluation  Ergebnis aus `matchNotes` (oder `evaluateRhythm`)
 * @param {number} o.difficulty 1–5
 * @param {number} o.bpm        für den Speed-Bonus
 * @param {number} o.handicap   0–1, Bonusfaktor (siehe `handicapFor`)
 * @param {number} o.octaves    Anzahl Spieler (Team-Modus teilt)
 * @returns {object} { total, breakdown, accuracy, ... }
 */
export function scoreAttempt({
  mode = 'melodyMemory',
  evaluation,
  difficulty = 1,
  bpm = 100,
  handicap = 0,
  octaves = 1,
  assisted = false,
  /* Tatsächlich gebrauchte Spielzeit in Sekunden (optional). Nur damit lässt
   * sich „Punkte für Tempo" ehrlich vergeben — der BPM-Faktor allein sagt
   * nichts darüber, wie schnell jemand gespielt hat. */
  elapsedSec = null,
} = {}) {
  const cfg = MODE_POINTS[clampMode(mode)];
  const level = Math.max(1, Math.min(5, Math.round(difficulty)));
  const ev = evaluation || {};

  const hits = ev.counts ? ev.counts.correct + ev.counts.late : (ev.onTime ?? 0) + (ev.late ?? 0) + (ev.early ?? 0);
  const near = ev.counts ? ev.counts.near : 0;
  const wrong = ev.counts ? ev.counts.wrong + ev.counts.missing : ev.missed ?? 0;
  const total = ev.total || Math.max(1, hits + wrong);

  /* 1. Trefferpunkte: pro richtiger Note, skaliert mit der Stufe. */
  const levelFactor = 1 + (level - 1) * 0.25; // 1.0 … 2.0
  const hitPoints = Math.round(hits * cfg.perHit * levelFactor);

  /* 2. Timing-Bonus: nur für Treffer, die wirklich im Fenster lagen.
   *    Bewusst nicht linear bis unendlich: 100 % Bonus bei perfektem Timing,
   *    0 % ab dem doppelten Toleranzfenster. */
  let timingPoints = 0;
  const tolerance = ev.tolerance?.timing ?? 0.25;
  /* Soll-Dauer: aus der letzten erwarteten Note und dem Tempo. Nur wenn die
   * Bewertung Zeiten mitbringt (matchNotes tut das). */
  const expectedSec = (() => {
    const exp = ev.expected || null;
    if (!exp || !exp.length) return null;
    const last = exp[exp.length - 1];
    if (typeof last.time !== 'number') return null;
    return last.time + 0.001;
  })();
  /* Tempofaktor: gemessene Spielzeit, wenn vorhanden — sonst der Faktor aus dem
   * Tempo der Aufgabe. Der Unterschied ist wichtig: der alte Faktor war für
   * alle Spieler gleich und konnte „schnell gespielt" nicht belohnen. */
  let speedFactor = 1;
  if (mode === 'speed') {
    if (elapsedSec != null && expectedSec != null && expectedSec > 0 && elapsedSec > 0) {
      /* Verhältnis Soll-/Ist-Zeit, begrenzt auf 0,5–2. Wer die Aufgabe in
       * halber Zeit spielt, bekommt den doppelten Tempobonus — mehr wäre
       * absurd, weil dann Noten fehlen. */
      speedFactor = Math.max(0.5, Math.min(2, expectedSec / elapsedSec));
    } else {
      speedFactor = Math.max(0.5, Math.min(2, bpm / 100));
    }
  }
  if (hits > 0 && ev.meanTimingError != null) {
    const ratio = Math.max(0, 1 - ev.meanTimingError / (tolerance * 2));
    timingPoints = Math.round(hits * cfg.timingBonus * ratio * speedFactor * levelFactor);
  }

  /* 3. Abzüge: nur im Rhythm-Modus, und nur für klar falsche Noten.
   *    „Fast richtig" (1 Halbton) kostet nichts extra — das wäre unfair. */
  const penaltyPoints = cfg.penalty < 0 ? Math.round(wrong * cfg.penalty) : 0;

  /* 4. Team: Punkte werden geteilt, damit ein 4er-Team pro Kopf nicht
   *    automatisch schlechter dasteht als ein Solo-Spieler. */
  const teamDivisor = mode === 'team' ? Math.max(1, Math.round(octaves)) : 1;

  const base = Math.round((hitPoints + timingPoints + penaltyPoints) / teamDivisor);

  /* 5. Ausgleich: sichtbarer Zusatzposten. */
  const handicapBonus = handicap > 0 ? Math.round(base * Math.min(0.5, handicap)) : 0;

  /* 6. Hilfen: Wer mit Hilfestellung (Notennamen, markierte Tasten) spielt,
   *    bekommt einen ehrlichen Abschlag — dokumentiert, nicht versteckt. */
  const assistanceFactor = assisted ? 0.75 : 1;
  const afterAssist = Math.round((base + handicapBonus) * assistanceFactor);
  const assistancePenalty = afterAssist - (base + handicapBonus);

  return {
    mode: cfg.label,
    total: Math.max(0, afterAssist),
    breakdown: {
      hits,
      near,
      wrong,
      totalNotes: total,
      hitPoints,
      timingPoints,
      penaltyPoints,
      speedFactor,
      elapsedSec,
      expectedSec,
      base,
      teamDivisor,
      handicapBonus,
      assistancePenalty,
      levelFactor,
    },
    accuracy: total ? (hits + near * 0.5) / total : 0,
    assisted,
  };
}

/* ------------------------------------------------------------------ Ausgleich */

/**
 * Ausgleich für den, der zuletzt spielt.
 *
 * Begründung: Wer zuletzt spielt, hört die vorherigen Versuche und kann daraus
 * lernen. Das ist ein echter Vorteil — er soll nicht versteckt, sondern
 * ausgeglichen werden. Die Staffelung:
 *   1 Spieler   → 0 (kein Nachteil auszugleichen)
 *   2 Spieler   → 0.10
 *   3–4 Spieler → 0.15
 *   5–8 Spieler → 0.20
 * Zusätzlich steigt der Ausgleich, wenn der Rückstand groß ist, gedeckelt bei
 * 0.35 — der Ausgleich darf das Spiel nicht entscheiden.
 */
export function handicapFor({ players = 2, rank = 0, gapRatio = 0 } = {}) {
  const n = Math.max(1, Math.round(players));
  if (n <= 1) return 0;
  const baseByPlayers = n === 2 ? 0.1 : n <= 4 ? 0.15 : 0.2;
  /* `rank` 0 = Erster … n-1 = Letzter. Nur der Letzte bekommt den Zuschlag. */
  const isLast = rank >= n - 1;
  if (!isLast) return 0;
  const gap = Math.max(0, Math.min(1, gapRatio));
  return Math.min(0.35, baseByPlayers + gap * 0.1);
}

/**
 * Rangliste mit definierten Gleichstandsregeln.
 *
 * Sortierung (jede Stufe entscheidet nur, wenn die vorige gleich ist):
 *   1. Punkte (absteigend)
 *   2. Trefferquote (absteigend) — wer sauberer spielte, steht vorn
 *   3. mittlerer Timing-Fehler (aufsteigend) — wer genauer war, steht vorn
 *   4. Schwierigkeitsgrad (absteigend) — schwerer geschafft zählt mehr
 *   5. Startnummer (aufsteigend) — die einzige verbleibende, aber *stabile*
 *      Regel: Spieler 1 vor Spieler 2. Deterministisch, nicht zufällig.
 *
 * `entries`: [{ id, name, points, accuracy, meanTimingError, difficulty, seat }]
 * Rückgabe: dieselben Einträge, ergänzt um `rank`, `tieBreak` (welche Regel
 * entschied) und `tied` (gleiche Punkte wie der Vordermann).
 */
export function rankPlayers(entries) {
  const list = (entries || []).map((e) => ({ ...e }));
  list.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if ((b.accuracy ?? 0) !== (a.accuracy ?? 0)) return (b.accuracy ?? 0) - (a.accuracy ?? 0);
    const ta = a.meanTimingError ?? Infinity;
    const tb = b.meanTimingError ?? Infinity;
    if (ta !== tb) return ta - tb;
    if ((b.difficulty ?? 0) !== (a.difficulty ?? 0)) return (b.difficulty ?? 0) - (a.difficulty ?? 0);
    return (a.seat ?? 0) - (b.seat ?? 0);
  });

  return list.map((e, i) => {
    const prev = list[i - 1];
    let tieBreak = null;
    if (prev && prev.points === e.points) {
      tieBreak = 'Punkte gleich';
      if ((prev.accuracy ?? 0) !== (e.accuracy ?? 0)) tieBreak += ' → Trefferquote';
      else if ((prev.meanTimingError ?? Infinity) !== (e.meanTimingError ?? Infinity)) tieBreak += ' → Timing';
      else if ((prev.difficulty ?? 0) !== (e.difficulty ?? 0)) tieBreak += ' → Schwierigkeit';
      else tieBreak += ' → Startnummer';
    }
    return { ...e, rank: i + 1, tieBreak, tied: !!(prev && prev.points === e.points) };
  });
}

/**
 * Abstand zum Führenden in Prozent — für die „gapRatio" des Ausgleichs.
 * 0 = gleichauf, 1 = kein Punkt.
 */
export function gapToLeader(entry, leader) {
  if (!leader || !leader.points) return 1;
  return Math.max(0, Math.min(1, 1 - entry.points / leader.points));
}

/** Lesbare Punktetabelle für Report/Anzeige. */
export function scoreTable(ranked) {
  return ranked.map((e) => ({
    Platz: e.rank,
    Spieler: e.name ?? e.id,
    Punkte: e.points,
    Trefferquote: `${Math.round((e.accuracy ?? 0) * 100)} %`,
    Timing: e.meanTimingError == null ? '—' : `${Math.round(e.meanTimingError * 1000)} ms`,
    Ausgleich: e.handicapBonus ?? 0,
    Gleichstand: e.tieBreak ?? '',
  }));
}
