/* Sonic DSP — Learning Engine
 * ----------------------------------------------------------------------------
 * Sieben Lernstufen, vom Tastenfinden bis zum Komponieren. Reine Logik.
 *
 * Warum eine eigene Engine und nicht nur Übungen im UI-Code: Der Fortschritt
 * muss ohne Browser prüfbar sein (Tests), und die Aufgabenauswahl soll
 * deterministisch sein. Beides geht nur, wenn die Entscheidungen hier liegen.
 *
 * Fortschrittsmodell:
 *  - je Stufe eine Trefferquote über die letzten Versuche (gleitendes Fenster),
 *  - Beförderung ab 80 % über mindestens 3 Versuche,
 *  - Rückstufung ab unter 50 % — aber erst ab 4 Versuchen, damit ein einzelner
 *    Ausrutscher nicht sofort zurückwirft.
 *  - Der Fortschritt ist **personenbezogen** und wird separat gespeichert
 *    (nicht im Projekt).
 */

import {
  SCALES,
  scaleNotes,
  mod12,
  noteToName,
  intervalOf,
  keyLabel,
} from './theory.js';
import {
  generateMelody,
  matchNotes,
  rng,
  DIFFICULTY,
  clampDifficulty,
} from './melody.js';

export const LEVELS = [
  {
    id: 'keys',
    index: 1,
    title: 'Tastenerkennung',
    summary: 'Eine Note finden, ohne hinzusehen.',
    why: 'Wer die Lage der Töne kennt, muss beim Spielen nicht mehr suchen. Das ist die Grundlage für alles Weitere.',
    tasks: 'Zufällige Note im markierten Bereich; die Taste muss getroffen werden.',
    skills: ['Notennamen', 'Oktavlage', 'Orientierung am C'],
  },
  {
    id: 'melody',
    index: 2,
    title: 'Einfache Melodien',
    summary: 'Kurze Tonfolgen nachspielen.',
    why: 'Melodien prägen sich über Kontur ein, nicht über einzelne Töne. Hier wird aus Tönen eine Linie.',
    tasks: '3–6 Töne in einer Tonleiter, vorgespielt und nachgespielt.',
    skills: ['Gehör', 'Kontur', 'Tonleitertreue'],
  },
  {
    id: 'timing',
    index: 3,
    title: 'Rhythmus und Timing',
    summary: 'Im Takt bleiben, nicht nur die richtige Taste treffen.',
    why: 'Die richtige Note zur falschen Zeit ist ein Fehler. Timing ist messbar — hier wird es gemessen.',
    tasks: 'Schläge auf ein Metronom, Bewertung in Millisekunden.',
    skills: ['Puls', 'Konstanz', 'Zählzeiten'],
  },
  {
    id: 'intervals',
    index: 4,
    title: 'Intervalle und Akkorde',
    summary: 'Abstände hören und benennen.',
    why: 'Intervalle sind die Bausteine: Eine Terz macht Dur oder Moll, eine Quinte stabilisiert. Wer sie hört, kann Akkorde verstehen.',
    tasks: 'Intervall hören → Töne spielen; Akkord hören → Grundton + Typ.',
    skills: ['Intervallhören', 'Akkordtypen', 'Grundtonhören'],
  },
  {
    id: 'scales',
    index: 5,
    title: 'Tonleitern',
    summary: 'Skalen spielen und ihre Färbung hören.',
    why: 'Eine Skala ist mehr als eine Tonsetzerliste: Sie legt fest, welche Töne spannungsreich sind. Dorisch klingt anders als Äolisch — hörbar.',
    tasks: 'Skala aufwärts/abwärts; Lückenaufgabe; Skala erkennen.',
    skills: ['Fingersatz', 'Skalenfärbung', 'Grundtonhören'],
  },
  {
    id: 'improvisation',
    index: 6,
    title: 'Improvisation',
    summary: 'Frei spielen — mit Rückmeldung statt Note.',
    why: 'Improvisation hat kein „richtig". Bewertet wird, was entsteht: Bleibst du in der Tonart? Bewegst du dich? Wiederholst du dich?',
    tasks: 'Über einer Akkordfolge spielen; Analyse von Skalentreue, Dichte, Register.',
    skills: ['Spontaneität', 'Tonartgefühl', 'Phrasierung'],
  },
  {
    id: 'compose',
    index: 7,
    title: 'Eigenständiges Komponieren',
    summary: 'Eine eigene Melodie bauen und begründen.',
    why: 'Komponieren heißt Entscheidungen treffen. Die Engine prüft keine „Korrektheit", sondern zeigt die Konsequenzen: Wo sind Sprünge, wo Wiederholungen, wo fehlt ein Abschluss?',
    tasks: 'Eigene Noten setzen, Struktur prüfen lassen, aufnehmen.',
    skills: ['Form', 'Motivarbeit', 'Schlussbildung'],
  },
];

export const LEVEL_IDS = LEVELS.map((l) => l.id);
export const levelById = (id) => LEVELS.find((l) => l.id === id) || LEVELS[0];

/* ----------------------------------------------------------------- Fortschritt */

export const PROGRESS_VERSION = 1;
export const PROMOTE_RATE = 0.8;
export const DEMOTE_RATE = 0.5;
const WINDOW = 5;

export function createProgress() {
  return {
    version: PROGRESS_VERSION,
    level: 1,
    difficulty: 1,
    levels: Object.fromEntries(LEVELS.map((l) => [l.id, {
      attempts: 0,
      recent: [],
      best: 0,
      unlocked: l.index === 1,
      completed: false,
    }])),
    totalXp: 0,
    streak: 0,
    updatedAt: null,
  };
}

/**
 * Fortschritt nach einem Versuch aktualisieren.
 *
 * `result` ist das Ergebnis einer Bewertung: { accuracy, levelId, difficulty }
 * Rückgabe: neuer Fortschritt + Ereignis ('promoted' | 'demoted' | null) +
 * Begründung im Klartext (für die Anzeige — die Zahl allein erklärt nichts).
 */
export function recordAttempt(progress, { levelId, accuracy, difficulty = 1 } = {}) {
  const p = progress && progress.levels ? progress : createProgress();
  const level = levelById(levelId);
  const entry = p.levels[level.id];
  const rate = Math.max(0, Math.min(1, Number(accuracy) || 0));

  entry.attempts += 1;
  entry.recent.push(rate);
  if (entry.recent.length > WINDOW) entry.recent.shift();
  entry.best = Math.max(entry.best, rate);

  const mean = entry.recent.reduce((a, b) => a + b, 0) / entry.recent.length;
  let event = null;
  let reason = '';

  if (entry.recent.length >= 3 && mean >= PROMOTE_RATE && !entry.completed) {
    entry.completed = true;
    event = 'promoted';
    const next = LEVELS.find((l) => l.index === level.index + 1);
    if (next) p.levels[next.id].unlocked = true;
    reason = `Im Schnitt ${Math.round(mean * 100)} % über ${entry.recent.length} Versuche — `
      + `Stufe ${level.index} abgeschlossen${next ? `, Stufe ${next.index} freigeschaltet` : ''}.`;
  } else if (
    entry.recent.length >= 4 &&
    mean < DEMOTE_RATE &&
    level.index > 1 &&
    /* Wer den Test auf einer *niedrigeren* Stufe wiederholt, will üben, nicht
     * absteigen — Rückstufung gilt nur für die Stufe, auf der man steht. */
    level.index === p.level &&
    true
  ) {
    event = 'demoted';
    reason = `Im Schnitt nur ${Math.round(mean * 100)} % — zurück auf Stufe ${level.index - 1}.`;
    p.level = Math.max(1, level.index - 1);
    /* Fenster leeren: die alten schwachen Werte gehören zur alten Stufe. */
    entry.recent = [];
  }

  /* Schwierigkeit anpassen: läuft es gut, wird es schwerer; läuft es schlecht,
   * leichter. Das ist die automatische Anpassung — sie greift nur, wenn
   * genug Daten da sind. */
  if (entry.recent.length >= 2) {
    if (mean >= 0.9 && p.difficulty < 5) p.difficulty += 1;
    else if (mean < 0.55 && p.difficulty > 1) p.difficulty -= 1;
    else if (mean >= PROMOTE_RATE && p.difficulty < 5 && entry.recent.at(-1) >= 0.95) p.difficulty += 1;
  }
  p.difficulty = clampDifficulty(p.difficulty);

  /* Stufen, die unter der aktuellen liegen, sind Wiederholung: Sie geben
   * Fortschritt im Können (Trefferquote), aber keine neue Stufe. */
  if (level.index > p.level && entry.completed === false && event !== 'demoted') {
    p.level = Math.min(LEVELS.length, Math.max(p.level, level.index));
  }
  p.totalXp += Math.round(rate * 100 * (1 + (level.index - 1) * 0.2));
  p.streak = rate >= PROMOTE_RATE ? p.streak + 1 : 0;
  p.updatedAt = null; // wird vom Aufrufer gesetzt (keine Zeit im Modul)
  return {
    progress: p,
    event,
    reason,
    mean,
    levelId: level.id,
    levelIndex: level.index,
    recommendedDifficulty: p.difficulty,
  };
}

/** Nächste sinnvolle Übung (deterministisch, aber abwechslungsreich). */
export function nextLevel(progress) {
  const p = progress && progress.levels ? progress : createProgress();
  for (const l of LEVELS) if (p.levels[l.id] && !p.levels[l.id].completed) return l;
  return LEVELS[LEVELS.length - 1];
}

export function progressSummary(progress) {
  const p = progress || createProgress();
  const done = LEVELS.filter((l) => p.levels[l.id] && p.levels[l.id].completed).length;
  return {
    level: p.level,
    done,
    total: LEVELS.length,
    percent: Math.round((done / LEVELS.length) * 100),
    difficulty: p.difficulty,
    xp: p.totalXp,
    streak: p.streak,
    unlocked: LEVELS.filter((l) => p.levels[l.id] && p.levels[l.id].unlocked).map((l) => l.id),
  };
}

/** Serialisierung (der Aufrufer schreibt sie, dieses Modul kennt keinen Speicher). */
export function serializeProgress(progress) {
  const p = progress || createProgress();
  return JSON.stringify({ ...p, version: PROGRESS_VERSION });
}

export function parseProgress(text) {
  if (!text) return { progress: createProgress(), errors: [] };
  try {
    const raw = typeof text === 'string' ? JSON.parse(text) : text;
    if (!raw || typeof raw !== 'object' || !raw.levels) {
      return { progress: createProgress(), errors: ['Fortschritt ohne Stufen — neu begonnen.'] };
    }
    const base = createProgress();
    /* Additiv zusammenführen: unbekannte Stufen bleiben erhalten, fehlende
     * bekommen Defaults. So überlebt ein Fortschritt auch eine neue Stufe. */
    const levels = { ...base.levels };
    for (const [id, entry] of Object.entries(raw.levels)) {
      if (!levels[id]) continue;
      /* Nur bekannte Felder übernehmen. Vorher wurde der ganze Eintrag
       * gespreadet — ein fremdes `recent`-Array mit Nicht-Zahlen oder ein
       * `attempts: "viele"` landete damit ungeprüft im Fortschritt und
       * verfälschte später jede Auswertung. */
      if (!entry || typeof entry !== 'object') continue;
      levels[id] = {
        ...levels[id],
        attempts: Number.isFinite(Number(entry.attempts)) ? Math.max(0, Number(entry.attempts)) : levels[id].attempts,
        recent: Array.isArray(entry.recent)
          ? entry.recent.filter((r) => Number.isFinite(Number(r))).slice(-WINDOW).map(Number)
          : [],
        best: Number.isFinite(Number(entry.best)) ? Number(entry.best) : levels[id].best,
        /* Freischaltung und Abschluss sind Wahrheitswerte und werden als
         * solche gelesen — vorher kamen sie per Spread ungeprüft durch. */
        unlocked: entry.unlocked === undefined ? levels[id].unlocked : !!entry.unlocked,
        completed: !!entry.completed,
      };
    }
    /* Unbekannte Versionen: nicht blind übernehmen. Eine höhere Version kann
     * Felder enthalten, die diese Fassung nicht kennt — sie würde sie
     * mitschleppen und beim nächsten Speichern wieder schreiben. Deshalb
     * bleibt die Version auf der bekannten, und die Daten werden additiv
     * gelesen. */
    /* Kein `version`-Feld = Altbestand vor der Versionierung: unbedenklich,
     * die Form ist dieselbe. Nur eine **abweichende** Version ist ein Hinweis. */
    const hasVersion = raw.version != null;
    const versionOk = !hasVersion || Number(raw.version) === PROGRESS_VERSION;
    return {
      progress: {
        ...base,
        ...(versionOk ? raw : {}),
        version: PROGRESS_VERSION,
        levels,
        level: Math.max(1, Math.min(LEVELS.length, Number(raw.level) || 1)),
        difficulty: clampDifficulty(raw.difficulty),
      },
      errors: versionOk ? [] : [`Fortschritt aus anderer Version (${raw.version}) — additiv übernommen.`],
    };
  } catch (err) {
    return { progress: createProgress(), errors: [`Fortschritt nicht lesbar: ${err.message}`] };
  }
}

/* -------------------------------------------------------------- Aufgabenbau */

/**
 * Aufgabe für eine Stufe erzeugen.
 *
 * Rückgabe: ein Objekt mit `type` und den Daten, die die UI zum Stellen und die
 * Bewertung zum Prüfen braucht. **Es enthält keine Lösung, die man im UI
 * verstecken müsste** — die UI zeigt ohnehin nur, was der Nutzer schon weiß.
 */
export function buildTask({
  levelId = 'keys',
  difficulty = 1,
  seed = 1,
  scaleId = 'major',
  rootPc = 0,
  range = { low: 48, high: 72 },
} = {}) {
  const level = levelById(levelId);
  const d = clampDifficulty(difficulty);
  const rand = rng(seed);

  if (level.id === 'keys') {
    const notes = scaleNotes(rootPc, scaleId, { octaves: Math.max(1, Math.ceil((range.high - range.low) / 12)) })
      .filter((n) => n >= range.low && n <= range.high);
    const pool = notes.length ? notes : [60];
    const target = pool[Math.floor(rand() * pool.length)];
    return {
      type: 'findNote',
      levelId: level.id,
      difficulty: d,
      target,
      label: noteToName(target),
      prompt: `Spiele ${noteToName(target)}.`,
      hint: `Oktave ${Math.floor(target / 12) - 1}, ${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][mod12(target)]}.`,
      scaleId,
      rootPc,
    };
  }

  if (level.id === 'melody') {
    const melody = generateMelody({
      seed,
      difficulty: d,
      scaleId,
      rootPc,
      rootMidi: 60 + mod12(rootPc),
      slots: 4 + d * 2,
    });
    return {
      type: 'playMelody',
      levelId: level.id,
      difficulty: d,
      melody,
      prompt: 'Hör zu und spiele nach.',
      hint: `${melody.notes.length} Töne in ${keyLabel(rootPc, scaleId)}.`,
      scaleId,
      rootPc,
    };
  }

  if (level.id === 'compose') {
    /* Komponieren hat kein Soll. Die Aufgabe ist ein Gerüst: Tonart, Länge,
     * ein Motiv als Startidee. Bewertet wird danach die Struktur
     * (`analyseComposition`), nicht die Übereinstimmung mit einer Vorgabe. */
    const motif = generateMelody({
      seed,
      difficulty: 1,
      scaleId,
      rootPc,
      rootMidi: 60 + mod12(rootPc),
      slots: 3,
    });
    return {
      type: 'compose',
      levelId: level.id,
      difficulty: d,
      scaleId,
      rootPc,
      motif,
      bars: 2,
      prompt: 'Baue eine eigene Melodie — zwei Takte, Tonart freiwillig.',
      hint: `Startidee: ${motif.notes.map((n) => noteToName(n.midi)).join(' ')}. `
        + 'Du darfst sie übernehmen, verändern oder verwerfen.',
    };
  }

  if (level.id === 'timing') {
    return {
      type: 'playRhythm',
      levelId: level.id,
      difficulty: d,
      bpm: 70 + d * 12,
      subdivision: d >= 3 ? 4 : 2,
      bars: 2,
      prompt: 'Spiele gleichmäßig auf den Klick.',
      hint: `Zähle laut mit: 1 und 2 und …`,
    };
  }

  if (level.id === 'intervals') {
    const semis = [1, 2, 3, 4, 5, 7, 9, 12][Math.floor(rand() * 8)];
    const base = 60 + Math.floor(rand() * 5);
    const second = base + semis;
    const interval = intervalOf(base, second);
    return {
      type: 'playInterval',
      levelId: level.id,
      difficulty: d,
      from: base,
      to: second,
      semitones: semis,
      interval,
      prompt: `Höre das Intervall und spiele beide Töne.`,
      hint: interval ? `${interval.label}: ${interval.character}` : '',
      rootPc,
    };
  }

  if (level.id === 'scales') {
    const scale = SCALES[scaleId] || SCALES.major;
    const notes = scaleNotes(rootPc, scaleId, { octaves: 1, startOctave: 4 });
    return {
      type: 'playScale',
      levelId: level.id,
      difficulty: d,
      notes,
      scaleId,
      rootPc,
      prompt: `Spiele ${keyLabel(rootPc, scaleId)} aufwärts.`,
      hint: `${scale.label}: ${scale.mood}`,
      /** Für Lückenaufgaben: Index, der fehlt (nur auf höheren Stufen). */
      gapIndex: d >= 3 ? 1 + Math.floor(rand() * (notes.length - 2)) : null,
    };
  }

  /* improvisation */
  return {
    type: 'improvise',
    levelId: level.id,
    difficulty: d,
    scaleId,
    rootPc,
    prompt: 'Spiele frei über die laufende Begleitung.',
    hint: `Passende Töne: ${keyLabel(rootPc, scaleId)}. Alles andere ist erlaubt — nur bewusst.`,
    rootPc,
  };
}

/**
 * Bewertet eine Improvisation.
 *
 * Kein „richtig/falsch", sondern eine Beschreibung: Wie viel blieb in der
 * Tonart, wie bewegt war die Linie, wie groß der Ambitus, wie viele
 * Wiederholungen. Das ist ehrlich — und für Lernende nützlicher als eine Note.
 */
export function evaluateImprovisation(notes, { rootPc = 0, scaleId = 'major', bpm = 100 } = {}) {
  const list = (notes || []).filter((n) => Number.isFinite(n.midi));
  if (!list.length) {
    return {
      empty: true,
      inScaleRate: 0,
      notes: 0,
      range: 0,
      verdict: 'keine Noten gespielt',
      observations: ['Es wurde nichts gespielt — ohne Noten gibt es nichts zu beschreiben.'],
    };
  }
  const scale = SCALES[scaleId] || SCALES.major;
  const pcs = list.map((n) => mod12(n.midi));
  const inScaleCount = pcs.filter((pc) => scale.steps.includes(mod12(pc - mod12(rootPc)))).length;
  const inScaleRate = inScaleCount / list.length;

  const mids = list.map((n) => n.midi);
  const range = Math.max(...mids) - Math.min(...mids);

  /* Dichte: Noten pro Sekunde, wenn Zeiten vorhanden sind. */
  let density = null;
  if (list.every((n) => Number.isFinite(n.time))) {
    const span = Math.max(...list.map((n) => n.time)) - Math.min(...list.map((n) => n.time));
    density = span > 0 ? list.length / span : null;
  }

  /* Wiederholungen: Anteil direkt aufeinanderfolgender gleicher Töne. */
  let repeats = 0;
  for (let i = 1; i < list.length; i++) if (list[i].midi === list[i - 1].midi) repeats += 1;
  const repeatRate = repeats / Math.max(1, list.length - 1);

  const observations = [];
  if (inScaleRate >= 0.95) observations.push('Praktisch alle Töne liegen in der Tonart — das klingt gefestigt.');
  else if (inScaleRate >= 0.8) observations.push(`${Math.round(inScaleRate * 100)} % der Töne liegen in der Tonart; die übrigen wirken als Farbe oder Reibung.`);
  else observations.push(`Nur ${Math.round(inScaleRate * 100)} % der Töne liegen in der Tonart — das kann Absicht sein (Spannung), klingt aber schnell zufällig.`);

  if (range <= 4) observations.push('Der Tonumfang ist eng (unter einer Quinte) — die Linie bleibt an einer Stelle stehen.');
  else if (range >= 19) observations.push('Der Tonumfang ist sehr weit (über anderthalb Oktaven) — prüfe, ob die Sprünge singbar sind.');
  else observations.push(`Tonumfang: ${range} Halbtöne — das ist ein gut singbarer Bereich.`);

  if (density != null) {
    if (density < 1) observations.push('Sehr wenige Noten pro Sekunde — es entstehen lange Pausen.');
    else if (density > 6) observations.push('Sehr dichte Linie — zwischen den Tönen bleibt kaum Raum.');
    else observations.push(`Dichte: ${density.toFixed(1)} Noten pro Sekunde.`);
  }

  if (repeatRate > 0.35) observations.push('Viele direkt wiederholte Töne — das wirkt wie Stocken statt Bewegung.');

  /* Passender Schluss: endet die Linie auf Grundton oder Quinte? */
  const last = mod12(list[list.length - 1].midi - mod12(rootPc));
  if (last === 0) observations.push('Der Schluss liegt auf dem Grundton — das klingt abgeschlossen.');
  else if (last === 7) observations.push('Der Schluss liegt auf der Quinte — offen, aber stabil.');
  else observations.push('Der Schluss liegt nicht auf Grundton oder Quinte — die Linie bleibt offen.');

  return {
    empty: false,
    notes: list.length,
    inScaleRate,
    range,
    density,
    repeatRate,
    lastDegree: last,
    verdict: `${list.length} Noten, ${Math.round(inScaleRate * 100)} % in der Tonart, Umfang ${range} Halbtöne`,
    observations,
  };
}

export { matchNotes, generateMelody, DIFFICULTY };

/* --------------------------------------------------------- Komposition prüfen */

/**
 * Beschreibt eine eigene Melodie, statt sie zu benoten.
 *
 * Geprüft werden musikalische Konsequenzen, die man begründen kann:
 *  - Schlussnote auf Grundton/Quinte/Terz? (klingt abgeschlossen?)
 *  - gibt es ein wiederkehrendes Motiv? (Zusammenhalt)
 *  - größter Sprung? (singbar?)
 *  - wie viele Noten liegen außerhalb der gewählten Tonart?
 *
 * `notes`: [{ midi, dur? }] in Spielreihenfolge.
 */
export function analyseComposition(notes, { rootPc = 0, scaleId = 'major' } = {}) {
  const list = (notes || []).filter((n) => Number.isFinite(n.midi));
  if (list.length < 2) {
    return {
      empty: true,
      observations: ['Für eine Analyse braucht es mindestens zwei Noten.'],
      suggestions: [],
    };
  }
  const scale = SCALES[scaleId] || SCALES.major;
  const degreeOf = (midi) => {
    const rel = mod12(midi - mod12(rootPc));
    const i = scale.steps.indexOf(rel);
    return i < 0 ? 0 : i + 1;
  };
  const degrees = list.map((n) => degreeOf(n.midi));
  const outside = degrees.filter((d) => d === 0).length;

  const observations = [];
  const suggestions = [];

  /* Schluss */
  const lastDeg = degrees[degrees.length - 1];
  if (lastDeg === 1) observations.push('Die Melodie endet auf dem Grundton — sie klingt abgeschlossen.');
  else if (lastDeg === 5) observations.push('Die Melodie endet auf der Quinte — offen, aber stabil.');
  else if (lastDeg === 3 || lastDeg === 8) observations.push('Die Melodie endet auf der Terz — weich, aber nicht ganz zu.');
  else if (lastDeg === 0) observations.push('Die letzte Note liegt außerhalb der Tonart — ein bewusster Bruch oder ein Versehen?');
  else {
    observations.push(`Die Melodie endet auf Stufe ${lastDeg} — das klingt nicht nach einem Schluss.`);
    suggestions.push('Setze ans Ende den Grundton (Stufe 1) oder die Quinte (Stufe 5).');
  }

  /* Motiv: kommen die ersten drei Stufen später noch einmal vor? */
  const motif = degrees.slice(0, Math.min(3, degrees.length)).join(',');
  let motifHits = 0;
  for (let i = 1; i + 2 < degrees.length; i++) {
    if (degrees.slice(i, i + 3).join(',') === motif) motifHits += 1;
  }
  if (motifHits > 0) observations.push(`Das Anfangsmotiv kommt ${motifHits}× wieder vor — das gibt der Melodie Halt.`);
  else suggestions.push('Wiederhole die ersten Töne später — Wiederholung ist das einfachste Mittel für Zusammenhalt.');

  /* Sprünge */
  let maxLeap = 0;
  for (let i = 1; i < list.length; i++) maxLeap = Math.max(maxLeap, Math.abs(list[i].midi - list[i - 1].midi));
  if (maxLeap > 9) {
    observations.push(`Der größte Sprung ist ${maxLeap} Halbtöne (über eine Sexte).`);
    suggestions.push('Sehr große Sprünge sind schwer zu singen — prüfe, ob ein Zwischenton hilft.');
  } else if (maxLeap <= 4) {
    observations.push(`Der größte Sprung ist ${maxLeap} Halbtöne — die Linie bleibt nah beieinander.`);
  } else {
    observations.push(`Der größte Sprung ist ${maxLeap} Halbtöne — gut singbar.`);
  }

  /* Tonart */
  if (outside > 0) {
    observations.push(`${outside} von ${list.length} Noten liegen außerhalb von ${keyLabel(rootPc, scaleId)}.`);
    suggestions.push('Töne außerhalb der Tonart sind kein Fehler — sie erzeugen Spannung. Sie sollten aber eine Absicht haben.');
  }

  /* Wiederholungen */
  let repeats = 0;
  for (let i = 1; i < degrees.length; i++) if (degrees[i] === degrees[i - 1]) repeats += 1;
  if (repeats / (degrees.length - 1) > 0.4) {
    observations.push(`${repeats} direkte Wiederholungen — die Melodie bleibt oft stehen.`);
    suggestions.push('Bewege dich zwischen den Wiederholungen — ein Schritt auf oder ab genügt.');
  }

  return {
    empty: false,
    notes: list.length,
    degrees,
    outside,
    maxLeap,
    motifHits,
    repeats,
    observations,
    suggestions,
  };
}
