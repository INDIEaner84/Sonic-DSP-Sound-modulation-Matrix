/* Sonic DSP — Bereich GAME (Octave Duel)
 * ----------------------------------------------------------------------------
 * Die Spiellogik liegt vollständig in `js/game.js` und `js/scoring.js`; dieses
 * Modul macht daraus eine Oberfläche und spielt die Melodien über die Engine.
 *
 * Zwei Dinge, die hier bewusst so sind:
 *  1. **Kein Ton zählt außerhalb des Zuges.** `noteOn` wird nur während
 *     `playing` weitergegeben — nicht beim Vorspielen, nicht zwischen den Zügen.
 *  2. **Die Oktavzuordnung ist sichtbar.** Jeder Spieler sieht seine Lage im
 *     Bühnen-Listeneintrag; die Tastatur wird beim Zug auf dessen Oktave
 *     gestellt.
 */

import {
  createGame,
  startRound,
  startTurn,
  retryState,
  useRetry,
  beginAttempt,
  recordNote,
  finishAttempt,
  advanceTurn,
  standingsOf,
  finishGame,
  currentPlayer,
  expectedForPlayer,
  GAME_MODES,
  GAME_MODE_IDS,
  OCTAVE_RANGES,
} from './game.js';

import { noteToName } from './theory.js';
import {
  el,
  fillSelect,
  playSequence,
  ms,
  percent,
  readJson,
  writeJson,
} from './view-common.js';

export const GAME_STORAGE_KEY = 'sonicdsp.scores';

export function createGameView({
  doc = document,
  engine,
  clock,
  views,
  toast = () => {},
  getTrackId,
  onPlayerTurn = null,
}) {
  const $ = (id) => doc.getElementById(id);
  const now = () => clock.now();

  const state = {
    game: null,
    seq: null,
    answerStart: null,
    phase: 'idle', // idle | ready | listen | play | judge | roundEnd | finished
    lastResult: null,
    bestScores: [],
  };

  /* ---------------------------------------------------------------- Anzeige */

  function renderSetup() {
    const hint = $('gameModeHint');
    const mode = GAME_MODES[$('gameMode')?.value || 'melodyMemory'];
    if (hint && mode) hint.textContent = mode.hint;
    const tag = $('gameTag');
    if (tag && !state.game) tag.textContent = 'BEREIT';
  }

  function renderRound() {
    const host = $('gameRound');
    if (!host) return;
    host.innerHTML = '';
    if (!state.game) {
      host.append(el('div', null, `${$('gamePlayers')?.options.length || 2} Spieler · `
        + `${GAME_MODES[$('gameMode')?.value || 'melodyMemory'].label}`));
      return;
    }
    const g = state.game;
    host.append(
      el('div', null, `Runde ${g.round} von ${g.rounds}`),
      el('div', null, `${g.modeLabel} · Stufe ${g.difficulty}/5`),
    );
    if (g.roundPlan) {
      host.append(el('div', null,
        `Reihenfolge: ${g.roundPlan.order.map((id) => g.players.find((p) => p.id === id)?.name).join(' → ')}`));
      if (g.roundPlan.handicap > 0) {
        const last = g.players.find((p) => p.id === g.roundPlan.handicapFor);
        host.append(el('div', null,
          `Ausgleich: ${last ? last.name : '—'} +${Math.round(g.roundPlan.handicap * 100)} % (spielt zuletzt)`));
      }
    }
  }

  function renderMelody() {
    const host = $('gameMelody');
    if (!host) return;
    host.innerHTML = '';
    if (!state.game || !state.game.melody) {
      host.append(el('span', 'hint', 'Noch keine Melodie — Spiel starten.'));
      return;
    }
    const g = state.game;
    for (const n of g.melody.notes) {
      const chip = el('span', 'melody-note', noteToName(n.midi));
      chip.dataset.slot = String(n.slot);
      host.appendChild(chip);
    }
    /* Bei Hilfen (assists) werden Notennamen gezeigt; sonst nur Punkte, damit
     * der Modus Melody Memory nicht durch Lesen lösbar ist. */
    if (!g.assists) {
      host.querySelectorAll('.melody-note').forEach((c) => {
        c.style.color = 'transparent';
        c.title = 'Notennamen ausgeblendet (Hilfen aus)';
      });
    }
  }

  function renderPlayers() {
    const host = $('gamePlayersList');
    if (!host) return;
    host.innerHTML = '';
    if (!state.game) {
      const n = Number($('gamePlayers')?.value || 2);
      /* Vorschau der Oktavzuordnung vor dem Start. */
      const preview = createGame({ players: n, mode: 'melodyMemory' });
      for (const p of preview.players) {
        const row = el('div', 'game-player');
        row.append(
          el('span', 'game-player-rank', String(p.seat + 1)),
          (() => {
            const b = el('div');
            b.append(el('span', 'game-player-name', p.name), el('span', 'game-player-oct', p.octaveLabel));
            return b;
          })(),
          el('span', 'game-player-points', '0'),
        );
        host.appendChild(row);
      }
      return;
    }

    const g = state.game;
    const standings = standingsOf(g);
    const current = currentPlayer(g);
    const maxPoints = Math.max(1, ...standings.map((s) => s.points));
    for (const s of standings) {
      const row = el('div', 'game-player');
      if (current && current.id === s.id) row.classList.add('is-turn');
      row.append(
        el('span', 'game-player-rank', s.tied ? '=' : String(s.rank)),
        (() => {
          const b = el('div');
          b.append(el('span', 'game-player-name', s.name), el('span', 'game-player-oct', s.octaveLabel));
          return b;
        })(),
        el('span', 'game-player-points', String(s.points)),
      );
      const bar = el('div', 'game-player-bar');
      const fill = el('i');
      fill.style.width = `${(s.points / maxPoints) * 100}%`;
      bar.appendChild(fill);
      row.appendChild(bar);
      host.appendChild(row);
    }
  }

  function renderScore() {
    const host = $('gameScoreBody');
    if (!host) return;
    host.innerHTML = '';
    if (!state.game) {
      host.append(el('p', 'hint', 'Punkte erscheinen nach dem ersten Versuch.'));
      renderRules();
      return;
    }
    const standings = standingsOf(state.game);
    for (const s of standings) {
      const row = el('div', 'score-row');
      row.append(
        el('span', null, String(s.rank)),
        el('span', null, s.name),
        el('span', 'pts', String(s.points)),
        el('span', 'bonus', s.handicapBonus ? `+${s.handicapBonus}` : ''),
      );
      host.appendChild(row);
      if (s.tieBreak) {
        const tie = el('div', 'score-row');
        tie.append(el('span'), el('span', 'tie', s.tieBreak));
        host.appendChild(tie);
      }
    }
    const mode = GAME_MODES[state.game.mode] || GAME_MODES.melodyMemory;
    if (mode.team) {
      /* Im Team-Modus ist die Summe die Wertung. Die Einzelpunkte bleiben
       * sichtbar, damit man sieht, wer welchen Abschnitt getragen hat. */
      const total = standings.reduce((a, s) => a + s.points, 0);
      const teamRow = el('div', 'score-row is-team');
      teamRow.append(el('span', null, 'Σ'), el('span', null, 'Team gesamt'),
        el('span', 'pts', String(total)), el('span'));
      host.appendChild(teamRow);
    }
    const detail = el('p', 'hint',
      `${percent(standings[0].accuracy)} Trefferquote beim Führenden`
      + (standings[0].meanTimingError != null ? ` · ⌀ ${ms(standings[0].meanTimingError)}` : '')
      + (mode.team ? ' · Im Team zählt die Summe, nicht der Einzelne.' : ''));
    host.appendChild(detail);
    renderRules();
  }

  function renderRules() {
    const host = $('gameRules');
    if (!host) return;
    host.innerHTML = '';
    const list = doc.createElement('ul');
    /* Maßgeblich ist die Auswahl im Formular: sie bestimmt, was beim nächsten
     * „Start" passiert. Läuft schon eine Sitzung, wird der Text trotzdem
     * aktualisiert — der Spieler wählt den Modus für den **nächsten** Lauf,
     * und der Regeltext muss dazu passen, nicht zum alten Spiel. */
    const selected = $('gameMode')?.value;
    const mode = GAME_MODES[selected]
      || GAME_MODES[state.game ? state.game.mode : 'melodyMemory']
      || GAME_MODES.melodyMemory;
    const modeRule = mode.team
      ? 'Team Challenge: die Melodie wird aufgeteilt — jeder spielt seinen Abschnitt, gewertet wird die Summe. Fehlt ein Abschnitt, fehlt er im Ganzen.'
      : mode.alternating
        ? 'Call and Response: der Call wird vorgespielt, nur die Antwort ist zu spielen. Der Call ist keine Aufgabe.'
        : mode.reverse
          ? 'Reverse Melody: gespielt wird die Melodie rückwärts — die Töne bleiben, die Reihenfolge dreht sich.'
          : null;
    const items = [
      ...(modeRule ? [modeRule] : []),
      'Trefferpunkte: jede richtige Note zählt, multipliziert mit der Schwierigkeitsstufe (×1,0 bis ×2,0).',
      'Timing-Bonus: volle Punkte bei exaktem Timing, linear abnehmend bis zum doppelten Toleranzfenster.',
      'Ausgleich: nur der Letztplatzierte bekommt einen Zuschlag (10–35 %, je nach Rückstand). Er wird separat ausgewiesen.',
      'Hilfen: mit Notennamen/markierten Tasten gibt es 25 % Abschlag — sichtbar als eigener Posten.',
      'Gleichstand: Punkte → Trefferquote → Timing → Schwierigkeit → Startnummer.',
      'Oktave: Jede richtige Tonhöhe in deiner Oktave zählt. Eine Oktave tiefer zu spielen ist kein Fehler — das ist die Aufgabe.',
    ];
    for (const i of items) list.appendChild(el('li', null, i));
    host.appendChild(list);
  }

  function renderTurn(text) {
    const host = $('gameTurn');
    if (host) host.textContent = text;
  }

  /* ------------------------------------------------------------------ Ablauf */

  function startGame() {
    const players = Number($('gamePlayers').value);
    const g = createGame({
      players,
      mode: $('gameMode').value,
      difficulty: Number($('gameDifficulty').value),
      rounds: Number($('gameRounds').value),
      bpm: 100,
      seed: (Date.now() % 100000) | 0,
      scaleId: 'major',
      rootPc: 0,
      assists: !!$('gameAssists')?.checked,
    });
    state.game = g;
    state.lastResult = null;
    const plan = startRound(g);
    state.phase = 'listen';
    renderRound();
    renderPlayers();
    renderScore();
    renderMelody();
    setPhaseTag('RUNDE', `${plan.round}`);
    renderTurn(`Runde ${plan.round}: Höre die Melodie. Reihenfolge: `
      + `${plan.order.map((id) => g.players.find((p) => p.id === id).name).join(' → ')}`);
    $('gameNextBtn').disabled = false;
    $('gameListenBtn').disabled = false;
    $('gameStartBtn').textContent = 'Neu starten';
    playRoundMelody();
  }

  function setPhaseTag(text, extra) {
    const tag = $('gamePhase');
    if (tag) tag.textContent = extra ? `${text} ${extra}` : text;
    const t = $('gameTag');
    if (t) t.textContent = text;
  }

  /** Spielt die Aufgabe für den aktuellen Spieler vor. */
  function playRoundMelody() {
    if (!state.game || !engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN', 'warn');
      return;
    }
    const g = state.game;
    const player = currentPlayer(g) || g.players.find((p) => p.id === g.order[g.turn]);
    if (!player) return;
    const trackId = getTrackId ? getTrackId() : null;
    if (state.seq) state.seq.stop();

    const slotSec = 0.5;
    const expected = expectedForPlayer(g, player.id, { startTime: 0, slotSeconds: slotSec });
    const notes = expected.map((n) => ({ midi: n.midi, time: n.time, dur: slotSec * 0.9 }));

    /* Einzähler-Klicks vor dem Vorspielen. */
    const base = engine.ctx.currentTime + 0.1;
    for (let i = 0; i < 4; i++) engine.click(base + i * slotSec, i === 0);

    state.seq = playSequence(engine, notes, {
      trackId,
      now: base + 4 * slotSec,
      onNote: ({ midi }) => {
        const chip = doc.querySelector(`.melody-note[data-slot="${slotOf(midi, expected)}"]`);
        if (chip) {
          chip.classList.add('is-playing');
          setTimeout(() => chip.classList.remove('is-playing'), 200);
        }
        if (onPlayerTurn) onPlayerTurn(player.id, midi);
      },
    });

    setPhaseTag('VORSPIEL');
    renderTurn(`${player.name} hört die Aufgabe in ${player.octaveLabel}. Danach ist er dran.`);

    const listenMs = (4 * slotSec + (expected.at(-1)?.time ?? 0) + slotSec) * 1000 + 300;
    setTimeout(() => {
      if (state.game !== g || g.phase === 'judge' || g.phase === 'roundEnd') return;
      armPlayer();
    }, listenMs);
  }

  function slotOf(midi, expected) {
    const found = expected.find((e) => e.midi === midi);
    return found ? found.slot : -1;
  }

  /** Spieler ist dran: Zug freigeben, Tastatur auf seine Oktave. */
  function armPlayer() {
    const g = state.game;
    if (!g) return;
    const player = startTurn(g);
    if (!player) return;
    state.phase = 'play';
    state.answerStart = null;
    beginAttempt(g);
    setPhaseTag('DEIN ZUG');
    renderPlayers();
    renderTurn(`Jetzt spielt ${player.name} — in ${player.octaveLabel}. `
      + 'Nach der letzten Note auf „Weiter".');
    if (onPlayerTurn) onPlayerTurn(player.id, null);
  }

  function gameNoteOn(note, velocity = 0.8) {
    const g = state.game;
    if (!g || state.phase !== 'play') return;
    if (state.answerStart == null) state.answerStart = now();
    recordNote(g, { midi: note, time: now() });
    /* Treffer sofort sichtbar machen — ohne die Note zu bewerten, nur zum Sehen. */
    const player = currentPlayer(g);
    if (!player) return;
    const expected = expectedForPlayer(g, player.id);
    const hit = expected.find((e) => e.midi === note);
    if (hit) {
      const chip = doc.querySelector(`.melody-note[data-slot="${hit.slot}"]`);
      if (chip) chip.classList.add('is-hit');
    }
    void velocity;
  }

  function nextTurn() {
    const g = state.game;
    if (!g) return;
    if (state.phase === 'listen') {
      armPlayer();
      return;
    }
    /* Nach einem Versuch mit offener Wiederholung: „Weiter" nimmt das Ergebnis
     * an, ohne neu zu spielen. */
    if (state.phase === 'judge-retry') {
      state.phase = 'judge';
      proceedAfterTurn(g);
      return;
    }
    if (state.phase !== 'play') return;

    const result = finishAttempt(g, { startTime: state.answerStart });
    state.lastResult = result;
    state.phase = 'judge';

    /* Karten der verpassten Noten rot markieren. */
    const player = currentPlayer(g);
    if (player && result && result.evaluation) {
      for (const r of result.evaluation.results) {
        if (r.verdict === 'missing' || r.verdict === 'wrong') {
          const chip = doc.querySelector(`.melody-note[data-slot="${r.expected.slot ?? -1}"]`);
          if (chip) chip.classList.add('is-miss');
        }
      }
    }

    if (result) {
      const b = result.result.breakdown;
      renderTurn(`${result.player.name}: ${result.result.total} Punkte · `
        + `${b.hits}/${b.totalNotes} Treffer`
        + (b.handicapBonus ? ` · Ausgleich +${b.handicapBonus}` : '')
        + (b.assistancePenalty ? ` · Hilfe ${b.assistancePenalty}` : ''));
    }

    renderPlayers();
    renderScore();

    /* Ausgleichswiederholung: nur dem Letztplatzierten, nur einmal pro Runde.
     * Der Versuch bleibt in der Wertung; „Nochmal" beginnt denselben Zug neu. */
    const retry = retryState(g);
    const retryBtn = $('gameRetryBtn');
    if (retryBtn) {
      retryBtn.disabled = !retry.allowed;
      retryBtn.textContent = retry.allowed ? 'Nochmal (Ausgleich)' : 'Nochmal';
      retryBtn.title = retry.allowed
        ? 'Einmalige Wiederholung für den letzten Platz — der bessere Versuch zählt'
        : retry.reason;
    }
    if (retry.allowed) {
      renderTurn('Du bist Letzter — du darfst diesen Zug einmal wiederholen. '
        + '„Nochmal" startet ihn neu, „Weiter" nimmt das Ergebnis an.');
      state.phase = 'judge-retry';
      return;
    }

    proceedAfterTurn(g);
  }

  /** Zug abschließen: nächster Spieler oder Rundenende. */
  function proceedAfterTurn(g) {
    const retryBtn = $('gameRetryBtn');
    if (retryBtn) retryBtn.disabled = true;
    const adv = advanceTurn(g);
    if (adv.roundOver) {
      state.phase = 'roundEnd';
      setPhaseTag('RUNDENENDE');
      if (adv.gameOver) {
        endGame();
      } else {
        renderTurn(`Runde ${g.round} beendet. `
          + `${adv.standings[0].name} führt mit ${adv.standings[0].points} Punkten.`);
        $('gameNextBtn').textContent = 'Nächste Runde';
        $('gameNextBtn').disabled = false;
      }
      renderScore();
    } else {
      const nextP = g.players.find((p) => p.id === adv.nextPlayerId);
      state.phase = 'listen';
      setPhaseTag('VORSPIEL');
      renderTurn(`Weiter mit ${nextP ? nextP.name : '—'} (${nextP ? nextP.octaveLabel : ''}).`);
      renderPlayers();
      setTimeout(() => playRoundMelody(), 500);
    }
  }

  /** Wiederholung starten (nur wenn sie zusteht). */
  function retryTurn() {
    const g = state.game;
    if (!g || state.phase !== 'judge-retry') return;
    const r = useRetry(g);
    if (!r.ok) {
      toast(r.reason, 'warn');
      return;
    }
    state.phase = 'listen';
    setPhaseTag('WIEDERHOLUNG');
    const player = g.players.find((p) => p.id === g.order[g.turn]);
    renderTurn(`${player ? player.name : '—'}: Ausgleichswiederholung. `
      + 'Dein erster Versuch bleibt in der Wertung.');
    renderPlayers();
    setTimeout(() => playRoundMelody(), 400);
  }

  function endGame() {
    const g = state.game;
    const summary = finishGame(g);
    state.phase = 'finished';
    setPhaseTag('ENDE');
    $('gameNextBtn').textContent = 'Neues Spiel';
    $('gameNextBtn').disabled = false;
    renderTurn(`Spiel beendet. Sieger: ${summary.winner}`
      + (summary.decidedByTieBreak ? ' — entschieden durch Gleichstandsregel (gleiche Punktzahl).' : ''));
    renderScore();
    saveScore(summary);
    toast(`Spiel beendet: ${summary.winner} gewinnt`, 'ok');
  }

  function nextButton() {
    const g = state.game;
    if (!g || state.phase === 'finished') {
      startGame();
      return;
    }
    if (state.phase === 'roundEnd') {
      startRound(g);
      state.phase = 'listen';
      renderRound();
      renderMelody();
      setPhaseTag('RUNDE', `${g.round}`);
      playRoundMelody();
      $('gameNextBtn').textContent = 'Weiter';
      return;
    }
    nextTurn();
  }

  /* ------------------------------------------------------------- Bestenliste */

  function saveScore(summary) {
    const { data } = readJson(GAME_STORAGE_KEY, []);
    const list = Array.isArray(data) ? data : [];
    list.unshift({
      at: new Date().toISOString(),
      mode: summary.mode,
      rounds: summary.rounds,
      winner: summary.winner,
      players: summary.standings.length,
      standings: summary.standings.map((s) => ({ name: s.name, points: s.points })),
    });
    writeJson(GAME_STORAGE_KEY, list.slice(0, 20));
    state.bestScores = list.slice(0, 20);
  }

  /* -------------------------------------------------------------------- Init */

  fillSelect($('gamePlayers'), [2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: n, label: `${n} Spieler` })), 2);
  fillSelect($('gameMode'), GAME_MODE_IDS.map((id) => ({ value: id, label: GAME_MODES[id].label })), 'melodyMemory');
  fillSelect($('gameDifficulty'), [1, 2, 3, 4, 5].map((d) => ({ value: d, label: `${d} — ${['sehr leicht', 'leicht', 'mittel', 'schwer', 'sehr schwer'][d - 1]}` })), 2);
  fillSelect($('gameRounds'), [3, 5, 8, 10].map((r) => ({ value: r, label: `${r} Runden` })), 5);

  $('gameMode')?.addEventListener('change', () => {
    renderSetup();
    renderRound();
    /* Die Regeln hängen vom Modus ab — ohne dieses Neuzeichnen stünden im
     * Regeltext noch die Sätze des vorherigen Modus. */
    renderRules();
  });
  $('gamePlayers')?.addEventListener('change', () => {
    if (!state.game) renderPlayers();
    renderRound();
  });
  $('gameStartBtn')?.addEventListener('click', startGame);
  /* Beim Spielstart darf keine alte Wiederholung offen stehen bleiben. */
  $('gameListenBtn')?.addEventListener('click', () => {
    if (!state.game) return;
    playRoundMelody();
  });
  $('gameNextBtn')?.addEventListener('click', nextButton);
  $('gameRetryBtn')?.addEventListener('click', retryTurn);

  if (views) {
    views.register('game', {
      onEnter: () => {
        renderPlayers();
        renderRound();
        renderSetup();
        /* Auch die Regeln: sie hängen vom Modus ab und könnten in einem
         * anderen Bereich veraltet sein. */
        renderRules();
      },
      onLeave: () => {
        if (state.seq) state.seq.stop();
        if (state.game && (state.phase === 'play' || state.phase === 'listen')) {
          state.phase = 'idle';
          renderTurn('Bereich verlassen — Spiel angehalten. "Start" beginnt neu.');
        }
      },
    });
  }

  renderPlayers();
  renderRound();
  renderSetup();
  renderRules();

  return {
    get game() {
      return state.game;
    },
    startGame,
    nextTurn,
    nextButton,
    playRoundMelody,
    armPlayer,
    noteOn: gameNoteOn,
    endGame,
    render: () => {
      renderPlayers();
      renderRound();
      renderScore();
      renderMelody();
    },
    state,
    OCTAVE_RANGES,
  };
}
