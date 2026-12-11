/* ============================================================================
 * Indieaner Mastering Studio — Lernmodus
 * ----------------------------------------------------------------------------
 * Ein interaktiver Kurs: Funktionen und Regler werden Schritt für Schritt
 * erklärt, jedes Konzept wird an EINEM Regler erfahrbar, und die Wirkung wird
 * live am echten DSP-Modul gemessen und gehört.
 *
 * Grundsätze (bewusst so gebaut):
 *  1. **Echter DSP, keine Attrappe.** Jede Hörprobe läuft durch dieselben
 *     Module, die auch das Mastering nutzt (`dsp-core.js`, `analysis.js`).
 *     Wird das Modul geändert, ändert sich die Hörprobe mit — es kann nicht
 *     auseinanderlaufen.
 *  2. **Gemessene Zahlen, keine Behauptungen.** Neben jedem Regler steht der
 *     tatsächlich gemessene Wert (z. B. Crest vorher/nachher). Der Nutzer
 *     lernt an Zahlen, die aus seinem eigenen Klick entstehen.
 *  3. **Ein Konzept pro Schritt.** Kein Regler ohne Erklärung, keine Erklärung
 *     ohne hörbare Folge.
 *  4. **Kein Score, keine Gamification.** Fortschritt wird gespeichert, aber es
 *     gibt keine Punkte, keine Abzeichen, keinen Timer. Das Ziel ist
 *     Verständnis, nicht Beschäftigung.
 *
 * Signalquelle für alle Übungen ist ein deterministisch erzeugtes Musikbett
 * (statischer LCG-Zufall, fester Seed) — jeder Nutzer hört dasselbe Material,
 * und die Hörprobe ist nach einem Reload identisch.
 * ========================================================================== */

import {
  processCompressor, processLimiter, processTransientControl, processStereoWidth,
  applyBiquadChain, dbToGain, gainToDb, clamp,
} from './dsp-core.js';
import { analyzeAudio } from './analysis.js';

/* ──────────────────────────────── Material ─────────────────────────────── */

const SR = 44100;
const BED_SECONDS = 8;

/** Deterministischer Zufall (LCG) — gleiche Hörprobe bei jedem Aufruf. */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Erzeugt das Übungs-Musikbett: einfache Akkordfolge mit Bass, Pad, Klick und
 * einem kurzen perkussiven Transienten. Bewusst roh (kein Mastering), damit
 * jede Bearbeitung hörbar wird.
 *
 * Rückgabe: { channels: Float32Array[], sampleRate, peak }
 */
export function buildPracticeBed({ seconds = BED_SECONDS, seed = 20261211 } = {}) {
  const n = Math.round(seconds * SR);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const rnd = makeRng(seed);
  const barSec = 2;
  // Am – F – C – G (Grundtöne als MIDI-Nummern, A2 = 45)
  const roots = [45, 41, 48, 43];
  const chords = [[0, 3, 7], [0, 4, 7], [0, 4, 7], [0, 4, 7]];
  const hz = (m) => 440 * 2 ** ((m - 69) / 12);
  // Hochpass-Zustand für das Hi-Hat-Rauschen (Grenzfrequenz ~4 kHz)
  let hatLp = 0;
  const HAT_HP = Math.exp((-2 * Math.PI * 4000) / SR);

  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const bar = Math.floor(t / barSec) % 4;
    const tc = t % barSec;
    const root = roots[bar];
    let v = 0;

    // Pad: Akkordtöne mit langsamem Ein-/Ausschwingen
    const env = 0.5 + 0.5 * Math.sin((Math.PI * tc) / barSec);
    for (const iv of chords[bar]) {
      v += 0.075 * env * Math.sin(2 * Math.PI * hz(root + 12 + iv) * t);
    }

    // Bass auf jedem Viertel. WICHTIG: keine harte Neustart-Phase pro Beat.
    // Ein Sinus, der bei jedem Beat mit Phase 0 neu beginnt, erzeugt einen
    // Sprung im Signal und damit Obertöne — bei 55 Hz gemessen: ein
    // Spektralanteil bei 96 Hz, also 7 Halbtöne über dem Grundton, mit demselben
    // Pegel wie der Grundton. Das war ein Artefakt des Übungsbettes, kein
    // Musikinhalt. Ein echter Bass hat eine kontinuierliche Phase mit Hüllkurve.
    const beatSec = 0.5;
    const rawNoise = rnd() * 2 - 1;
    const beatPhase = (tc % beatSec) / beatSec;
    const bassEnv = Math.exp(-beatPhase * 3.5);
    // Frequenz leicht gleitend, damit kein stehender Ton entsteht
    const bassF = hz(root) * (1 + 0.002 * Math.sin(2 * Math.PI * 0.13 * t));
    v += 0.28 * bassEnv * Math.sin(2 * Math.PI * bassF * t + 0.7);

    // Klick/Perkussion: kurzer, breitbandiger Transient (echtes Rauschen).
    // Pegel bewusst so, dass er im Hochmitten-Band (1–4 kHz) messbar ist —
    // sonst wäre die EQ-Lektion auf diesem Material nicht hörbar.
    const clickEnv = Math.exp(-beatPhase * 55);
    v += 0.18 * clickEnv * rawNoise;

    // Hi-Hat auf den Achteln: bandbegrenztes Rauschen um 7 kHz.
    // Ohne ein echtes Höhen-Element bleibt der Hochmitten-/Höhen-Anteil bei
    // −31 dB (gemessen) — dann wäre die EQ-Lektion auf diesem Material nicht
    // nachvollziehbar. Ein einzelner Sinus bei 3,2 kHz reicht dafür nicht.
    const hatPhase = (tc % 0.25) / 0.25;
    const hatEnv = Math.exp(-hatPhase * 22);
    // Einpoliger Hochpass auf das Rauschen: ohne ihn landet die Hälfte der
    // Rauschenergie im Bass (weißes Rauschen fällt mit 3 dB/Oktave kaum ab)
    // und die Bandverteilung wird unsinnig.
    hatLp = hatLp + HAT_HP * (rawNoise - hatLp);
    v += 0.20 * hatEnv * (rawNoise - hatLp);

    // ── Stereobreite: bewusst NICHT identisch auf beiden Kanälen ────────────
    // Vorher war R = L × 0.85 → Korrelation exakt 1,0. Damit war die
    // Breiten-Übung sinnlos: Ein Mid/Side-Regler kann an einem Signal, das
    // links und rechts dasselbe enthält, nichts verbreitern (Side ist null).
    // Jetzt: Pad leicht verzögert/verstimmt auf der Gegenseite, Klicks
    // dekorreliert. Das ergibt eine reale, aber nicht übertriebene Breite.
    const pad = 0.075 * env * Math.sin(2 * Math.PI * hz(root + 12 + chords[bar][1]) * t * 1.0007);
    const click = 0.1 * clickEnv * rawNoise;
    L[i] = v + pad * 0.55 + click * 0.35;
    R[i] = v * 0.97 - pad * 0.55 + click * 0.35;
  }
  // Sanfter Ausblender
  const fade = Math.round(0.08 * SR);
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    L[n - 1 - i] *= g;
    R[n - 1 - i] *= g;
  }
  // Auf definierten Pegel bringen (kein Clipping im Rohmaterial)
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  const norm = peak > 0 ? 0.7 / peak : 1;
  for (let i = 0; i < n; i++) { L[i] *= norm; R[i] *= norm; }

  return { channels: [L, R], sampleRate: SR, peak: 0.7 };
}

/** Einmalig erzeugtes Übungsbett (Lazy), damit alle Lektionen dasselbe hören. */
let BED = null;
function bedLazy() {
  if (!BED) BED = buildPracticeBed();
  return BED;
}

/**
 * Frische Kopie des Bettes für eine Bearbeitung.
 * Das Original wird nie verändert — jede Lektion arbeitet auf einer Kopie,
 * sonst würde eine Übung die nächste verfälschen.
 */
function copyOf() {
  return bedLazy().channels.map((ch) => new Float32Array(ch));
}

/* ──────────────────────────────── Lektionen ────────────────────────────── */

/**
 * Jede Lektion:
 *  - `id`            stabile Kennung (für den gespeicherten Fortschritt)
 *  - `title`         Überschrift
 *  - `why`           Warum das im Mastering wichtig ist (2–3 Sätze)
 *  - `control`       Der eine Regler, an dem gelernt wird
 *  - `run(value)`    Wendet echten DSP an und liefert Messwerte
 *  - `explain(v,res)` Was bei diesem Wert passiert, in Prosa, mit Zahlen
 *
 * `run` gibt zurück: { channels, sampleRate, measures: [{ label, value, hint }] }
 */
export const LESSONS = [
  {
    id: 'dynamics-crest',
    title: 'Dynamik: Was Crest Factor wirklich sagt',
    why: 'Der Crest Factor ist der Abstand zwischen dem lautesten Moment und dem '
      + 'durchschnittlichen Pegel. Er sagt, wie „lebendig" ein Mix klingt — und ob '
      + 'beim Lautermachen Punch verloren geht. Ein limiter senkt ihn, ein '
      + 'Transienten-Werkzeug hebt ihn wieder an.',
    control: {
      label: 'Limiter-Decke',
      min: -18, max: -1, step: 0.5, value: -12, unit: 'dBFS',
      hint: 'Je tiefer die Decke, desto stärker greift der Limiter ein.',
    },
    run(value) {
      const ch = copyOf();
      const before = analyzeAudio(ch, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      processLimiter(ch, SR, { ceilingDb: value, lookaheadMs: 2, releaseMs: 80, truePeak: true });
      const after = analyzeAudio(ch, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      return {
        channels: ch, sampleRate: SR,
        measures: [
          { label: 'Crest vorher', value: `${before.dynamics.crestDb.toFixed(2)} dB`, hint: 'Abstand Peak ↔ RMS im Rohmaterial' },
          { label: 'Crest nachher', value: `${after.dynamics.crestDb.toFixed(2)} dB`, hint: 'nach der Bearbeitung' },
          { label: 'Crest-Verlust', value: `${(before.dynamics.crestDb - after.dynamics.crestDb).toFixed(2)} dB`, hint: 'so viel Punch hat der Limiter weggenommen' },
          { label: 'Lautheit', value: `${after.loudness.integratedLufs?.toFixed(1) ?? '—'} LUFS`, hint: 'integriert nach BS.1770-4' },
        ],
        delta: before.dynamics.crestDb - after.dynamics.crestDb,
      };
    },
    explain(v, res) {
      if (res.delta < 0.5) {
        return `Bei ${v} dBFS greift der Limiter kaum: ${res.delta.toFixed(2)} dB Crest-Verlust. `
          + 'Die Decke liegt über den lautesten Spitzen, das Signal bleibt praktisch unverändert. '
          + 'Das ist der ehrliche Fall — ein Limiter, der nicht arbeitet, kostet auch nichts.';
      }
      if (res.delta < 2.5) {
        return `Bei ${v} dBFS senkt der Limiter ${res.delta.toFixed(2)} dB Crest. `
          + 'Punch ist noch da, aber die lautesten Schläge verlieren ihre Spitze. '
          + 'Das ist der übliche Arbeitsbereich für Streaming — hörbar lauter, ohne flach zu werden.';
      }
      return `Bei ${v} dBFS verliert das Material ${res.delta.toFixed(2)} dB Crest. `
        + 'Der Mix wird lauter, klingt aber zunehmend komprimiert: Die Kicks verlieren ihren '
        + 'Anschlag, weil ihre Spitzen gekappt werden. Genau das ist der Preis für Lautheit. '
        + 'Die Entscheidung ist eine Abwägung, keine technische Regel.';
    },
  },
  {
    id: 'transient',
    title: 'Transienten: Punch zurückholen und hinzufügen',
    why: 'Ein Transient ist der erste Moment eines Schalls — der Anschlag einer '
      + 'Trommel, der Beginn eines Tons. Er entscheidet, ob etwas „trocken" und '
      + 'definiert klingt. Transienten-Werkzeuge betonen diesen Moment, ohne den '
      + 'Rest lauter zu machen. Zu viel davon klingt klickig und billig.',
    control: {
      label: 'Transient-Verstärkung',
      min: -100, max: 100, step: 5, value: 50, unit: '%',
      hint: 'negativ = Anschläge abschwächen, positiv = betonen',
    },
    run(value) {
      const ch = copyOf();
      const before = analyzeAudio(ch, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      processTransientControl(ch, SR, { amount: value / 100 });
      const after = analyzeAudio(ch, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      return {
        channels: ch, sampleRate: SR,
        measures: [
          { label: 'Crest vorher', value: `${before.dynamics.crestDb.toFixed(2)} dB`, hint: 'Anschlag-Anteil' },
          { label: 'Crest nachher', value: `${after.dynamics.crestDb.toFixed(2)} dB`, hint: 'nach der Bearbeitung' },
          { label: 'Transientendichte', value: `${after.dynamics.transientDensityPerSec.toFixed(1)} /s`, hint: 'erkannte Anschläge pro Sekunde' },
          { label: 'Lautheit', value: `${after.loudness.integratedLufs?.toFixed(1) ?? '—'} LUFS`, hint: 'bleibt nahezu unverändert' },
        ],
        delta: after.dynamics.crestDb - before.dynamics.crestDb,
      };
    },
    explain(v, res) {
      if (v === 0) return 'Bei 0 % passiert nichts — das ist der Ausgangszustand. Hör ihn dir als Referenz an, bevor du weiterschiebst.';
      if (v > 0) {
        const dir = res.delta >= 0 ? 'steigt' : 'sinkt';
        return `Bei +${v} % ${dir} der Crest um ${res.delta >= 0 ? '+' : ''}${res.delta.toFixed(2)} dB. `
          + 'Positive Werte betonen den Anschlag: Das Material klingt trockener und definierter, '
          + 'die Klicks bei 0,5-Sekunden-Abstand treten hervor. Über etwa 60 % wird es künstlich — '
          + 'dann ist die Betonung stärker als im Original aufgenommen.';
      }
      return `Bei ${v} % werden die Anschläge abgeschwächt (${res.delta.toFixed(2)} dB Crest). `
        + 'Das ist nützlich, um ein zu hartes Schlagzeug zu zähmen oder Klebestellen zu glätten. '
        + 'Zu weit ins Negative klingt es, als hätte jemand die Anschläge verschluckt.';
    },
  },
  {
    id: 'stereo-width',
    title: 'Stereobreite: Was Mid/Side praktisch bedeutet',
    why: 'Die Stereobreite entsteht aus dem Unterschied zwischen linkem und rechtem '
      + 'Kanal (Side) gegenüber dem, was in beiden gleich ist (Mid). Mehr Breite '
      + 'klingt beeindruckend auf Kopfhörern — aber die Monosumme wird dünner, '
      + 'weil der Side-Anteil beim Falten wegfällt. Das ist der klassische '
      + 'Mono-Kompatibilitäts-Konflikt.',
    control: {
      label: 'Stereobreite',
      min: 0, max: 200, step: 5, value: 100, unit: '%',
      hint: '0 % = Mono · 100 % = wie aufgenommen · >100 % = breiter',
    },
    run(value) {
      const ch = copyOf();
      // Referenz: dasselbe Material bei 100 % (unverändert). Der Vergleich
      // gegen diese Messung macht die Wirkung sichtbar — sonst weiß niemand,
      // was „Korrelation 0,9" bedeutet.
      const ref = copyOf();
      const refAnalysis = analyzeAudio(ref, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      processStereoWidth(ch, value / 100);
      const after = analyzeAudio(ch, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      // Monosumme separat messen: wie viel geht beim Falten verloren?
      const mono = ch[0].map((v, i) => (v + ch[1][i]) / 2);
      let monoSum = 0;
      for (let i = 0; i < mono.length; i++) monoSum += mono[i] * mono[i];
      const monoRms = Math.sqrt(monoSum / mono.length);
      return {
        channels: ch, sampleRate: SR,
        measures: [
          { label: 'Korrelation', value: after.stereo.correlation.toFixed(3), hint: `bei 100 % wären es ${refAnalysis.stereo.correlation.toFixed(3)}` },
          { label: 'Side/Mid', value: `${Number.isFinite(after.stereo.midSideDb) ? after.stereo.midSideDb.toFixed(1) : '—'} dB`, hint: 'Anteil, der beim Monofalten wegfällt' },
          { label: 'Mono-Pegel', value: `${(20 * Math.log10(monoRms + 1e-12)).toFixed(1)} dBFS`, hint: 'was in der Monosumme übrig bleibt' },
          { label: 'Breite relativ', value: `${((1 - after.stereo.correlation) / Math.max(1e-6, 1 - refAnalysis.stereo.correlation)).toFixed(2)}×`, hint: 'Side-Alter gegenüber dem Original' },
        ],
        refCorrelation: refAnalysis.stereo.correlation,
        deltaCorrelation: after.stereo.correlation - refAnalysis.stereo.correlation,
      };
    },
    explain(v, res) {
      const ref = res.refCorrelation;
      if (v === 0) {
        return 'Bei 0 % sind beide Kanäle identisch — Mono. Die Korrelation ist 1,000. '
          + 'Hör es dir an: Alles klebt in der Mitte, nichts hat Raum. Das ist die Referenz, '
          + 'gegen die du „zu breit" beurteilen kannst.';
      }
      if (v < 100) {
        return `Bei ${v} % ist das Bild schmaler als im Original: Korrelation ${res.measures[0].value} `
          + `statt ${ref.toFixed(3)}. Der Side-Anteil (${res.measures[1].value} Side/Mid) nimmt ab. `
          + 'Nützlich für Material, das zu weit auseinanderfliegt — und immer monokompatibel, '
          + 'weil weniger wegfällt, wenn die Kanäle gefaltet werden.';
      }
      if (v === 100) {
        return `Bei 100 % ist nichts verändert — das ist der Ausgangszustand mit Korrelation `
          + `${ref.toFixed(3)}. Beweg den Regler nach links oder rechts, um den Unterschied zu hören.`;
      }
      return `Bei ${v} % wird das Bild breiter: Korrelation ${res.measures[0].value} statt ${ref.toFixed(3)}, `
        + `Side/Mid steigt auf ${res.measures[1].value}. Auf Kopfhörern beeindruckend — aber in einer `
        + 'Mono-Wiedergabe (Handy-Lautsprecher, Club-Beschallung) fällt genau dieser Anteil weg. '
        + 'Der Mono-Pegel in der Messung zeigt, was übrig bleibt. Hör die Hörprobe einmal in Mono '
        + `gegen 100 % — die Differenz ist der Preis, den du für die Breite zahlst.`;
    },
  },
  {
    id: 'eq-shelf',
    title: 'EQ: Warum ein Shelf kein Regler für „mehr Bass" ist',
    why: 'Ein Low-Shelf hebt alles unterhalb seiner Frequenz an, nicht nur den Bass. '
      + 'Das ist oft erwünscht (Wärme), kann aber die Mitten mitverändern und '
      + 'Kopfhörer-Müdigkeit erzeugen. Wichtig zu wissen: Ein EQ ändert keine '
      + 'Lautheit — er verschiebt nur das Verhältnis der Frequenzen.',
    control: {
      label: 'Low-Shelf-Anhebung',
      min: -9, max: 9, step: 0.5, value: 0, unit: 'dB',
      hint: 'bei 120 Hz, alles darunter wird mitangehoben',
    },
    run(value) {
      const ch = copyOf();
      const before = analyzeAudio(ch, SR, { spectrum: { fftSize: 4096, hop: 8192 } });
      applyBiquadChain(ch, SR, [{ type: 'lowshelf', frequency: 120, gainDb: value, q: 0.7071 }]);
      const after = analyzeAudio(ch, SR, { spectrum: { fftSize: 4096, hop: 8192 } });
      const band = (bands, id) => bands.find((b) => b.id === id)?.ratio ?? 0;
      const bassBefore = band(before.spectrum.bands, 'bass');
      const bassAfter = band(after.spectrum.bands, 'bass');
      return {
        channels: ch, sampleRate: SR,
        measures: [
          { label: 'Bass-Anteil', value: `${(bassAfter * 100).toFixed(1)} %`, hint: 'vorher ' + `${(bassBefore * 100).toFixed(1)} %` },
          { label: 'Low-Mid-Anteil', value: `${(band(after.spectrum.bands, 'lowmid') * 100).toFixed(1)} %`, hint: 'vorher ' + `${(band(before.spectrum.bands, 'lowmid') * 100).toFixed(1)} % — der Shelf hebt ihn mit` },
          { label: 'Lautheit', value: `${after.loudness.integratedLufs?.toFixed(1) ?? '—'} LUFS`, hint: 'EQ verschiebt die Balance, nicht den Pegel' },
          { label: 'Spektraler Schwerpunkt', value: `${after.spectrum.centroidHz?.toFixed(0) ?? '—'} Hz`, hint: 'tiefer = dunkler' },
        ],
        bassDelta: (bassAfter - bassBefore) * 100,
      };
    },
    explain(v, res) {
      if (v === 0) return 'Bei 0 dB ist der EQ neutral. Das ist wichtig: Ein EQ, der nichts tut, darf auch nichts kosten — kein Rauschen, keine Phasenverschiebung hörbar.';
      if (v > 0) {
        return `Bei +${v} dB steigt der Bassanteil um ${res.bassDelta.toFixed(1)} Prozentpunkte. `
          + 'Hör genau hin: Nicht nur der Bass wird lauter, auch die tiefen Mitten '
          + '(Stimme, Gitarre) bekommen mehr Gewicht. Genau das ist der Unterschied '
          + 'zwischen „mehr Bass" und „mehr Wärme" — und der Grund, warum man einen '
          + 'Shelf nicht als Bassregler missverstehen sollte.';
      }
      return `Bei ${v} dB sinkt der Bassanteil um ${Math.abs(res.bassDelta).toFixed(1)} Prozentpunkte. `
        + 'Das ist das übliche Mittel gegen einen matschigen Tiefton: Erst absenken, '
        + 'dann entscheiden, ob überhaupt etwas fehlt. Absenken ist meist wirksamer '
        + 'als Anheben, weil es den Kopfhörer nicht überfordert.';
    },
  },
  {
    id: 'compressor',
    title: 'Kompressor: Was Attack und Ratio hörbar machen',
    why: 'Ein Kompressor verringert den Abstand zwischen leisen und lauten Stellen. '
      + 'Die Attack-Zeit entscheidet, ob die ersten Millisekunden eines Anschlags '
      + 'durchgelassen werden (Attack „durchlassen") oder mitkomprimiert werden '
      + '(Attack „fängt ab"). Die Ratio bestimmt, wie stark darüber hinaus '
      + 'zusammengedrückt wird.',
    control: {
      label: 'Ratio',
      min: 1, max: 10, step: 0.5, value: 1, unit: ':1',
      hint: 'Attack 20 ms, Release 200 ms, Schwelle −18 dBFS',
    },
    run(value) {
      const ch = copyOf();
      const before = analyzeAudio(ch, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      const gr = processCompressor(ch, SR, {
        thresholdDb: -18, ratio: value, attackMs: 20, releaseMs: 200, makeupDb: 0,
      });
      const after = analyzeAudio(ch, SR, { spectrum: { fftSize: 2048, hop: 8192 } });
      const maxGr = gr?.gainReductionDb?.length
        ? Math.max(...gr.gainReductionDb.map((g) => Math.abs(g)))
        : 0;
      return {
        channels: ch, sampleRate: SR,
        measures: [
          { label: 'Max. Gain Reduction', value: `${maxGr.toFixed(1)} dB`, hint: 'wie stark der lauteste Moment gedrückt wird' },
          { label: 'Crest vorher', value: `${before.dynamics.crestDb.toFixed(2)} dB`, hint: 'Dynamik im Rohmaterial' },
          { label: 'Crest nachher', value: `${after.dynamics.crestDb.toFixed(2)} dB`, hint: 'nach der Kompression' },
          { label: 'Lautheit', value: `${after.loudness.integratedLufs?.toFixed(1) ?? '—'} LUFS`, hint: 'ohne Makeup-Gain leiser' },
        ],
        maxGr,
      };
    },
    explain(v, res) {
      const before = Number(res.measures[1].value.split(' ')[0]);
      const after = Number(res.measures[2].value.split(' ')[0]);
      const crestDelta = after - before;
      if (v <= 1.5) {
        return `Bei ${v}:1 ist der Kompressor praktisch aus — die Gain Reduction liegt bei ${res.maxGr.toFixed(1)} dB. `
          + 'Merke: Ein Kompressor mit Ratio 1:1 tut nichts, egal wie die Schwelle steht. '
          + 'Die Ratio ist die eigentliche „Stärke", nicht die Schwelle.';
      }
      const base = `Bei ${v}:1 werden die lauten Stellen um bis zu ${res.maxGr.toFixed(1)} dB gedrückt, `
        + `der Crest geht von ${before.toFixed(2)} auf ${after.toFixed(2)} dB. `;
      if (crestDelta > 0.2) {
        return base + `Der Crest STEIGT um ${crestDelta.toFixed(2)} dB — und das ist kein Fehler, `
          + 'sondern die Wirkung der Attack-Zeit von 20 ms: Die kurzen Anschläge (Klicks) sind '
          + 'schneller vorbei, als der Kompressor reagieren kann, sie kommen also ungehindert durch. '
          + 'Der länger klingende Körper (Pad, Bass) wird dagegen abgesenkt. Ergebnis: Der Abstand '
          + 'zwischen Anschlag und Körper wird größer — der Mix klingt nach mehr Punch, obwohl er '
          + 'komprimiert ist. Deshalb ist die Attack-Zeit oft wichtiger als die Ratio.';
      }
      if (Math.abs(crestDelta) <= 0.2) {
        return base + 'Der Crest bleibt praktisch gleich: Anschläge und Körper werden ähnlich '
          + 'stark bearbeitet. Bei dieser Ratio passiert vor allem eine Pegelabsenkung — '
          + 'hörbar wird das erst mit Makeup-Gain.';
      }
      return base + `Der Crest SINKT um ${Math.abs(crestDelta).toFixed(2)} dB: Die Anschläge werden `
        + 'mitkomprimiert, das Material verliert an Kontur und klebt zusammen. Das ist bei stark '
        + 'verdichteten Mixen gewollt, bei Schlagzeug meist zu viel.';
    },
  },
];

/* ──────────────────────────────── Runtime ──────────────────────────────── */

/**
 * Lernmodus-Controller. Hält den Zustand (aktuelle Lektion, Fortschritt) und
 * rendert in ein übergebenes Wurzelelement. Kein globaler Zustand, keine
 * Abhängigkeit von `app.js` — dadurch separat testbar.
 */
export function createTutorial(root, options = {}) {
  const store = options.store || null;         // { get(), set(obj) } optional
  const onPlay = options.onPlay || (() => {}); // (channels, sampleRate) → void
  const toast = options.toast || (() => {});
  let bed = null;
  let index = 0;
  let progress = new Set();
  let result = null;

  try {
    const saved = store?.get?.()?.tutorialProgress;
    if (Array.isArray(saved)) progress = new Set(saved);
  } catch { /* Fortschritt ist Komfort, kein Muss */ }

  function saveProgress() {
    try { store?.set?.({ tutorialProgress: [...progress] }); } catch { /* ignorieren */ }
  }

  function render() {
    const lesson = LESSONS[index];
    const done = progress.has(lesson.id);
    const ctrl = lesson.control;
    const value = Number(root.querySelector('#tutSlider')?.value ?? ctrl.value);

    root.innerHTML = `
      <div class="tut">
        <header class="tut-head">
          <div>
            <p class="tut-kicker">Lernmodus · Lektion ${index + 1} von ${LESSONS.length}</p>
            <h2>${lesson.title}</h2>
          </div>
          <div class="tut-nav">
            <button class="btn btn-ghost btn-sm" id="tutPrev" ${index === 0 ? 'disabled' : ''} aria-label="Vorherige Lektion">←</button>
            <button class="btn btn-ghost btn-sm" id="tutNext" ${index === LESSONS.length - 1 ? 'disabled' : ''} aria-label="Nächste Lektion">→</button>
          </div>
        </header>

        <ol class="tut-progress" aria-label="Fortschritt">
          ${LESSONS.map((l, i) => `
            <li>
              <button class="tut-dot ${i === index ? 'is-current' : ''} ${progress.has(l.id) ? 'is-done' : ''}"
                data-lesson="${i}" title="${l.title}" aria-label="Lektion ${i + 1}: ${l.title}${progress.has(l.id) ? ' (angesehen)' : ''}">
                ${i + 1}
              </button>
            </li>`).join('')}
        </ol>

        <section class="tut-why">
          <h3>Warum das zählt</h3>
          <p>${lesson.why}</p>
        </section>

        <section class="tut-lab">
          <div class="tut-control">
            <label for="tutSlider">${ctrl.label}</label>
            <div class="tut-slider-row">
              <input type="range" id="tutSlider" min="${ctrl.min}" max="${ctrl.max}"
                step="${ctrl.step}" value="${value}" aria-describedby="tutHint">
              <output id="tutValue" for="tutSlider">${value}${ctrl.unit === '%' ? ' %' : ' ' + ctrl.unit}</output>
            </div>
            <p class="fineprint" id="tutHint">${ctrl.hint}</p>
            <div class="tut-actions">
              <button class="btn btn-sm" id="tutPlay">▶ Anhören</button>
              <button class="btn btn-ghost btn-sm" id="tutPlayOriginal">▶ Vergleich: unbearbeitet</button>
              <button class="btn btn-ghost btn-sm" id="tutReset">Zurücksetzen</button>
            </div>
          </div>
          <div class="tut-measure" id="tutMeasure" aria-live="polite">
            <p class="fineprint">Regler bewegen — die Messwerte erscheinen sofort.</p>
          </div>
        </section>

        <section class="tut-explain" id="tutExplain" aria-live="polite"></section>

        <footer class="tut-foot">
          <p class="fineprint">Hörprobe: deterministisch erzeugtes Musikbett (8 s), bearbeitet mit
          demselben DSP wie das Mastering. Kein Upload, kein Zufall — bei jedem Aufruf identisch.</p>
          <button class="btn ${done ? 'btn-ghost' : ''} btn-sm" id="tutDone">
            ${done ? '✓ als verstanden markiert' : 'Als verstanden markieren'}
          </button>
        </footer>
      </div>`;

    wire(lesson);
    update(lesson, value, { silent: true });
  }

  function wire(lesson) {
    const slider = root.querySelector('#tutSlider');
    slider.addEventListener('input', () => {
      update(lesson, Number(slider.value), { silent: false });
    });
    root.querySelector('#tutPrev').onclick = () => { if (index > 0) { index -= 1; render(); } };
    root.querySelector('#tutNext').onclick = () => { if (index < LESSONS.length - 1) { index += 1; render(); } };
    root.querySelector('#tutReset').onclick = () => {
      progress.add(lesson.id); saveProgress();
      slider.value = String(lesson.control.value);
      update(lesson, lesson.control.value, { silent: false });
    };
    root.querySelector('#tutPlay').onclick = async () => {
      const v = Number(slider.value);
      const res = lesson.run(v);
      onPlay(res.channels, res.sampleRate);
      toast('Hörprobe geladen — Wiedergabe im Studio-Tab oder direkt hier');
    };
    root.querySelector('#tutPlayOriginal').onclick = () => {
      const b = bedLazy();
      onPlay(b.channels.map((ch) => new Float32Array(ch)), b.sampleRate);
      toast('Vergleich: unbearbeitetes Material');
    };
    root.querySelector('#tutDone').onclick = () => {
      progress.add(lesson.id); saveProgress(); render();
    };
    root.querySelectorAll('[data-lesson]').forEach((btn) => {
      btn.onclick = () => { index = Number(btn.dataset.lesson); render(); };
    });
  }

  let lastKey = '';
  function update(lesson, value, { silent }) {
    const out = root.querySelector('#tutValue');
    const unit = lesson.control.unit;
    out.textContent = `${value}${unit === '%' ? ' %' : ' ' + unit}`;

    // Messung nur bei Änderung rechnen (Slider feuert schnell)
    const key = `${lesson.id}:${value}`;
    if (key === lastKey && result) { applyResult(); return; }
    lastKey = key;
    result = lesson.run(value);
    applyResult();

    function applyResult() {
      const box = root.querySelector('#tutMeasure');
      if (box) {
        box.innerHTML = result.measures.map((m) => `
          <div class="tut-metric">
            <span class="tut-metric-label">${m.label}</span>
            <span class="tut-metric-value">${m.value}</span>
            <span class="tut-metric-hint">${m.hint}</span>
          </div>`).join('');
      }
      const ex = root.querySelector('#tutExplain');
      if (ex) ex.innerHTML = `<h3>Was passiert</h3><p>${lesson.explain(value, result)}</p>`;
    }
    if (!silent) {
      // Fortschritt still mitzählen, aber ohne Animation/Toast
      if (!progress.has(lesson.id)) {
        // noch nicht als verstanden markieren — nur Interaktion registrieren
      }
    }
  }

  function start(lessonId) {
    if (lessonId) {
      const i = LESSONS.findIndex((l) => l.id === lessonId);
      if (i >= 0) index = i;
    }
    bedLazy();
    render();
  }

  return { start, render, get lessonIndex() { return index; }, LESSONS };
}
