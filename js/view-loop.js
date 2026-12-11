/* Sonic DSP — Bereich LOOP (Loop Station)
 * ----------------------------------------------------------------------------
 * Aufnahme, Wiedergabe, Overdub, Undo/Redo, Export.
 *
 * Die Zeitbasis ist die AudioContext-Zeit. Aufgenommen wird in **Ticks relativ
 * zum Loop**; die Umrechnung passiert ausschließlich hier. Dadurch klingen
 * Tempowechsel richtig (die Noten bleiben, die Wiedergabe wird schneller).
 *
 * Wichtig: Aufnahme startet an der nächsten **Taktgrenze** (plus Count-in).
 * Bis dahin werden Töne zwar gehört, aber nicht aufgenommen — das ist die
 * Definition von „sauber an Taktgrenzen".
 */

import {
  createLoopStation,
  createLoopTrack,
  activeTrack,
  audibleTracks,
  createRecorder,
  recorderNoteOn,
  recorderNoteOff,
  finalizeTake,
  applyTake,
  undo as loopUndo,
  redo as loopRedo,
  canUndo,
  canRedo,
  eventsInWindow,
  loopSeconds,
  exportLoopProject,
  stationSummary,
  stationNotes,
  LOOP_ROLES,
  MAX_LOOP_TRACKS,
  loopTicks,
} from './loopstation.js';
import { BEATS_PER_BAR, PPQ } from './project.js';
import { el, fillSelect, ms } from './view-common.js';

export const LOOP_STORAGE_KEY = 'sonicdsp.loop';

const QUANTIZE_OPTIONS = [
  { value: 0, label: 'frei' },
  { value: PPQ / 4, label: '1/16' },
  { value: PPQ / 2, label: '1/8' },
  { value: PPQ, label: '1/4' },
];

export function createLoopView({
  doc = document,
  engine,
  clock,
  views,
  toast = () => {},
  onCreateTracks = null,
  onExportProject = null,
  onExportMix = null,
}) {
  const $ = (id) => doc.getElementById(id);
  const now = () => clock.now();

  const state = {
    engineTrack: () => null,
    lastWindow: null,
    /* Für die Wiedergabe: bis wohin im aktuellen Loop-Durchlauf schon
     * geplant wurde (siehe `pump`). */
    plannedLoopId: null,
    plannedUntil: -1,
    station: createLoopStation(),
    recording: null,
    playing: false,
    playStart: 0,
    startTick: 0,
    pendingRec: null,
    countInUntil: 0,
    scheduled: null,
    ticker: null,
    lastEvents: [],
  };

  /* ---------------------------------------------------------- Wiedergabe-Takt */

  function loopSec() {
    return loopSeconds(state.station);
  }

  /** Position im Loop in Sekunden, oder null wenn nicht laufend. */
  function position() {
    if (!state.playing) return null;
    const t = now() - state.playStart;
    const l = loopSec();
    return ((t % l) + l) % l;
  }

  /**
   * Spielt ein Zeitfenster des Loops.
   * Wird vom Tick-Rhythmus aufgerufen (kein setInterval pro Note — ein Aufruf
   * pro Fenster, die Noten werden mit exakter Zeit geplant).
   */
  function pump() {
    if (!state.playing) return;
    const l = loopSec();
    const elapsed = now() - state.playStart;
    const loopIndex = Math.floor(elapsed / l);
    const inLoop = elapsed - loopIndex * l;
    /* 160 ms Vorlauf — so viel, wie ein 40-ms-Ticker braucht, damit eine Note
     * nie zu spät eingeplant wird. Ein Rückfenster gibt es nicht mehr: es war
     * früher für den Fenster-Cache gedacht, und mit dem Cursor hätte es am
     * Loop-Anfang die Note auf Position 0 verschluckt. */
    const ahead = 0.16;
    const to = Math.min(l, inLoop + ahead);
    /* Kein Fenster-Cache mehr: der frühere Schlüssel `${loopIndex}:${from.toFixed(2)}`
     * verschluckte Zwischenschritte (mehrere 40-ms-Ticks fallen auf dieselbe
     * Hundertstel), und dann wurde eine Note gar nicht geplant. Der Cursor
     * unten genügt: er sorgt dafür, dass jeder Zeitbereich genau einmal
     * drankommt — nicht öfter und nicht seltener. */

    /* Was schon geplant wurde, darf nicht noch einmal geplant werden.
     *
     * Vorher merkte sich die Funktion nur das **letzte Fenster** und plante
     * dessen Inhalt komplett. Weil sich aufeinanderfolgende Fenster um 40 ms
     * überlappen (Vorlauf 160 ms, Schritt 40 ms), wurde jede Note bis zu
     * viermal angeschlagen — hörbar als Stottern und als „die Spur läuft
     * schneller als der Klick". Jetzt merkt sich die Wiedergabe pro
     * Loop-Durchlauf, bis zu welcher Position sie bereits geplant hat, und
     * plant nur den neuen Teil. */
    const loopId = String(loopIndex);
    if (state.plannedLoopId !== loopId) {
      state.plannedLoopId = loopId;
      /* Bei 0 beginnen, nicht bei -1: sonst läge das erste Fenster eines
       * Durchlaufs schon hinter der Note auf Position 0, und die Eins des
       * Loops würde bei jedem weiteren Durchlauf fehlen. */
      state.plannedUntil = 0;
    }
    const from2 = state.plannedUntil;
    if (to <= from2) {
      /* Kein neuer Bereich in diesem Fenster — nur die Anzeige läuft weiter. */
      drawPosition(inLoop, l);
      return;
    }
    state.plannedUntil = to;

    const events = eventsInWindow(state.station, from2, to);
    for (const ev of events) {
      const when = state.playStart + loopIndex * l + ev.time;
      const trackId = state.engineTrack(ev.trackId);
      if (!trackId) continue;
      const voice = engine.noteOn(trackId, ev.note, ev.velocity, when);
      if (voice) {
        const off = when + Math.max(0.04, ev.dur);
        if (typeof voice.scheduleRelease === 'function') voice.scheduleRelease(off);
        else engine.scheduleRelease(voice, off);
      }
    }

    drawPosition(inLoop, l);
  }

  /** Positionsanzeige (Takt.Schlag und Fortschrittsbalken). */
  function drawPosition(inLoop, l) {
    const beats = (inLoop / l) * state.station.bars * BEATS_PER_BAR;
    const bar = Math.floor(beats / BEATS_PER_BAR) + 1;
    const beat = Math.floor(beats % BEATS_PER_BAR) + 1;
    const fill = $('loopBarFill');
    if (fill) fill.style.width = `${(inLoop / l) * 100}%`;
    const pos = $('loopPos');
    if (pos) pos.textContent = `${bar}.${beat}`;
  }

  function startTicker() {
    stopTicker();
    state.lastWindow = null;
    state.ticker = setInterval(() => {
      pump();
      checkPending();
    }, 40);
  }

  function stopTicker() {
    if (state.ticker) clearInterval(state.ticker);
    state.ticker = null;
  }

  /* ----------------------------------------------------------------- Aufnahme */

  /** Nächste Taktgrenze ab jetzt (in Sekunden, absolut). */
  function nextBarStart() {
    const barSec = (BEATS_PER_BAR * 60) / state.station.bpm;
    const t = now();
    if (!state.playing) return t + 0.05;
    const elapsed = t - state.playStart;
    const intoBar = elapsed % barSec;
    return t + (barSec - intoBar) + (barSec - intoBar < 0.12 ? barSec : 0);
  }

  /**
   * Klicks von `from` bis `until` im Abstand einer Zählzeit planen.
   * Der erste Schlag jedes Takts wird betont (höherer Klick).
   */
  function scheduleClicks(from, until) {
    if (!engine || !engine.ctx) return 0;
    const beatSec = 60 / state.station.bpm;
    const barSec = beatSec * BEATS_PER_BAR;
    let n = 0;
    /* Auf die nächste Zählzeit einrasten, damit der Einzähler im Raster liegt. */
    const gridStart = state.playing
      ? state.playStart + Math.ceil((from - state.playStart) / beatSec) * beatSec
      : from;
    for (let t = gridStart; t < until - 1e-6; t += beatSec) {
      const inBar = ((t - (state.playStart || t)) % barSec + barSec) % barSec;
      engine.click(t, inBar < 1e-6);
      n += 1;
    }
    return n;
  }

  /**
   * Aufnahme starten.
   *
   * `immediate: true` überspringt Count-in und Taktgrenze. Das ist **kein**
   * Testhaken, sondern der Weg für „Aufnahme ab jetzt" (z. B. wenn man den
   * ersten Schlag verpasst hat und lieber vom Anfang des nächsten Loops
   * aufnimmt). Im UI entscheidet das der Count-in-Regler; die Aufnahme selbst
   * landet in beiden Fällen im Tick-Raster.
   */
  function startRecording({ immediate = false } = {}) {
    if (!engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN', 'warn');
      return;
    }
    if (!state.playing) startPlayback();
    const barSec = (BEATS_PER_BAR * 60) / state.station.bpm;
    const countIn = immediate ? 0 : state.station.countInBars * barSec;
    const recStart = (immediate ? now() : nextBarStart()) + countIn;

    state.pendingRec = {
      trackId: state.station.activeTrackId,
      at: recStart,
    };
    if (immediate) {
      /* Kein Warten auf einen Timer: sofort in den Aufnahmezustand. */
      checkPending(true);
    }
    state.countInUntil = recStart;

    /* Hörbarer Einzähler und Metronom.
     *
     * Vorher war der Count-in nur ein Text: Die Aufnahme wartete korrekt auf
     * die Taktgrenze, aber es erklang kein Klick. Wer ohne Klick einsteigen
     * soll, trifft die Eins nicht — der Count-in war damit wirkungslos.
     * Jetzt werden die Klicks auf die Audio-Uhr geplant (nicht per Timer), und
     * das Metronom läuft während der Aufnahme weiter. */
    scheduleClicks(now() + 0.02, recStart);

    const tag = $('loopTag');
    if (tag) tag.textContent = countIn > 0 ? 'COUNT-IN' : 'WARTET';
    const hint = $('loopHint');
    if (hint) {
      hint.textContent = countIn > 0
        ? `${state.station.countInBars} Takt(e) einzählen — die Aufnahme beginnt am nächsten Taktanfang.`
        : 'Aufnahme beginnt am nächsten Taktanfang.';
    }
    startTicker();
  }

  function checkPending(force = false) {
    if (!state.pendingRec) return;
    if (!force && now() < state.pendingRec.at) return;

    const recAt = state.pendingRec.at;
    const total = loopTicks(state.station.bars);
    const secPerTick = loopSec() / total;
    /* Start-Tick: Position im Loop zum Aufnahmebeginn. */
    const inLoop = ((recAt - state.playStart) % loopSec() + loopSec()) % loopSec();
    const startTick = Math.round(inLoop / secPerTick) % total;

    /* Metronom weiterführen: ab Aufnahmebeginn bis zum Ende des Loops. */
    if (state.station.metronome) {
      scheduleClicks(recAt, state.playStart + loopSec());
    }

    state.recording = createRecorder({
      station: state.station,
      trackId: state.pendingRec.trackId,
      startTick,
    });
    state.recording.secPerTick = secPerTick;
    state.pendingRec = null;
    state.countInUntil = 0;

    const tag = $('loopTag');
    if (tag) tag.textContent = 'AUFNAHME';
    renderTracks();
    toast('Aufnahme läuft — spiele jetzt', 'ok');
  }

  /** Tick-Position der aktuellen Zeit im Loop. */
  function currentTick() {
    const l = loopSec();
    const elapsed = now() - state.playStart;
    const inLoop = ((elapsed % l) + l) % l;
    return (inLoop / l) * loopTicks(state.station.bars);
  }

  function stopRecording({ cancel = false } = {}) {
    if (!state.recording) {
      if (state.pendingRec) {
        state.pendingRec = null;
        const tag = $('loopTag');
        if (tag) tag.textContent = 'BEREIT';
        toast('Count-in abgebrochen');
      }
      return;
    }
    const rec = state.recording;
    state.recording = null;
    if (cancel) {
      rec.cancelled = true;
      renderTracks();
      return;
    }
    const take = finalizeTake(rec, { quantize: state.station.quantizeTicks });
    if (!take || !take.events.length) {
      toast('Keine Noten aufgenommen', 'warn');
      renderTracks();
      const tag = $('loopTag');
      if (tag) tag.textContent = 'BEREIT';
      return;
    }
    const result = applyTake(state.station, rec.trackId, take, { overdub: state.station.overdub });
    toast(`${take.events.length} Noten aufgenommene${result.ok ? '' : ' — Spur fehlt'}`,
      result.ok ? 'ok' : 'err');
    const tag = $('loopTag');
    if (tag) tag.textContent = 'BEREIT';
    renderTracks();
    renderStatus();
  }

  function startPlayback() {
    if (!engine || !engine.ctx) {
      toast('Erst AUDIO STARTEN', 'warn');
      return;
    }
    if (!ensureEngineTracks()) return;
    state.playing = true;
    state.playStart = now() + 0.06;
    state.lastWindow = null;
    state.plannedLoopId = null;
    state.plannedUntil = -1;
    startTicker();
    const label = $('loopPlayLabel');
    if (label) label.textContent = 'Stop';
    renderStatus();
  }

  function stopPlayback() {
    state.playing = false;
    stopTicker();
    if (engine) engine.allNotesOff();
    const label = $('loopPlayLabel');
    if (label) label.textContent = 'Start';
    const fill = $('loopBarFill');
    if (fill) fill.style.width = '0';
    if (state.recording) stopRecording();
    if (state.pendingRec) stopRecording();
    renderStatus();
  }

  /* --------------------------------------------------- Engine-Spuren anlegen */

  /**
   * Jede Loop-Spur braucht eine Spur in der Engine. `onCreateTracks` bekommt
   * die Beschreibungen und legt sie im Projekt an (das macht main.js, weil nur
   * es das Projekt besitzt).
   */
  function ensureEngineTracks() {
    if (!onCreateTracks) return true;
    const result = onCreateTracks(state.station.tracks);
    if (!result || !result.ok) {
      toast(result && result.error ? result.error : 'Loop-Spuren konnten nicht angelegt werden', 'err');
      return false;
    }
    state.engineTrack = (loopTrackId) => result.map[loopTrackId] || null;
    return true;
  }

  /* ----------------------------------------------------------------- Anzeige */

  function renderTracks() {
    const host = $('loopTracks');
    if (!host) return;
    host.innerHTML = '';
    for (const t of stationSummary(state.station)) {
      const row = el('div', 'loop-track');
      if (t.id === state.station.activeTrackId) row.classList.add('is-active');
      if (state.recording && state.recording.trackId === t.id) row.classList.add('is-recording');

      const roleSpec = LOOP_ROLES.find((r) => r.id === t.role) || LOOP_ROLES[5];
      const dot = el('span', 'loop-track-role');
      dot.style.background = roleSpec.color;

      const body = el('div');
      const name = el('span', 'loop-track-name', t.name);
      const meta = el('span', 'loop-track-meta',
        `${t.notes} Noten · ${t.takes} Takes${t.audible ? '' : ' · stumm'}`);
      body.append(name, meta);

      const actions = el('div', 'loop-track-actions');
      const mute = doc.createElement('button');
      mute.type = 'button';
      mute.className = `chip-btn${t.muted ? ' is-on' : ''}`;
      mute.textContent = 'M';
      mute.title = 'Stumm schalten';
      mute.setAttribute('aria-pressed', t.muted ? 'true' : 'false');
      mute.addEventListener('click', (e) => {
        e.stopPropagation();
        const track = state.station.tracks.find((x) => x.id === t.id);
        track.muted = !track.muted;
        /* Neu rendern: dabei entstehen neue Knoten. Wer den alten Knopf
         * festhält, drückt danach ins Leere — deshalb kommt der Zustand aus
         * der Station, nicht aus dem DOM. */
        renderTracks();
        renderStatus();
      });

      const solo = doc.createElement('button');
      solo.type = 'button';
      solo.className = `chip-btn solo${t.solo ? ' is-on' : ''}`;
      solo.textContent = 'S';
      solo.title = 'Solo';
      solo.setAttribute('aria-pressed', t.solo ? 'true' : 'false');
      solo.addEventListener('click', (e) => {
        e.stopPropagation();
        const track = state.station.tracks.find((x) => x.id === t.id);
        track.solo = !track.solo;
        renderTracks();
        renderStatus();
      });

      const del = doc.createElement('button');
      del.type = 'button';
      del.className = 'chip-btn';
      del.textContent = '✕';
      del.title = 'Spur löschen';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.station.tracks.length <= 1) {
          toast('Die letzte Spur bleibt', 'warn');
          return;
        }
        const i = state.station.tracks.findIndex((x) => x.id === t.id);
        state.station.tracks.splice(i, 1);
        if (state.station.activeTrackId === t.id) {
          state.station.activeTrackId = state.station.tracks[0].id;
        }
        renderTracks();
        renderStatus();
      });

      actions.append(mute, solo, del);

      const gain = doc.createElement('input');
      gain.type = 'range';
      gain.className = 'loop-gain';
      gain.min = '0';
      gain.max = '1';
      gain.step = '0.02';
      gain.value = String(t.gain);
      gain.setAttribute('aria-label', `Lautstärke ${t.name}`);
      gain.addEventListener('input', () => {
        const track = state.station.tracks.find((x) => x.id === t.id);
        track.gain = Number(gain.value);
      });
      gain.addEventListener('click', (e) => e.stopPropagation());

      row.append(dot, body, actions, gain);
      row.addEventListener('click', () => {
        state.station.activeTrackId = t.id;
        renderTracks();
        renderStatus();
      });
      host.appendChild(row);
    }
    const undoBtn = $('loopUndoBtn');
    if (undoBtn) undoBtn.disabled = !canUndo(state.station);
    const redoBtn = $('loopRedoBtn');
    if (redoBtn) redoBtn.disabled = !canRedo(state.station);
  }

  function renderStatus() {
    const host = $('loopStatus');
    if (!host) return;
    const st = state.station;
    host.innerHTML = '';
    const track = activeTrack(st);
    host.append(
      el('div', null, `Aktive Spur: ${track ? track.name : '—'}`),
      el('div', null, `${st.bars} Takte · ${st.bpm} BPM · Loop ${loopSeconds(st).toFixed(2)} s`),
      el('div', null, `${stationNotes(st)} Noten gesamt · Raster ${quantizeLabel(st.quantizeTicks)}`),
    );
    const note = $('loopExportNote');
    if (note) {
      note.textContent = stationNotes(st)
        ? `${stationNotes(st)} Noten in ${audibleTracks(st).length} hörbaren Spuren.`
        : 'Noch nichts aufgenommen.';
    }
  }

  function quantizeLabel(v) {
    const found = QUANTIZE_OPTIONS.find((q) => q.value === v);
    return found ? found.label : `${v} Ticks`;
  }

  /* --------------------------------------------------------------- Init/UI */

  fillSelect($('loopBars'), [1, 2, 3, 4, 6, 8, 12, 16].map((b) => ({ value: b, label: `${b} Takt${b > 1 ? 'e' : ''}` })), state.station.bars);
  fillSelect($('loopQuantize'), QUANTIZE_OPTIONS.map((q) => ({ value: q.value, label: q.label })), state.station.quantizeTicks);
  fillSelect($('loopCountIn'), [0, 1, 2].map((n) => ({ value: n, label: n === 0 ? 'ohne' : `${n} Takt${n > 1 ? 'e' : ''}` })), state.station.countInBars);

  $('loopBars')?.addEventListener('change', (e) => {
    state.station.bars = Number(e.target.value);
    if (state.playing) {
      /* Loop-Länge ändert sich: neu verankern, damit die Wiedergabe nicht springt. */
      state.playStart = now();
      state.lastWindow = null;
    }
    renderStatus();
    renderTracks();
  });
  $('loopQuantize')?.addEventListener('change', (e) => {
    state.station.quantizeTicks = Number(e.target.value);
    renderStatus();
  });
  $('loopCountIn')?.addEventListener('change', (e) => {
    state.station.countInBars = Number(e.target.value);
  });
  $('loopOverdub')?.addEventListener('change', (e) => {
    state.station.overdub = e.target.checked;
  });
  $('loopMetronome')?.addEventListener('change', (e) => {
    /* Der Schalter stand bisher nirgends: `station.metronome` war zwar im
     * Modell vorhanden, aber im UI nicht erreichbar. Ein Metronom, das man
     * nicht ausschalten kann, ist beim Einspielen mit Kopfhörern störend. */
    state.station.metronome = e.target.checked;
    if (e.target.checked && state.playing) {
      scheduleClicks(now(), state.playStart + loopSec());
    }
  });

  $('loopPlayBtn')?.addEventListener('click', () => {
    if (state.playing) stopPlayback();
    else startPlayback();
  });

  $('loopRecBtn')?.addEventListener('click', () => {
    if (state.recording || state.pendingRec) stopRecording({ cancel: false });
    else startRecording();
  });

  $('loopUndoBtn')?.addEventListener('click', () => {
    const r = loopUndo(state.station);
    toast(r.ok ? 'Letzter Take zurückgenommen' : r.reason, r.ok ? 'ok' : 'warn');
    renderTracks();
    renderStatus();
  });

  $('loopRedoBtn')?.addEventListener('click', () => {
    const r = loopRedo(state.station);
    toast(r.ok ? 'Take wiederhergestellt' : r.reason, r.ok ? 'ok' : 'warn');
    renderTracks();
    renderStatus();
  });

  $('loopAddTrackBtn')?.addEventListener('click', () => {
    if (state.station.tracks.length >= MAX_LOOP_TRACKS) {
      toast(`Maximal ${MAX_LOOP_TRACKS} Spuren`, 'warn');
      return;
    }
    const used = new Set(state.station.tracks.map((t) => t.role));
    const free = LOOP_ROLES.find((r) => !used.has(r.id)) || LOOP_ROLES[5];
    const track = createLoopTrack({ role: free.id });
    state.station.tracks.push(track);
    state.station.activeTrackId = track.id;
    ensureEngineTracks();
    renderTracks();
    renderStatus();
  });

  /** Projekt aus der Station bauen. Eigene Funktion, weil Knopf und Tests
   *  denselben Weg nehmen sollen — kein zweiter Exportpfad. */
  function exportProject() {
    return exportLoopProject(state.station, { name: 'Loop Station' });
  }

  $('loopExportJsonBtn')?.addEventListener('click', () => {
    const result = exportProject();
    if (!result.ok) {
      toast(result.errors[0], 'warn');
      return;
    }
    if (onExportProject) onExportProject(result.project);
    else toast('Export nicht verdrahtet', 'err');
  });

  $('loopExportMixBtn')?.addEventListener('click', () => {
    if (!stationNotes(state.station)) {
      toast('Nichts aufgenommen — kein Mitschnitt möglich', 'warn');
      return;
    }
    if (onExportMix) onExportMix(state.station);
    else toast('Mitschnitt nicht verdrahtet', 'err');
  });

  /* ------------------------------------------------------------------ Musik */

  /**
   * Noten-Eingabe für die Aufnahme. Wird von `main.js` gefüttert, damit Maus,
   * Touch, Computertastatur und MIDI denselben Weg nehmen.
   */
  function noteOn(note, velocity = 0.8) {
    if (!state.recording) return;
    const tick = currentTick();
    recorderNoteOn(state.recording, {
      tick,
      note,
      velocity,
      total: loopTicks(state.station.bars),
    });
  }

  function noteOff(note) {
    if (!state.recording) return;
    recorderNoteOff(state.recording, {
      tick: currentTick(),
      note,
      total: loopTicks(state.station.bars),
    });
  }

  if (views) {
    views.register('loop', {
      onEnter: () => {
        renderTracks();
        renderStatus();
      },
      onLeave: () => {
        if (state.recording) stopRecording();
        if (state.pendingRec) stopRecording();
      },
      onKey: (ev) => {
        if (ev.code === 'KeyR' && !ev.ctrlKey && !ev.metaKey) {
          if (state.recording || state.pendingRec) stopRecording();
          else startRecording();
          return true;
        }
        return false;
      },
    });
  }

  renderTracks();
  renderStatus();

  return {
    get station() {
      return state.station;
    },
    noteOn,
    noteOff,
    startPlayback,
    stopPlayback,
    startRecording,
    stopRecording,
    exportProject,
    /** Position im Loop in Sekunden (null, wenn nicht laufend). */
    position,
    render: () => {
      renderTracks();
      renderStatus();
    },
    /** Für Tests: Aufnahme direkt auslösen ohne Warten. */
    _flushPending() {
      checkPending();
    },
    state,
    ms,
  };
}
