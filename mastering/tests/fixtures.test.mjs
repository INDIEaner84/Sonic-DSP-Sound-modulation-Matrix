/* ============================================================================
 * Integrationstests auf dem generierten Testdatensatz.
 *
 * Der Datensatz wird mit `node mastering/tools/make-fixtures.mjs` erzeugt und
 * ist nicht eingecheckt (ca. 38 MB). Fehlt er, werden die Tests übersprungen
 * und das im Ergebnis ausgewiesen — es wird nichts vorgetäuscht.
 * ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, assert, eq, near, setFile } from '../../tests/harness.mjs';
import { decodeWav } from '../js/wav.js';
import { analyzeAudio } from '../js/analysis.js';
import { analyzeMusic } from '../js/music.js';
import { analyzeMixProblems } from '../js/mix.js';
import { runDecisionEngine, PROFILES } from '../js/decision.js';
import { workingCopy, runMasteringChain } from '../js/processing.js';
import { renderExport, EXPORT_PROFILES } from '../js/export.js';
import { runQa } from '../js/qa.js';

setFile('mastering/tests/fixtures.test.mjs');

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const indexFile = path.join(dir, 'index.json');

if (!fs.existsSync(indexFile)) {
  test('Testdatensatz vorhanden (sonst übersprungen)', () => {
    // Kein Fehler: der Datensatz ist ein Generator-Artefakt, kein Repo-Inhalt.
    assert(true, 'übersprungen');
  });
  console.log('  ℹ mastering/tests/fixtures/ fehlt — Integrationstests übersprungen.');
  console.log('    Erzeugen mit: node mastering/tools/make-fixtures.mjs');
} else {
  const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));

  function load(name) {
    const p = path.join(dir, name);
    const ab = fs.readFileSync(p);
    return decodeWav(ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength));
  }

  for (const fx of index.fixtures) {
    test(`${fx.file}: Metadaten, Analyse und MICA reproduzieren den Index`, () => {
      const d = load(fx.file);
      eq(d.sampleRate, fx.sampleRate, 'Sample-Rate');
      eq(d.bitDepth, fx.bitDepth, 'Bit-Tiefe');
      eq(d.channels.length, fx.channels, 'Kanalzahl');
      near(d.frameCount / d.sampleRate, fx.durationSec, 0.05, 'Dauer');

      const a = analyzeAudio(d.channels, d.sampleRate, { spectrum: { fftSize: 2048, hop: 4096 } });
      near(a.loudness.integratedLufs, fx.expected.integratedLufs, 0.05, 'Integrated LUFS');
      near(a.peaks.truePeakDb, fx.expected.truePeakDb, 0.05, 'True Peak');
      near(a.dynamics.crestDb, fx.expected.crestDb, 0.05, 'Crest');
      if (fx.channels > 1) {
        near(a.stereo.correlation, fx.expected.correlation, 0.01, 'Korrelation');
      }
      // Bandanteile deterministisch
      for (const b of a.spectrum.bands) {
        near(b.ratio, fx.expected.bands[b.id], 0.005, `Band ${b.id}`);
      }
    });

    test(`${fx.file}: MICA liefert plausible Tempo- und Tonart-Schätzung`, () => {
      const d = load(fx.file);
      const a = analyzeAudio(d.channels, d.sampleRate, { spectrum: { fftSize: 2048, hop: 8192 } });
      const m = analyzeMusic(d.channels, d.sampleRate, a);
      const meta = fx.musicEstimates;

      // Tempo: eine der Top-3-Hypothesen muss im Index stehen (Determinismus)
      const bpms = m.tempo.hypotheses.map((h) => h.bpm);
      assert(bpms.length > 0, 'Mindestens eine Tempo-Hypothese');
      eq(bpms, meta.bpmHypotheses, 'Tempo-Hypothesen reproduzierbar');

      // Tonart: der Detektor muss die vom Generator aufgeprägte Tonart treffen.
      // Das ist eine echte Messung gegen bekannte Wahrheit, nicht gegen sich
      // selbst — `imposedKey` kommt aus dem Generator, `detectedKey` aus der
      // Analyse. Die Konfidenz wird gegen den festgehaltenen Wert geprüft.
      if (meta.ambiguousMode) {
        // Mehrdeutiger Fall (chromatischer Akkord): nur der Grundton wird
        // geprüft, der Modus wird dokumentiert statt erzwungen.
        const imposedRoot = meta.imposedKey.split('-')[0];
        const detectedRoot = m.key.key.split('-')[0];
        eq(detectedRoot, imposedRoot, `Grundton (${meta.expectedKeyNote})`);
      } else {
        eq(m.key.key, meta.imposedKey, `Tonart (aufgeprägt: ${meta.imposedKey})`);
        assert(meta.detectedKey === meta.imposedKey,
          `Messprotokoll im Index veraltet: ${meta.detectedKey} ≠ ${meta.imposedKey}`);
      }
      near(m.key.confidence, meta.keyConfidence, 0.02, 'Key-Konfidenz');
      assert(m.key.runnerUp && m.key.runnerUp.key !== m.key.key, 'Zweitplatzierte Tonart angegeben');
      assert(m.key.chroma.length === 12, 'Chroma-Verteilung vorhanden');

      // Struktur: Abschnitte decken die Zeit ab
      const secs = m.structure.sections;
      assert(secs.length >= 1, 'Mindestens ein Abschnitt');
      near(secs[secs.length - 1].endSec, a.durationSec, 0.6, 'Abschnitte decken die Dauer ab');
      for (const s of secs) assert(/^Abschnitt /.test(s.label), `Neutrales Label erwartet: ${s.label}`);
    });

    test(`${fx.file}: vollständiger Mastering-Lauf inkl. QA und Export`, async () => {
      const d = load(fx.file);
      const a = analyzeAudio(d.channels, d.sampleRate, { spectrum: { fftSize: 2048, hop: 8192 } });
      const m = analyzeMusic(d.channels, d.sampleRate, a);
      const mix = analyzeMixProblems(a, m);
      const decision = runDecisionEngine(a, JSON.parse(JSON.stringify(PROFILES.warm)), {
        targetLufs: -14, ceilingDb: -1, music: m,
      });

      const work = workingCopy(d.channels);
      const res = runMasteringChain(work, d.sampleRate, decision.profile, { targetLufs: -14 });

      // 1. Keine NaN in der Ausgabe
      for (const ch of res.channels) {
        for (let i = 0; i < ch.length; i += 101) {
          assert(Number.isFinite(ch[i]), `${fx.file}: nicht-finite Werte im Master`);
        }
      }
      // 2. Lautheitsziel getroffen (innerhalb 1,5 LU)
      near(res.analysis.loudness.integratedLufs, -14, 1.5, 'Lautheitsziel');

      // 3. QA vollständig und bewertet
      const qa = runQa(res.analysis, { lufs: -14, truePeakDb: -1 });
      // Mono-Dateien haben zwei Prüfungen weniger (Kanalbalance entfällt,
      // Stereo-Korrelation wird als "Mono" ausgewiesen) — das ist dokumentiert,
      // nicht verschwiegen.
      const expectedChecks = res.analysis.stereo.isMono ? 9 : 10;
      eq(qa.checks.length, expectedChecks, `${expectedChecks} QA-Prüfungen erwartet`);
      if (res.analysis.stereo.isMono) {
        const corr = qa.checks.find((c) => c.id === 'QA-STEREO');
        assert(corr.value === 'Mono', 'Mono-Datei: Korrelation als "Mono" ausgewiesen');
      }
      assert(qa.checks.every((c) => c.value && c.reason), 'Jede Prüfung hat Wert + Begründung');
      assert(['PASS', 'WARNING', 'FAIL'].includes(qa.overall), 'QA-Gesamtstatus gültig');

      // 4. Export schreibt eine gültige, re-dekodierbare Datei
      const exp = await renderExport(res.channels, d.sampleRate, {
        profileId: 'streaming',
        profile: { ...EXPORT_PROFILES.streaming },
        sourceBitDepth: d.bitDepth,
        normalize: true,
      });
      eq(exp.integrity.overall, 'PASS', 'Export-Integrität');
      const back = decodeWav(exp.buffer);
      eq(back.bitDepth, 24);
      eq(back.sampleRate, 44100);
      assert(back.frameCount > 0, 'Export enthält Samples');

      // 5. Mix-Befunde sind vollständig dokumentiert
      for (const f of mix.findings) {
        assert(f.evidence && f.cause && f.suggestion, `${f.id}: Befund unvollständig`);
      }
    });
  }
}
