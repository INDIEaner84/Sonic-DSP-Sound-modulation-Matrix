/* Sonic DSP — Offline-Bounce
 * Rendert die gesamte Aufführung des Projekts (alle Spuren, Szenen/Song-Kette,
 * Swing) über OfflineAudioContext und liefert den Mix als WAV — ohne
 * Echtzeit-Grenze, mit unendlich vielen Loops und ohne das Playback-Traversieren.
 *
 * Bewusst in zwei Ebenen:
 *   buildBouncePlan() — rein, ohne Audio-Kontext (jede Note wird auf den Plan
 *     gelegt: Zeitpunkt, Länge, Szene, Spur) → ohne Browser testbar.
 *   renderBounce()   — einziger Browser-Teil (OfflineAudioContext + Engine).
 *
 * Bekannte Grenze: die Hüllkurve der Synth-Stimmen (und die Matrix/LFOs) laufen
 * zur Live-Karte (15-ms-Takt). Während des Offline-Renders läuft dieser Takt
 * ebenfalls; kurz vor dem Ende werden die Stimmen disposet. Piano/Drums/Samples
 * rendern über geplante Hüllkurven vollständig. Ein Metronom ist optional,
 * default bleibt außen vor (wie beim Echtzeit-Mix).
 */

import { encodeWav } from './wav.js';
import {
  allClipsOf,
  clipOf,
  sceneIdAtLoop,
  trackAudible,
  loopTicksOf,
  PPQ,
  BEATS_PER_BAR,
  LIMITS,
} from './project.js';
import { Engine } from './audio.js';

const TAIL_SECONDS = 2.0; // Reverb/Delay-Ausklang nach dem letzten Loop

/**
 * Baut die gesamte Zeitleiste des Bounces.
 * @param {object} project Projekt (Laufzeit-Form)
 * @param {{loops?: number, includeMetronome?: boolean}} [opts]
 * @returns {{ok: boolean, duration: number, loops: number, notes: object[], clicks: object[], scenes: string[], error: string|null}}
 */
export function buildBouncePlan(project, { loops = 1, includeMetronome = false } = {}) {
  const bpm = project && Number.isFinite(project.bpm) && project.bpm > 0 ? project.bpm : 120;
  const bars = project && Number.isFinite(project.bars) && project.bars > 0 ? project.bars : 4;
  const loopTicks = loopTicksOf(project || { bars: 4 });
  if (!Number.isFinite(loopTicks) || loopTicks <= 0) {
    return { ok: false, duration: 0, loops: 0, notes: [], clicks: [], scenes: [], error: 'Loop-Länge ungültig' };
  }
  const n = Math.max(1, Math.min(8, Math.round(loops) || 1));
  const secPerTick = 60 / bpm / PPQ;
  const loopSec = loopTicks * secPerTick;
  const duration = loopSec * n + TAIL_SECONDS;

  const quantize = Number.isFinite(project.quantizeStep) ? project.quantizeStep : 0;
  const swing = Math.max(0, Math.min(0.6, Number.isFinite(project.swing) ? project.swing : 0));
  const stepDur = quantize * secPerTick;
  /* Gleiche Swing-Regel wie die Clock (js/clock.js swingOffset). */
  const swingOffset = (tick) =>
    !swing || !quantize ? 0 : Math.round(tick / quantize) % 2 ? swing * stepDur : 0;

  const notes = [];
  const sceneIds = new Set();
  for (let k = 0; k < n; k++) {
    const base = k * loopSec;
    const sceneId = sceneIdAtLoop(project, k);
    sceneIds.add(sceneId);
    for (const track of project.tracks || []) {
      if (!trackAudible(track, project.tracks)) continue;
      const clip = clipOf(project, track, sceneId);
      if (!clip || !clip.takes.length) continue;
      for (const { ev, t } of clip.eventsInWindow(0, loopSec, secPerTick, swingOffset)) {
        const when = base + t;
        notes.push({
          trackId: track.id,
          sceneId,
          note: ev.note,
          vel: ev.vel,
          when: Math.round(when * 1000) / 1000,
          dur: ev.dur * secPerTick,
          endAt: when + ev.dur * secPerTick,
        });
      }
    }
  }

  const clicks = [];
  if (includeMetronome && project.metronome !== false && project.metronome !== undefined) {
    const beat = 60 / bpm;
    for (let k = 0; k < n; k++) {
      for (let b = 0; b < bars * BEATS_PER_BAR; b++) {
        const when = k * loopSec + b * beat;
        clicks.push({
          when: Math.round(when * 1000) / 1000,
          accent: b % BEATS_PER_BAR === 0,
          strong: b % (bars * BEATS_PER_BAR) === 0,
        });
      }
    }
  }

  notes.sort((a, b) => a.when - b.when);
  return { ok: true, duration, loops: n, notes, clicks, scenes: [...sceneIds], error: null };
}

/** Wie teuer ist der Bounce? (WAV-Größe in MB, Dauer in s) — für die UI. */
export function bounceCost(project, loops = 1, sampleRate = 48000) {
  const plan = buildBouncePlan(project, { loops });
  if (!plan.ok) return { duration: 0, bytes: 0 };
  const frames = Math.ceil(plan.duration * sampleRate);
  const bytes = frames * 4 * 2; // 2 Kanäle × 4 Byte (16 bit)
  return { duration: plan.duration, bytes };
}

/**
 * Rendert den Bounce über OfflineAudioContext. Rein browser-seitig; im Node
 * (jsdom) ohne OfflineAudioContext → { ok: false, error }.
 *
 * @param {object} project Laufzeit-Projekt
 * @param {{loops?: number, includeMetronome?: boolean, sampleRate?: number, bank?: object|null, onProgress?: (p: number)=>void}} [opts]
 * @returns {Promise<{ok: boolean, blob?: Blob, duration?: number, bytes?: number, error?: string}>}
 */
export async function renderBounce(project, opts = {}) {
  const Ctor = typeof OfflineAudioContext !== 'undefined' ? OfflineAudioContext : null;
  if (!Ctor) return { ok: false, error: 'OfflineAudioContext nicht verfügbar' };

  const loops = Math.max(1, Math.min(8, Math.round(opts.loops) || 1));
  const includeMetronome = opts.includeMetronome === true;
  const sampleRate = Number.isFinite(opts.sampleRate) && opts.sampleRate > 0 ? opts.sampleRate : 48000;

  const plan = buildBouncePlan(project, { loops, includeMetronome });
  if (!plan.ok) return { ok: false, error: plan.error };

  const frames = Math.ceil(plan.duration * sampleRate);
  if (!Number.isFinite(frames) || frames <= 0) return { ok: false, error: 'Dauer ungültig' };

  let ctx;
  try {
    ctx = new Ctor(2, frames, sampleRate);
  } catch (err) {
    return { ok: false, error: 'Offline-Render nicht startbar: ' + err.message };
  }

  const engine = new Engine();
  engine.project = project;
  try {
    await engine.init({ context: ctx });
  } catch (err) {
    return { ok: false, error: 'Audio-Engine nicht startbar: ' + err.message };
  }
  if (opts.bank) engine.setSampleBank(opts.bank);

  // Spur- und Master-Pegel, Insert, FX — einmalig vor dem Scheduling.
  try {
    engine.tick();
  } catch (e) {
    /* Engine-Fehler sind nicht fatal — der Render läuft trotzdem. */
  }

  for (const n of plan.notes) {
    const voice = engine.noteOn(n.trackId, n.note, n.vel, n.when);
    if (voice) engine.scheduleRelease(voice, n.endAt);
  }
  for (const c of plan.clicks) {
    engine.click(c.when, c.accent, c.strong);
  }

  let progressTimer = null;
  const started = Date.now();
  if (opts.onProgress) {
    progressTimer = setInterval(() => {
      try {
        const now = ctx && ctx.currentTime ? ctx.currentTime : 0;
        opts.onProgress(Math.min(1, now / plan.duration));
      } catch (e) { /* ignorieren */ }
    }, 120);
  }

  let buffer;
  try {
    buffer = await ctx.startRendering();
  } catch (err) {
    if (progressTimer) clearInterval(progressTimer);
    if (engine._timer) { clearInterval(engine._timer); engine._timer = null; }
    return { ok: false, error: 'Offline-Render fehlgeschlagen: ' + (err && err.message ? err.message : String(err)) };
  }
  if (progressTimer) clearInterval(progressTimer);
  if (engine._timer) { clearInterval(engine._timer); engine._timer = null; }

  if (!buffer || !buffer.numberOfChannels) {
    return { ok: false, error: 'Offline-Render lieferte keinen Puffer' };
  }

  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  let wav;
  try {
    wav = encodeWav(channels, buffer.sampleRate);
  } catch (err) {
    return { ok: false, error: 'WAV-Kodierung fehlgeschlagen: ' + err.message };
  }
  return {
    ok: true,
    blob: new Blob([wav], { type: 'audio/wav' }),
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    bytes: wav.length,
    loops: plan.loops,
    error: null,
  };
}
