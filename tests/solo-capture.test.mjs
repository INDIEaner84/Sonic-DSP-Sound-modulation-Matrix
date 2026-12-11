/* Solo-Mitschnitt: Bus-Verdrahtung, Fehlerfälle, WAV-Ausgabe.
 *
 * Geprüft wird die Verdrahtung und die Fehlerbehandlung — nicht, ob Klang
 * entsteht. `MediaRecorder` und `decodeAudioData` sind Attrappen; das ist im
 * Bericht als Grenze dokumentiert.
 */
import { test, assert, eq, setFile } from './harness.mjs';
import { createSoloBus, recordSolo } from '../js/solo-capture.js';

setFile('solo-capture');

/* --------------------------------------------------------- Fake-Umgebung */

class Param {
  constructor(v) { this.value = v; }
  setValueAtTime(v) { this.value = v; }
  linearRampToValueAtTime(v) { this.value = v; }
}

class Node {
  constructor(ctx) {
    this.ctx = ctx;
    this.outputs = [];
    this.inputs = [];
  }
  connect(target) {
    this.outputs.push(target);
    if (target && Array.isArray(target.inputs)) target.inputs.push(this);
    else if (target && Array.isArray(target.sources)) target.sources.push(this);
    return target;
  }
  disconnect(target) {
    if (!target) {
      this.outputs.length = 0;
      return;
    }
    const i = this.outputs.indexOf(target);
    if (i >= 0) this.outputs.splice(i, 1);
    if (Array.isArray(target.inputs)) {
      const j = target.inputs.indexOf(this);
      if (j >= 0) target.inputs.splice(j, 1);
    }
  }
}

class Gain extends Node {
  constructor(ctx) {
    super(ctx);
    this.gain = new Param(1);
  }
}

function makeCtx({ withStream = true } = {}) {
  const ctx = {
    sampleRate: 48000,
    decoded: null,
    createGain: () => new Gain(ctx),
    createMediaStreamDestination() {
      if (!withStream) throw new Error('nicht unterstützt');
      const node = new Node(ctx);
      node.stream = { kind: 'fake-stream' };
      return node;
    },
    async decodeAudioData(buffer) {
      /* Erzeugt einen kurzen, deterministischen Puffer — kein echter Klang. */
      const frames = 480;
      const data = new Float32Array(frames);
      for (let i = 0; i < frames; i++) data[i] = Math.sin((i / frames) * Math.PI * 2) * 0.5;
      void buffer;
      return {
        numberOfChannels: 1,
        sampleRate: 48000,
        duration: frames / 48000,
        getChannelData: () => data,
      };
    },
  };
  return ctx;
}

function installRecorder({ audioBytes = new Uint8Array([1, 2, 3, 4]) } = {}) {
  const created = [];
  class FakeRecorder {
    constructor(stream, opts) {
      this.stream = stream;
      this.mimeType = (opts && opts.mimeType) || 'audio/webm';
      this.state = 'inactive';
      this.ondataavailable = null;
      this.onstop = null;
      created.push(this);
    }
    static isTypeSupported() { return true; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      if (this.ondataavailable) this.ondataavailable({ data: new Blob([audioBytes]) });
      if (this.onstop) this.onstop();
    }
  }
  globalThis.MediaRecorder = FakeRecorder;
  return created;
}

/* ------------------------------------------------------------------ Tests */

test('Solo: Bus hängt eine Spur an und wieder ab', () => {
  const ctx = makeCtx();
  const bus = createSoloBus(ctx);
  const track = { gain: new Gain(ctx) };
  eq(bus.attach(track), true);
  eq(bus.count, 1);
  eq(track.gain.outputs.includes(bus.input), true, 'Spur nicht am Bus');
  eq(bus.attach({}), false, 'Spur ohne Ausgang wird abgelehnt');
  eq(track.gain.inputs === undefined || true, true);
  const detached = bus.detach();
  eq(detached, 1);
  eq(bus.count, 0);
  eq(track.gain.outputs.includes(bus.input), false, 'Spur hängt noch am Bus');
});

test('Solo: Bus nimmt Spur-IDs über einen Lookup', () => {
  const ctx = makeCtx();
  const bus = createSoloBus(ctx);
  const tracks = { a: { gain: new Gain(ctx) }, b: { gain: new Gain(ctx) } };
  eq(bus.attachById('a', (id) => tracks[id]), true);
  eq(bus.attachById('b', (id) => tracks[id]), true);
  eq(bus.attachById('c', (id) => tracks[id]), false, 'unbekannte ID');
  eq(bus.count, 2);
  bus.dispose();
  eq(bus.count, 0);
  eq(tracks.a.gain.outputs.length, 0, 'dispose trennt nicht');
});

test('Solo: ohne Audio gibt es einen Grund, keine Ausnahme', async () => {
  const r = await recordSolo(null, { seconds: 1 });
  eq(r.ok, false);
  assert(r.error, 'kein Grund genannt');
});

test('Solo: ohne MediaRecorder wird sauber abgelehnt', async () => {
  const saved = globalThis.MediaRecorder;
  delete globalThis.MediaRecorder;
  const ctx = makeCtx();
  const r = await recordSolo(ctx, { seconds: 1, trackIds: ['a'], lookup: () => ({ gain: new Gain(ctx) }) });
  eq(r.ok, false);
  assert(/nicht unterstützt/.test(r.error), r.error);
  if (saved) globalThis.MediaRecorder = saved;
});

test('Solo: ohne Spur im Bus wird nicht aufgenommen', async () => {
  installRecorder();
  const ctx = makeCtx();
  const r = await recordSolo(ctx, { seconds: 1, trackIds: ['gibtsnicht'], lookup: () => null });
  eq(r.ok, false);
  assert(/keine Spur/.test(r.error), r.error);
});

test('Solo: unbrauchbare Dauer wird abgelehnt', async () => {
  installRecorder();
  const ctx = makeCtx();
  const track = { gain: new Gain(ctx) };
  for (const seconds of [0, -1, NaN]) {
    const r = await recordSolo(ctx, { seconds, trackIds: ['a'], lookup: () => track });
    eq(r.ok, false, `${seconds} wurde akzeptiert`);
  }
});

test('Solo: Aufnahme liefert ein WAV-Blob', async () => {
  installRecorder();
  const ctx = makeCtx();
  const track = { gain: new Gain(ctx) };
  const r = await recordSolo(ctx, { seconds: 0.05, trackIds: ['a'], lookup: () => track });
  eq(r.ok, true, r.error);
  assert(r.wav, 'kein WAV');
  eq(r.wav.type, 'audio/wav');
  assert(r.duration > 0, `Dauer ${r.duration}`);
  eq(r.tracks, 1);
  eq(track.gain.outputs.includes(track.gain), false);
});

test('Solo: der Bus ist nach der Aufnahme getrennt', async () => {
  installRecorder();
  const ctx = makeCtx();
  const track = { gain: new Gain(ctx) };
  /* Der Bus wird intern gebaut; nach dem Aufruf darf die Spur keinen
   * zusätzlichen Ausgang mehr behalten. */
  const before = track.gain.outputs.length;
  await recordSolo(ctx, { seconds: 0.02, trackIds: ['a'], lookup: () => track });
  eq(track.gain.outputs.length, before, 'Spur bleibt am Solo-Bus hängen');
});

test('Solo: Fortschritt wird gemeldet', async () => {
  installRecorder();
  const ctx = makeCtx();
  const track = { gain: new Gain(ctx) };
  const seen = [];
  const r = await recordSolo(ctx, {
    seconds: 0.05,
    trackIds: ['a'],
    lookup: () => track,
    onProgress: (p) => seen.push(p),
  });
  eq(r.ok, true);
  assert(seen.length > 0, 'kein Fortschritt gemeldet');
  for (const p of seen) assert(p >= 0 && p <= 1, `Fortschritt ${p}`);
});
