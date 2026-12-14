/* Undo/Redo-Historie, Noten-Editing und Metronom-Akzent — reine Logik. */
import { test, eq, assert, near, setFile } from './harness.mjs';
import { createHistory } from '../js/history.js';
import { Clip } from '../js/clip.js';

setFile('history');

test('Historie: leer, dann ein Schritt zurück und wieder vor', () => {
  const h = createHistory();
  eq(h.canUndo, false);
  eq(h.canRedo, false);
  eq(h.undo({ v: 1 }), null);
  eq(h.redo({ v: 1 }), null);

  h.push('Notiz verschieben', { v: 0 }, 1000);
  eq(h.canUndo, true);
  eq(h.undoLabel, 'Notiz verschieben');
  const back = h.undo({ v: 1 });
  eq(back.label, 'Notiz verschieben');
  eq(back.snapshot, { v: 0 }, 'Schnappschuss vor der Änderung');
  eq(h.canUndo, false);
  eq(h.canRedo, true);

  const fwd = h.redo({ v: 0 });
  eq(fwd.snapshot, { v: 1 }, 'Wiederholen stellt den Zustand vor dem Rückgängigmachen her');
  eq(h.canRedo, false);
  eq(h.canUndo, true);
});

test('Historie: neue Aktion verwirft den Wiederholen-Stapel', () => {
  const h = createHistory();
  h.push('A', { v: 0 }, 1);
  h.undo({ v: 1 });
  eq(h.canRedo, true);
  h.push('B', { v: 0 }, 2);
  eq(h.canRedo, false, 'nach neuer Änderung ist Wiederholen leer');
  eq(h.undoLabel, 'B');
});

test('Historie: Deckel begrenzt die Tiefe, älteste fallen weg', () => {
  const h = createHistory({ limit: 3 });
  for (let i = 0; i < 5; i++) h.push(`Schritt ${i}`, { v: i }, i);
  eq(h.size, 3);
  eq(h.labels().past, ['Schritt 2', 'Schritt 3', 'Schritt 4']);
  let cur = { v: 5 };
  for (let i = 0; i < 3; i++) {
    const e = h.undo(cur);
    cur = e.snapshot;
  }
  eq(h.canUndo, false, 'nur drei Schritte vorhanden');
  eq(cur, { v: 2 });
});

test('Historie: gleiche Aktion im Zeitfenster wird zusammengefasst, nicht doppelt gemerkt', () => {
  const h = createHistory({ coalesceMs: 400 });
  eq(h.push('Knob', { v: 0 }, 1000), true);
  eq(h.push('Knob', { v: 0.2 }, 1100), false, 'innerhalb des Fensters: kein neuer Eintrag');
  eq(h.push('Knob', { v: 0.3 }, 1200), false);
  eq(h.size, 1);
  eq(h.push('Knob', { v: 0.4 }, 2000), true, 'nach Ablauf wieder ein eigener Eintrag');
  eq(h.size, 2);
  eq(h.push('Andere Aktion', { v: 0.4 }, 2050), true);
  eq(h.size, 3);
});

test('Historie: push mit leerem Schnappschuss wird ignoriert', () => {
  const h = createHistory();
  eq(h.push('Nichts', null, 1), false);
  eq(h.size, 0);
});

test('Historie: reset leert beide Stapel', () => {
  const h = createHistory();
  h.push('A', { v: 0 }, 1);
  h.undo({ v: 1 });
  h.reset();
  eq(h.canUndo, false);
  eq(h.canRedo, false);
  eq(h.labels(), { past: [], future: [] });
});

/* --------------------------------------------------------- Noten bearbeiten */

const sampleClip = () =>
  Clip.fromTakes([[{ tick: 0, dur: 120, note: 60, vel: 0.8 }, { tick: 480, dur: 240, note: 64, vel: 0.9 }]]);

test('Clip: Note hinzufügen legt sie in einen eigenen Take und zählt sie mit', () => {
  const clip = sampleClip();
  const before = clip.count;
  const ev = clip.addNote({ note: 67, tick: 960, dur: 240, vel: 0.7 });
  assert(ev, 'Event muss entstehen');
  eq(clip.count, before + 1);
  eq(ev.tick, 960);
  eq(ev.dur, 240);
  eq(ev.note, 67);
  eq(clip.takeOf(ev).edited, true, 'Editier-Take ist markiert');
  eq(ev.take, clip.takeOf(ev).id);
});

test('Clip: ungültige Noten werden abgelehnt, Grenzen geklemmt', () => {
  const clip = sampleClip();
  eq(clip.addNote({ note: NaN, tick: 0 }), null);
  eq(clip.addNote({ note: 60, tick: NaN }), null);
  const low = clip.addNote({ note: -5, tick: -100, dur: 0, vel: 5 });
  eq(low.note, 0);
  eq(low.tick, 0);
  eq(low.dur, 1);
  eq(low.vel, 1);
});

test('Clip: verschieben, verlängern, Velocity setzen', () => {
  const clip = sampleClip();
  const ev = clip.events[0];
  eq(clip.moveNote(ev, 240), true);
  eq(ev.tick, 240);
  eq(clip.moveNote(ev, -50), true);
  eq(ev.tick, 0, 'Tick wird bei 0 geklemmt');
  eq(clip.resizeNote(ev, 300), true);
  eq(ev.dur, 300);
  eq(clip.resizeNote(ev, 0), true);
  eq(ev.dur, 1, 'Dauer mindestens 1 Tick');
  eq(clip.setVelocity(ev, 0.3), true);
  near(ev.vel, 0.3, 1e-9);
  eq(clip.setVelocity(ev, 9), true);
  eq(ev.vel, 1, 'Velocity wird auf 1 geklemmt');

  const stray = { tick: 0, dur: 10, note: 60, vel: 0.5 };
  eq(clip.moveNote(stray, 100), false, 'fremdes Event wird nicht bewegt');
  eq(clip.resizeNote(stray, 100), false);
  eq(clip.setVelocity(stray, 0.5), false);
});

test('Clip: Note löschen räumt leere Takes auf', () => {
  const clip = sampleClip();
  const ev = clip.events[1];
  eq(clip.removeNote(ev), true);
  eq(clip.count, 1);
  eq(clip.events[0].note, 60);
  eq(clip.removeNote(ev), false, 'zweimal löschen ist ein No-Op');

  const single = new Clip();
  single.addEvents([{ tick: 0, dur: 10, note: 60, vel: 0.5 }]);
  const only = single.events[0];
  eq(single.takes.length, 1);
  single.removeNote(only);
  eq(single.takes.length, 0, 'leerer Take verschwindet');
  eq(single.count, 0);
});

test('Clip: Quantize rastet Tick und Dauer auf das Raster', () => {
  const clip = new Clip();
  clip.addEvents([
    { tick: 100, dur: 50, note: 60, vel: 0.8 },
    { tick: 480, dur: 240, note: 62, vel: 0.8 },
  ]);
  const changed = clip.quantize(120);
  assert(changed >= 2, 'mindestens Tick der ersten Note muss sich ändern');
  eq(
    clip.events.map((e) => [e.tick, e.dur]),
    [[120, 120], [480, 240]]
  );
  eq(clip.quantize(0), 0, 'Raster 0 ändert nichts');
});

test('Clip: addNote + removeNote ist eine saubere Rundreise (Serialisierung bleibt gültig)', () => {
  const clip = sampleClip();
  const before = JSON.stringify(clip.toTakes());
  const ev = clip.addNote({ note: 72, tick: 720, dur: 120, vel: 0.6 });
  assert(JSON.stringify(clip.toTakes()) !== before);
  clip.removeNote(ev);
  eq(JSON.stringify(clip.toTakes()), before, 'nach Rücknahme identisch');
});

test('Clip: Editier-Take betrifft „Undo letzter Take" nicht negativ', () => {
  const clip = sampleClip();
  clip.addNote({ note: 72, tick: 720 });
  eq(clip.takeCount, 2);
  clip.undo();
  eq(clip.takeCount, 1, 'letzter Take (Editor) geht zurück');
  eq(clip.count, 2, 'aufgenommene Noten bleiben');
  clip.undo();
  eq(clip.count, 0, 'danach die Aufnahme');
});
