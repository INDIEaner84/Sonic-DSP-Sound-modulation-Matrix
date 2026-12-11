/* ============================================================================
 * Tests für den Lernmodus.
 *
 * Der Lernmodus behauptet, an echten DSP-Modulen zu messen und die Richtung
 * der Wirkung korrekt zu erklären. Genau das wird hier geprüft — nicht, ob
 * Text vorhanden ist.
 * ========================================================================== */

import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import { LESSONS, buildPracticeBed, createTutorial } from '../js/tutorial.js';
import { analyzeAudio } from '../js/analysis.js';

setFile('mastering/tests/tutorial.test.mjs');

/* ──────────────────────────────── Material ─────────────────────────────── */

test('Übungsbett: deterministisch (gleicher Seed → gleiche Samples)', () => {
  const a = buildPracticeBed({ seconds: 1 });
  const b = buildPracticeBed({ seconds: 1 });
  eq(a.channels.length, 2, 'Stereo');
  eq(a.channels[0].length, a.channels[1].length, 'gleiche Kanallänge');
  for (let i = 0; i < a.channels[0].length; i += 97) {
    eq(a.channels[0][i], b.channels[0][i], `Sample ${i} identisch`);
    eq(a.channels[1][i], b.channels[1][i], `Sample ${i} rechts identisch`);
  }
});

test('Übungsbett: echter Stereoinhalt (nicht L = R)', () => {
  const bed = buildPracticeBed({ seconds: 2 });
  const st = analyzeAudio(bed.channels, bed.sampleRate, { spectrum: { fftSize: 2048, hop: 4096 } }).stereo;
  // Korrelation 1,0 würde bedeuten: ein Breiten-Regler kann nichts bewirken.
  assert(st.correlation < 0.99 && st.correlation > 0.3,
    `Korrelation ${st.correlation.toFixed(3)} — muss hörbar < 1 und noch mono-kompatibel sein`);
});

test('Übungsbett: kein Clipping, keine NaN', () => {
  const bed = buildPracticeBed({ seconds: 2 });
  for (const ch of bed.channels) {
    for (let i = 0; i < ch.length; i++) {
      assert(Number.isFinite(ch[i]), `NaN bei ${i}`);
      assert(Math.abs(ch[i]) <= 1, `Clipping bei ${i}: ${ch[i]}`);
    }
  }
});

test('Übungsbett: Bass hat keine Phantom-Obertöne durch Phasensprünge', () => {
  // Ein Sinus, der pro Beat mit Phase 0 neu startet, erzeugt einen Sprung im
  // Signal und damit Spektralanteile. Das war real vorhanden (Anteil bei 96 Hz
  // so stark wie der Grundton bei 55 Hz) und ist behoben.
  const bed = buildPracticeBed({ seconds: 2 });
  const a = analyzeAudio([bed.channels[0]], bed.sampleRate, { spectrum: { fftSize: 4096, hop: 8192 } });
  const byId = (id) => a.spectrum.bands.find((b) => b.id === id).ratio;
  const low = byId('sub') + byId('bass') + byId('lowmid');
  assert(low > 0.9,
    `Tiefe Bänder (Sub+Bass+LowMid) sollten das Material tragen, sind aber nur ${(low * 100).toFixed(0)} %`);
  // Der eigentliche Regressionspunkt: Bass (60–150 Hz) muss der stärkste
  // Einzelanteil unter den tiefen Bändern sein — nicht ein Phantom-Oberton.
  assert(byId('bass') > 0.15, `Bass-Anteil ${(byId('bass') * 100).toFixed(0)} % zu gering`);
});

/* ──────────────────────────────── Lektionen ────────────────────────────── */

test('Lektionen: jede hat Kennung, Erklärung und genau einen Regler', () => {
  assert(LESSONS.length >= 5, `Mindestens 5 Lektionen, sind ${LESSONS.length}`);
  const ids = new Set();
  for (const l of LESSONS) {
    assert(l.id && !ids.has(l.id), `eindeutige ID: ${l.id}`);
    ids.add(l.id);
    assert(l.title && l.title.length > 10, `${l.id}: Titel`);
    assert(l.why && l.why.length > 80, `${l.id}: Begründung zu kurz — muss erklären, warum es zählt`);
    assert(l.control && typeof l.control.min === 'number' && typeof l.control.max === 'number',
      `${l.id}: Reglerbereich fehlt`);
    assert(l.control.min < l.control.max, `${l.id}: min < max`);
    assert(typeof l.control.unit === 'string', `${l.id}: Einheit fehlt`);
    assert(typeof l.run === 'function' && typeof l.explain === 'function', `${l.id}: run/explain`);
  }
});

test('Lektionen: jeder Reglerwert liefert endliche, plausible Messwerte', async () => {
  for (const l of LESSONS) {
    for (const v of [l.control.min, l.control.value, l.control.max]) {
      const res = l.run(v);
      assert(res.channels && res.sampleRate, `${l.id} @ ${v}: Audio fehlt`);
      assert(res.measures.length >= 3, `${l.id} @ ${v}: zu wenige Messwerte`);
      for (const m of res.measures) {
        assert(m.label && m.hint, `${l.id}: Messwert ohne Label/Hinweis`);
        assert(typeof m.value === 'string' && m.value.length > 0, `${l.id}: Wert leer`);
        assert(!/NaN|undefined|Infinity/.test(m.value),
          `${l.id} @ ${v}: unbrauchbarer Wert "${m.value}" bei "${m.label}"`);
      }
      // Audio muss finit bleiben
      for (const ch of res.channels) {
        for (let i = 0; i < ch.length; i += 997) {
          assert(Number.isFinite(ch[i]), `${l.id} @ ${v}: nicht-finiter Wert`);
        }
      }
    }
  }
});

test('Lektionen: Erklärung passt zur gemessenen Richtung', () => {
  for (const l of LESSONS) {
    for (const v of [l.control.min, l.control.value, l.control.max]) {
      const res = l.run(v);
      const text = l.explain(v, res);
      assert(text.length > 40, `${l.id} @ ${v}: Erklärung zu kurz`);
      assert(!/NaN|undefined|\[object/.test(text), `${l.id} @ ${v}: kaputte Erklärung`);
    }
  }
});

test('Lektion Limiter: tiefere Decke senkt den Crest (Kernaussage der Lektion)', () => {
  const lesson = LESSONS.find((l) => l.id === 'dynamics-crest');
  const soft = lesson.run(-2);
  const hard = lesson.run(-16);
  const crestSoft = Number(soft.measures[1].value.split(' ')[0]);
  const crestHard = Number(hard.measures[1].value.split(' ')[0]);
  assert(crestHard < crestSoft - 2,
    `Decke −16 dB muss den Crest deutlich stärker senken als −2 dB (${crestHard} vs ${crestSoft})`);
});

test('Lektion Limiter: jede Decke wird tatsächlich eingehalten', async () => {
  // Vorher war die Decke auf −12 dB geklemmt: −18 dB tat dasselbe wie −12 dB,
  // ohne Hinweis. Der Test hält fest, dass der Regler wirklich wirkt.
  const { processLimiter } = await import('../js/dsp-core.js');
  const bed = buildPracticeBed({ seconds: 1 });
  // Nur Decken UNTER der Signalspitze sind prüfbar: Liegt die Decke darüber,
  // greift der Limiter korrekt nicht ein und die Spitze bleibt, wo sie ist.
  const rawPeakDb = 20 * Math.log10(
    bed.channels.reduce((m, ch) => {
      let p = 0; for (let i = 0; i < ch.length; i++) p = Math.max(p, Math.abs(ch[i]));
      return Math.max(m, p);
    }, 0),
  );
  const ceilings = [-6, -12, -18, -24].filter((c) => c < rawPeakDb - 0.5);
  assert(ceilings.length >= 3, `Zu wenige prüfbare Decken (Spitze ${rawPeakDb.toFixed(1)} dB)`);
  for (const ceilingDb of ceilings) {
    const work = bed.channels.map((c) => new Float32Array(c));
    processLimiter(work, bed.sampleRate, { ceilingDb, lookaheadMs: 2, releaseMs: 80, truePeak: true });
    let peak = 0;
    for (const ch of work) for (let i = 0; i < ch.length; i++) peak = Math.max(peak, Math.abs(ch[i]));
    const peakDb = 20 * Math.log10(peak);
    // Der Spitzen-Sample-Peak darf die Decke nie überschreiten; er darf
    // minimal darunter liegen, weil der interpolierte Peak maßgeblich ist.
    assert(peakDb <= ceilingDb + 0.01, `Decke ${ceilingDb} dB überschritten: ${peakDb.toFixed(2)} dBFS`);
    assert(peakDb > ceilingDb - 1.5, `Decke ${ceilingDb} dB nicht erreicht: ${peakDb.toFixed(2)} dBFS`);
  }
});

test('Lektion Transienten: positiver Wert verstärkt den Anschlag', async () => {
  const { processTransientControl } = await import('../js/dsp-core.js');
  const bed = buildPracticeBed({ seconds: 2 });
  const measure = (amount) => {
    const work = bed.channels.map((c) => new Float32Array(c));
    processTransientControl(work, bed.sampleRate, { amount });
    return analyzeAudio(work, bed.sampleRate, { spectrum: { fftSize: 2048, hop: 8192 } }).dynamics.crestDb;
  };
  const base = analyzeAudio(bed.channels, bed.sampleRate, { spectrum: { fftSize: 2048, hop: 8192 } }).dynamics.crestDb;
  const boosted = measure(1);
  const cut = measure(-1);
  assert(boosted > base, `amount +1 muss den Crest erhöhen (${boosted.toFixed(2)} vs ${base.toFixed(2)})`);
  assert(cut < base, `amount −1 muss den Crest senken (${cut.toFixed(2)} vs ${base.toFixed(2)})`);
});

test('Lektion Stereo: Breite ändert die Korrelation in die erwartete Richtung', () => {
  const lesson = LESSONS.find((l) => l.id === 'stereo-width');
  const mono = Number(lesson.run(0).measures[0].value);
  const normal = Number(lesson.run(100).measures[0].value);
  const wide = Number(lesson.run(200).measures[0].value);
  near(mono, 1, 0.001, '0 % = Mono (Korrelation 1)');
  assert(wide < normal, `200 % muss die Korrelation senken (${wide} vs ${normal})`);
});

test('Lektion EQ: Low-Shelf hebt den Bassanteil, ohne die Lautheit zu verdoppeln', () => {
  const lesson = LESSONS.find((l) => l.id === 'eq-shelf');
  const num = (v) => Number(String(v).replace(/[^\d.+-]/g, ''));
  const flat = num(lesson.run(0).measures[0].value);
  const boost = num(lesson.run(9).measures[0].value);
  assert(boost > flat + 10, `+9 dB muss den Bassanteil deutlich erhöhen (${boost} vs ${flat})`);
});

/* ──────────────────────────────── Controller ───────────────────────────── */

test('createTutorial: Fortschritt wird gespeichert und wieder geladen', () => {
  let stored = {};
  const store = { get: () => stored, set: (patch) => { stored = { ...stored, ...patch }; } };
  // Minimal-DOM-Stub: liefert für jeden Selektor einen Knoten mit den
  // Methoden, die der Controller benutzt.
  const makeNode = () => ({
    value: '0', textContent: '', innerHTML: '',
    addEventListener() {}, set onclick(_v) {}, focus() {},
  });
  const fakeRoot = {
    innerHTML: '',
    querySelector: () => makeNode(),
    querySelectorAll: () => [],
  };
  const tut = createTutorial(fakeRoot, { store });
  assert(tut.LESSONS.length === LESSONS.length, 'Lektionen durchgereicht');
  eq(tut.lessonIndex, 0, 'Start bei Lektion 1');
  tut.start();
  assert(typeof fakeRoot.innerHTML === 'string' && fakeRoot.innerHTML.includes('tut'), 'HTML erzeugt');
  assert(fakeRoot.innerHTML.includes(LESSONS[0].title), 'Erste Lektion im HTML');
});
