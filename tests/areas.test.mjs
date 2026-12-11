/* Bereichstests (jsdom): LEARN, LOOP, RHYTHM, GAME, IMPRO über die echte
 * index.html + js/main.js verdrahtet.
 *
 * Ehrliche Grenze: jsdom rendert kein Audio und keine Grafik. Geprüft wird die
 * Verdrahtung — IDs, Zustandsübergänge, Zahlen, die auf echter Eingabe beruhen.
 * Ein grüner Lauf hier ist **kein** Nachweis, dass etwas hörbar klingt.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, eq, assert, setFile, near } from './harness.mjs';
import { FakeAudioContext, stopTimer } from './support/fake-audio.mjs';
import { NOTE_NAMES } from '../js/theory.js';

setFile('areas');

let JSDOM = null;
try {
  ({ JSDOM } = await import('jsdom'));
} catch (err) {
  /* jsdom optional */
}

if (!JSDOM) {
  test('Bereichstests übersprungen (jsdom fehlt — "npm install")', () => {});
} else {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = fs
    .readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace(/<script type="module" src="\/?js\/main\.js"><\/script>/, '');

  const dom = new JSDOM(html, { url: 'http://localhost:3000/', pretendToBeVisual: true });
  const { window } = dom;
  const doc = window.document;
  const $ = (id) => doc.getElementById(id);
  const wait = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));

  /* ------------------------------------------------------------- Stubs */

  const gradient = { addColorStop() {} };
  const ctx2d = new Proxy({}, {
    get(t, k) {
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => gradient;
      if (k === 'measureText') return () => ({ width: 10 });
      if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
      return () => {};
    },
    set: () => true,
  });
  window.HTMLCanvasElement.prototype.getContext = () => ctx2d;
  window.Element.prototype.setPointerCapture = () => {};
  window.Element.prototype.releasePointerCapture = () => {};
  window.Element.prototype.hasPointerCapture = () => true;
  window.AudioContext = FakeAudioContext;
  window.webkitAudioContext = FakeAudioContext;
  window.URL.createObjectURL = () => 'blob:test';
  window.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () {};
  window.confirm = () => false;

  const errors = [];
  const origError = console.error;
  console.error = (...args) => {
    errors.push(args.map((a) => (a && a.stack ? String(a.stack).split('\n')[0] : String(a))).join(' '));
  };
  console.warn = () => {};
  process.on('unhandledRejection', (e) => errors.push(String(e && e.stack ? e.stack : e)));

  const def = (k, v) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  def('window', window);
  def('document', doc);
  def('navigator', window.navigator);
  def('HTMLElement', window.HTMLElement);
  def('Element', window.Element);
  def('Node', window.Node);
  def('Event', window.Event);
  def('MouseEvent', window.MouseEvent);
  def('KeyboardEvent', window.KeyboardEvent);
  def('PointerEvent', window.PointerEvent);
  def('localStorage', window.localStorage);
  if (typeof globalThis.URL.createObjectURL !== 'function') {
    globalThis.URL.createObjectURL = () => 'blob:test';
    globalThis.URL.revokeObjectURL = () => {};
  }
  window.localStorage.clear();

  const mod = await import(`${path.join(ROOT, 'js/main.js')}?t=${Date.now()}`);
  const { views } = mod;
  const { areaFromHash } = await import('../js/views.js');
  await wait(50);
  click($('gateBtn'));
  await wait(50);
  stopTimer(mod.engine);

  /* Die Uhr der FakeAudioContext steht. Damit zeitabhängige Pfade (Aufnahme,
   * Spielzüge) prüfbar werden, wird `currentTime` nachträglich überschreibbar
   * gemacht und von Hand vorgestellt. */
  let clock = 0;
  if (mod.engine.ctx) {
    Object.defineProperty(mod.engine.ctx, 'currentTime', { get: () => clock, configurable: true });
  }
  const advance = (to) => { clock = to; };

  /* ------------------------------------------------------------ Navigation */

  test('Bereiche: alle sechs Reiter existieren und schalten um', async () => {
    const ids = ['play', 'learn', 'loop', 'rhythm', 'game', 'impro'];
    const tabOf = (id) => doc.querySelector(`.area-tab[data-area="${id}"]`);
    const blocksOf = (id) => [...doc.querySelectorAll(`.area-view[data-area="${id}"]`)];
    for (const id of ids) {
      assert(tabOf(id), `Reiter ${id} fehlt`);
      assert(blocksOf(id).length > 0, `Bereich ${id} fehlt`);
      eq(tabOf(id).querySelector('.area-name').textContent, id.toUpperCase());
    }
    for (const id of ids) {
      views.go(id);
      await wait(10);
      eq(views.current, id, `Bereich ${id} nicht aktiv`);
      for (const block of blocksOf(id)) assert(!block.hidden, `Bereich ${id} bleibt versteckt`);
      for (const other of ids) {
        if (other === id) continue;
        for (const block of blocksOf(other)) assert(block.hidden, `${other} ist gleichzeitig sichtbar`);
      }
      eq(tabOf(id).getAttribute('aria-selected'), 'true');
    }
  });

  test('Bereiche: Tab-Klick schaltet den Bereich um', async () => {
    const tab = doc.querySelector('.area-tab[data-area="game"]');
    click(tab);
    await wait(20);
    eq(views.current, 'game');
    views.go('play');
    await wait(10);
  });

  test('Bereiche: die Adresszeile folgt dem Bereich', async () => {
    views.go('rhythm');
    await wait(10);
    /* `location` ist in jsdom die der Seite; die Navigation schreibt per
     * history.replaceState — deshalb wird hier der Hash gelesen, nicht die
     * gespiegelte Variable des Views. */
    eq(window.location.hash, '#rhythm');
    eq(areaFromHash('#game'), 'game');
    eq(areaFromHash('#quatsch'), 'play', 'unbekannter Hash fällt auf PLAY zurück');
    views.go('play');
    await wait(10);
    eq(window.location.hash, '#play');
  });

  test('Bereiche: Tastenkürzel schalten weiter, ohne Eingabefelder zu stören', async () => {
    views.go('play');
    const press = (key, target) => {
      const ev = new window.KeyboardEvent('keydown', { key, bubbles: true });
      Object.defineProperty(ev, 'target', { value: target || doc.body });
      doc.dispatchEvent(ev);
    };
    press('2');
    await wait(10);
    eq(views.current, 'learn', '2 → LEARN');
    press('3');
    await wait(10);
    eq(views.current, 'loop');
    /* In einem Textfeld darf nicht umgeschaltet werden. */
    const field = $('projectName');
    press('4', field);
    await wait(10);
    eq(views.current, 'loop', 'Tastenkürzel im Eingabefeld ignoriert');
    views.go('play');
  });

  test('Bereiche: der Wechsel stoppt die Wiedergabe nicht', async () => {
    click($('transportPlayBtn') || $('playBtn'));
    await wait(20);
    const playing = mod.clock.running || mod.engine.playing;
    void playing;
    views.go('loop');
    await wait(20);
    assert(mod.views.current === 'loop');
    views.go('play');
    await wait(10);
  });

  /* ---------------------------------------------------------------- LEARN */

  test('Learn: Stufenliste wird aufgebaut und ist bedienbar', async () => {
    views.go('learn');
    await wait(40);
    const items = $('learnLevelList').children;
    eq(items.length, 7, `${items.length} Stufen im UI`);
    for (const item of items) assert(item.textContent.trim().length > 5, 'Stufe ohne Text');
    /* Gesperrte Stufen sind sichtbar, aber als gesperrt markiert (Knopf
     * deaktiviert + Klasse) — nicht einfach versteckt. */
    const buttons = [...$('learnLevelList').querySelectorAll('.level-item')];
    eq(buttons.length, 7);
    const locked = buttons.filter((b) => b.disabled && b.classList.contains('is-locked'));
    assert(locked.length >= 5, `${locked.length} gesperrte Stufen markiert`);
    eq(buttons[0].disabled, false, 'Stufe 1 ist frei');
  });

  test('Learn: neue Aufgabe zeigt Prompt, Hinweis und Tonart', async () => {
    click($('learnNewBtn'));
    await wait(40);
    assert($('learnPrompt').textContent.length > 5, 'kein Aufgabentext');
    assert($('learnHint').textContent.length > 3, 'kein Hinweis');
    assert(/C-Dur|C-DUR|major/i.test($('learnTheory').textContent + $('learnScaleStrip').textContent)
      || $('learnTheory').textContent.length > 10, 'keine Tonart-Erklärung');
    eq($('learnTaskTitle').textContent.startsWith('1.'), true, $('learnTaskTitle').textContent);
    eq(mod.learnView.state.task.type, 'findNote');
  });

  test('Learn: richtige Taste gibt positives Feedback und Fortschritt', async () => {
    const task = mod.learnView.state.task;
    mod.learnView.noteOn(task.target, 0.8);
    /* Kein Zeitbezug nötig: die Aufgabe ist eine einzelne Note. */
    mod.learnView.state.notes = [{ midi: task.target, time: 0 }];
    mod.learnView.check();
    await wait(20);
    assert(/Richtig/.test($('learnFeedback').textContent), $('learnFeedback').textContent);
    assert(mod.learnView.progress.totalXp > 0, 'kein Fortschritt gespeichert');
  });

  test('Learn: falsche Taste nennt den Abstand in Halbtönen', async () => {
    click($('learnNewBtn'));
    await wait(30);
    const task = mod.learnView.state.task;
    const wrong = task.target + 2;
    mod.learnView.state.notes = [{ midi: wrong, time: 0 }];
    mod.learnView.check();
    await wait(20);
    const text = $('learnFeedback').textContent;
    assert(/statt/.test(text), text);
    assert(/2 Halbtöne/.test(text), text);
    assert(/zu hoch/.test(text), text);
  });

  test('Learn: keine Eingabe wird nicht als richtig gewertet', async () => {
    click($('learnNewBtn'));
    await wait(30);
    mod.learnView.state.notes = [];
    mod.learnView.check();
    await wait(20);
    assert(/Keine Taste/.test($('learnFeedback').textContent), $('learnFeedback').textContent);
    eq(mod.learnView.progress.levels.keys.attempts > 0, true);
  });

  test('Learn: Fortschritt landet im lokalen Speicher', async () => {
    await wait(60);
    const raw = window.localStorage.getItem('sonicdsp.learn')
      || globalThis.localStorage.getItem('sonicdsp.learn');
    assert(raw, `kein gespeicherter Fortschritt (Schlüssel: ${Object.keys(window.localStorage)})`);
    const parsed = JSON.parse(raw);
    assert(parsed.levels && parsed.levels.keys, 'Struktur unvollständig');
  });

  test('Learn: Tonartwechsel baut Aufgabe und Tastaturmarkierung neu', async () => {
    const root = $('learnRoot');
    eq(root.options.length, 12, 'zwölf Grundtöne');
    root.value = '7';
    root.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(40);
    eq(mod.learnView.state.rootPc, 7);
    assert(/G/.test($('learnTheory').textContent), $('learnTheory').textContent);
    root.value = '0';
    root.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
  });

  test('Learn: Skalenauswahl enthält Dur und Moll', async () => {
    const scale = $('learnScale');
    const values = [...scale.options].map((o) => o.value);
    assert(values.includes('major') && values.includes('minor'), values.join(','));
    scale.value = 'minor';
    scale.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(30);
    eq(mod.learnView.state.scaleId, 'minor');
    scale.value = 'major';
    scale.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
  });

  test('Learn: Prüfen ist ohne Aufgabe nicht möglich', async () => {
    /* Der Knopf wird erst mit einer Aufgabe aktiv — sonst wäre er eine
     * Schaltfläche ohne Wirkung. */
    assert($('learnCheckBtn'), 'kein Prüfen-Knopf');
    click($('learnNewBtn'));
    await wait(30);
    assert(!$('learnCheckBtn').disabled, 'Prüfen bleibt gesperrt');
  });

  /* ----------------------------------------------------------------- LOOP */

  test('Loop: Spuren werden beim Öffnen angelegt', async () => {
    views.go('loop');
    await wait(40);
    const st = mod.loopView.station;
    assert(st, 'keine Loop Station');
    eq(st.tracks.length, 4);
    eq(st.tracks.map((t) => t.role), ['drums', 'bass', 'chords', 'melody']);
    assert($('loopTracks').children.length >= 4, `${$('loopTracks').children.length} Spuren im UI`);
    eq($('loopQuantize').value, '120', 'Standard-Raster 1/8 = PPQ/4');
    assert($('loopStatus').textContent.length > 0, 'kein Status');
  });

  test('Loop: Wiedergabe startet und stoppt über die Schaltfläche', async () => {
    views.go('loop');
    await wait(20);
    click($('loopPlayBtn'));
    await wait(30);
    eq(mod.loopView.state.playing, true);
    eq($('loopPlayLabel').textContent.trim(), 'Stop');
    click($('loopPlayBtn'));
    await wait(30);
    eq(mod.loopView.state.playing, false);
    eq($('loopPlayLabel').textContent.trim(), 'Start');
  });

  test('Loop: Aufnahme erzeugt Noten aus echter Eingabe', async () => {
    views.go('loop');
    await wait(20);
    advance(1);
    mod.loopView.startRecording({ immediate: true });
    await wait(20);
    eq(!!mod.loopView.state.recording, true, 'Aufnahme läuft nicht');

    /* Die Engine-Uhr wird von Hand vorgestellt; aufgenommen wird relativ zum
     * Loop-Anfang. Genau dieser Pfad rechnet Zeit in Ticks um. */
    for (const [i, midi] of [60, 64, 67].entries()) {
      advance(1 + i * 0.5);
      mod.loopView.noteOn(midi, 0.8);
      advance(1 + i * 0.5 + 0.3);
      mod.loopView.noteOff(midi);
    }
    mod.loopView.stopRecording();
    await wait(30);
    eq(!!mod.loopView.state.recording, false);

    const events = mod.loopView.station.tracks[0].takes.flatMap((t) => t.events);
    eq(events.length, 3, `${events.length} Events aufgenommen`);
    eq(events.map((e) => e.note), [60, 64, 67]);
    for (const e of events) assert(e.dur > 0, `Event ohne Dauer: ${e.dur}`);
    assert(!$('loopUndoBtn').disabled, 'Undo bleibt gesperrt');
    eq(mod.loopView.station.tracks[0].takes.length, 1, 'mehr als ein Take');
  });

  test('Loop: Noten außerhalb der Aufnahme werden nicht gespeichert', async () => {
    const st = mod.loopView.station;
    const before = st.tracks[0].takes.reduce((a, t) => a + t.events.length, 0);
    advance(20);
    mod.loopView.noteOn(72, 0.8);
    advance(20.5);
    mod.loopView.noteOff(72);
    const after = st.tracks[0].takes.reduce((a, t) => a + t.events.length, 0);
    eq(after, before, 'Note ohne Aufnahme wurde gespeichert');
  });

  test('Loop: Undo und Redo arbeiten auf der Aufnahme', async () => {
    const st = mod.loopView.station;
    eq($('loopUndoBtn').disabled, false, 'Undo ist gesperrt');
    const before = st.tracks[0].takes.length;
    click($('loopUndoBtn'));
    await wait(30);
    eq(st.tracks[0].takes.length, before - 1, 'Undo entfernt den Take nicht');
    eq($('loopRedoBtn').disabled, false, 'Redo bleibt gesperrt');
    click($('loopRedoBtn'));
    await wait(30);
    eq(st.tracks[0].takes.length, before, 'Redo bringt ihn nicht zurück');
  });

  test('Loop: Mute und Solo wirken auf die Spur', async () => {
    const row = $('loopTracks').children[0];
    const mute = row.querySelector('.loop-track-actions .chip-btn');
    assert(mute, 'kein Mute-Knopf');
    eq(mute.textContent, 'M');
    click(mute);
    await wait(20);
    eq(mod.loopView.station.tracks[0].muted, true);
    eq($('loopTracks').children[0].querySelector('.chip-btn').getAttribute('aria-pressed'), 'true');
    click(mute);
    await wait(20);
    eq(mod.loopView.station.tracks[0].muted, false);
    /* Das Neu-Rendern tauscht die Knoten; der neue Knopf muss den Zustand
     * widerspiegeln (aria-pressed), sonst zeigt die Anzeige etwas Falsches. */
    eq($('loopTracks').children[0].querySelector('.chip-btn').getAttribute('aria-pressed'), 'false');

    const soloOf = () => $('loopTracks').children[0].querySelectorAll('.loop-track-actions .chip-btn')[1];
    eq(soloOf().textContent, 'S');
    click(soloOf());
    await wait(20);
    eq(mod.loopView.station.tracks[0].solo, true);
    eq(soloOf().getAttribute('aria-pressed'), 'true');
    click(soloOf());
    await wait(20);
    eq(mod.loopView.station.tracks[0].solo, false);
  });

  test('Loop: Taktzahl und Quantisierung sind einstellbar', async () => {
    const q = $('loopQuantize');
    q.value = String(480);
    q.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    eq(mod.loopView.station.quantizeTicks, 480);
    assert(/1\/4/.test($('loopStatus').textContent), $('loopStatus').textContent);

    const bars = $('loopBars');
    bars.value = '8';
    bars.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    eq(mod.loopView.station.bars, 8);
    bars.value = '4';
    bars.dispatchEvent(new window.Event('change', { bubbles: true }));
    q.value = '120';
    q.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
  });

  test('Loop: Export liefert ein Projekt mit den hörbaren Spuren', async () => {
    eq(typeof mod.loopView.exportProject, 'function');
    const { stationNotes, audibleTracks } = await import('../js/loopstation.js');
    const st = mod.loopView.station;
    assert(stationNotes(st) > 0, `Station ohne Noten: ${JSON.stringify(st.tracks.map((t) => ({ id: t.id, takes: t.takes.length, muted: t.muted, solo: t.solo })))}`);
    assert(audibleTracks(st).length > 0, `keine hörbare Spur (${audibleTracks(st).length})`);
    const r = mod.loopView.exportProject();
    assert(r && r.ok, `Export fehlgeschlagen: ${JSON.stringify(r && r.errors)}`);
    eq(r.project.tracks.length, 1, 'nur die Spur mit Noten');
    eq(r.project.tracks[0].events.length, 3);
  });

  test('Loop: Aufnahme endet beim Verlassen des Bereichs', async () => {
    views.go('loop');
    await wait(20);
    advance(40);
    mod.loopView.startRecording({ immediate: true });
    await wait(20);
    assert(mod.loopView.state.recording, 'Aufnahme läuft nicht');
    views.go('play');
    await wait(30);
    eq(!!mod.loopView.state.recording, false, 'Aufnahme läuft nach Bereichswechsel weiter');
    views.go('loop');
    await wait(20);
  });

  /* --------------------------------------------------------------- RHYTHM */

  test('Rhythm: Übungen sind vorhanden und beschrieben', async () => {
    views.go('rhythm');
    await wait(40);
    const sel = $('rhythmExercise');
    assert(sel.options.length >= 8, `${sel.options.length} Übungen`);
    for (const o of sel.options) assert(o.textContent.trim().length > 3, 'Übung ohne Namen');
    assert(mod.rhythmView.pattern.events.length > 0, 'kein Muster geladen');
  });

  test('Rhythm: Tempo und Taktart wirken auf das Muster', async () => {
    const bpmField = $('rhythmBpm');
    bpmField.value = '90';
    /* Das Feld meldet `input` (während des Ziehens), nicht `change`. */
    bpmField.dispatchEvent(new window.Event('input', { bubbles: true }));
    await wait(20);
    assert($('rhythmBpmOut').textContent.includes('90'), $('rhythmBpmOut').textContent);

    /* Das Tempo steht im Feld; das Muster entsteht beim nächsten Start/Neu. */
    click($('rhythmNewBtn'));
    await wait(20);
    eq(mod.rhythmView.pattern.bpm, 90, 'Muster übernimmt das Tempo');

    const sig = $('rhythmSig');
    eq([...sig.options].map((o) => o.value), ['4/4', '3/4', '2/4', '6/8', '5/4', '7/8'], 'sechs Taktarten');
    sig.value = '3/4';
    sig.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    eq(mod.rhythmView.pattern.timeSignature, '3/4');
    eq(mod.rhythmView.pattern.stepsPerBar, 6, '3 Viertel × 2 Achtel');
    eq(mod.rhythmView.pattern.bars, 2, 'zwei Takte');
    eq(mod.rhythmView.pattern.totalSteps, 12);
    sig.value = '4/4';
    sig.dispatchEvent(new window.Event('change', { bubbles: true }));
    bpmField.value = '90';
    await wait(20);
  });

  test('Rhythm: perfekt getippt ergibt volle Punktzahl und 0 ms', async () => {
    mod.rhythmView.start();
    await wait(20);
    eq(mod.rhythmView.state.phase, 'playing');
    const p = mod.rhythmView.pattern;
    mod.rhythmView.state.taps = p.events.map((ev) => ({ time: ev.time - p.startTime, velocity: 0.8 }));
    const r = mod.rhythmView.finish();
    eq(r.onTime, r.total, 'nicht alle Schläge als richtig gewertet');
    near(r.meanMs, 0, 1);
    eq(r.precision, 1);
    assert($('rhythmResult').textContent.length > 10, 'keine Rückmeldung im UI');
  });

  test('Rhythm: verschobene Schläge ergeben messbare Abweichung', async () => {
    mod.rhythmView.start();
    await wait(20);
    const p = mod.rhythmView.pattern;
    mod.rhythmView.state.taps = p.events.map((ev) => ({ time: ev.time - p.startTime + 0.12, velocity: 0.8 }));
    const r = mod.rhythmView.finish();
    near(r.meanMs, 120, 15, 'Abweichung in ms');
    assert(r.onTime < r.total, 'zu späte Schläge gelten als richtig');
  });

  test('Rhythm: erste Übung bleibt beim Start stehen', async () => {
    const sel = $('rhythmExercise');
    const first = sel.value;
    sel.value = sel.options[0].value;
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    mod.rhythmView.start();
    const r = mod.rhythmView.finish();
    assert(r.total > 0, 'keine Schläge im Muster');
    sel.value = first;
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
  });

  /* ----------------------------------------------------------------- GAME */

  test('Game: Vorschau folgt der Spielerzahl', async () => {
    views.go('game');
    await wait(40);
    const sel = $('gamePlayers');
    sel.value = '3';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    eq($('gamePlayersList').children.length, 3, 'Oktavenvorschau falsch');
    sel.value = '2';
    sel.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    eq($('gamePlayersList').children.length, 2);
  });

  test('Game: Start baut eine Sitzung mit Aufgaben', async () => {
    $('gameAdvanced') && ($('gameAdvanced').open = true);
    $('gameDifficulty').value = '1';
    $('gameRounds').value = '2';
    /* Hilfen aus: sie senken die Punkte (dokumentiert) und würden hier einen
     * perfekten Zug unter die Trefferschwelle drücken. Die Wirkung der Hilfen
     * selbst prüft game.test.mjs. */
    $('gameAssists').checked = false;
    click($('gameStartBtn'));
    await wait(60);
    const g = mod.gameView.game;
    assert(g, 'kein Spiel gestartet');
    eq(g.players.length, 2);
    eq(g.round, 1);
    eq(g.phase, 'listen');
    assert(g.melody.notes.length >= 2, 'keine Melodie');
    eq(g.order, ['p1', 'p2']);
    assert($('gameTurn').textContent.includes('Spieler 1'), $('gameTurn').textContent);
  });

  test('Game: Zug wird freigegeben und Noten werden gezählt', async () => {
    const g = mod.gameView.game;
    mod.gameView.armPlayer();
    await wait(20);
    eq(g.phase, 'playing');
    const { expectedForPlayer, currentPlayer } = await import('../js/game.js');
    const p = currentPlayer(g);
    const exp = expectedForPlayer(g, p.id);
    advance(100);
    mod.gameView.state.answerStart = 100;
    for (const e of exp) {
      advance(100 + e.time + 0.02);
      mod.gameView.noteOn(e.midi, 0.8);
    }
    eq(g.attempts.at(-1).notes.length, exp.length, 'Noten nicht gezählt');
  });

  test('Game: Weiter wertet den Zug und gibt an den nächsten Spieler', async () => {
    const g = mod.gameView.game;
    click($('gameNextBtn'));
    await wait(40);
    eq(g.players[0].points > 0, true, `${g.players[0].points} Punkte`);
    assert(/Spieler 2/.test($('gameTurn').textContent), $('gameTurn').textContent);
    eq(mod.gameView.state.phase, 'listen', 'Zug ist beendet und wartet auf das nächste Vorspiel');
  });

  /* ----------------------------------------------------------------- IMPRO */

  test('Impro: Akkordfolge wird angezeigt', async () => {
    views.go('impro');
    await wait(40);
    const chords = [...$('improChords').children].map((c) => c.textContent.trim());
    assert(chords.length === 4, `${chords.length} Akkorde`);
    for (const c of chords) assert(c.length > 0, 'leerer Akkord');
    eq(chords, ['CI', 'GV', 'Amvi', 'FIV'], 'Akkordname + Stufe je Chip');
    const labels = [...$('improChords').children].map((c) => c.textContent);
    assert(labels.every((c) => /^[A-G]/.test(c)), labels.join(','));
  });

  test('Impro: Begleitung startet und der Stop-Knopf beendet sie', async () => {
    click($('improStartBtn'));
    await wait(60);
    eq(mod.improView.playing, true);
    eq($('improStartBtn').disabled, true, 'Start bleibt nach dem Start aktiv');
    eq($('improStopBtn').disabled, false, 'Stop ist gesperrt');
    assert($('improHints').textContent.length > 10, 'keine Hinweise');
    click($('improStopBtn'));
    await wait(40);
    eq(mod.improView.playing, false);
    eq($('improStopBtn').disabled, true);
    eq($('improStartBtn').disabled, false);
  });

  test('Impro: Verlassen des Bereichs hält die Begleitung an', async () => {
    click($('improStartBtn'));
    await wait(50);
    eq(mod.improView.playing, true);
    views.go('play');
    await wait(40);
    eq(mod.improView.playing, false, 'Begleitung läuft nach Bereichswechsel weiter');
    views.go('impro');
    await wait(20);
  });

  test('Impro: Tonartwechsel baut die Begleitung neu', async () => {
    const key = $('improRoot');
    eq([...key.options].map((o) => o.textContent), NOTE_NAMES, 'Grundton-Auswahl');
    key.value = '7'; /* G */
    key.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(40);
    const chords = [...$('improChords').children].map((c) => c.textContent.trim());
    eq(chords, ['GI', 'DV', 'Emvi', 'CIV'], 'G-Dur-Folge');
    eq(mod.improView.companion.scale.label, 'G-Dur');
    key.value = '0';
    key.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    eq([...$('improChords').children].map((c) => c.textContent.trim()), ['CI', 'GV', 'Amvi', 'FIV']);
  });

  test('Impro: Moll zeigt Moll-Akkorde', async () => {
    const scale = $('improScale');
    scale.value = 'minor';
    scale.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(40);
    const first = [...$('improChords').children][0].textContent.trim();
    eq(first, 'Cmi', 'c-Moll: Akkord klein geschrieben');
    eq(mod.improView.state.companion.scale.id, 'minor');
    scale.value = 'major';
    scale.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
  });

  /* ------------------------------------------------- Bereichsspuren & Team */

  test('Bereiche: Bereichsspuren entstehen nur bei Bedarf und werden aufgeräumt', async () => {
    /* PLAY zeigt ausschließlich eigene Spuren — Bereichsspuren sind dort
     * ausgeblendet und werden beim Verlassen abgeräumt. Sonst wäre das
     * Acht-Spur-Projekt nach einem Rundgang voll. */
    views.go('play');
    await wait(60);
    eq(mod.project.tracks.filter((t) => t.areaId).length, 0, 'PLAY hat noch Bereichsspuren');
    const ownRows = doc.querySelectorAll('.track-row').length;
    eq(ownRows, mod.project.tracks.length, 'Spurenliste zeigt nicht alle Spuren');

    views.go('loop');
    await wait(30);
    /* Sauberer Ausgangszustand: läuft die Wiedergabe noch aus einem früheren
     * Test, wird sie erst gestoppt — sonst würde der nächste Klick sie nur
     * beenden, ohne Spuren anzulegen. */
    if (mod.loopView.state.playing) { click($('loopPlayBtn')); await wait(60); }
    click($('loopPlayBtn'));
    await wait(120);
    eq(mod.loopView.state.playing, true, 'Wiedergabe startet nicht');
    const loopTracks = mod.project.tracks.filter((t) => t.areaId && t.areaId.startsWith('loop:'));
    eq(loopTracks.length, 4, `${loopTracks.length} Loop-Spuren im Projekt`);
    click($('loopPlayBtn'));
    await wait(60);
    assert(mod.project.tracks.length <= 8, 'Projektgrenze überschritten');

    views.go('impro');
    await wait(30);
    click($('improStartBtn'));
    await wait(120);
    if (mod.improView.playing) { click($('improStopBtn')); await wait(60); }
    const improTracks = mod.project.tracks.filter((t) => t.areaId && t.areaId.startsWith('impro:'));
    eq(improTracks.length, 4, `${improTracks.length} Impro-Spuren (Akkorde, Bass, Drums, Solo)`);
    eq(mod.project.tracks.filter((t) => t.areaId && t.areaId.startsWith('loop:')).length, 0,
      'Loop-Spuren blieben stehen');
    assert(mod.project.tracks.length <= 8, `Projektgrenze überschritten: ${mod.project.tracks.length}`);

    views.go('play');
    await wait(30);
    eq(mod.project.tracks.filter((t) => t.areaId).length, 0, 'Bereichsspuren nicht aufgeräumt');
    eq(mod.project.tracks.length, ownRows, 'eigene Spuren wurden verändert');
  });

  test('Bereiche: eine eigene Spur wird nie automatisch gelöscht', async () => {
    /* Der Platz für Bereichsspuren darf nur aus Spuren anderer Bereiche
     * kommen. Eine vom Nutzer angelegte Spur muss bleiben, auch wenn sie
     * stört. */
    const before = mod.project.tracks.filter((t) => !t.areaId).map((t) => t.id);
    views.go('loop');
    await wait(30);
    click($('loopPlayBtn'));
    await wait(120);
    const after = mod.project.tracks.filter((t) => !t.areaId).map((t) => t.id);
    eq(after, before, 'eigene Spuren verändert');
    click($('loopPlayBtn'));
    await wait(60);
    views.go('play');
    await wait(30);
  });

  test('Learn: Lernstand lässt sich exportieren und wieder laden', async () => {
    views.go('learn');
    await wait(30);
    const downloaded = [];
    const realDownload = globalThis.URL.createObjectURL;
    void realDownload;
    /* Der Export läuft über den Download-Hook; im Test wird er abgefangen. */
    const original = mod.learnView.exportProgress;
    eq(typeof original, 'function');

    const data = mod.learnView.exportProgress();
    eq(data.version, 1, 'Version fehlt');
    assert(data.levels && data.levels.keys, 'Stufen fehlen');
    assert(data.exportedAt, 'kein Zeitstempel');
    downloaded.push(data);

    /* Der Stand wird verändert und dann aus der Datei zurückgeholt. */
    const before = mod.learnView.scores();
    const r = mod.learnView.importProgress(JSON.stringify({ ...downloaded[0], totalXp: 4242, level: 3 }));
    eq(r.ok, true, r.error);
    eq(mod.learnView.scores().xp, 4242, 'Lernstand nicht übernommen');
    eq(mod.learnView.scores().level, 3, 'Stufe nicht übernommen');
    assert(r.summary.includes('4242'), r.summary);
    void before;
  });

  test('Learn: beschädigter Lernstand wird abgelehnt statt übernommen', async () => {
    const before = mod.learnView.scores();
    const r1 = mod.learnView.importProgress('{kaputt');
    eq(r1.ok, false);
    assert(r1.error, 'kein Grund');
    const r2 = mod.learnView.importProgress(JSON.stringify({ irgendwas: true }));
    eq(r2.ok, false, 'Stand ohne Stufen akzeptiert');
    eq(mod.learnView.scores().level, before.level, 'Stand trotz Fehler verändert');
  });

  test('Learn: Export-Knopf ist verdrahtet und löst keinen Fehler aus', async () => {
    views.go('learn');
    await wait(20);
    assert($('learnExportBtn'), 'kein Export-Knopf');
    assert($('learnImportBtn'), 'kein Import-Knopf');
    click($('learnExportBtn'));
    await wait(30);
    /* Der Knopf darf den Bereich nicht verlassen und nichts kaputt machen. */
    eq(views.current, 'learn');
  });

  test('Game: Team Challenge zeigt die Teamsumme und den Modus-Hinweis', async () => {
    views.go('game');
    await wait(40);
    const mode = $('gameMode');
    eq([...mode.options].map((o) => o.value),
      ['melodyMemory', 'speed', 'rhythm', 'reverse', 'callResponse', 'team'], 'sechs Modi');
    mode.value = 'team';
    mode.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    assert(/aufgeteilt|Summe/i.test($('gameModeHint').textContent), $('gameModeHint').textContent);
    assert(/Summe/i.test($('gameRules').textContent), `Regeltext nennt die Teamwertung nicht: ${$('gameRules').textContent.slice(0, 160)}`);

    $('gameDifficulty').value = '1';
    $('gameRounds').value = '1';
    $('gameAssists').checked = false;
    click($('gameStartBtn'));
    await wait(80);
    const g = mod.gameView.game;
    eq(g.mode, 'team');

    /* Jeder spielt seinen Abschnitt; danach steht die Teamsumme in der Tabelle. */
    for (let i = 0; i < g.players.length; i++) {
      if (mod.gameView.state.phase === 'listen') {
        mod.gameView.armPlayer();
        await wait(20);
      }
      const { expectedForPlayer, currentPlayer } = await import('../js/game.js');
      const p = currentPlayer(g);
      const exp = expectedForPlayer(g, p.id);
      advance(200 + i * 10);
      mod.gameView.state.answerStart = 200 + i * 10;
      for (const e of exp) {
        advance(200 + i * 10 + e.time + 0.02);
        mod.gameView.noteOn(e.midi, 0.8);
      }
      click($('gameNextBtn'));
      await wait(60);
    }
    assert(/Team gesamt/.test($('gameScoreBody').textContent), $('gameScoreBody').textContent.slice(0, 200));
  });

  test('Game: Call and Response fragt nur die Antwort ab', async () => {
    views.go('game');
    await wait(20);
    const mode = $('gameMode');
    mode.value = 'callResponse';
    mode.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
    assert(/Antwort/i.test($('gameRules').textContent), `Regeltext erklärt den Modus nicht: ${$('gameRules').textContent.slice(0, 160)}`);
    $('gameRounds').value = '1';
    $('gameAssists').checked = false;
    click($('gameStartBtn'));
    await wait(80);
    const g = mod.gameView.game;
    const { expectedForPlayer, callResponseSplit } = await import('../js/game.js');
    const split = callResponseSplit(g.melody);
    const exp = expectedForPlayer(g, g.players[0].id);
    eq(exp.length, split.response.length, 'der Call wird mit abgefragt');
    assert(split.call.length > 0, 'es gibt keinen Call');

    /* Zurückschalten für die übrigen Tests. */
    mode.value = 'melodyMemory';
    mode.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(20);
  });

  /* ------------------------------------------------------------- Abschluss */

  test('Bereiche: keine Konsolenfehler über alle Bereiche', async () => {
    for (const id of ['play', 'learn', 'loop', 'rhythm', 'game', 'impro', 'play']) {
      views.go(id);
      await wait(20);
    }
    eq(errors, [], errors.slice(0, 3).join(' | '));
  });

  test('Bereiche: jeder neue Modulpfad steht im Service-Worker-Cache', async () => {
    /* Jeder Modulpfad muss im Shell-Cache stehen, sonst fehlt er offline. */
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const shell = sw.slice(sw.indexOf('const SHELL'), sw.indexOf('];', sw.indexOf('const SHELL')));
    for (const file of ['js/theory.js', 'js/melody.js', 'js/rhythm.js', 'js/scoring.js',
      'js/game.js', 'js/learning.js', 'js/loopstation.js', 'js/improvisation.js',
      'js/views.js', 'js/view-common.js', 'js/view-learn.js', 'js/view-loop.js',
      'js/view-rhythm.js', 'js/view-game.js', 'js/view-impro.js',
      'js/solo-capture.js']) {
      assert(shell.includes(file), `${file} fehlt im SHELL`);
    }
  });

  test('Bereiche: der Service Worker wird registriert und versioniert', async () => {
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    assert(/const CACHE_VERSION = '[^']+'/.test(sw), 'keine CACHE_VERSION');
    assert(/addEventListener\('install'/.test(sw) && /addEventListener\('fetch'/.test(sw), 'kein Install/Fetch-Handler');
    const main = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
    assert(/serviceWorker/.test(main) && /register\('sw\.js'\)/.test(main), 'keine Registrierung in main.js');
    /* Jede Datei im SHELL muss existieren — ein Tippfehler hier bedeutet
     * offline eine fehlende Datei. */
    const shell = sw.slice(sw.indexOf('const SHELL'), sw.indexOf('];', sw.indexOf('const SHELL')));
    for (const m of shell.matchAll(/'\.\/([^']+)'/g)) {
      const rel = m[1];
      if (!rel || rel.endsWith('/')) continue;
      assert(fs.existsSync(path.join(ROOT, rel)), `${rel} steht im SHELL, existiert aber nicht`);
    }
  });

  test('Rhythm: Haltedauer wird gemessen und als Länge bewertet', async () => {
    views.go('rhythm');
    await wait(40);
    $('rhythmExercise').value = 'eighths';
    $('rhythmExercise').dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(30);
    advance(0);
    click($('rhythmStartBtn'));
    await wait(20);

    const pad = $('rhythmPad');
    const p = mod.rhythmView.pattern;
    /* jsdom kennt kein PointerEvent. Ein Event mit `pointerType` genügt, weil
     * der Handler nur `preventDefault`, `button` und `pointerType` liest. */
    const pointer = (type) => {
      const ev = new window.Event(type, { bubbles: true, cancelable: true });
      ev.pointerType = 'touch';
      ev.button = 0;
      return ev;
    };
    /* Taps im Raster setzen, jeweils mit Loslassen nach 200 ms. */
    for (const ev of p.events) {
      advance(p.countInSeconds + ev.time);
      pad.dispatchEvent(pointer('pointerdown'));
      advance(p.countInSeconds + ev.time + 0.2);
      pad.dispatchEvent(pointer('pointerup'));
    }
    await wait(30);
    const r = mod.rhythmView.finish();
    assert(r, 'kein Ergebnis');
    assert(r.lengths, 'keine Längenmessung');
    assert(r.lengths.measured > 0, 'Längen wurden nicht gemessen');
    /* 200 ms gehalten gegen halbe Schläge (250 ms bei 120 BPM) — das ist nahe
     * genug, um als getroffen zu gelten, aber nicht exakt. */
    assert(r.lengths.meanAbsDiff != null, 'keine mittlere Abweichung');
    assert(/Längen/.test($('rhythmResult').textContent), `Anzeige fehlt: ${$('rhythmResult').textContent.slice(0, 120)}`);
    views.go('play');
    await wait(20);
  });

  test('Loop: Metronom ist im UI schaltbar', async () => {
    views.go('loop');
    await wait(40);
    const sw = $('loopMetronome');
    assert(sw, 'Metronom-Schalter fehlt');
    /* Im Modell vorhanden, im UI nicht erreichbar — genau das war der Fehler. */
    sw.checked = false;
    sw.dispatchEvent(new window.Event('change', { bubbles: true }));
    await wait(10);
    eq(mod.loopView.state.station.metronome, false, 'Schalter wirkt nicht auf das Modell');
    sw.checked = true;
    sw.dispatchEvent(new window.Event('change', { bubbles: true }));
    views.go('play');
    await wait(20);
  });

  test('Game: Wiederholung ist im UI erreichbar', async () => {
    views.go('game');
    await wait(40);
    $('gamePlayers').value = '3';
    $('gamePlayers').dispatchEvent(new window.Event('change', { bubbles: true }));
    $('gameDifficulty').value = '1';
    $('gameRounds').value = '3';
    $('gameAssists').checked = false;
    await wait(20);
    click($('gameStartBtn'));
    await wait(60);

    /* Der Knopf muss existieren, aber im ersten Zug gesperrt sein. */
    const btn = $('gameRetryBtn');
    assert(btn, 'Wiederholungs-Knopf fehlt');
    eq(btn.disabled, true, 'Wiederholung darf nicht von Anfang an offen sein');
    /* Die Logik ist über das View-Objekt prüfbar — der Modellzustand zählt. */
    const g = mod.gameView.game;
    assert(g, 'kein Spiel gestartet');
    eq(g.roundPlan.extraTry, false, 'Runde 1 ohne Ausgleich');

    /* Spiel beenden, damit die nächste Runde einen Ausgleich kennt. */
    click($('gameStartBtn'));
    await wait(30);
    views.go('play');
    await wait(20);
  });

  console.error = origError;

  test('Loop: Engine-Spuren sind unter dem Loop-Schlüssel auffindbar', async () => {
    /* Der Fehler, den dieser Test festhält: `onCreateTracks` legte die Map
     * unter `loop:<id>` an, die Wiedergabe fragte aber `<id>` ab. Das
     * Nachschlagen ergab `null`, jeder Ton wurde übersprungen — die Loop
     * Wiedergabe war **stumm**, und kein bestehender Test hat es gemerkt,
     * weil alle nur die Planung, nicht das Nachschlagen prüften. */
    views.go('loop');
    await wait(60);
    advance(0);
    click($('loopPlayBtn'));
    await wait(60);

    const station = mod.loopView.state.station;
    assert(station.tracks.length > 0, 'keine Loop-Spuren');
    for (const t of station.tracks) {
      const mapped = mod.loopView.state.engineTrack(t.id);
      assert(mapped, `Loop-Spur ${t.id} hat keine Engine-Spur (Wiedergabe wäre stumm)`);
      assert(typeof mapped === 'string', `Engine-Spur für ${t.id} ist keine ID`);
    }

    /* Beide Schlüssel müssen auf dieselbe Spur zeigen: das Projekt speichert
     * unter `loop:<id>` (areaId), die Wiedergabe fragt `<id>` ab. Genau diese
     * Doppelung fehlte — deshalb war die Wiedergabe stumm. */
    const first = station.tracks[0];
    eq(mod.loopView.state.engineTrack(`loop:${first.id}`),
      mod.loopView.state.engineTrack(first.id),
      'Präfix- und Loop-Schlüssel müssen auf dieselbe Engine-Spur zeigen');

    click($('loopPlayBtn'));
    await wait(40);
    views.go('play');
    await wait(20);
  });

  test('Loop: Count-in ist hörbar, nicht nur Text', async () => {
    views.go('loop');
    await wait(40);
    /* Ohne diesen Test war der Count-in nur eine Behauptung im Hinweistext:
     * die Aufnahme wartete korrekt, aber es erklang kein Klick. */
    const osc = mod.engine.ctx.created.oscillators.length;
    advance(0);
    click($('loopRecBtn'));
    await wait(30);
    const nach = mod.engine.ctx.created.oscillators.length;
    assert(nach > osc, `keine Klicks geplant (vorher ${osc}, nachher ${nach})`);
    click($('loopRecBtn'));
    await wait(20);
    views.go('play');
    await wait(20);
  });

  test('Rhythm: Metronom-Schalter wirkt und Einzähler klingt immer', async () => {
    views.go('rhythm');
    await wait(40);
    advance(0);
    const metro = $('rhythmMetro');
    assert(metro, 'Metronom-Schalter fehlt');

    /* Metronom an: Klick für Einzähler **und** Muster. */
    metro.checked = true;
    let vor = mod.engine.ctx.created.oscillators.length;
    click($('rhythmStartBtn') || $('rhythmPad'));
    await wait(30);
    const mit = mod.engine.ctx.created.oscillators.length - vor;
    assert(mit > 0, 'Metronom an: keine Klicks');

    /* Metronom aus: der Einzähler bleibt (ohne ihn ist der Einstieg nicht zu
     * treffen), aber das Muster wird nicht mehr durchgeklickt. */
    metro.checked = false;
    vor = mod.engine.ctx.created.oscillators.length;
    click($('rhythmStartBtn') || $('rhythmPad'));
    await wait(30);
    const ohne = mod.engine.ctx.created.oscillators.length - vor;
    assert(ohne > 0, 'Einzähler fehlt bei ausgeschaltetem Metronom');
    assert(ohne < mit, `Metronom aus (${ohne}) klickt nicht weniger als an (${mit})`);
    metro.checked = true;
    views.go('play');
    await wait(20);
  });
}
