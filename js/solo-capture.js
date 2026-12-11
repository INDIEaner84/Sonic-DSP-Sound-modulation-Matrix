/* Sonic DSP — Solo-Mitschnitt
 * ----------------------------------------------------------------------------
 * Nimmt auf, was ein einzelner Bereich spielt (Improvisation), ohne den Rest
 * des Mixes mitzuschneiden.
 *
 * Warum nicht einfach den Master aufnehmen? Weil dann ein laufender Loop oder
 * das Metronom in der Aufnahme landet. Der Solo-Mitschnitt hängt an einem
 * eigenen Bus, den der Aufrufer mit genau den Spuren verbindet, die zu dieser
 * Aufnahme gehören.
 *
 * Kein DOM, kein UI: der Aufrufer liefert die `AudioContext` und die Spuren,
 * `recorder.js` macht aus dem Mitschnitt ein WAV.
 */

import { recordOutput, canRecord, blobToWav } from './recorder.js';

/**
 * Bus für einen Solo-Mitschnitt.
 *
 * Die Spuren der Engine sind `{ input, pan, gain, … }`; gemischt wird hinter
 * dem Gain, damit Lautstärke und Effekte wie im Mix klingen.
 */
export function createSoloBus(ctx, { gain = 1 } = {}) {
  const input = ctx.createGain();
  input.gain.value = gain;
  const attached = [];

  const bus = {
    input,
    /** Spur (Track-Objekt der Engine) an den Bus hängen. */
    attach(track) {
      const src = track && (track.gain || track.input);
      if (!src || typeof src.connect !== 'function') return false;
      try {
        src.connect(input);
      } catch (err) {
        return false;
      }
      attached.push(src);
      return true;
    },
    /** Eine Spur-ID der Engine anhängen; `lookup(id)` liefert das Track-Objekt. */
    attachById(id, lookup) {
      const track = typeof lookup === 'function' ? lookup(id) : null;
      return bus.attach(track);
    },
    detach() {
      let n = 0;
      while (attached.length) {
        const src = attached.pop();
        try {
          src.disconnect(input);
          n += 1;
        } catch (err) {
          /* war schon getrennt */
        }
      }
      return n;
    },
    get count() {
      return attached.length;
    },
    dispose() {
      bus.detach();
      try {
        input.disconnect();
      } catch (err) {
        /* nichts mehr verbunden */
      }
    },
  };
  return bus;
}

/**
 * Nimmt einen Solo-Mitschnitt auf und kodiert ihn als WAV.
 *
 * @param {AudioContext} ctx
 * @param {object} o
 * @param {number} o.seconds        Dauer in Sekunden
 * @param {string[]} o.trackIds      Spuren, die in die Aufnahme gehören
 * @param {(id:string)=>object} o.lookup  Engine-Spur zu einer ID
 * @param {(p:number)=>void} [o.onProgress]
 * @returns {Promise<{ok:boolean, wav?:Blob, duration?:number, error?:string}>}
 */
export async function recordSolo(ctx, {
  seconds = 8,
  trackIds = [],
  lookup = null,
  onProgress = null,
} = {}) {
  if (!ctx) return { ok: false, error: 'kein Audio' };
  if (!canRecord(ctx)) return { ok: false, error: 'Mitschnitt nicht unterstützt' };
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return { ok: false, error: 'Ungültige Aufnahmedauer' };
  }

  const bus = createSoloBus(ctx);
  let attached = 0;
  for (const id of trackIds) {
    if (bus.attachById(id, lookup)) attached += 1;
  }
  if (!attached) {
    bus.dispose();
    return { ok: false, error: 'keine Spur im Solo-Bus' };
  }

  try {
    const rec = await recordOutput(ctx, bus.input, seconds, { onProgress });
    if (!rec.ok) return { ok: false, error: rec.error || 'Aufnahme fehlgeschlagen' };
    const wav = await blobToWav(ctx, rec.blob);
    if (!wav.ok) return { ok: false, error: wav.error };
    return { ok: true, wav: wav.blob, duration: wav.duration, tracks: attached };
  } finally {
    bus.dispose();
  }
}
