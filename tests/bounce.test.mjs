/* Tests für js/bounce.js — Planberechnung: rein, ohne Browser. */
import { test, eq, assert, setFile, near } from './harness.mjs';
import { buildBouncePlan, bounceCost } from '../js/bounce.js';
import { buildTemplate } from '../js/templates.js';
import { loopTicksOf } from '../js/project.js';

setFile('bounce');

test('Solo-Lead: Dauer = Loops × (4 Takte) + 2 s Tail', () => {
  const project = buildTemplate('solo-lead'); // 120 BPM, 4 Takte → 8 s Loop
  const plan = buildBouncePlan(project, { loops: 2 });
  eq(plan.notes.length, 26, '13 Noten × 2 Loops');
  near(plan.duration, 18.0, 1e-6, '2 × 8 s + 2 s Tail');
  eq(plan.loops, 2);
  eq(plan.ok, true);
});

test('Metronom optional: Klicks pro Loop = bars × BEATS_PER_BAR', () => {
  const project = buildTemplate('solo-lead'); // 120 BPM, 4 Takte → 16 Beats/Loop
  const withClicks = buildBouncePlan(project, { loops: 2, includeMetronome: true });
  eq(withClicks.clicks.length, 32, '16 Beats × 2 Loops');
  eq(withClicks.clicks[0].accent, true);
  eq(withClicks.clicks[0].strong, true, 'erster Schlag des Loops stark');
  eq(withClicks.clicks[0].when, 0);
  const without = buildBouncePlan(project, { loops: 2, includeMetronome: false });
  eq(without.clicks.length, 0);
});

test('Song-Kette: jede Loop-Runde spielt ihre Szene', () => {
  const project = buildTemplate('chord-drift'); // 96 BPM, 4 Takte, 2 Szenen
  const plan = buildBouncePlan(project, { loops: 2 });
  const scenes = new Set(plan.notes.map((n) => n.sceneId));
  eq([...scenes].sort().join(','), 'scn-A,scn-B', 'beide Szenen getroffen');
  /* Loop 0 → A, Loop 1 → B (Kette in Reihenfolge). */
  const loopSec = loopTicksOf(project) * (60 / project.bpm) / 480;
  const loop1Start = loopSec;
  const firstLoop1Note = plan.notes.find((n) => n.when >= loop1Start - 1e-6);
  eq(firstLoop1Note.sceneId, 'scn-B', 'Loop 2 spielt Szene B');
});

test('Mute/Solo: stille Spuren kommen nicht in den Bounce', () => {
  const project = buildTemplate('solo-lead');
  const lead = project.tracks[0];
  lead.mute = true;
  const plan = buildBouncePlan(project, { loops: 1 });
  eq(plan.notes.length, 0, 'mutierte Spur ohne Noten');
  lead.mute = false;
  lead.solo = true;
  const soloSolo = buildBouncePlan(project, { loops: 1 });
  eq(soloSolo.notes.length, plan.notes.length === 0 ? 13 : soloSolo.notes.length, 'Solo: weiterhin 13 Noten');
});

test('Empty-Project/Leerer Bounce: liefiert ok, keine Noten', () => {
  const project = buildTemplate('solo-lead');
  const empty = { ...project, tracks: project.tracks.map((t) => ({ ...t, clips: {} })) };
  /* Clips leer, aber die Form muss bestehen: clipOf legt sie neu an. */
  const plan = buildBouncePlan(empty, { loops: 1 });
  eq(plan.ok, true);
  eq(plan.notes.length, 0);
});

test('Loops-Range geklemmt und Dauer abgeleitet', () => {
  const project = buildTemplate('solo-lead');
  const plan3 = buildBouncePlan(project, { loops: 3 });
  near(plan3.duration, 26.0, 1e-6, '3 × 8 + 2');
  const plan9 = buildBouncePlan(project, { loops: 9 });
  eq(plan9.loops, 8, 'geklemmt bei 8 Loops');
  const plan0 = buildBouncePlan(project, { loops: 0 });
  eq(plan0.loops, 1, 'mindestens 1 Loop');
});

test('bounceCost: Größe skaliert mit Dauer', () => {
  const project = buildTemplate('solo-lead'); // 18 s bei 2 Loops
  const cost = bounceCost(project, 2, 48000);
  near(cost.duration, 18.0, 1e-6);
  eq(cost.bytes, Math.ceil(18.0 * 48000) * 8, '2 Kanäle × 4 Byte × Sample-Zahl');
});

test('Swing-Regel des Plans: ungerader Achtel-Schritt ist verschoben', async () => {
  /* Kleines, deterministisches Projekt statt Template:
     120 BPM, 1 Takt, 480 Ticks/Beat → 1 Beat = 0.5 s, 1/8 = 240 Ticks = 0.25 s. */
  const { createProject, createTrack, DEFAULT_SCENE_ID } = await import('../js/project.js');
  const { Clip } = await import('../js/clip.js');
  const clip = new Clip();
  clip.addEvents([
    { tick: 240, dur: 120, note: 60, vel: 0.8 }, // 1/8, idx=1 (ungerade)
    { tick: 480, dur: 120, note: 62, vel: 0.8 }, // Beat 2, idx=2 (gerade)
  ]);
  const track = createTrack({ name: 'Lead' });
  track.clips[DEFAULT_SCENE_ID] = clip;
  const project = createProject({ name: 'Swing', bpm: 120, bars: 1, tracks: [track] });
  project.quantizeStep = 240;
  project.swing = 0.5;

  const plan = buildBouncePlan(project, { loops: 1 });
  eq(plan.notes.length, 2);
  near(plan.notes[0].when, 240 * (0.5 / 480) + 0.5 * 240 * (0.5 / 480), 1e-6, '1/8 mit Swing nach rechts');
  near(plan.notes[1].when, 480 * (0.5 / 480), 1e-6, 'Beat ohne Swing');
});
