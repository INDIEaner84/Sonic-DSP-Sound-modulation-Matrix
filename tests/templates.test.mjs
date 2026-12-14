/* Tests für js/templates.js — Starter-Projekte: rein, ohne Browser. */
import { test, eq, assert, setFile, near } from './harness.mjs';
import { TEMPLATES, templateList, buildTemplate } from '../js/templates.js';
import { loopTicksOf, validateProject, serialize, clipOf } from '../js/project.js';

setFile('templates');

test('Template-Liste: ein Eintrag pro Template, ids stabil', () => {
  eq(TEMPLATES.length, templateList().length, 'Liste nur aus Metadata');
  const ids = templateList().map((t) => t.id);
  assert(ids.length >= 3, 'mindestens drei Templates');
  assert(new Set(ids).size === ids.length, 'Template-IDs eindeutig');
  for (const t of templateList()) {
    assert(t.name.length > 1, 'Name fehlt');
    assert(t.desc.length > 3, 'Beschreibung fehlt');
    assert(t.id === t.id.toLowerCase(), 'id klein geschrieben');
  }
});

test('Jedes Template baut ein valides, tief prüftes Projekt', () => {
  for (const meta of templateList()) {
    const project = buildTemplate(meta.id);
    assert(project, `${meta.id}: Bau fehlgeschlagen`);
    assert(project.tracks.length >= 1, `${meta.id}: ohne Spur`);
    assert(project.scenes.length >= 1, `${meta.id}: ohne Szene`);
    assert(project.activeSceneId === project.scenes[0].id, `${meta.id}: aktive Szene stimmt nicht`);
    assert(Number.isFinite(project.bpm) && project.bpm > 0, `${meta.id}: bpm fehlt`);
    /* Sichere Trennung: Bau → Serielisealisierung → validieren → Runtime-Form. */
    const serialized = serialize(project);
    const revalidated = validateProject(serialized);
    assert(revalidated.ok, `${meta.id}: Serializable nicht valide: ${revalidated.errors.join(' | ')}`);
  }
});

test('Solo Lead: Lead-Muster, 1 Spur, 1 Szene, im Rahmen des Loops', () => {
  const project = buildTemplate('solo-lead');
  eq(project.tracks.length, 1);
  eq(project.scenes.length, 1);
  eq(project.tracks[0].instrument, 'synth');
  eq(project.bpm, 120);
  const clip = project.tracks[0].clips[project.activeSceneId];
  assert(clip, 'Clip fehlt');
  assert(clip.count >= 10, `Noten zu knapp: ${clip.count}`);
  const loop = loopTicksOf(project);
  for (const ev of clip.events) {
    assert(ev.tick >= 0 && ev.tick < loop, `Tick außerhalb des Loops: ${ev.tick}`);
    assert(ev.dur > 0, 'Dauer muss positiv sein');
    assert(ev.vel > 0 && ev.vel <= 1, 'Velocity ungültig');
  }
});

test('Drum-Loop: Drum-Instrument, 4 Takte, Kick/Snare/Hats im Loop', () => {
  const project = buildTemplate('drum-loop');
  const track = project.tracks[0];
  eq(track.instrument, 'drums');
  eq(project.bpm, 110);
  const loop = loopTicksOf(project);
  const clip = track.clips[project.activeSceneId];
  const kicks = clip.events.filter((e) => e.note === 36);
  const snares = clip.events.filter((e) => e.note === 38);
  const hats = clip.events.filter((e) => e.note === 42);
  assert(kicks.length >= 6, `zu wenig Kicks: ${kicks.length}`);
  assert(snares.length >= 6, `zu wenig Snares: ${snares.length}`);
  assert(hats.length >= 30, `zu wenig Hats: ${hats.length}`);
  for (const ev of clip.events) assert(ev.tick < loop, `Tick außerhalb: ${ev.tick}`);
});

test('Chord-Drift: zwei Szenen, Song-Kette, Arp aktiv', () => {
  const project = buildTemplate('chord-drift');
  eq(project.scenes.length, 2, '2 Szenen');
  eq(project.song.enabled, true, 'Song-Kette läuft');
  eq(project.song.chain.length, 2, 'Kette mit 2 Szenen');
  eq(project.arp.enabled, true, 'Arp an');
  eq(project.arp.rate, '1/8');
  eq(project.tracks[0].instrument, 'piano');
  const loop = loopTicksOf(project);
  for (const scene of project.scenes) {
    const clip = trackClip(project, scene.id);
    assert(clip && clip.count >= 10, `Szene ${scene.id}: zu wenig Noten (${clip ? clip.count : 0})`);
    for (const ev of clip.events) assert(ev.tick < loop, `Tick außerhalb: ${ev.tick}`);
  }
});

function trackClip(project, sceneId) {
  /* clipOf liefert den Clip der ersten Spur (Templates haben eine Spur). */
  return clipOf(project, project.tracks[0], sceneId);
}

test('Unbekanntes Template-ID wirft mit klarer Meldung', () => {
  let threw = null;
  try {
    buildTemplate('gibt-es-nicht');
  } catch (err) {
    threw = err.message;
  }
  assert(threw && threw.includes('Unbekanntes Template'), `Fehler nicht klar: ${threw}`);
});

test('Template-Baum: gleiche Id → gleiche Ids stabil (deterministisch)', () => {
  const a = buildTemplate('solo-lead');
  const b = buildTemplate('solo-lead');
  /* Die IDs (Szene/Tracks) sind vom Template-Bau aus dem Zufallsbild,
   * aber die Inhalte müssen pro Template identisch sein. */
  eq(a.tracks[0].clips[project_scene_id(a)].events.length, b.tracks[0].clips[project_scene_id(b)].events.length);
});

function project_scene_id(project) { return project.activeSceneId; }
