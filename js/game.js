/* Sonic DSP — Octave Duel: Spielsitzung
 * ----------------------------------------------------------------------------
 * Reine Zustandsmaschine. Kein DOM, kein Audio, keine eigene Zeitquelle —
 * die Zeit kommt von außen (`now()`), damit Tests deterministisch laufen und
 * die App die Audio-Zeit verwenden kann.
 *
 * Ablauf einer Runde:
 *   listening  → die Melodie wird vorgespielt
 *   playing    → Spieler X ist dran
 *   judging    → Auswertung (kurz, damit die UI den Zwischenstand zeigen kann)
 *   → nächster Spieler … → `roundEnd` → nächste Runde
 *
 * Die Spielreihenfolge wird **zu Beginn jeder Runde** neu berechnet: der
 * Führende zuerst, der Letzte zuletzt. Der Letzte bekommt den Ausgleich
 * (siehe `scoring.handicapFor`) und optional eine Wiederholung.
 */

import { generateMelody, matchNotes } from './melody.js';
import {
  scoreAttempt,
  rankPlayers,
  handicapFor,
  gapToLeader,
  clampMode,
  MODE_POINTS,
} from './scoring.js';

/** Oktaven für bis zu 8 Spieler. MIDI 36–47 (C2) … 96–107 (C7). */
export const OCTAVE_RANGES = [
  { index: 2, low: 36, high: 47, label: 'C2–B2' },
  { index: 3, low: 48, high: 59, label: 'C3–B3' },
  { index: 4, low: 60, high: 71, label: 'C4–B4' },
  { index: 5, low: 72, high: 83, label: 'C5–B5' },
  { index: 6, low: 84, high: 95, label: 'C6–B6' },
  { index: 7, low: 96, high: 107, label: 'C7–B7' },
  { index: 1, low: 24, high: 35, label: 'C1–B1' },
  { index: 8, low: 108, high: 119, label: 'C8–B8' },
];

/**
 * Verteilt Oktaven so, dass möglichst wenige Spieler in derselben Lage sind
 * und die Lagen nicht direkt benachbart kollidieren. Bei 8 Spielern ist jede
 * Oktave genau einmal vergeben.
 */
export function assignOctaves(count) {
  const n = Math.max(2, Math.min(8, Math.round(count)));
  /* Reihenfolge der Oktaven: bei zwei Spielern C4 und C3, bei drei C5/C4/C3.
   * Die Auswahl ist so sortiert, dass die *mittleren* Lagen zuerst besetzt
   * werden — tiefe und hohe Oktaven sind für Anfänger schwerer zu treffen und
   * kommen erst bei vielen Spielern dazu. */
  const order = [4, 3, 5, 2, 6, 1, 7, 8];
  const picked = order.slice(0, n).sort((a, b) => b - a);
  return picked.map((octave, i) => {
    const range = OCTAVE_RANGES.find((r) => r.index === octave) || OCTAVE_RANGES[2];
    return { ...range, seat: i };
  });
}

export const GAME_MODES = {
  melodyMemory: {
    id: 'melodyMemory',
    label: 'Melody Memory',
    hint: 'Melodie hören, dann aus dem Gedächtnis nachspielen.',
    listens: 2,
    showNotes: false,
  },
  speed: {
    id: 'speed',
    label: 'Speed Challenge',
    hint: 'Kurze Melodie, schnelles Tempo – Punkte für Tempo und Treffer.',
    listens: 1,
    showNotes: false,
    bpmBoost: 1.5,
  },
  rhythm: {
    id: 'rhythm',
    label: 'Rhythm Duel',
    hint: 'Achte auf die Zeitpunkte – Timing zählt hier stärker als die Tonhöhe.',
    listens: 2,
    showNotes: true,
  },
  reverse: {
    id: 'reverse',
    label: 'Reverse Melody',
    hint: 'Die Melodie rückwärts nachspielen.',
    listens: 2,
    showNotes: false,
    reverse: true,
  },
  callResponse: {
    id: 'callResponse',
    label: 'Call and Response',
    hint: 'Der Call wird vorgespielt. Du spielst nur die Antwort – in deiner Oktave.',
    listens: 1,
    showNotes: false,
    alternating: true,
  },
  team: {
    id: 'team',
    label: 'Team Challenge',
    hint: 'Die Melodie wird aufgeteilt: jeder spielt seinen Abschnitt, gewertet wird die Summe.',
    listens: 2,
    showNotes: true,
    team: true,
  },
};

export const GAME_MODE_IDS = Object.keys(GAME_MODES);

/**
 * Baut eine Spielsitzung.
 *
 * @param {object} o
 * @param {number} o.players    2–8
 * @param {string} o.mode       Schlüssel aus GAME_MODES
 * @param {number} o.difficulty 1–5
 * @param {string} o.scaleId
 * @param {number} o.rootPc
 * @param {number} o.rounds     geplante Rundenzahl
 * @param {number} o.bpm
 * @param {number} o.seed
 * @param {string[]} o.names    optional Spielernamen
 */
export function createGame({
  players = 2,
  mode = 'melodyMemory',
  difficulty = 2,
  scaleId = 'major',
  rootPc = 0,
  rounds = 5,
  bpm = 100,
  seed = 1,
  names = [],
  assists = true,
} = {}) {
  const count = Math.max(2, Math.min(8, Math.round(players)));
  const octaves = assignOctaves(count);
  const seats = octaves.map((o, i) => ({
    id: `p${i + 1}`,
    seat: i,
    name: (names[i] && String(names[i]).slice(0, 16)) || `Spieler ${i + 1}`,
    octave: o.index,
    low: o.low,
    high: o.high,
    octaveLabel: o.label,
    points: 0,
    attempts: 0,
    lastScore: 0,
    history: [],
  }));

  return {
    version: 1,
    mode: clampMode(mode),
    modeLabel: GAME_MODES[clampMode(mode)].label,
    difficulty: Math.max(1, Math.min(5, Math.round(difficulty))),
    scaleId,
    rootPc,
    bpm,
    rounds: Math.max(1, Math.min(20, Math.round(rounds))),
    round: 0,
    seed,
    assists: !!assists,
    players: seats,
    phase: 'idle',
    order: seats.map((s) => s.id),
    turn: 0,
    roundPlan: null,
    melody: null,
    attempts: [],
    /** Wie oft jeder Spieler seinen Zug wiederholt hat (Ausgleich). */
    retries: {},
    log: [],
    startedAt: null,
  };
}

/**
 * Gibt den Zug für den aktuellen Spieler frei.
 *
 * Trennung von `startRound` und `startTurn` ist Absicht: Zwischen „Melodie
 * wird vorgespielt" und „jetzt spielst du" muss die App die Vorspielzeit
 * einplanen. Erst mit `startTurn` werden Eingaben angenommen — sonst würde
 * ein Nachspielen während des Vorspielens als Versuch gezählt.
 */
export function startTurn(game) {
  if (!game) return null;
  /* Bereits freigegeben (Folgespieler einer Runde) → unverändert zurückgeben. */
  if (game.phase === 'playing') return currentPlayer(game);
  if (game.phase !== 'listen') return null;
  game.phase = 'playing';
  game.roundPlan.startedAt = null;
  return currentPlayer(game);
}

/** Aktueller Spieler (oder null, wenn nicht in `playing`). */
export function currentPlayer(game) {
  if (!game || game.phase !== 'playing') return null;
  const id = game.order[game.turn];
  return game.players.find((p) => p.id === id) || null;
}

/**
 * Startet eine Runde: berechnet Reihenfolge, erzeugt die Melodie.
 *
 * Die Melodie wird in der **mittleren** Oktave der Sitzung erzeugt und für
 * jeden Spieler in dessen Oktave transponiert. Dadurch ist die Aufgabe für
 * alle identisch, klingt aber jeweils passend.
 */
export function startRound(game, { seed } = {}) {
  if (!game) return null;
  const roundIndex = game.round + 1;
  const roundSeed = seed != null ? seed : (game.seed * 7919 + roundIndex * 104729) >>> 0;

  const ranked = rankPlayers(game.players.map((p) => ({
    id: p.id,
    name: p.name,
    points: p.points,
    accuracy: p.attempts ? p.history.reduce((a, h) => a + h.accuracy, 0) / p.attempts : 0,
    meanTimingError: p.attempts ? p.history.reduce((a, h) => a + (h.meanTimingError ?? 0), 0) / p.attempts : null,
    difficulty: game.difficulty,
    seat: p.seat,
  })));

  /* Reihenfolge: Führender zuerst, Letzter zuletzt. In Runde 1 ist noch
   * nichts gespielt — dann gilt die Sitzordnung (deterministisch). */
  const order = roundIndex === 1
    ? game.players.slice().sort((a, b) => a.seat - b.seat).map((p) => p.id)
    : ranked.map((p) => p.id);

  /* Ausgleich für den Letzten dieser Runde. */
  const leader = ranked[0];
  const last = ranked[ranked.length - 1];
  const handicap = roundIndex === 1 ? 0 : handicapFor({
    players: game.players.length,
    rank: game.players.length - 1,
    gapRatio: last && leader ? gapToLeader(last, leader) : 0,
  });

  const mode = GAME_MODES[game.mode];
  const slots = 4 + game.difficulty * 2;
  const centralOctave = 4;
  const melody = generateMelody({
    seed: roundSeed,
    difficulty: game.difficulty,
    scaleId: game.scaleId,
    rootPc: game.rootPc,
    rootMidi: (centralOctave + 1) * 12 + game.rootPc,
    slots,
    /* Jeder Spieler spielt in **einer** Oktave (C–B), also darf die Aufgabe
     * höchstens 11 Halbtöne umfassen. Ohne diese Grenze erzeugte Stufe 5
     * Melodien mit 12–14 Halbtönen Spanne, die niemand in einer Oktave greifen
     * kann. Die genaue Lage innerhalb der Oktave wählt danach
     * `fitIntoRange` — dort wird in Oktaven verschoben, bis es passt. */
    maxSpan: 11,
  });

  const playable = mode.reverse ? reverseMelody(melody) : melody;

  game.round = roundIndex;
  game.order = order;
  game.turn = 0;
  game.phase = 'listen';
  game.melody = playable;
  game.roundPlan = {
    round: roundIndex,
    seed: roundSeed,
    order,
    handicap,
    handicapFor: last ? last.id : null,
    extraTry: handicap >= 0.2,
    bpm: mode.bpmBoost ? Math.round(game.bpm * mode.bpmBoost) : game.bpm,
    listens: mode.listens,
    showNotes: mode.showNotes,
    melody: playable,
    /** Nur die Antwort ist zu spielen (Call and Response). */
    responseOnly: !!mode.alternating,
    team: !!mode.team,
  };
  game.attempts = [];
  return game.roundPlan;
}

/** Melodie rückwärts (für den Reverse-Modus). */
export function reverseMelody(melody) {
  const notes = melody.notes.slice().reverse();
  let slot = 0;
  const out = notes.map((n) => {
    const o = { ...n, slot };
    slot += n.dur;
    return o;
  });
  return { ...melody, notes: out, slots: slot };
}

/**
 * Call and Response: Was ist der Call, was die Antwort?
 *
 * Bei einer ungeraden Notenzahl ist die Mitte sauber: die erste Hälfte wird
 * vorgespielt (Call), die zweite muss gespielt werden (Antwort). Bei gerader
 * Zahl bekommt die Antwort einen Ton mehr, damit sie nicht kürzer ist als der
 * Call — eine Antwort ohne Substanz wäre keine Übung.
 */
export function callResponseSplit(melody) {
  const notes = melody && melody.notes ? melody.notes : [];
  const n = notes.length;
  if (n < 2) return { call: notes.slice(), response: [], splitIndex: n };
  const callCount = Math.max(1, Math.floor(n / 2));
  return {
    call: notes.slice(0, callCount),
    response: notes.slice(callCount),
    splitIndex: callCount,
  };
}

/**
 * Verschiebt eine Melodie so, dass sie vollständig in den Bereich [low, high]
 * passt. Rückgabe ist der **zusätzliche** Halbtonversatz (0, wenn sie schon
 * passt). Bei Melodien, die breiter sind als der Bereich, hat „passt" keine
 * Lösung — dann wird so verschoben, dass die *untere* Grenze hält, damit die
 * tiefsten Töne erreichbar bleiben.
 */
function fitIntoRange(notes, shift, low, high) {
  if (!notes.length || low == null || high == null) return 0;
  const minMidi = Math.min(...notes.map((n) => n.midi));
  const maxMidi = Math.max(...notes.map((n) => n.midi));
  const span = maxMidi - minMidi;
  /* Passt schon? */
  if (minMidi + shift >= low && maxMidi + shift <= high) return shift;
  /* Sonst in Oktaven schieben. Ein **Halbton**versatz wäre keine Lösung: er
   * würde die Melodie in eine andere Tonart schieben und die Aufgabe unbemerkt
   * verändern. In Oktaven bleibt die Tonart erhalten.
   *
   * Gesucht ist die Oktavlage, die am nächsten an der gewünschten liegt und
   * vollständig passt — deshalb werden die Kandidaten nach Abstand sortiert
   * durchprobiert (0, −1, +1, −2, +2 … in Oktaven). Ein einfaches „immer in
   * eine Richtung schieben" pendelt zwischen zwei nicht passenden Lagen. */
  const order = [0];
  for (let k = 1; k <= 8; k++) order.push(-k, k);
  for (const k of order) {
    const s = shift + k * 12;
    if (minMidi + s >= low && maxMidi + s <= high) return s;
  }
  /* Keine Oktavlage passt (Melodie breiter als der Bereich): dann die Lage, in
   * der der **Anfang** erreichbar bleibt — der Rest wird als unerreichbar
   * gemeldet, statt still zu verschwinden. */
  return low - minMidi;
}

/**
 * Erwartete Noten für einen Spieler — transponiert in dessen Oktave.
 * Rückgabe: [{ midi, time }] mit `time` in Sekunden ab Start der Aufgabe.
 *
 * Im Modus Call and Response ist nur die **Antwort** zu spielen; der Call
 * wurde vorgespielt. Das ist der ganze Unterschied zum Melody-Memory-Modus.
 */
export function expectedForPlayer(game, playerId, { startTime = 0, slotSeconds = null } = {}) {
  const player = game.players.find((p) => p.id === playerId);
  if (!player || !game.melody) return [];
  const slotSec = slotSeconds != null ? slotSeconds : 60 / (game.roundPlan?.bpm || game.bpm) / 2;

  /* Ziel-Lage: die Melodie in die Oktave des Spielers legen.
   *
   * Vorher wurde nur in **Oktaven** verschoben. Das genügte, solange die
   * Melodie in eine Oktave passte; sobald die Spanne größer war, lagen die
   * oberen Töne außerhalb der Spieleroktave (bei 4 Spielern bekam C5–B5 eine
   * Aufgabe bis D6 — unerreichbar). Jetzt wird zusätzlich der Halbtonversatz
   * gesucht, der die Melodie **vollständig** in die Oktave legt. */
  const melodyNotes = game.melody && game.melody.notes ? game.melody.notes : [];
  const melodyRoot = melodyNotes.length ? melodyNotes[0].midi : 60;
  const octaveShift = Math.round((player.low - melodyRoot) / 12) * 12;
  const shift = fitIntoRange(melodyNotes, octaveShift, player.low, player.high);

  const mode = GAME_MODES[game.mode] || GAME_MODES.melodyMemory;
  let notes = game.melody.notes;
  let timeOffset = 0;
  if (mode.team) {
    /* Team Challenge: Die Melodie wird **aufgeteilt**. Jeder spielt seinen
     * Abschnitt; erst alle Abschnitte zusammen ergeben die Aufgabe. Das ist
     * der Unterschied zu „jeder spielt alles, die Punkte werden geteilt" —
     * dort wäre es kein Teamspiel, sondern eine Strafe. */
    const part = teamSection(game, player.id);
    notes = part.notes;
    timeOffset = part.offset;
  } else if (mode.alternating) {
    const split = callResponseSplit(game.melody);
    notes = split.response;
    /* Die Antwort beginnt, wenn der Call vorbei ist — sonst müsste der
     * Spieler während des Vorspielens schon mitspielen. */
    const first = notes.length ? notes[0].slot : 0;
    timeOffset = first * slotSec;
  }

  return notes.map((n) => ({
    midi: n.midi + shift,
    time: startTime + n.slot * slotSec - timeOffset,
    dur: n.dur * slotSec,
    slot: n.slot,
  }));
}

/**
 * Welchen Abschnitt der Melodie spielt ein Spieler im Team-Modus?
 *
 * Die Melodie wird in so viele Abschnitte geteilt, wie es Spieler gibt, und
 * zwar in Sitzordnung. Jeder Abschnitt ist mindestens eine Note lang; der
 * Rest verteilt sich auf die vorderen Plätze. `offset` ist die Zeit, die vor
 * dem Abschnitt vergeht — die Wiedergabe startet erst dort.
 *
 * Absicht: Wer seinen Teil verpasst, hinterlässt eine Lücke. Das Team hört
 * das — deshalb ist es ein gemeinsames Ergebnis und keine Einzelwertung.
 */
export function teamSection(game, playerId) {
  const notes = game && game.melody ? game.melody.notes : [];
  const players = game && game.players ? game.players : [];
  const idx = players.findIndex((p) => p.id === playerId);
  if (!notes.length || idx < 0) return { notes: [], offset: 0, from: 0, to: 0 };

  const per = Math.max(1, Math.floor(notes.length / players.length));
  const from = Math.min(notes.length, idx * per);
  const to = idx === players.length - 1 ? notes.length : Math.min(notes.length, from + per);
  const slice = notes.slice(from, to);
  const slotSec = 60 / (game.roundPlan?.bpm || game.bpm) / 2;
  const offset = slice.length ? slice[0].slot * slotSec : 0;
  return { notes: slice, offset, from, to };
}

/**
 * Spielt ein Versuch ein und wertet ihn aus.
 *
 * Wird **während** des Spielens aufgerufen (Note für Note), weil die App die
 * echte Eingabezeit braucht. Die Zeit kommt vom Aufrufer.
 */
export function beginAttempt(game) {
  const player = currentPlayer(game);
  if (!player) return null;
  const attempt = {
    playerId: player.id,
    round: game.round,
    notes: [],
    startedAt: game.roundPlan ? game.roundPlan.startedAt ?? null : null,
  };
  game.attempts.push(attempt);
  game.phase = 'playing';
  return attempt;
}

/**
 * Darf der aktuelle Spieler seinen Versuch wiederholen?
 *
 * Der Letztplatzierte bekommt im Auftrag „optional eine zusätzliche
 * Wiederholung oder eine reduzierte Schwierigkeit". Die Punkte können nicht
 * gleichzeitig reduziert **und** belohnt werden, deshalb: Ausgleich als Bonus
 * (siehe `handicapFor`) **und** genau eine Wiederholung, wenn der Rückstand
 * groß genug ist (`extraTry`). Die Wiederholung ist begrenzt, sonst wäre sie
 * ein Freifahrtschein.
 *
 * Rückgabe: { allowed, reason, used, limit }
 */
export function retryState(game) {
  /* `currentPlayer` liefert nur während des Spielens jemanden. Eine
   * Wiederholung wird aber **nach** der Auswertung angeboten (Phase `judge`) —
   * deshalb hier der Spieler aus der Reihenfolge, nicht aus der Phase. */
  const player = game && game.order ? (game.players.find((p) => p.id === game.order[game.turn]) || null) : null;
  if (!player || !game.roundPlan) return { allowed: false, reason: 'kein Zug', used: 0, limit: 0 };
  const limit = game.roundPlan.extraTry && game.roundPlan.handicapFor === player.id ? 1 : 0;
  const used = game.retries ? (game.retries[player.id] || 0) : 0;
  return {
    allowed: limit > used,
    reason: limit > 0 ? 'Ausgleich für den letzten Platz' : 'keine Wiederholung vorgesehen',
    used,
    limit,
  };
}

/** Wiederholung zählen. Die Punkte des ersten Versuchs bleiben stehen. */
export function useRetry(game) {
  const st = retryState(game);
  if (!st.allowed) return { ok: false, reason: st.reason, ...st };
  const player = game.players.find((p) => p.id === game.order[game.turn]) || null;
  if (!game.retries) game.retries = {};
  game.retries[player.id] = (game.retries[player.id] || 0) + 1;
  /* Der neue Versuch wird **additiv** gewertet: der bessere der beiden bleibt,
   * der schlechtere verfällt nicht — sonst wäre die Wiederholung ein Risiko. */
  game.phase = 'listen';
  return { ok: true, ...retryState(game) };
}

/** Eine gespielte Note im laufenden Versuch festhalten. */
export function recordNote(game, { midi, time }) {
  const attempt = game.attempts[game.attempts.length - 1];
  if (!attempt || game.phase !== 'playing') return null;
  const note = { midi, time };
  attempt.notes.push(note);
  return note;
}

/**
 * Versuch abschließen und bewerten.
 *
 * `startTime` = Zeitpunkt, zu dem die Aufgabe (nach dem Vorspielen) begann.
 * Standard: die Zeit der ersten gespielten Note. Das ist bewusst großzügig —
 * wer später anfängt, wird nicht dafür bestraft, dass er gewartet hat; die
 * *relativen* Abstände zählen.
 */
export function finishAttempt(game, { startTime = null, assignedStart = null } = {}) {
  if (!game) return null;
  const player = currentPlayer(game);
  const attempt = game.attempts[game.attempts.length - 1];
  if (!player || !attempt) return null;

  if (!attempt.notes.length) {
    const zero = scoreAttempt({
      mode: game.mode,
      evaluation: { total: 1, counts: { correct: 0, late: 0, near: 0, wrong: 0, missing: 1 } },
      difficulty: game.difficulty,
      bpm: game.roundPlan?.bpm || game.bpm,
      assisted: game.assists,
    });
    /* `empty` markiert „nichts gespielt" für die Anzeige. `result` muss
     * mitgegeben werden — sonst greift commitAttempt auf `undefined.total` zu
     * und der Versuch stürzt ab, statt mit 0 Punkten zu enden. */
    attempt.result = { ...zero, empty: true };
    attempt.evaluation = { counts: { correct: 0, late: 0, near: 0, wrong: 0, missing: 1 }, hitRate: 0, meanTimingError: null };
    return commitAttempt(game, player, attempt, {
      accuracy: 0,
      meanTimingError: null,
      evaluation: attempt.evaluation,
      result: attempt.result,
    });
  }

  /* Bezugszeit: die erste gespielte Note. `assignedStart` (falls die App eine
   * feste Startzeit vorgab) wird nur genutzt, wenn er gesetzt ist. */
  const base = startTime != null ? startTime : attempt.notes[0].time;
  const played = attempt.notes.map((n) => ({ midi: n.midi, time: n.time - base }));
  const expected = expectedForPlayer(game, player.id, { startTime: 0 });

  const evaluation = matchNotes(played, expected);
  const handicap = game.roundPlan && game.roundPlan.handicapFor === player.id
    ? game.roundPlan.handicap
    : 0;

  /* Gemessene Spielzeit: von der ersten bis zur letzten gespielten Note.
   * Das ist die ehrliche Grundlage für den Tempobonus im Speed-Modus. */
  const lastPlayed = played.length ? played[played.length - 1].time : null;

  const result = scoreAttempt({
    mode: game.mode,
    evaluation,
    difficulty: game.difficulty,
    bpm: game.roundPlan?.bpm || game.bpm,
    handicap,
    octaves: game.players.length,
    assisted: game.assists,
    elapsedSec: lastPlayed,
  });

  attempt.evaluation = evaluation;
  attempt.result = result;
  return commitAttempt(game, player, attempt, {
    accuracy: evaluation.hitRate,
    meanTimingError: evaluation.meanTimingError,
    evaluation,
    result,
  });
}

function commitAttempt(game, player, attempt, stats) {
  player.points += stats.result.total;
  player.attempts += 1;
  player.lastScore = stats.result.total;
  player.history.push({
    round: game.round,
    points: stats.result.total,
    accuracy: stats.accuracy,
    meanTimingError: stats.meanTimingError,
    handicapBonus: stats.result.breakdown.handicapBonus,
  });

  game.log.push({
    round: game.round,
    playerId: player.id,
    playerName: player.name,
    points: stats.result.total,
    accuracy: stats.accuracy,
    meanTimingError: stats.meanTimingError,
    breakdown: stats.result.breakdown,
  });

  game.phase = 'judge';
  return {
    player,
    result: stats.result,
    evaluation: stats.evaluation || null,
    /** Der Zug ist ausgewertet, aber noch nicht weitergeschaltet. Die UI ruft
     *  `advanceTurn`, wenn sie den Zwischenstand gezeigt hat. */
    canAdvance: true,
  };
}

/**
 * Schaltet zum nächsten Spieler oder beendet die Runde.
 *
 * Nach dem Weiterschalten steht die Phase auf `listen`: Die UI spielt die
 * Aufgabe für den nächsten Spieler vor und ruft dann `startTurn`. Erst dort
 * werden Eingaben angenommen. Dadurch kann kein Ton „zwischen den Zügen" in
 * einen fremden Versuch rutschen.
 *
 * Rückgabe: { roundOver, gameOver, nextPlayerId, standings }
 */
export function advanceTurn(game) {
  if (!game) return { roundOver: true, gameOver: true };
  game.turn += 1;
  if (game.turn < game.order.length) {
    const nextId = game.order[game.turn];
    game.phase = 'listen';
    const player = game.players.find((p) => p.id === nextId) || null;
    return { roundOver: false, gameOver: false, nextPlayerId: nextId, nextPlayer: player };
  }
  game.phase = 'roundEnd';
  const standings = standingsOf(game);
  const gameOver = game.round >= game.rounds;
  return { roundOver: true, gameOver, nextPlayerId: null, standings };
}

/** Rückwärtskompatibler Name (ältere Aufrufer). */
export const nextTurn = advanceTurn;

/** Rangliste der Sitzung (mit Gleichstandsregeln). */
export function standingsOf(game) {
  return rankPlayers(game.players.map((p) => {
    const avgAcc = p.history.length ? p.history.reduce((a, h) => a + h.accuracy, 0) / p.history.length : 0;
    const timings = p.history.map((h) => h.meanTimingError).filter((v) => v != null);
    const meanTiming = timings.length ? timings.reduce((a, b) => a + b, 0) / timings.length : null;
    const bonus = p.history.reduce((a, h) => a + (h.handicapBonus || 0), 0);
    return {
      id: p.id,
      name: p.name,
      points: p.points,
      accuracy: avgAcc,
      meanTimingError: meanTiming,
      difficulty: game.difficulty,
      seat: p.seat,
      octaveLabel: p.octaveLabel,
      handicapBonus: bonus,
    };
  }));
}

/** Sitzung beenden und Ergebnis zusammenfassen. */
export function finishGame(game) {
  if (!game) return null;
  game.phase = 'finished';
  const standings = standingsOf(game);
  const mode = GAME_MODES[game.mode] || GAME_MODES.melodyMemory;
  /* Im Team-Modus ist die interessante Zahl die Summe, nicht der Einzelne:
   * ein Team gewinnt oder verliert zusammen. Die Einzelrangliste bleibt
   * daneben stehen, damit man sieht, wer welchen Teil getragen hat. */
  const teamTotal = mode.team ? standings.reduce((a, s) => a + s.points, 0) : null;
  return {
    team: !!mode.team,
    teamTotal,
    mode: game.modeLabel,
    rounds: game.round,
    difficulty: game.difficulty,
    standings,
    winner: standings[0] ? standings[0].name : null,
    log: game.log.slice(),
    /** War der Sieg durch Gleichstand entschieden? Wichtig für die Ehrlichkeit. */
    decidedByTieBreak: standings.length > 1 && standings[0].points === standings[1].points,
  };
}

export { MODE_POINTS, scoreAttempt, rankPlayers };
