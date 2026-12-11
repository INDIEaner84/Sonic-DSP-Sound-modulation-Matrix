/* LAYA (Layer Decisions) — reine Entscheidungslogik, ohne DOM und ohne Audio. */
import { test, eq, assert, near, setFile } from './harness.mjs';
import {
  LAYERS,
  LAYER_IDS,
  PANELS,
  MODES,
  LEVEL_BUDGET,
  FOCUS_TTL,
  layaFacts,
  createAttention,
  decideLaya,
  describeLaya,
} from '../js/laya.js';

setFile('laya');

const byId = (decision) => Object.fromEntries(decision.panels.map((p) => [p.id, p]));
const stateOf = (decision, id) => (decision.panels.find((p) => p.id === id) || {}).state;

test('Panels und Schichten sind konsistent deklariert', () => {
  assert(LAYERS.length === 5, 'fünf Schichten');
  eq(LAYER_IDS, ['sound', 'time', 'song', 'perf', 'setup']);
  const ids = PANELS.map((p) => p.id);
  eq(new Set(ids).size, ids.length, 'Panel-IDs eindeutig');
  for (const panel of PANELS) {
    assert(LAYER_IDS.includes(panel.layer), `${panel.id}: unbekannte Schicht ${panel.layer}`);
  }
  const partIds = PANELS.filter((p) => p.part).map((p) => p.id);
  eq(partIds, ['scenes', 'fx', 'project', 'clip'], 'Abschnitte innerhalb eines Panels');
  eq(MODES, ['auto', 'sound', 'time', 'song', 'perf', 'setup', 'all']);
});

test('Schlüsselpanels sind immer sichtbar — auch im strengsten Modus', () => {
  for (const mode of MODES) {
    const d = decideLaya({ mode, level: 1, facts: { audio: true } });
    eq(stateOf(d, 'tracks'), 'visible', `${mode}: Spuren`);
    eq(stateOf(d, 'keys'), 'visible', `${mode}: Tastatur`);
    eq(stateOf(d, 'project'), 'visible', `${mode}: Speichern bleibt erreichbar`);
    for (const panel of d.panels) {
      if (panel.essential) assert(panel.visible, `${panel.id} muss sichtbar sein`);
    }
  }
});

test('Dichte 1 blendet mehr aus als Dichte 3', () => {
  const tight = decideLaya({ mode: 'auto', level: 1, facts: { audio: true, running: true } });
  const loose = decideLaya({ mode: 'auto', level: 3, facts: { audio: true, running: true } });
  assert(tight.hidden.length > loose.hidden.length, `verdeckt: ${tight.hidden} vs ${loose.hidden}`);
  eq(tight.hidden.length + tight.compact.length + tight.visible.length, PANELS.length);
  eq(loose.hidden.length + loose.compact.length + loose.visible.length, PANELS.length);
  assert(LEVEL_BUDGET[1] < LEVEL_BUDGET[3], 'Budget wächst mit der Dichte');
});

test('Jedes ausgeblendete Element hat eine Begründung und ist nie ein Essential', () => {
  for (const level of [1, 2, 3]) {
    const d = decideLaya({ mode: 'auto', level, facts: { audio: true } });
    for (const panel of d.panels) {
      assert(typeof panel.reason === 'string' && panel.reason.length > 3, `${panel.id}: Begründung fehlt`);
      if (panel.state === 'hidden') {
        assert(!panel.essential, `${panel.id}: Essential darf nicht verschwinden`);
        assert(panel.reason.includes('ausgeblendet'), `${panel.id}: ${panel.reason}`);
      }
      if (panel.state === 'compact') {
        assert(!panel.part, `${panel.id}: Abschnitte werden nicht eingeklappt`);
      }
    }
  }
});

test('Aufmerksamkeit hält ein Panel offen, ohne den Rest umzubauen', () => {
  const attention = createAttention();
  attention.touch('sf2', 1000);
  const before = decideLaya({ mode: 'sound', level: 1, now: 1000, attention, facts: { audio: true } });
  const after = decideLaya({ mode: 'sound', level: 1, now: 1000, attention: null, facts: { audio: true } });
  eq(stateOf(before, 'sf2'), 'visible', 'berührtes Panel bleibt offen');
  eq(stateOf(after, 'sf2'), 'hidden', 'ohne Aufmerksamkeit wird es ausgeblendet');
  eq(before.primaryLayer, 'sound', 'Fokusmodus bestimmt die Hauptschicht');
  eq(before.currentPanel, 'sf2');
  const touched = byId(before).sf2;
  eq(touched.pinned, true);
  eq(touched.reason, 'zuletzt benutzt');
});

test('Aufmerksamkeit verfällt nach FOCUS_TTL', () => {
  const attention = createAttention();
  attention.touch('diag', 0);
  near(attention.weight('diag', 0), 1, 1e-9, 'frisch = 1');
  near(attention.weight('diag', FOCUS_TTL / 2), 0.5, 1e-9, 'halb = 0.5');
  eq(attention.weight('diag', FOCUS_TTL), 0, 'abgelaufen = 0');
  eq(attention.current(FOCUS_TTL), null);
  const d = decideLaya({ mode: 'sound', level: 1, now: FOCUS_TTL, attention, facts: { audio: true } });
  eq(stateOf(d, 'diag'), 'hidden', 'nach Ablauf wieder ausgeblendet');
});

test('Gleiche Fakten und gleiche Zeit ergeben dieselbe Oberfläche (deterministisch)', () => {
  const facts = layaFacts({ audio: true, running: true });
  const a = decideLaya({ mode: 'auto', level: 2, now: 5000, facts });
  const b = decideLaya({ mode: 'auto', level: 2, now: 5000, facts });
  eq(a.panels, b.panels);
  eq(a.layerOrder, b.layerOrder);
});

test('Aufnahme holt ZEIT nach vorn, ohne Audio rückt die Diagnose ins Bild', () => {
  const rec = decideLaya({ mode: 'auto', level: 2, facts: { audio: true, recording: true } });
  eq(rec.primaryLayer, 'time');
  const idle = decideLaya({ mode: 'auto', level: 2, facts: { audio: false } });
  eq(idle.primaryLayer, 'sound', 'ohne Audio bleibt der Klang die Hauptschicht');
  eq(stateOf(idle, 'diag'), 'visible', 'ohne Audio ist die Diagnose sichtbar');
  const playing = decideLaya({ mode: 'auto', level: 2, facts: { audio: true, running: true } });
  eq(stateOf(playing, 'diag'), 'hidden', 'mit laufendem Transport darf sie weg');
  eq(stateOf(playing, 'tracks'), 'visible');
});

test('Zustand schlägt Zufall: Drums zeigen Pads, SF2 zeigt die Bank, CC-Learn den MIDI-Block', () => {
  const drums = decideLaya({ mode: 'auto', level: 1, facts: { audio: true, instrument: 'drums' } });
  eq(stateOf(drums, 'pads'), 'visible', 'Drum-Spur braucht die Pads');
  const synth = decideLaya({ mode: 'auto', level: 1, facts: { audio: true, instrument: 'synth' } });
  assert(stateOf(synth, 'pads') !== 'visible' || byId(synth).pads.weight < byId(drums).pads.weight);

  const bank = decideLaya({ mode: 'auto', level: 1, facts: { audio: true, instrument: 'sf2', hasBank: true } });
  eq(stateOf(bank, 'sf2'), 'visible');

  const learn = decideLaya({ mode: 'auto', level: 1, facts: { audio: true, midiLearning: true } });
  eq(stateOf(learn, 'midi'), 'visible');
  eq(byId(learn).midi.weight > byId(learn).sf2.weight, true);
});

test('Volle Matrix und gefüllter Clip werden nicht ausgeblendet', () => {
  const d = decideLaya({
    mode: 'auto',
    level: 1,
    facts: { audio: true, matrixCells: 12, clipNotes: 40, fxActive: true },
  });
  assert(stateOf(d, 'matrix') !== 'hidden', 'Matrix mit Zellen bleibt erreichbar');
  assert(stateOf(d, 'clip') !== 'hidden', 'gefüllter Clip bleibt sichtbar');
  assert(stateOf(d, 'fx') !== 'hidden', 'genutzte Effekte bleiben sichtbar');
});

test('Modus ALL hebt jede Ausblendung auf', () => {
  const all = decideLaya({ mode: 'all', level: 1, facts: { audio: true } });
  eq(all.hidden.length, 0);
  eq(all.compact.length, 0);
  eq(all.visible.length, PANELS.length);
  eq(all.primaryLayer, all.layerOrder[0], 'ALL nutzt die reguläre Rangfolge');
});

test('Die Zusammenfassung nennt Schicht und Ausblendungen', () => {
  const d = decideLaya({ mode: 'time', level: 1, facts: { audio: true, running: true } });
  eq(d.summary, `ZEIT im Fokus · Transport läuft · ${d.hidden.length} ausgeblendet`);
  const text = describeLaya(d);
  assert(text.startsWith('ZEIT · '), text);
  assert(text.includes('sichtbar'), text);
  assert(text.includes('weg'), text);
});

test('Unbekannte Modi und Dichten fallen auf sichere Werte zurück', () => {
  const d = decideLaya({ mode: 'quatsch', level: 9, facts: {} });
  eq(d.mode, 'auto');
  eq(d.level, 2);
});

test('Fehlende Fakten sind kein Fehler', () => {
  const f = layaFacts();
  eq(f, {
    audio: false,
    running: false,
    recording: false,
    songEnabled: false,
    instrument: 'synth',
    matrixCells: 0,
    clipNotes: 0,
    hasBank: false,
    midiConnected: false,
    midiLearning: false,
    fxActive: false,
    noteActivity: false,
  });
  const d = decideLaya();
  eq(d.panels.length, PANELS.length);
  eq(d.hidden.length + d.compact.length + d.visible.length, PANELS.length);
});
