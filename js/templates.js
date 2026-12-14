/* Sonic DSP — Start-Templates
 * Drei kleine, deterministische Starter-Projekte, damit die App nach dem Start
 * sofort klingt und Ordner/Szenen nicht leer wirken. Reine Konstruktion:
 * build(id) gibt ein valides Projekt zurück (geprüft via validateProject);
 * kein DOM, kein Audio, kein Netzwerk.
 */

import {
  createProject,
  createTrack,
  createScene,
  DEFAULT_SCENE_ID,
  ARP_DEFAULTS,
  serialize,
  validateProject,
} from './project.js';
import { Clip } from './clip.js';

/* PPQ 480: 1 Beat = 480 Ticks, 1 Takt = 4 Beats = 1920 Ticks. */
const BEAT = 480;
const BAR = BEAT * 4;

/** Deterministischer Clip aus einer Liste von [note, tick, dur, vel?]-Tupeln.
 *  Alle Events in einem Take — Takes sind begrenzt (40/Spur), die Noten reichen
 *  durch. */
function buildClip(events) {
  const clip = new Clip();
  clip.addEvents(events.map(([note, tick, dur, vel]) => ({ note, tick, dur, vel: vel == null ? 0.8 : vel })));
  return clip;
}

/** 4 Takte Slash-Patten in Viertelnoten — ein kleiner, lesbarer Begleit-Loop. */
const SOLO_LEAD_PATTERN = [
  /* Takt 1 */ [72, 0, BEAT], [76, BEAT, BEAT], [79, BEAT * 2, BEAT], [76, BEAT * 3, BEAT],
  /* Takt 2 */ [74, BEAT * 4, BEAT], [76, BEAT * 5, BEAT], [72, BEAT * 6, BEAT * 2],
  /* Takt 3 */ [79, BEAT * 8, BEAT], [76, BEAT * 9, BEAT], [74, BEAT * 10, BEAT * 2],
  /* Takt 4 */ [72, BEAT * 12, BEAT], [67, BEAT * 13, BEAT], [64, BEAT * 14, BEAT * 2],
];

const DRUM_LOOP_PATTERN = [
  /* Kick auf den 1er und 3er, Bass-Geschwindigkeit bleibt, Hats geben den Takt. */
  ...[0, 960, 1920, 2880, 3840, 4800, 5760, 6720].map((tick) => [36, tick, 120, 0.95]),
  /* Snare auf dem 2er und 4er */
  ...[480, 1440, 2400, 3360, 4320, 5280, 6240, 7200].map((tick) => [38, tick, 130, 0.9]),
  /* Closd Hats auf jedem Achtel, leicht betont */
  ...[0, 240, 480, 720, 960, 1200, 1440, 1680,
      1920, 2160, 2400, 2640, 2880, 3120, 3360, 3600,
      3840, 4080, 4320, 4560, 4800, 5040, 5280, 5520,
      5760, 6000, 6240, 6480, 6720, 6960, 7200, 7440].map((tick, i) => [42, tick, 70, i % 2 ? 0.42 : 0.6]),
  /* Open Hat am Ende des 2. und 4. Takts */
  [46, BEAT * 7, 180, 0.7], [46, BEAT * 15, 180, 0.7],
];

const CHORD_A_PATTERN = [
  [60, 0, BEAT * 2, 0.82], [64, 0, BEAT * 2, 0.82], [67, 0, BEAT * 2, 0.82],
  [62, BEAT * 4, BEAT * 2, 0.75], [65, BEAT * 4, BEAT * 2, 0.75], [69, BEAT * 4, BEAT * 2, 0.75],
  [60, BEAT * 8, BEAT * 2, 0.85], [64, BEAT * 8, BEAT * 2, 0.85], [67, BEAT * 8, BEAT * 2, 0.85],
  [65, BEAT * 12, BEAT * 2, 0.72], [68, BEAT * 12, BEAT * 2, 0.72], [72, BEAT * 12, BEAT * 2, 0.72],
];

const CHORD_B_PATTERN = [
  [57, 0, BEAT * 2, 0.8], [60, 0, BEAT * 2, 0.8], [64, 0, BEAT * 2, 0.8],
  [60, BEAT * 4, BEAT * 2, 0.74], [64, BEAT * 4, BEAT * 2, 0.74], [69, BEAT * 4, BEAT * 2, 0.74],
  [62, BEAT * 8, BEAT * 2, 0.78], [65, BEAT * 8, BEAT * 2, 0.78], [69, BEAT * 8, BEAT * 2, 0.78],
  [57, BEAT * 12, BEAT * 2, 0.7], [60, BEAT * 12, BEAT * 2, 0.7], [64, BEAT * 12, BEAT * 2, 0.7],
];

/**
 * Baut ein Projekt mit den gegebenen Tracks. `tracks` ist ein Array von
 * [Track-Objekt, clipsBySceneId] — die Szenen werden aus scenes übernommen.
 */
function makeProject({ name, bpm, bars, scenes, tracks, song = false, arp = false }) {
  const scenesCanonical = scenes.map((s) => createScene(s.name, s.id));
  const sceneIds = scenesCanonical.map((s) => s.id);

  const tracksBuilt = tracks.map(([t, clipsByScene]) => {
    const track = t;
    track.clips = {};
    for (const [sceneId, events] of Object.entries(clipsByScene)) {
      track.clips[sceneId] = buildClip(events);
    }
      /* Fehlende Szenen: leerer Clip (wird von createProject ergänzt). */
    return track;
  });

  const project = createProject({
    name,
    bpm,
    bars,
    tracks: tracksBuilt,
    scenes: scenesCanonical,
    activeTrackId: tracksBuilt[0].id,
    activeSceneId: sceneIds[0],
  });
  if (song) {
    project.song = { enabled: true, chain: [...sceneIds] };
  }
  if (arp) {
    project.arp = { ...ARP_DEFAULTS, enabled: true, rate: '1/8', mode: 'up' };
  }
  return project;
}

export const TEMPLATES = [
  {
    id: 'solo-lead',
    name: 'Solo Lead',
    desc: 'Ein Lead-Motiv über 4 Takten, eine Szene, 120 BPM.',
    build() {
      const track = createTrack({ name: 'Lead', patchName: 'Init Lead', instrument: 'synth', gain: 0.8 });
      return makeProject({
        name: 'Solo Lead',
        bpm: 120,
        bars: 4,
        scenes: [{ name: 'A', id: DEFAULT_SCENE_ID }],
        tracks: [[track, { [DEFAULT_SCENE_ID]: SOLO_LEAD_PATTERN }]],
      });
    },
  },
  {
    id: 'drum-loop',
    name: 'Drum-Loop',
    desc: 'Kick/Snare/Hats in 4 Takten, ein Instrument, 110 BPM.',
    build() {
      const track = createTrack({ name: 'Drums', patchName: 'Init Drums', instrument: 'drums', gain: 0.9 });
      return makeProject({
        name: 'Drum-Loop',
        bpm: 110,
        bars: 4,
        scenes: [{ name: 'A', id: DEFAULT_SCENE_ID }],
        tracks: [[track, { [DEFAULT_SCENE_ID]: DRUM_LOOP_PATTERN }]],
      });
    },
  },
  {
    id: 'chord-drift',
    name: 'Chord-Drift',
    desc: 'Zwei Szenen A→B mit Softpiano-Akkorden, 96 BPM, Arp auf 1/8.',
    build() {
      const trackA = createTrack({ name: 'Drift', patchName: 'Init Piano', instrument: 'piano', gain: 0.8 });
      /* Track mit beiden Szenen. */
      const clipsByScene = {
        [DEFAULT_SCENE_ID]: CHORD_A_PATTERN,
        'scn-B': CHORD_B_PATTERN,
      };
      const project = makeProject({
        name: 'Chord-Drift',
        bpm: 96,
        bars: 4,
        scenes: [{ name: 'A', id: DEFAULT_SCENE_ID }, { name: 'B', id: 'scn-B' }],
        tracks: [[trackA, clipsByScene]],
        song: true,
        arp: true,
      });
      return project;
    },
  },
];

/** Metadaten ohne Konstruktion (für die Auswahl-Liste). */
export function templateList() {
  return TEMPLATES.map(({ id, name, desc }) => ({ id, name, desc }));
}

/** Template laden: Projekt bauen (gültig) — wirft, wenn nichts passt. */
export function buildTemplate(id) {
  const template = TEMPLATES.find((t) => t.id === id);
  if (!template) throw new Error(`Unbekanntes Template: ${id}`);
  const project = template.build();
  if (!project || !Array.isArray(project.tracks) || !project.tracks.length) {
    throw new Error(`Template ${id} erzeugt kein Projekt`);
  }
  /* Vor dem Laden validieren: ein kaputter Template-Bau wird sofort sichtbar. */
  const result = validateProject(serialize(project));
  if (!result.ok) {
    throw new Error(`Template ${id} hat nicht validieren: ${result.errors.slice(0, 3).join(' | ')}`);
  }
  return result.project;
}
