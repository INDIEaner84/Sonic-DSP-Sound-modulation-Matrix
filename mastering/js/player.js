/* ============================================================================
 * Indieaner Mastering Studio — Wiedergabe (Web Audio)
 * ----------------------------------------------------------------------------
 * Spielt Original und Master lokal ab. Für A/B-Vergleiche wird der jeweils
 * lautere Teil auf den leiseren abgesenkt (Gain-Knoten) — die Audiodaten und
 * Exportdateien bleiben unverändert, es wird nur die Abhörlautstärke
 * angeglichen. Keine Cloud, kein Streaming — reine lokale Wiedergabe.
 * ========================================================================== */

export class Player {
  constructor() {
    this.ctx = null;
    this.gain = null;
    this.source = null;
    this.buffer = null;
    this.startedAt = 0;
    this.offsetSec = 0;
    this.isPlaying = false;
    this.onEnded = null;
    this.onTick = null;
    this._raf = null;
    this.gainDb = 0;
  }

  ensureContext() {
    if (this.ctx) return this.ctx;
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctx) throw new Error('Web Audio API nicht verfügbar');
    this.ctx = new Ctx({ latencyHint: 'playback' });
    this.gain = this.ctx.createGain();
    this.gain.gain.value = 1;
    this.gain.connect(this.ctx.destination);
    return this.ctx;
  }

  /** Setzt den abzuspielenden Puffer (Float32-Kanäle + Rate). */
  setAudio(channels, sampleRate) {
    this.ensureContext();
    const length = channels[0].length;
    const buf = this.ctx.createBuffer(channels.length, length, sampleRate);
    for (let c = 0; c < channels.length; c++) buf.copyToChannel(channels[c], c);
    this.buffer = buf;
    this.offsetSec = 0;
    this.durationSec = length / sampleRate;
    return buf;
  }

  get currentSec() {
    if (!this.isPlaying || !this.ctx) return this.offsetSec;
    return Math.min(this.durationSec, this.offsetSec + (this.ctx.currentTime - this.startedAt));
  }

  play(fromSec = this.offsetSec) {
    if (!this.buffer) return;
    this.ensureContext();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    this.stopSourceOnly();
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.gain);
    src.onended = () => {
      if (this.isPlaying) {
        this.isPlaying = false;
        this.offsetSec = this.durationSec;
        if (this.onEnded) this.onEnded();
      }
    };
    this.offsetSec = Math.max(0, Math.min(fromSec, this.durationSec - 0.01));
    src.start(0, this.offsetSec);
    this.source = src;
    this.startedAt = this.ctx.currentTime;
    this.isPlaying = true;
    this._startTick();
  }

  pause() {
    if (!this.isPlaying) return;
    this.offsetSec = this.currentSec;
    this.isPlaying = false;
    this.stopSourceOnly();
    this._stopTick();
  }

  toggle(fromSec) {
    if (this.isPlaying) this.pause(); else this.play(fromSec ?? this.offsetSec);
  }

  stop() {
    this.isPlaying = false;
    this.offsetSec = 0;
    this.stopSourceOnly();
    this._stopTick();
    if (this.onTick) this.onTick(0, this.durationSec || 0);
  }

  seek(sec) {
    this.offsetSec = Math.max(0, Math.min(sec, (this.durationSec || 0) - 0.01));
    if (this.isPlaying) this.play(this.offsetSec);
    else if (this.onTick) this.onTick(this.offsetSec, this.durationSec || 0);
  }

  /** Abhörpegel in dB setzen (nur Wiedergabe, nie die Datei). */
  setGainDb(db) {
    this.gainDb = db;
    if (this.gain) this.gain.gain.value = Math.pow(10, db / 20);
  }

  stopSourceOnly() {
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      } catch { /* bereits gestoppt */ }
      this.source = null;
    }
  }

  _startTick() {
    this._stopTick();
    const tick = () => {
      if (!this.isPlaying) return;
      if (this.onTick) this.onTick(this.currentSec, this.durationSec);
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }
  _stopTick() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  close() {
    this.stop();
    if (this.ctx) this.ctx.close();
    this.ctx = null;
  }
}

/**
 * Berechnet die A/B-Pegelangleichung: der lautere Track wird um die
 * Lautheitsdifferenz abgesenkt, damit lauter nicht automatisch besser wirkt.
 * Gibt { gainADb, gainBDb, deltaLu } zurück (Werte ≤ 0 dB).
 */
export function loudnessMatch(lufsA, lufsB) {
  if (!Number.isFinite(lufsA) || !Number.isFinite(lufsB)) return { gainADb: 0, gainBDb: 0, deltaLu: 0 };
  const delta = lufsA - lufsB; // >0 → A lauter
  if (Math.abs(delta) < 0.2) return { gainADb: 0, gainBDb: 0, deltaLu: delta };
  return delta > 0
    ? { gainADb: -delta, gainBDb: 0, deltaLu: delta }
    : { gainADb: 0, gainBDb: delta, deltaLu: delta };
}

/** Baut Offline-Daten für einen Export/Analyse-Vergleich (kein Audio-Graph nötig). */
export function peaksToPreview(peaks, width) {
  // Nur für die Anzeige: Min/Max-Paare bleiben erhalten
  return peaks;
}
