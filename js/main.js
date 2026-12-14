/* Sonic DSP — App-Verdrahtung
 * Verbindet Projektmodell, Audio-Engine, Clock/Recorder, MIDI und UI.
 * Der Rack-Bereich (Knobs, Matrix, LFO) bearbeitet immer den Patch der
 * aktiven Spur; projektweite Werte (Master, Mod-Wheel, Tempo) liegen im Projekt.
 */

import {
  PRESETS,
  DEFAULT_PATCH,
  buildPatch,
  SOURCES,
  DESTS,
  WAVES,
  DRUM_KIT,
  LFO_SHAPES,
  FILTER_TYPES,
  clamp,
  getIn,
  setIn,
  mulberry32,
} from './state.js';
import { Engine } from './audio.js';
import { Clock } from './clock.js';
import {
  LIMITS,
  createProject,
  createTrack,
  activeTrackOf,
  deserialize,
  validateProject,
  serialize,
  saveLocal,
  loadLocal,
  downloadBlob,
  safeFilename,
  readTextFile,
  readBinaryFile,
  FX_DEFAULTS,
  DELAY_DIVISIONS,
  PROJECT_VERSION,
  INSTRUMENTS,
  MIDI_TARGETS,
  MIDI_TARGET_LABELS,
  isNumericTarget,
  applyControl,
  activeClipOf,
  clipOf,
  playOrder,
  createScene,
  ensureSceneClips,
  SCENE_NAMES,
} from './project.js';
import { encodeProject, decodeToProject, defaultImportPatches } from './midi-io.js';
import { mixSeconds, canRecord, recordOutput, blobToWav } from './recorder.js';
import { createMidiRouter, openMidiAccess, describeMessage } from './midi-input.js';
import { createSampleBank } from './sampler.js';
import { createHistory } from './history.js';
import { arpSequence, chordNotes, snapToScale, SCALES, CHORDS } from './arp.js';
import { createMidiOutput } from './midi-out.js';
import { buildTemplate, templateList } from './templates.js';
import { renderBounce, bounceCost } from './bounce.js';
import { registerServiceWorker } from './pwa.js';

/* Vom Nutzer geladene SF2-Bank (nur im Speicher, kein Asset im Projekt). */
let sampleBank = null;
import {
  createKnob,
  createSeg,
  createWheel,
  createMatrix,
  createKeyboard,
  createSlider,
  createTrackList,
  createPads,
  createNoteEditor,
  Scope,
  LfoPreview,
  ClipStrip,
  fmt,
  noteName,
} from './ui.js';

/* ------------------------------------------------------------------ Zustand */

function freshProject() {
  const lead = createTrack({ name: 'Lead', patchName: 'Init Lead' });
  return createProject({ name: 'Neues Projekt', tracks: [lead], activeTrackId: lead.id });
}

const restored = loadLocal();
let project = restored.ok ? restored.project : freshProject();

const engine = new Engine();
engine.setProject(project);
const clock = new Clock(engine, project);

/* Spielhilfen / MIDI-Ausgang (Einstellungen liegen im Projekt, Zustand hier). */
const midiOut = createMidiOutput({ getPorts: () => midiOutputs(), channel: 0 });
const arpHeld = new Set(); // gedrückte Noten in Anschlagsreihenfolge
const playHeld = new Map(); // gedrückte Taste -> gespielte Noten (Akkord/Skala)
let arpTimer = null;
let arpPattern = null; // vorberechnete Folge über einen ganzen Loop
let arpPatternKey = '';
let arpOrigin = 0; // AudioContext-Zeit des Musters 0
let arpIndex = 0;
let arpLoop = 0;

function midiOutputs() {
  try {
    const ae = typeof midiAccess !== 'undefined' && midiAccess ? midiAccess : null;
    if (!ae || !ae.outputs) return [];
    return [...ae.outputs.values()];
  } catch (err) {
    return [];
  }
}

/** Notenpool für den Arp: gehaltene Noten, optional zu Akkorden erweitert. */
function arpPool() {
  const arp = project.arp || {};
  const held = [...arpHeld];
  if (!arp.chord) return held;
  const out = [];
  for (const n of held) {
    for (const c of chordNotes(n, { type: arp.chord })) if (!out.includes(c)) out.push(c);
  }
  return out;
}

function arpBuildPattern() {
  const arp = project.arp || {};
  const pool = arpPool();
  const key = JSON.stringify([pool, arp.mode, arp.rate, arp.gate, arp.octaves, clock.loopTicks]);
  if (key === arpPatternKey && arpPattern) return arpPattern;
  arpPatternKey = key;
  arpPattern = pool.length ? arpSequence({ held: pool, from: 0, to: clock.loopTicks, arp }) : [];
  if (arpIndex >= arpPattern.length) arpIndex = 0;
  return arpPattern;
}

/**
 * Aus einer gedrückten Taste werden die tatsächlich gespielten Noten:
 * Skala rastet die Tonhöhe, Akkord fächert sie auf (wenn kein Arp läuft).
 */
function notesForPress(note) {
  const play = project.play || {};
  let base = note;
  if (play.scale) base = snapToScale(base, { root: play.scaleRoot || 0, scale: play.scale });
  if (play.chord) return chordNotes(base, { type: play.chord });
  return [base];
}

/** Note ist gedrückt: Arp sammelt sie, sonst direkter Klang. */
function playNoteOn(note, velocity = 0.85) {
  const arp = project.arp || {};
  if (!arp.enabled) {
    const notes = notesForPress(note);
    playHeld.set(note, notes);
    for (const n of notes) {
      clock.noteOn(n, velocity);
      midiOut.noteOn(n, velocity);
    }
    return;
  }
  if (arpHeld.size >= 16) return;
  arpHeld.add(note);
  arpBuildPattern();
  ensureArpTimer();
}

function playNoteOff(note) {
  const arp = project.arp || {};
  if (!arp.enabled) {
    const notes = playHeld.get(note) || [note];
    playHeld.delete(note);
    for (const n of notes) {
      clock.noteOff(n);
      midiOut.noteOff(n);
    }
    return;
  }
  arpHeld.delete(note);
  arpBuildPattern();
  if (!arpHeld.size && arpTimer) {
    clearInterval(arpTimer);
    arpTimer = null;
  }
}

function stopArp() {
  if (arpTimer) {
    clearInterval(arpTimer);
    arpTimer = null;
  }
  arpHeld.clear();
  playHeld.clear();
  arpPattern = null;
  arpPatternKey = '';
  arpIndex = 0;
  arpLoop = 0;
}

/** Spielt das Muster auf echten Audio-Zeiten (setInterval nur als Taktgeber). */
function ensureArpTimer() {
  if (arpTimer) return;
  if (!engine.ctx) return;
  const now = engine.ctx.currentTime;
  arpOrigin = now + 0.03;
  arpIndex = 0;
  arpLoop = 0;
  arpTimer = setInterval(arpPump, 50);
}

function arpPump() {
  const ctx = engine.ctx;
  const arp = project.arp || {};
  if (!ctx || !arp.enabled || !arpHeld.size) {
    stopArp();
    return;
  }
  const pattern = arpBuildPattern();
  if (!pattern.length) return;
  const now = ctx.currentTime;
  const tickSec = clock.secPerTick;
  const loopDur = clock.loopDur;
  const track = activeTrack();
  let guard = 0;
  while (guard++ < 16) {
    const step = pattern[arpIndex % pattern.length];
    const when = arpOrigin + arpLoop * loopDur + step.tick * tickSec;
    if (when > now + 0.12) break;
    if (track) {
      const dur = Math.max(0.03, step.dur * tickSec);
      const voice = engine.noteOn(track.id, step.note, step.vel, when);
      if (voice) engine.scheduleRelease(voice, when + dur);
      midiOut.noteOn(step.note, step.vel);
      const offAt = when + dur;
      const noteNum = step.note;
      setTimeout(
        () => {
          try {
            midiOut.noteOff(noteNum);
          } catch (err) {
            /* egal */
          }
        },
        Math.max(0, (offAt - now) * 1000)
      );
    }
    arpIndex += 1;
    if (arpIndex % pattern.length === 0) arpLoop += 1;
  }
}

const knobs = [];
const segs = [];

const activeTrack = () => activeTrackOf(project);
const getPatch = () => {
  const t = activeTrack();
  return t ? t.patch : DEFAULT_PATCH;
};

/* --------------------------------------------------- Undo/Redo & Sicherung */
/*
 * Die Historie sichert JSON-Schnappschüsse des Projekts. Jede Aktion merkt
 * ihren Zustand VOR der Änderung; `histUndo` schreibt ihn zurück.
 * Zusätzlich liegt nach jedem Autosave eine Kopie als „Sicherung" bereit.
 */

const history = createHistory({ limit: 60, coalesceMs: 350 });
let safeSnapshot = null;

function snapshotProject() {
  try {
    return serialize(project);
  } catch (err) {
    return null;
  }
}

/** Zustand vor einer Änderung merken (label = deutscher Kurztext). */
function capture(label) {
  const snap = snapshotProject();
  if (snap) history.push(label, snap, Date.now());
  renderHistoryButtons();
}

function renderHistoryButtons() {
  const u = document.getElementById('histUndoBtn');
  const r = document.getElementById('histRedoBtn');
  const s = document.getElementById('safeBtn');
  if (u) {
    u.disabled = !history.canUndo;
    u.title = history.canUndo ? `Rückgängig: ${history.undoLabel} (Strg/Cmd+Z)` : 'Rückgängig (nichts zu tun)';
  }
  if (r) {
    r.disabled = !history.canRedo;
    r.title = history.canRedo ? `Wiederholen: ${history.redoLabel}` : 'Wiederholen (nichts zu tun)';
  }
  if (s) s.disabled = !safeSnapshot;
}

function restoreSnapshot(snap) {
  const result = validateProject(snap);
  if (!result.ok) {
    toast('Sicherung nicht lesbar: ' + (result.errors[0] || 'unbekannt'), 'warn');
    return false;
  }
  replaceProject(result.project);
  return true;
}

function applyHistoryResult(entry, direction) {
  const ok = restoreSnapshot(entry.snapshot);
  if (ok) toast(`${direction}: ${entry.label}`, 'info');
  renderHistoryButtons();
  return ok;
}

function histUndo() {
  const current = snapshotProject();
  const entry = history.undo(current);
  if (!entry) return false;
  return applyHistoryResult(entry, 'Rückgängig');
}

function histRedo() {
  const current = snapshotProject();
  const entry = history.redo(current);
  if (!entry) return false;
  return applyHistoryResult(entry, 'Wiederholen');
}

/* ------------------------------------------------------------------- Toasts */

let toastTimer = null;
function toast(message, kind = 'info') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast show ${kind}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}

/* --------------------------------------------------------------- Autosave */

let saveTimer = null;
let lastSaveAt = null;
let exportedOnce = false; // „Speichern als JSON" je Session einmal gedrückt?
let exportReminded = false;

function setSaveState(text, kind = '') {
  const el = document.getElementById('saveState');
  if (!el) return;
  el.textContent = text;
  el.className = 'save-state' + (kind ? ' ' + kind : '');
}

function saveNow() {
  const result = saveLocal(project);
  if (result.ok) {
    lastSaveAt = result.at;
    const hint = exportedOnce ? '' : ' · Export offen';
    setSaveState(`gespeichert ${lastSaveAt.toLocaleTimeString('de-DE')}${hint}`, exportedOnce ? 'ok' : 'dirty');
    /* Sicherungsstand: der letzte erfolgreiche Autosave („Sicherung" holt ihn zurück). */
    try {
      safeSnapshot = snapshotProject();
      renderHistoryButtons();
    } catch (err) {
      /* egal */
    }
    if (!exportedOnce && !exportReminded) {
      exportReminded = true;
      toast('Projekt nur in diesem Browser gesichert — einmal „Save JSON" als Backup drücken', 'warn');
    }
  } else {
    setSaveState(result.error || 'nicht gespeichert', 'err');
  }
}

function scheduleSave() {
  setSaveState('ungespeichert …', 'dirty');
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveNow();
  }, 700);
}

/* ------------------------------------------------------------- Knob-Helfer */

function addKnob(slot, path, opts = {}) {
  const parent = document.getElementById(slot);
  if (!parent) return null;
  const knob = createKnob(parent, {
    value: getIn(getPatch(), path),
    def: opts.def != null ? opts.def : getIn(DEFAULT_PATCH, path),
    ...opts,
    onChange: (v) => {
      const patch = getPatch();
      if (patch) setIn(patch, path, v);
      if (opts.after) opts.after(v);
      scheduleSave();
      renderHistoryButtons();
    },
    onBefore: () => capture(opts.histLabel || `Parameter ${path}`),
  });
  knobs.push({ path, knob });
  return knob;
}

function addSeg(slot, path, options, after) {
  const parent = document.getElementById(slot);
  if (!parent) return null;
  const seg = createSeg(parent, {
    options,
    value: getIn(getPatch(), path),
    onChange: (v) => {
      const patch = getPatch();
      if (patch) setIn(patch, path, v);
      if (after) after(v);
      scheduleSave();
    },
  });
  segs.push({ path, seg });
  return seg;
}

/* --------------------------------------------------------- Oszillatoren */

addSeg('segOsc1', 'osc1.wave', WAVES, () => engine.refreshVoices(project.activeTrackId));
addKnob('knobsOsc1', 'osc1.level', { min: 0, max: 1, label: 'LEVEL', format: fmt.pct });
addKnob('knobsOsc1', 'osc1.octave', { min: -2, max: 2, step: 1, label: 'OCTAVE', format: fmt.oct });
addKnob('knobsOsc1', 'osc1.detune', { min: -50, max: 50, label: 'DETUNE', format: fmt.cents, def: 0 });

addSeg('segOsc2', 'osc2.wave', WAVES, () => engine.refreshVoices(project.activeTrackId));
addKnob('knobsOsc2', 'osc2.level', { min: 0, max: 1, label: 'LEVEL', format: fmt.pct });
addKnob('knobsOsc2', 'osc2.octave', { min: -2, max: 2, step: 1, label: 'OCTAVE', format: fmt.oct });
addKnob('knobsOsc2', 'osc2.detune', { min: -50, max: 50, label: 'DETUNE', format: fmt.cents, def: 0 });

/* ------------------------------------------------------------------ Filter */

addSeg('segFilter', 'filter.type', FILTER_TYPES, () => engine.refreshVoices(project.activeTrackId));
addKnob('knobsFilter', 'filter.cutoff', {
  min: 40,
  max: 14000,
  curve: 'log',
  label: 'CUTOFF',
  format: fmt.hz,
  def: 900,
  sensitivity: 220,
});
addKnob('knobsFilter', 'filter.reso', { min: 0.3, max: 24, label: 'RESO', format: fmt.num, def: 4 });

/* -------------------------------------------------------------- Hüllkurven */

const envOpts = [
  { key: 'a', label: 'ATTACK', min: 0.001, max: 4, curve: 'log', format: fmt.sec },
  { key: 'd', label: 'DECAY', min: 0.001, max: 4, curve: 'log', format: fmt.sec },
  { key: 's', label: 'SUSTAIN', min: 0, max: 1, format: fmt.pct },
  { key: 'r', label: 'RELEASE', min: 0.005, max: 6, curve: 'log', format: fmt.sec },
];

envOpts.forEach((o) => {
  addKnob('knobsAmpEnv', `ampEnv.${o.key}`, {
    min: o.min,
    max: o.max,
    curve: o.curve,
    label: o.label,
    format: o.format,
    def: getIn(DEFAULT_PATCH, `ampEnv.${o.key}`),
  });
  addKnob('knobsModEnv', `modEnv.${o.key}`, {
    min: o.min,
    max: o.max,
    curve: o.curve,
    label: o.label,
    format: o.format,
    def: getIn(DEFAULT_PATCH, `modEnv.${o.key}`),
  });
});

/* --------------------------------------------------------------------- LFO */

addSeg('segLfo1', 'lfo1.shape', LFO_SHAPES);
addKnob('knobsLfo1', 'lfo1.rate', { min: 0.05, max: 24, curve: 'log', label: 'RATE', format: fmt.rate, def: 4.8 });
addSeg('segLfo2', 'lfo2.shape', LFO_SHAPES);
addKnob('knobsLfo2', 'lfo2.rate', { min: 0.02, max: 24, curve: 'log', label: 'RATE', format: fmt.rate, def: 0.22 });

/* -------------------------------------------------------------- Performance */

addKnob('knobsPerf', 'glide', {
  min: 0,
  max: 0.5,
  label: 'GLIDE',
  format: (v) => (v < 0.001 ? 'OFF' : Math.round(v * 1000) + ' ms'),
  def: 0.02,
});

const wheel = createWheel(document.getElementById('modWheel'), {
  value: project.modWheel,
  onChange: (v) => {
    project.modWheel = v;
    scheduleSave();
  },
});

/* ------------------------------------------------------------------ Master */

const masterKnob = createKnob(document.getElementById('masterKnobSlot'), {
  min: 0,
  max: 1,
  label: 'MASTER',
  format: fmt.pct,
  def: 0.72,
  value: project.master,
  onChange: (v) => {
    project.master = v;
    if (engine.master && engine.ctx) engine.master.gain.setTargetAtTime(v, engine.ctx.currentTime, 0.02);
    scheduleSave();
  },
});
if (masterKnob) masterKnob.el.classList.add('master-knob');

/* ------------------------------------------------------------------ Matrix */

const matrix = createMatrix(document.getElementById('matrix'), {
  getPatch,
  beforeChange: () => capture('Matrix ändern'),
  onChange: () => {
    matrix.refresh();
    scheduleSave();
    renderHistoryButtons();
  },
});

/* ------------------------------------------------------------- Arp & Spiel */

const arpEnabledEl = document.getElementById('arpEnabled');
const arpModeEl = document.getElementById('arpMode');
const arpRateEl = document.getElementById('arpRate');
const arpOctavesEl = document.getElementById('arpOctaves');
const arpGateEl = document.getElementById('arpGate');
const arpChordEl = document.getElementById('arpChord');
const playScaleEl = document.getElementById('playScale');
const playScaleRootEl = document.getElementById('playScaleRoot');
const playChordEl = document.getElementById('playChord');

function syncArpUi() {
  const arp = project.arp || {};
  if (arpEnabledEl) arpEnabledEl.checked = !!arp.enabled;
  if (arpModeEl) arpModeEl.value = arp.mode || 'up';
  if (arpRateEl) arpRateEl.value = arp.rate || '1/16';
  if (arpOctavesEl) arpOctavesEl.value = String(arp.octaves || 1);
  if (arpGateEl) arpGateEl.value = String(arp.gate != null ? arp.gate : 0.6);
  if (arpChordEl) arpChordEl.value = arp.chord || '';
  const play = project.play || {};
  if (playScaleEl) playScaleEl.value = play.scale || '';
  if (playScaleRootEl) playScaleRootEl.value = String(play.scaleRoot || 0);
  if (playChordEl) playChordEl.value = play.chord || '';
  const tag = document.getElementById('arpTag');
  if (tag) {
    const parts = [];
    if (arp.enabled) parts.push('ARP');
    if (arp.chord) parts.push('AKK');
    if (play.scale) parts.push('SKALA');
    if (play.chord) parts.push('GRIFF');
    tag.textContent = parts.length ? parts.join(' · ') : 'AUS';
  }
}

function setArpField(key, value) {
  capture('Arp-Einstellung');
  project.arp[key] = value;
  arpPatternKey = '';
  arpBuildPattern();
  syncArpUi();
  scheduleSave();
}

function setPlayField(key, value) {
  capture('Spielhilfe');
  project.play[key] = value;
  syncArpUi();
  scheduleSave();
}

if (arpEnabledEl) {
  arpEnabledEl.addEventListener('change', () => {
    setArpField('enabled', arpEnabledEl.checked);
    if (!arpEnabledEl.checked) stopArp();
  });
}
if (arpModeEl) arpModeEl.addEventListener('change', () => setArpField('mode', arpModeEl.value));
if (arpRateEl) arpRateEl.addEventListener('change', () => setArpField('rate', arpRateEl.value));
if (arpOctavesEl) arpOctavesEl.addEventListener('change', () => setArpField('octaves', Number(arpOctavesEl.value)));
if (arpGateEl) arpGateEl.addEventListener('change', () => setArpField('gate', Number(arpGateEl.value)));
if (arpChordEl) arpChordEl.addEventListener('change', () => setArpField('chord', arpChordEl.value));
if (playScaleEl) playScaleEl.addEventListener('change', () => setPlayField('scale', playScaleEl.value));
if (playScaleRootEl) playScaleRootEl.addEventListener('change', () => setPlayField('scaleRoot', Number(playScaleRootEl.value)));
if (playChordEl) playChordEl.addEventListener('change', () => setPlayField('chord', playChordEl.value));
syncArpUi();

/* ------------------------------------------------------------ Noten-Editor */

const editorHost = document.getElementById('noteEditor');
let editor = null;

if (editorHost) {
  editor = createNoteEditor(editorHost, {
    getClip: () => {
      const t = activeTrack();
      return t ? activeClipOf(project, t) : null;
    },
    getLoopTicks: () => clock.loopTicks,
    getStep: () => clock.quantizeStep || 120,
    onEdit: (action) => {
      /* Zustand VOR der Änderung sichern, dann die Clock-Aktion ausführen. */
      capture(editorLabel(action));
      /* Während der Wiedergabe pausiert der Editor den Transport, damit man
         hört, was man ändert — danach läuft er nicht von allein weiter. */
      const wasRunning = clock.running;
      if (wasRunning) {
        clock.stop();
        syncTransportUI();
      }
      clock.act(action);
      updateEditorTag();
      trackList.build();
      syncTransportUI();
      scheduleSave();
      if (action.type === 'add' || action.type === 'move' || action.type === 'resize' || action.type === 'velocity') {
        editor.refresh();
      }
    },
  });
  editor.refresh();
  updateEditorTag();
  const neInfo = editor.el.querySelector('.ne-info');
  if (neInfo) {
    neInfo.title = 'Doppelklick: doppelte Noten am selben Tick entfernen';
    neInfo.addEventListener('dblclick', () => {
      capture('Doppelte Noten entfernen');
      clock.act({ type: 'dedupe' });
      editor.refresh();
      updateEditorTag();
      trackList.build();
      scheduleSave();
      toast('Doppelte Noten entfernt', 'info');
    });
  }
}

function editorLabel(action) {
  switch (action.type) {
    case 'add':
      return 'Note zeichnen';
    case 'remove':
      return 'Note löschen';
    case 'move':
      return 'Note verschieben';
    case 'resize':
      return 'Notenlänge ändern';
    case 'velocity':
      return 'Velocity ändern';
    case 'quantize':
      return 'Noten quantisieren';
    case 'dedupe':
      return 'Doppelte Noten entfernen';
    default:
      return 'Noten bearbeiten';
  }
}

function updateEditorTag() {
  const tag = document.getElementById('editorTag');
  if (!tag) return;
  const t = activeTrack();
  const clip = t ? activeClipOf(project, t) : null;
  const n = clip ? clip.count : 0;
  tag.textContent = n ? `${n} ${n === 1 ? 'NOTE' : 'NOTEN'}` : 'LEER';
}

const quantizeNotesBtn = document.getElementById('quantizeNotesBtn');
if (quantizeNotesBtn) {
  quantizeNotesBtn.addEventListener('click', () => {
    const t = activeTrack();
    const clip = t ? activeClipOf(project, t) : null;
    if (!clip || !clip.count) {
      toast('Keine Noten zum Quantisieren', 'info');
      return;
    }
    capture('Noten quantisieren');
    clock.act({ type: 'quantize' });
    if (editor) editor.refresh();
    updateEditorTag();
    trackList.build();
    scheduleSave();
    const step = clock.quantizeStep;
    toast(step ? `Noten auf ${step === 60 ? '1/32' : step === 120 ? '1/16' : '1/8'} gerastet` : 'Noten begrenzt (Quantize aus)', 'ok');
  });
}

/* ---------------------------------------------------------------- Keyboard */

const keysEl = document.getElementById('keys');
const octLabel = document.getElementById('octLabel');
let baseNote = 48;

const keyboard = createKeyboard(keysEl, {
  base: baseNote,
  octaves: 2,
  onNoteOn: async (note, velocity) => {
    await ensureAudio();
    playNoteOn(note, velocity);
  },
  onNoteOff: (note) => playNoteOff(note),
});

function updateOctaveLabel() {
  octLabel.textContent = `${noteName(baseNote)} – ${noteName(baseNote + 23)}`;
}
updateOctaveLabel();

function shiftOctave(delta) {
  const next = clamp(baseNote + delta * 12, 24, 72);
  if (next === baseNote) return;
  baseNote = next;
  keyboard.setBase(baseNote);
  updateOctaveLabel();
}

document.getElementById('octDown').addEventListener('click', () => shiftOctave(-1));
document.getElementById('octUp').addEventListener('click', () => shiftOctave(1));

/* Rechner-Tastatur */
const KEYMAP = {
  a: 0,
  w: 1,
  s: 2,
  e: 3,
  d: 4,
  f: 5,
  t: 6,
  g: 7,
  y: 8,
  h: 9,
  u: 10,
  j: 11,
  k: 12,
  o: 13,
  l: 14,
  p: 15,
  ';': 16,
};
const pressedKeys = new Map();

document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) histRedo();
    else histUndo();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.code === 'Space') {
    e.preventDefault();
    togglePlay();
    return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    clock.panic();
    pressedKeys.clear();
    keyboard.releaseAll();
    return;
  }

  const k = e.key.toLowerCase();
  if (k === 'z') {
    shiftOctave(-1);
    return;
  }
  if (k === 'x') {
    shiftOctave(1);
    return;
  }
  if (!(k in KEYMAP)) return;
  e.preventDefault();
  if (e.repeat || pressedKeys.has(k)) return;

  /* Bei einer Drum-Spur spielt die Rechner-Tastatur die Pads statt Tonhöhen. */
  const track = activeTrack();
  const note =
    track && track.instrument === 'drums'
      ? DRUM_KIT[KEYMAP[k] % DRUM_KIT.length].note
      : baseNote + KEYMAP[k];
  pressedKeys.set(k, note);
  keyboard.pressExternal(note);
  ensureAudio().then(() => playNoteOn(note, 0.82));
});

document.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (!pressedKeys.has(k)) return;
  const note = pressedKeys.get(k);
  pressedKeys.delete(k);
  keyboard.releaseExternal(note);
  playNoteOff(note);
});

window.addEventListener('blur', () => {
  pressedKeys.clear();
  keyboard.releaseAll();
  clock.releaseLive();
});

/* ------------------------------------------------------------------ Scope */

const scope = new Scope(document.getElementById('scope'), {
  engine,
  meterFill: document.getElementById('meterFill'),
  stateEl: document.getElementById('scopeState'),
  dbEl: document.getElementById('scopeDb'),
});
const lfo1Preview = new LfoPreview(document.getElementById('lfo1Scope'), engine, 'lfo1', '#ffb245', getPatch);
const lfo2Preview = new LfoPreview(document.getElementById('lfo2Scope'), engine, 'lfo2', '#54d7c7', getPatch);

const strip = new ClipStrip(document.getElementById('clipCanvas'), {
  clock,
  getClip: () => {
    const t = activeTrack();
    return t ? activeClipOf(project, t) : null;
  },
  badgeEl: document.getElementById('clipBadge'),
});

/* ------------------------------------------------------------- Spur-Liste */

const trackList = createTrackList(document.getElementById('tracks'), {
  getTracks: () => project.tracks,
  getActiveId: () => project.activeTrackId,
  getClipCount: (track) => {
    const c = activeClipOf(project, track);
    return c ? c.count : 0;
  },
  onSelect: (id) => {
    if (project.activeTrackId === id) return;
    project.activeTrackId = id;
    trackList.build();
    refreshUI();
    syncTransportUI();
    scheduleSave();
  },
  onMute: (id) => {
    const t = project.tracks.find((x) => x.id === id);
    if (!t) return;
    t.mute = !t.mute;
    trackList.build();
    syncTransportUI();
    scheduleSave();
  },
  onSolo: (id) => {
    const t = project.tracks.find((x) => x.id === id);
    if (!t) return;
    t.solo = !t.solo;
    trackList.build();
    syncTransportUI();
    scheduleSave();
  },
  onGain: (id, value) => {
    const t = project.tracks.find((x) => x.id === id);
    if (!t) return;
    t.gain = clamp(value, 0, LIMITS.maxGain);
    scheduleSave();
  },
  onDrive: (id, value) => {
    const t = project.tracks.find((x) => x.id === id);
    if (!t) return;
    t.insert.drive = clamp(value, 0, LIMITS.maxDrive);
    scheduleSave();
  },
  onInstrument: (id, value) => {
    const t = project.tracks.find((x) => x.id === id);
    if (!t || !INSTRUMENTS.some((i) => i.id === value)) return;
    if (t.instrument === value) return;
    clock.panic();
    t.instrument = value;
    if (value === 'sf2' && !sampleBank) {
      toast('Keine SF2-Bank geladen – die Spur klingt wie Klavier (Panel „SF2")', 'warn');
    }
    trackList.build();
    refreshInstrumentUi();
    refreshSf2Ui();
  refreshSf2Ui();
  refreshSceneUi();
  renderDiagnostics();
    scheduleSave();
    toast(`Spur „${t.name}": ${value.toUpperCase()}`, 'info');
  },
  onSend: (id, kind, value) => {
    const t = project.tracks.find((x) => x.id === id);
    if (!t || !(kind in t.sends)) return;
    t.sends[kind] = clamp(value, 0, LIMITS.maxSend);
    scheduleSave();
  },
  onRename: (id, name) => {
    const t = project.tracks.find((x) => x.id === id);
    if (!t) return;
    capture('Spur umbenennen');
    t.name = name;
    trackList.build();
    scheduleSave();
  },
  onDelete: (id) => deleteTrack(id),
});

/* --------------------------------------------------------------------- FX */

const fxKnobs = [];

function addFxKnob(key, opts) {
  const parent = document.getElementById('fxKnobs');
  if (!parent) return null;
  const knob = createKnob(parent, {
    value: project.fx[key],
    def: FX_DEFAULTS[key],
    ...opts,
    onChange: (v) => {
      project.fx[key] = v;
      scheduleSave();
    },
  });
  fxKnobs.push({ key, knob });
  return knob;
}

addFxKnob('delayFeedback', {
  min: 0,
  max: LIMITS.maxDelayFeedback,
  label: 'FEEDBACK',
  format: fmt.pct,
});
addFxKnob('delayTone', {
  min: LIMITS.minDelayTone,
  max: LIMITS.maxDelayTone,
  curve: 'log',
  label: 'TONE',
  format: fmt.hz,
});
addFxKnob('reverbSize', {
  min: LIMITS.minReverbSize,
  max: LIMITS.maxReverbSize,
  label: 'REVERB',
  format: fmt.sec,
});
addFxKnob('reverbDamp', { min: 0, max: 1, label: 'DAMP', format: fmt.pct });

const fxDivision = document.getElementById('fxDivision');
if (fxDivision) {
  for (const division of DELAY_DIVISIONS) {
    const option = document.createElement('option');
    option.value = division;
    option.textContent = division;
    fxDivision.appendChild(option);
  }
  fxDivision.value = project.fx.delayDivision;
  fxDivision.addEventListener('change', () => {
    if (!DELAY_DIVISIONS.includes(fxDivision.value)) return;
    project.fx.delayDivision = fxDivision.value;
    scheduleSave();
  });
}

/* ---------------------------------------------------------------- Diagnose */

const diagEl = document.getElementById('diag');
let diagCache = '';

function diagnosticsText() {
  const audio = engine.ctx
    ? `${engine.ctx.state} · ${Math.round(engine.ctx.sampleRate / 1000)} kHz`
    : 'aus (AUDIO STARTEN)';
  const midi = midiAccess
    ? `${midiAccess.devices().length} Eingang/Eingänge`
    : 'nicht verbunden';
  const record = typeof MediaRecorder !== 'undefined' ? 'verfügbar' : 'nicht unterstützt';
  const notes = project.tracks.reduce(
    (sum, t) => sum + (activeClipOf(project, t) ? activeClipOf(project, t).count : 0),
    0
  );
  const autosave = document.getElementById('saveState');
  return [
    ['Audio', audio],
    ['Projekt', `Schema v${PROJECT_VERSION} · ${project.tracks.length} Spuren · ${notes} Noten`],
    ['MIDI', midi],
    ['SF2-Bank', sampleBank ? sampleBank.summary() : 'keine (Nutzer-Datei)'],
    ['WAV-Mitschnitt', record],
    ['Autosave', autosave ? autosave.textContent : '–'],
  ];
}

function renderDiagnostics() {
  if (!diagEl) return;
  const rows = diagnosticsText();
  const key = rows.map(([k, v]) => `${k}:${v}`).join('|');
  if (key === diagCache) return;
  diagCache = key;
  diagEl.innerHTML = '';
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'diag-row';
    const keyEl = document.createElement('span');
    keyEl.className = 'diag-key';
    keyEl.textContent = label;
    const valueEl = document.createElement('span');
    valueEl.className = 'diag-value';
    valueEl.textContent = value;
    row.append(keyEl, valueEl);
    diagEl.appendChild(row);
  }
}

function addTrack() {
  if (project.tracks.length >= LIMITS.maxTracks) {
    toast(`Maximal ${LIMITS.maxTracks} Spuren`, 'warn');
    return;
  }
  capture('Spur anlegen');
  clock.panic();
  const track = createTrack({ name: `Track ${project.tracks.length + 1}`, patchName: 'Init Lead' });
  project.tracks.push(track);
  project.activeTrackId = track.id;
  engine.syncTracks();
  trackList.build();
  refreshUI();
  syncTransportUI();
  scheduleSave();
  toast(`Spur „${track.name}" angelegt`, 'ok');
}

function deleteTrack(id) {
  if (project.tracks.length <= 1) {
    toast('Die letzte Spur kann nicht gelöscht werden', 'warn');
    return;
  }
  const index = project.tracks.findIndex((t) => t.id === id);
  if (index < 0) return;
  capture('Spur löschen');
  clock.panic();
  const [removed] = project.tracks.splice(index, 1);
  if (project.activeTrackId === id) {
    project.activeTrackId = project.tracks[Math.max(0, index - 1)].id;
  }
  engine.syncTracks();
  trackList.build();
  refreshUI();
  syncTransportUI();
  scheduleSave();
  toast(`Spur „${removed.name}" gelöscht`, 'info');
}

document.getElementById('addTrackBtn').addEventListener('click', addTrack);

/* ------------------------------------------------ Projektleiste / MIDI / Save */

const projectNameInput = document.getElementById('projectName');
projectNameInput.addEventListener('change', () => {
  const value = projectNameInput.value.trim().slice(0, LIMITS.maxProjectName);
  project.name = value || 'Projekt';
  projectNameInput.value = project.name;
  scheduleSave();
});

function downloadJson() {
  const json = JSON.stringify(serialize(project), null, 2);
  const ok = downloadBlob(new Blob([json], { type: 'application/json' }), safeFilename(project.name, 'json'));
  if (ok) exportedOnce = true;
  toast(ok ? 'Projekt als JSON gespeichert' : 'Download nicht verfügbar', ok ? 'ok' : 'warn');
  saveNow();
}

async function loadJsonFile(file) {
  const read = await readTextFile(file);
  if (!read.ok) {
    toast(read.error, 'warn');
    return;
  }
  const result = deserialize(read.text);
  if (!result.ok) {
    toast('Import abgelehnt: ' + result.errors.slice(0, 2).join(' · '), 'warn');
    return;
  }
  replaceProject(result.project);
  toast(
    result.warnings.length ? `Projekt geladen (${result.warnings.length} Hinweis(e))` : 'Projekt geladen',
    'ok'
  );
}

function newProject() {
  if (!window.confirm('Neues Projekt starten? Der aktuelle Stand wird verworfen (vorher speichern!).')) return;
  clock.stop();
  sampleBank = null;
  engine.setSampleBank(null);
  replaceProject(freshProject());
  refreshSf2Ui();
  toast('Neues Projekt', 'info');
}

/**
 * Ersetzt das Projekt, ohne die Objektidentität zu wechseln: Das exportierte
 * `project` bleibt dieselbe Referenz (wichtig für UI-Bindings und Tests).
 */
function replaceProject(next) {
  if (next !== project) {
    for (const key of Object.keys(project)) delete project[key];
    Object.assign(project, next);
  }
  engine.setProject(project);
  clock.setProject(project);
  baseNote = 48;
  keyboard.setBase(baseNote);
  updateOctaveLabel();
  refreshUI();
  trackList.build();
  syncTransportUI();
  projectNameInput.value = project.name;
  if (typeof editor !== 'undefined' && editor) editor.refresh();
  renderHistoryButtons();
  scheduleSave();
}

document.getElementById('saveBtn').addEventListener('click', downloadJson);

/* -------------------------------------------------------------- Templates */

const templateSelect = document.getElementById('templateSelect');
const templateBtn = document.getElementById('templateBtn');
for (const t of templateList()) {
  const option = document.createElement('option');
  option.value = t.id;
  option.textContent = `${t.name} — ${t.desc}`;
  templateSelect.appendChild(option);
}
function syncTemplateBtn() {
  if (templateBtn) templateBtn.disabled = !templateSelect.value;
}
templateSelect.addEventListener('change', syncTemplateBtn);
syncTemplateBtn();

function loadTemplate() {
  const id = templateSelect.value;
  if (!id) return;
  let next;
  try {
    next = buildTemplate(id);
  } catch (err) {
    toast('Template nicht nutzbar: ' + err.message, 'warn');
    return;
  }
  if (typeof window.confirm !== 'function' || window.confirm(`Projekt durch „${next.name}" ersetzen? Aktueller Stand geht in die Sicherung (↶ rückgängig möglich).`)) {
    capture('Template laden');
    replaceProject(next);
    toast(`Template „${next.name}" geladen — Undo (↶) macht rückgängig`, 'ok');
    templateSelect.value = '';
    syncTemplateBtn();
  }
}

if (templateBtn) templateBtn.addEventListener('click', loadTemplate);


/* ----------------------------------------------------------------- Szenen */

const sceneChipsEl = document.getElementById('sceneChips');
const addSceneBtn = document.getElementById('addSceneBtn');
const delSceneBtn = document.getElementById('delSceneBtn');
const songEnabledEl = document.getElementById('songEnabled');
const songChainEl = document.getElementById('songChain');

function refreshSceneUi() {
  if (sceneChipsEl) {
    const playing = clock.running ? clock.position().sceneId : null;
    sceneChipsEl.innerHTML = '';
    for (const scene of project.scenes) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className =
        'scene-chip' +
        (scene.id === project.activeSceneId ? ' active' : '') +
        (scene.id === playing ? ' playing' : '');
      chip.textContent = scene.name;
      chip.title = `Szene ${scene.name} wählen`;
      chip.setAttribute('aria-pressed', String(scene.id === project.activeSceneId));
      chip.addEventListener('click', () => {
        if (!clock.setScene(scene.id)) return;
        trackList.build();
        refreshUI();
        syncTransportUI();
        scheduleSave();
      });
      sceneChipsEl.appendChild(chip);
    }
  }
  if (delSceneBtn) delSceneBtn.disabled = project.scenes.length <= 1;
  if (songEnabledEl) songEnabledEl.checked = !!(project.song && project.song.enabled);
  if (songChainEl && document.activeElement !== songChainEl) {
    songChainEl.value = chainText();
  }
}

function updateScenePlaying() {
  if (!sceneChipsEl) return;
  const playing = clock.running ? clock.position().sceneId : null;
  [...sceneChipsEl.querySelectorAll('.scene-chip')].forEach((chip, index) => {
    const scene = project.scenes[index];
    chip.classList.toggle('playing', !!scene && scene.id === playing);
  });
}

function chainText() {
  const byId = new Map(project.scenes.map((scene) => [scene.id, scene.name]));
  const chain = project.song && Array.isArray(project.song.chain) ? project.song.chain : [];
  return chain.map((id) => byId.get(id) || '?').join(' ');
}

function parseChainText(text) {
  const byName = new Map(project.scenes.map((scene) => [scene.name.toUpperCase(), scene.id]));
  const ids = [];
  for (const token of String(text || '').trim().split(/\s+/)) {
    if (!token) continue;
    const id = byName.get(token.toUpperCase());
    if (!id) return { ok: false, unknown: token };
    ids.push(id);
  }
  if (!ids.length) return { ok: false, unknown: '(leer)' };
  return { ok: true, ids };
}

if (addSceneBtn) {
  addSceneBtn.addEventListener('click', () => {
    if (project.scenes.length >= LIMITS.maxScenes) {
      toast(`Maximal ${LIMITS.maxScenes} Szenen`, 'warn');
      return;
    }
    capture('Szene anlegen');
    const used = new Set(project.scenes.map((scene) => scene.name));
    const name = SCENE_NAMES.find((n) => !used.has(n)) || `S${project.scenes.length + 1}`;
    const scene = createScene(name);
    project.scenes.push(scene);
    for (const track of project.tracks) ensureSceneClips(track, [scene]);
    project.song.chain = [...project.song.chain, scene.id];
    clock.setScene(scene.id);
    trackList.build();
    refreshUI();
    syncTransportUI();
    scheduleSave();
    toast(`Szene ${scene.name} angelegt`, 'ok');
  });
}

if (delSceneBtn) {
  delSceneBtn.addEventListener('click', () => {
    if (project.scenes.length <= 1) {
      toast('Die letzte Szene kann nicht gelöscht werden', 'warn');
      return;
    }
    const idx = project.scenes.findIndex((scene) => scene.id === project.activeSceneId);
    if (idx < 0) return;
    if (!window.confirm('Aktive Szene mit ihrem Inhalt löschen?')) return;
    capture('Szene löschen');
    const [removed] = project.scenes.splice(idx, 1);
    for (const track of project.tracks) {
      if (track.clips) delete track.clips[removed.id];
    }
    project.song.chain = project.song.chain.filter((id) => id !== removed.id);
    if (!project.song.chain.length) project.song.chain = [project.scenes[0].id];
    project.activeSceneId = project.scenes[Math.max(0, idx - 1)].id;
    clock.emit();
    trackList.build();
    refreshUI();
    syncTransportUI();
    scheduleSave();
    toast(`Szene ${removed.name} gelöscht`, 'info');
  });
}

if (songEnabledEl) {
  songEnabledEl.addEventListener('change', () => {
    capture('Song-Modus');
    clock.setSong(songEnabledEl.checked);
    scheduleSave();
    toast(songEnabledEl.checked ? 'Song-Modus: Kette läuft' : 'Loop-Modus: aktive Szene', 'info');
  });
}

if (songChainEl) {
  songChainEl.addEventListener('change', () => {
    const parsed = parseChainText(songChainEl.value);
    if (!parsed.ok) {
      toast(`Unbekannte Szene „${parsed.unknown}“ in der Kette`, 'warn');
      songChainEl.value = chainText();
      return;
    }
    capture('Song-Kette');
    clock.setChain(parsed.ids);
    songChainEl.value = chainText();
    scheduleSave();
  });
}

/* ------------------------------------------------------- Pads & Instrument */

const pads = createPads(document.getElementById('pads'), {
  onTrigger: (note) => {
    ensureAudio().then(() => {
      if (!engine.ctx) return;
      playNoteOn(note, 0.92);
      /* Pads sind Ein-Schuss: kurze Notendauer, damit die Aufnahme sauber bleibt. */
      setTimeout(() => clock.noteOff(note), 160);
    });
  },
});

const padTag = document.getElementById('padTag');

function refreshInstrumentUi() {
  const track = activeTrack();
  const instrument = track ? track.instrument || 'synth' : 'synth';
  if (pads) pads.setInstrument(instrument);
  if (padTag) padTag.textContent = instrument.toUpperCase();
}

/* --------------------------------------------------------------------- SF2 */

const sf2FileEl = document.getElementById('sf2File');
const sf2LoadBtn = document.getElementById('sf2LoadBtn');
const sf2PresetEl = document.getElementById('sf2Preset');
const sf2InfoEl = document.getElementById('sf2Info');
const sf2TagEl = document.getElementById('sf2Tag');

function activeSampleRef() {
  const track = activeTrack();
  return track && track.sample ? track.sample : { preset: '', name: '', program: 0, bank: 0 };
}

function refreshSf2Ui() {
  const bank = sampleBank;
  const info = bank ? bank.info : null;
  if (sf2TagEl) sf2TagEl.textContent = info ? `${info.presets} PRESETS` : 'KEINE DATEI';
  if (sf2InfoEl) {
    if (!info) {
      sf2InfoEl.textContent = 'keine Bank geladen';
    } else {
      const parts = [info.name || info.fileName || 'SF2'];
      parts.push(`${info.presets} Presets`, `${info.zones} Zonen`, `${info.samples} Samples`);
      if (info.has24Bit) parts.push('24-Bit ignoriert');
      sf2InfoEl.textContent = parts.join(' · ');
    }
  }
  if (!sf2PresetEl) return;
  sf2PresetEl.disabled = !bank;
  const presets = bank ? bank.presets : [];
  const signature = presets.map((p) => `${p.index}:${p.name}`).join('|');
  if (sf2PresetEl.dataset.signature !== signature) {
    sf2PresetEl.innerHTML = '';
    for (const preset of presets) {
      const option = document.createElement('option');
      option.value = String(preset.index);
      const drum = preset.bank === 128 ? ' (Drum)' : '';
      option.textContent = `${String(preset.program).padStart(3, '0')}${drum} · ${preset.name}`;
      sf2PresetEl.appendChild(option);
    }
    sf2PresetEl.dataset.signature = signature;
  }
  if (bank) {
    const resolved = bank.resolve(activeSampleRef());
    if (resolved) sf2PresetEl.value = String(resolved.index);
  }
}

/**
 * Lädt SF2-Bytes in die Engine. Exportiert, damit der UI-Test denselben Weg
 * nimmt wie der Datei-Dialog (kein zweiter Codepfad).
 */
export async function importSf2Bytes(bytes, fileName = 'user.sf2') {
  if (!engine.ctx) {
    toast('Erst „AUDIO STARTEN" – Samples brauchen laufendes Audio', 'warn');
    refreshSf2Ui();
    return { ok: false, bank: null, errors: ['Audio nicht gestartet'], warnings: [] };
  }
  const result = createSampleBank(bytes, engine.ctx, { fileName });
  if (!result.ok) {
    toast(`SF2 nicht lesbar: ${result.errors[0] || 'unbekannter Fehler'}`, 'err');
    refreshSf2Ui();
    return result;
  }
  sampleBank = result.bank;
  engine.setSampleBank(sampleBank);
  const preset = result.bank.presets[0];
  const track = activeTrack();
  if (track && preset) {
    clock.panic();
    track.sample = { preset: preset.name, name: fileName, program: preset.program, bank: preset.bank };
    if (track.instrument !== 'sf2') track.instrument = 'sf2';
    trackList.build();
  }
  refreshSf2Ui();
  refreshInstrumentUi();
  renderDiagnostics();
  scheduleSave();
  const hints = result.warnings.length ? ` (${result.warnings.length} Hinweis(e))` : '';
  toast(`SF2 geladen: ${result.bank.info.presets} Presets${hints}`, 'ok');
  return { ok: true, bank: result.bank, warnings: result.warnings, errors: [] };
}

async function loadSf2File(file) {
  if (!file) return { ok: false };
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (err) {
    toast('Datei konnte nicht gelesen werden', 'err');
    return { ok: false };
  }
  return importSf2Bytes(new Uint8Array(buffer), file.name || 'user.sf2');
}

if (sf2LoadBtn && sf2FileEl) {
  sf2LoadBtn.addEventListener('click', () => sf2FileEl.click());
}

if (sf2FileEl) {
  sf2FileEl.addEventListener('change', async () => {
    const file = sf2FileEl.files && sf2FileEl.files[0];
    if (!file) return;
    await loadSf2File(file);
    sf2FileEl.value = '';
  });
}

if (sf2PresetEl) {
  sf2PresetEl.addEventListener('change', () => {
    const bank = sampleBank;
    const track = activeTrack();
    if (!bank || !track) return;
    const preset = bank.presets[Number(sf2PresetEl.value)];
    if (!preset) return;
    clock.panic();
    track.sample = {
      preset: preset.name,
      name: (track.sample && track.sample.name) || bank.info.fileName || '',
      program: preset.program,
      bank: preset.bank,
    };
    if (track.instrument !== 'sf2') track.instrument = 'sf2';
    trackList.build();
    refreshSf2Ui();
    refreshInstrumentUi();
    scheduleSave();
    toast(`Preset „${preset.name}"`, 'info');
  });
}

/* ------------------------------------------------------------------ MIDI In */

const midiStatusEl = document.getElementById('midiStatus');
const midiDevicesEl = document.getElementById('midiDevices');
const midiTargetEl = document.getElementById('midiTarget');
const midiLearnBtn = document.getElementById('midiLearnBtn');
const midiConnectBtn = document.getElementById('midiConnectBtn');
const midiBindsEl = document.getElementById('midiBinds');
const midiMonitorEl = document.getElementById('midiMonitor');

let midiAccess = null;
const ccState = new Map();

const midiRouter = createMidiRouter({
  getProject: () => project,
  onNoteOn: (note, velocity) => {
    ensureAudio().then(() => {
      if (!engine.ctx) return;
      playNoteOn(note, velocity);
      if (pads) pads.flash(note);
    });
  },
  onNoteOff: (note) => playNoteOff(note),
  onControl: (target, amount, info) => handleMidiControl(target, amount, info),
});

/** Transportziele nur beim Hochziehen über 0,5 auslösen (kein Doppel-Feuern). */
function ccTriggered(target, amount, cc) {
  const key = `${cc}:${target}`;
  const previous = ccState.get(key) || 0;
  ccState.set(key, amount);
  return amount >= 0.5 && previous < 0.5;
}

let uiRefreshQueued = false;
/** Viele CC-Nachrichten hintereinander dürfen die UI nicht fluten. */
function scheduleUiRefresh() {
  if (uiRefreshQueued) return;
  uiRefreshQueued = true;
  const run = () => {
    uiRefreshQueued = false;
    refreshUI();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 16);
}

function handleMidiControl(target, amount, info) {
  if (!info || !info.numeric) {
    if (!ccTriggered(target, amount, info && info.cc)) return;
    switch (target) {
      case 'transport.play':
        if (!clock.running) togglePlay();
        break;
      case 'transport.stop':
        if (clock.running) clock.stop();
        syncTransportUI();
        break;
      case 'transport.toggle':
        togglePlay();
        break;
      case 'transport.record':
        toggleRec();
        break;
      case 'clip.clear':
        clock.clearClip();
        trackList.build();
        syncTransportUI();
        scheduleSave();
        break;
      case 'panic':
        clock.panic();
        pressedKeys.clear();
        keyboard.releaseAll();
        break;
      default:
        break;
    }
    return;
  }
  scheduleUiRefresh();
  scheduleSave();
}

function setMidiStatus(text, kind = '') {
  if (!midiStatusEl) return;
  midiStatusEl.textContent = text;
  midiStatusEl.className = 'tag' + (kind ? ' ' + kind : '');
}

function renderMidiDevices(devices) {
  if (!midiDevicesEl) return;
  midiDevicesEl.innerHTML = '';
  if (!devices || !devices.length) {
    const empty = document.createElement('span');
    empty.className = 'midi-empty';
    empty.textContent = 'kein Gerät gefunden';
    midiDevicesEl.appendChild(empty);
    return;
  }
  for (const device of devices) {
    const chip = document.createElement('span');
    chip.className = 'midi-device';
    chip.textContent = device.name + (device.manufacturer ? ` · ${device.manufacturer}` : '');
    chip.title = `ID ${device.id}`;
    midiDevicesEl.appendChild(chip);
  }
}

function renderMidiBinds() {
  if (!midiBindsEl) return;
  midiBindsEl.innerHTML = '';
  const binds = project.midi && Array.isArray(project.midi.binds) ? project.midi.binds : [];
  if (!binds.length) {
    const empty = document.createElement('span');
    empty.className = 'midi-empty';
    empty.textContent = 'noch keine Bindung';
    midiBindsEl.appendChild(empty);
    return;
  }
  binds.forEach((bind, index) => {
    const row = document.createElement('div');
    row.className = 'midi-bind';
    const label = document.createElement('span');
    label.className = 'midi-bind-label';
    const channel = bind.channel === 0 ? 'alle Kanäle' : `Kanal ${bind.channel}`;
    label.textContent = `CC ${bind.cc} · ${channel} → ${MIDI_TARGET_LABELS[bind.target] || bind.target}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'midi-bind-del';
    remove.textContent = '×';
    remove.title = 'Bindung löschen';
    remove.setAttribute('aria-label', `Bindung CC ${bind.cc} löschen`);
    remove.addEventListener('click', () => {
      project.midi.binds.splice(index, 1);
      renderMidiBinds();
      scheduleSave();
    });
    row.append(label, remove);
    midiBindsEl.appendChild(row);
  });
}

function setLearnState(active) {
  if (!midiLearnBtn) return;
  midiLearnBtn.textContent = active ? 'Lernen … (abbrechen)' : 'CC anlernen';
  midiLearnBtn.classList.toggle('on', active);
}

function addMidiBind(bind) {
  const binds = project.midi.binds;
  const existing = binds.findIndex((b) => b.cc === bind.cc && b.channel === bind.channel);
  if (existing >= 0) {
    binds[existing] = bind;
  } else {
    if (binds.length >= LIMITS.maxMidiBinds) {
      toast(`Maximal ${LIMITS.maxMidiBinds} MIDI-Bindungen`, 'warn');
      return false;
    }
    binds.push(bind);
  }
  renderMidiBinds();
  scheduleSave();
  return true;
}

if (midiTargetEl) {
  for (const target of MIDI_TARGETS) {
    const option = document.createElement('option');
    option.value = target;
    option.textContent = MIDI_TARGET_LABELS[target] || target;
    midiTargetEl.appendChild(option);
  }
  midiTargetEl.value = 'master';
}

if (midiLearnBtn) {
  midiLearnBtn.addEventListener('click', () => {
    if (midiRouter.learning) {
      midiRouter.cancelLearn();
      setLearnState(false);
      toast('Anlernen abgebrochen', 'info');
      return;
    }
    if (!midiAccess) {
      toast('Erst MIDI verbinden', 'warn');
      return;
    }
    const target = midiTargetEl ? midiTargetEl.value : 'master';
    midiRouter.startLearn(target, (bind) => {
      setLearnState(false);
      if (addMidiBind(bind)) {
        toast(`CC ${bind.cc} (Kanal ${bind.channel}) → ${MIDI_TARGET_LABELS[bind.target] || bind.target}`, 'ok');
      }
    });
    setLearnState(true);
    toast('Jetzt den Regler bzw. die Taste am Controller bewegen …', 'info');
  });
}

if (midiConnectBtn) {
  midiConnectBtn.addEventListener('click', async () => {
    if (midiAccess) return;
    setMidiStatus('suche …');
    const result = await openMidiAccess({
      router: midiRouter,
      onInput: (result, event) => {
        if (midiMonitorEl && event && event.data) midiMonitorEl.textContent = describeMessage(event.data);
      },
      onDevices: (devices) => {
        renderMidiDevices(devices);
        setMidiStatus(devices.length ? `${devices.length} In` : 'bereit', 'ok');
      },
    });
    if (!result.ok) {
      setMidiStatus('AUS', 'err');
      toast(result.error, 'warn');
      return;
    }
    midiAccess = result;
    const devices = result.devices();
    renderMidiDevices(devices);
    renderMidiOutPorts();
    setMidiStatus(devices.length ? `${devices.length} In` : 'bereit', 'ok');
    if (midiLearnBtn) midiLearnBtn.disabled = false;
    midiConnectBtn.disabled = true;
    toast(devices.length ? 'MIDI verbunden: ' + devices.map((d) => d.name).join(', ') : 'MIDI bereit – kein Gerät gefunden', devices.length ? 'ok' : 'warn');
  });
}

renderMidiBinds();

/* --------------------------------------------------------------- MIDI-Ausgang */

const midiOutPortEl = document.getElementById('midiOutPort');
const midiOutClockEl = document.getElementById('midiOutClock');
let midiClockTimer = null;

function renderMidiOutPorts() {
  if (!midiOutPortEl) return;
  const ports = midiOut.list();
  const current = midiOut.port ? midiOut.port.id : '';
  midiOutPortEl.innerHTML = '';
  const none = document.createElement('option');
  none.value = '';
  none.textContent = ports.length ? '— kein Gerät —' : '— kein Ausgang —';
  midiOutPortEl.appendChild(none);
  for (const port of ports) {
    const option = document.createElement('option');
    option.value = port.id;
    option.textContent = port.name;
    midiOutPortEl.appendChild(option);
  }
  midiOutPortEl.value = current;
  midiOutPortEl.disabled = ports.length === 0;
}

if (midiOutPortEl) {
  midiOutPortEl.addEventListener('change', () => {
    const ok = midiOut.select(midiOutPortEl.value || null);
    if (!ok && midiOutPortEl.value) toast('MIDI-Ausgang nicht verfügbar', 'warn');
    else if (ok && midiOutPortEl.value) toast(`MIDI-Ausgang: ${midiOut.port.name}`, 'ok');
    renderMidiOutPorts();
  });
}

if (midiOutClockEl) {
  midiOutClockEl.addEventListener('change', () => {
    if (midiOutClockEl.checked) {
      /* MIDI-Clock: 24 Impulse pro Schlag; läuft nur mit gewähltem Ausgang. */
      if (!midiOut.port) {
        toast('Erst MIDI-Ausgang wählen', 'warn');
        midiOutClockEl.checked = false;
        return;
      }
      midiOut.start();
      const intervalMs = Math.max(5, (60 / project.bpm / 24) * 1000);
      midiClockTimer = setInterval(() => midiOut.clock(), intervalMs);
    } else if (midiClockTimer) {
      clearInterval(midiClockTimer);
      midiClockTimer = null;
      midiOut.stop();
    }
  });
}

/* --------------------------------------------------------------- Mix-Mitschnitt */

const bounceBtn = document.getElementById('bounceBtn');
const bounceLoops = document.getElementById('bounceLoops');
let bouncing = false;

async function bounceMix() {
  if (bouncing) return;
  if (!engine.ctx) {
    toast('Erst „AUDIO STARTEN" – der Mitschnitt braucht laufendes Audio', 'warn');
    return;
  }
  if (!canRecord(engine.ctx)) {
    toast('Mitschnitt wird von diesem Browser nicht unterstützt', 'warn');
    return;
  }
  const loops = clamp(Number(bounceLoops && bounceLoops.value) || 1, 1, 8);
  const stepsPerLoop = project.song && project.song.enabled ? Math.max(1, project.song.chain.length) : 1;
  const seconds = mixSeconds(project, loops, { stepsPerLoop });
  bouncing = true;
  const label = bounceBtn ? bounceBtn.textContent : '';
  if (bounceBtn) bounceBtn.disabled = true;

  /* Metronom gehört nicht in den Mix: während des Mitschnitts stumm schalten. */
  const metroWasOn = project.metronome;
  project.metronome = false;
  clock.stop();
  clock.panic();
  clock.start();

  let result;
  try {
    result = await recordOutput(engine.ctx, engine.analyser, seconds, {
      onProgress: (p) => {
        if (bounceBtn) bounceBtn.textContent = `rec ${Math.round(p * 100)} %`;
      },
    });
  } finally {
    clock.stop();
    project.metronome = metroWasOn;
    if (bounceBtn) {
      bounceBtn.disabled = false;
      bounceBtn.textContent = label || 'Mix ⤓ WAV';
    }
    bouncing = false;
  }

  if (!result || !result.ok) {
    toast('Mitschnitt fehlgeschlagen: ' + ((result && result.error) || 'unbekannt'), 'err');
    return;
  }

  const wav = await blobToWav(engine.ctx, result.blob);
  if (!wav.ok) {
    toast('WAV-Export fehlgeschlagen: ' + wav.error, 'err');
    return;
  }
  downloadBlob(wav.blob, safeFilename(`${project.name}-mix`, 'wav'));
  toast(`Mix als WAV gespeichert (${seconds.toFixed(1)} s) · Transport gestoppt`, 'ok');
}

if (bounceBtn) bounceBtn.addEventListener('click', bounceMix);

/* --------------------------------------------------- Offline-Bounce (WAV) */

const offBounceBtn = document.getElementById('offBounceBtn');
let offBounceBusy = false;

async function offBounce() {
  if (offBounceBusy) return;
  const loops = clamp(Number(bounceLoops && bounceLoops.value) || 1, 1, 8);
  const cost = bounceCost(project, loops);
  offBounceBusy = true;
  const label = offBounceBtn ? offBounceBtn.textContent : '';
  if (offBounceBtn) offBounceBtn.disabled = true;
  if (offBounceBtn) offBounceBtn.textContent = `Offline… ${cost.duration.toFixed(0)}s`;

  try {
    const result = await renderBounce(project, {
      loops,
      bank: typeof sampleBank !== 'undefined' ? sampleBank : null,
      onProgress: (p) => {
        if (offBounceBtn) offBounceBtn.textContent = `Offline… ${Math.round(p * 100)} %`;
      },
    });
    if (!result.ok) {
      toast('Offline-Bounce fehlgeschlagen: ' + (result.error || 'unbekannt'), 'err');
      return;
    }
    if (downloadBlob(result.blob, safeFilename(`${project.name}-bounce`, 'wav'))) {
      toast(
        `Offline-WAV gespeichert (${result.duration.toFixed(1)} s, ${result.loops} Loop${result.loops > 1 ? 's' : ''}) · ${((result.bytes || 0) / 1e6).toFixed(1)} MB`,
        'ok'
      );
    } else {
      toast('WAV-Download nicht verfügbar', 'warn');
    }
  } finally {
    offBounceBusy = false;
    if (offBounceBtn) {
      offBounceBtn.disabled = false;
      offBounceBtn.textContent = label || 'Bounce ⤓ Offline';
    }
  }
}

if (offBounceBtn) offBounceBtn.addEventListener('click', offBounce);

const fileInput = document.getElementById('fileInput');
document.getElementById('loadBtn').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', async () => {
  const file = fileInput.files && fileInput.files[0];
  fileInput.value = '';
  if (file) await loadJsonFile(file);
});

document.getElementById('newBtn').addEventListener('click', newProject);

document.getElementById('midiExportBtn').addEventListener('click', () => {
  const repeats = Number(document.getElementById('midiRepeats').value) || 1;
  try {
    const songOrder = project.song && project.song.enabled ? playOrder(project) : null;
    const bytes = encodeProject(project, { repeats, sequence: songOrder });
    const ok = downloadBlob(new Blob([bytes], { type: 'audio/midi' }), safeFilename(project.name, 'mid'));
    toast(ok ? `MIDI exportiert (${Math.round(bytes.length / 1024)} KB, ${repeats}× Loop)` : 'Download nicht verfügbar', ok ? 'ok' : 'warn');
  } catch (err) {
    toast('MIDI-Export fehlgeschlagen: ' + err.message, 'warn');
  }
});

const midiInput = document.getElementById('midiInput');
document.getElementById('midiImportBtn').addEventListener('click', () => midiInput.click());
midiInput.addEventListener('change', async () => {
  const file = midiInput.files && midiInput.files[0];
  midiInput.value = '';
  if (!file) return;
  const read = await readBinaryFile(file);
  if (!read.ok) {
    toast(read.error, 'warn');
    return;
  }
  const imported = decodeToProject(read.bytes, {
    name: file.name.replace(/\.(mid|midi)$/i, '') || 'MIDI-Import',
    patches: defaultImportPatches(),
  });
  if (!imported.ok) {
    toast('MIDI-Import abgelehnt: ' + imported.errors.slice(0, 2).join(' · '), 'warn');
    return;
  }
  clock.stop();
  replaceProject(imported.project);
  toast(`MIDI importiert: ${imported.project.tracks.length} Spuren, ${imported.project.bars} Bars`, 'ok');
});

/* ------------------------------------------------------------------ Transport */

const recBtn = document.getElementById('recBtn');
const playBtn = document.getElementById('playBtn');
const recLabel = document.getElementById('recLabel');
const playLabel = document.getElementById('playLabel');
const posDisplay = document.getElementById('posDisplay');
const loopProgress = document.getElementById('loopProgress');
const takeInfo = document.getElementById('takeInfo');
const undoBtn = document.getElementById('undoBtn');
const clearClipBtn = document.getElementById('clearClipBtn');
const metroBtn = document.getElementById('metroBtn');
const bpmVal = document.getElementById('bpmVal');

const loopSeg = createSeg(document.getElementById('segLoop'), {
  options: ['1', '2', '4', '8', '16'].map((v) => ({ v, label: v })),
  value: String(clock.bars),
  onChange: (v) => {
    clock.setBars(Number(v));
    syncTransportUI();
    scheduleSave();
  },
});

const quantSeg = createSeg(document.getElementById('segQuant'), {
  options: [
    { v: '0', label: 'OFF' },
    { v: '60', label: '1/32' },
    { v: '120', label: '1/16' },
    { v: '240', label: '1/8' },
  ],
  value: String(clock.quantizeStep),
  onChange: (v) => {
    clock.setQuantize(Number(v));
    scheduleSave();
  },
});

const swingSlider = createSlider(document.getElementById('swingSlider'), {
  label: 'SWING',
  min: 0,
  max: 0.6,
  value: clock.swing,
  format: (v) => Math.round(v * 100) + '%',
  onChange: (v) => {
    clock.setSwing(v);
    scheduleSave();
  },
});

function syncTransportUI() {
  const track = activeTrack();
  document.body.classList.toggle('is-playing', clock.running);
  document.body.classList.toggle('is-recording', clock.recording);
  recBtn.classList.toggle('on', clock.recording);
  playBtn.classList.toggle('on', clock.running);
  recLabel.textContent = clock.recording ? 'Rec…' : 'Rec';
  playLabel.textContent = clock.running ? 'Stop' : 'Play';
  const clip = track ? activeClipOf(project, track) : null;
  undoBtn.disabled = !clip || clip.takeCount === 0;
  clearClipBtn.disabled = !clip || clip.count === 0;
  metroBtn.classList.toggle('on', clock.metronome);
  bpmVal.textContent = String(clock.bpm);
  takeInfo.textContent = clip
    ? `${clip.count} Noten · ${clip.takeCount} ${clip.takeCount === 1 ? 'Take' : 'Takes'}`
    : '–';
  const tag = document.getElementById('trackTag');
  if (tag) tag.textContent = `${project.tracks.length} / ${LIMITS.maxTracks}`;
  loopSeg.set(String(clock.bars));
  quantSeg.set(String(clock.quantizeStep));
  swingSlider.set(clock.swing);
  updateScenePlaying();
}

clock.onChange(() => {
  trackList.build();
  syncTransportUI();
  scheduleSave();
});

function pulseMetroDot(strong) {
  const dot = document.getElementById('metroDot');
  if (!dot) return;
  dot.classList.toggle('primary', !!strong);
  dot.classList.remove('pulse');
  /* Reflow erzwingen, damit die Animation neu startet. */
  void dot.offsetWidth;
  dot.classList.add('pulse');
}

/* Die Clock meldet jeden geplanten Klick (auch den Akzent) für die LED. */
clock.onClick = (accent, strong) => pulseMetroDot(strong || accent);
if (document.getElementById('metroDot')) {
  document.getElementById('metroDot').classList.toggle('off', !project.metronome);
}

async function togglePlay() {
  await ensureAudio();
  if (!engine.ctx) return;
  capture(clock.running ? 'Transport stoppen' : 'Transport starten');
  if (clock.running) clock.stop();
  else clock.start({ countIn: false });
  syncTransportUI();
}

async function toggleRec() {
  await ensureAudio();
  if (!engine.ctx) return;
  capture(clock.recording ? 'Aufnahme beenden' : 'Aufnahme starten');
  clock.toggleRecord();
  syncTransportUI();
}

playBtn.addEventListener('click', togglePlay);
recBtn.addEventListener('click', toggleRec);

const histUndoBtn = document.getElementById('histUndoBtn');
const histRedoBtn = document.getElementById('histRedoBtn');
const safeBtn = document.getElementById('safeBtn');
if (histUndoBtn) histUndoBtn.addEventListener('click', () => histUndo());
if (histRedoBtn) histRedoBtn.addEventListener('click', () => histRedo());
if (safeBtn)
  safeBtn.addEventListener('click', () => {
    if (!safeSnapshot) return;
    capture('Sicherung');
    if (restoreSnapshot(safeSnapshot)) toast('Sicherungsstand wiederhergestellt', 'ok');
  });

undoBtn.addEventListener('click', () => {
  capture('Letzten Take verwerfen');
  clock.undo();
  syncTransportUI();
  scheduleSave();
});

clearClipBtn.addEventListener('click', () => {
  capture('Clip leeren');
  if (clock.recording) clock.endRecording();
  clock.clearClip();
  syncTransportUI();
  scheduleSave();
});

metroBtn.addEventListener('click', () => {
  clock.setMetronome(!clock.metronome);
  const dot = document.getElementById('metroDot');
  if (dot) dot.classList.toggle('off', !project.metronome);
  syncTransportUI();
  scheduleSave();
});

function nudgeBpm(delta) {
  clock.setBpm(clock.bpm + delta);
  bpmVal.textContent = String(clock.bpm);
  scheduleSave();
}
document.getElementById('bpmUp').addEventListener('click', (e) => nudgeBpm(e.shiftKey ? 5 : 1));
document.getElementById('bpmDown').addEventListener('click', (e) => nudgeBpm(e.shiftKey ? -5 : -1));
document.querySelector('.bpm').addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    nudgeBpm(e.deltaY > 0 ? -1 : 1);
  },
  { passive: false }
);

/* --------------------------------------------------------------- Audio-Start */

const gate = document.getElementById('gate');
const powerBtn = document.getElementById('powerBtn');
const powerLabel = document.getElementById('powerLabel');

function markAudioOn(on) {
  document.body.classList.toggle('audio-on', on);
  powerLabel.textContent = on ? 'Audio On' : 'Audio Start';
  if (on) gate.classList.add('hidden');
}

async function ensureAudio() {
  if (!engine.ctx) {
    gate.classList.add('hidden');
    try {
      await engine.init();
      markAudioOn(engine.ctx.state === 'running');
    } catch (err) {
      toast('Audio konnte nicht gestartet werden: ' + err.message, 'warn');
    }
    return;
  }
  if (engine.ctx.state !== 'running') {
    try {
      await engine.ctx.resume();
    } catch (err) {
      /* ignore */
    }
  }
  markAudioOn(engine.ctx.state === 'running');
}

document.getElementById('gateBtn').addEventListener('click', ensureAudio);
powerBtn.addEventListener('click', async () => {
  if (!engine.ctx) {
    await ensureAudio();
    return;
  }
  if (engine.ctx.state === 'running') {
    await engine.suspend();
    markAudioOn(false);
    clock.panic();
  } else {
    await ensureAudio();
  }
});

engine.onStateChange = (st) => {
  markAudioOn(st === 'running');
  renderDiagnostics();
};

/* ---------------------------------------------------------------- Presets */

const select = document.getElementById('presetSelect');
PRESETS.forEach((p, i) => {
  const opt = document.createElement('option');
  opt.value = String(i);
  opt.textContent = p.name;
  select.appendChild(opt);
});
const customOption = document.createElement('option');
customOption.value = '-1';
customOption.textContent = 'Custom';
select.appendChild(customOption);

function syncPresetSelect() {
  const track = activeTrack();
  const index = track ? PRESETS.findIndex((p) => p.name === track.patchName) : 0;
  select.value = String(index >= 0 ? index : -1);
}

function refreshUI() {
  knobs.forEach(({ path, knob }) => knob.set(getIn(getPatch(), path), true));
  segs.forEach(({ path, seg }) => seg.set(getIn(getPatch(), path)));
  masterKnob.set(project.master, true);
  wheel.set(project.modWheel);
  fxKnobs.forEach(({ key, knob }) => knob.set(project.fx[key], true));
  if (fxDivision) fxDivision.value = project.fx.delayDivision;
  matrix.refresh();
  syncPresetSelect();
  updateOctaveLabel();
  refreshInstrumentUi();
  refreshSf2Ui();
  if (typeof syncArpUi === 'function') syncArpUi();
  refreshSceneUi();
  if (typeof editor !== 'undefined' && editor) editor.refresh();
  if (typeof updateEditorTag === 'function') updateEditorTag();
  renderDiagnostics();
  projectNameInput.value = project.name;
}

select.addEventListener('change', () => {
  const index = Number(select.value);
  const preset = PRESETS[index];
  const track = activeTrack();
  if (!preset || !track) return;
  capture('Preset wechseln');
  clock.panic();
  track.patch = buildPatch(preset.patch);
  track.patchName = preset.name;
  refreshUI();
  engine.refreshVoices(track.id);
  trackList.build();
  scheduleSave();
  toast(`Patch „${preset.name}" auf ${track.name}`, 'ok');
});

/* ------------------------------------------------------------- Matrix-Aktionen */

document.getElementById('clearBtn').addEventListener('click', () => {
  capture('Matrix leeren');
  const patch = getPatch();
  if (patch) patch.matrix = {};
  matrix.refresh();
  scheduleSave();
});

document.getElementById('randBtn').addEventListener('click', () => {
  capture('Matrix zufällig');
  const patch = getPatch();
  if (!patch) return;
  const rnd = mulberry32((Date.now() ^ (Math.random() * 1e9)) >>> 0);
  const next = {};
  for (const s of SOURCES) {
    for (const d of DESTS) {
      if (rnd() < 0.3) {
        const mag = 8 + Math.round(rnd() * 82);
        next[`${s.id}:${d.id}`] = rnd() < 0.22 ? -mag : mag;
      }
    }
  }
  patch.matrix = next;
  matrix.refresh();
  scheduleSave();
});

document.getElementById('panicBtn').addEventListener('click', () => {
  clock.panic();
  stopArp();
  midiOut.panic();
  pressedKeys.clear();
  keyboard.releaseAll();
});

/* ------------------------------------------------------------------ Loop */

const raf =
  typeof requestAnimationFrame === 'function'
    ? (cb) => requestAnimationFrame(cb)
    : (cb) => setTimeout(() => cb(0), 16);

let frame = 0;
function loop() {
  raf(loop);
  scope.draw();
  lfo1Preview.draw();
  lfo2Preview.draw();
  strip.draw();
  if ((frame++ & 1) === 0) {
    const activity = engine.activity.get(project.activeTrackId);
    if (activity) matrix.setActivity(activity.src, activity.sums);
    const p = clock.position();
    posDisplay.textContent = p.counting ? '·' + p.countdown : `${p.bar}.${p.beat}.${p.sixteenth}`;
    loopProgress.style.width = (p.running ? p.phase * 100 : 0).toFixed(1) + '%';
  }
}
raf(loop);

/* ------------------------------------------------------------------ Start */

refreshUI();
trackList.build();
syncTransportUI();
renderMidiBinds();
renderDiagnostics();
if (restored.ok) {
  setSaveState(`wiederhergestellt ${new Date().toLocaleTimeString('de-DE')}`, 'ok');
} else if (restored.errors && restored.errors.length && !restored.empty) {
  toast('Gespeichertes Projekt verworfen: ' + restored.errors[0], 'warn');
  setSaveState('kein Projekt geladen', 'err');
} else {
  setSaveState('Autosave bereit');
}

setTimeout(() => {
  scope.resize();
  strip.resize();
}, 60);
window.addEventListener('load', () => {
  scope.resize();
  lfo1Preview.resize();
  lfo2Preview.resize();
  strip.resize();
});
window.addEventListener('beforeunload', () => {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveNow();
});

/* PWA: Service Worker für Offline-Betrieb anmelden (Fehler sind unkritisch). */
registerServiceWorker().then((res) => {
  if (res.ok) console.info('Sonic DSP: Offline-Betrieb aktiv (Service Worker)');
});

console.info('%cSONIC DSP', 'color:#ffb245;font-weight:700', '— Projekt, Spuren und MIDI bereit.');

export { project, engine, clock };
