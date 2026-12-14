/* Sonic DSP — Web-MIDI-Ausgang
 *
 * Schreibt Standard-MIDI-Nachrichten auf einen Ausgangsport (Noten, CC, Clock,
 * Start/Stop). Der Encoder-Teil ist frei von Browser-Abhängigkeiten und wird
 * mit rohen Byte-Folgen getestet; nur `createMidiOutput` spricht mit Ports.
 */

export const MIDI_CLOCK = 0xf8;
export const MIDI_START = 0xfa;
export const MIDI_STOP = 0xfc;

const clampChannel = (channel) => Math.max(0, Math.min(15, Math.round(channel) || 0));
const clamp7 = (v) => Math.max(0, Math.min(127, Math.round(v) || 0));

export function encodeNoteOn(channel, note, velocity = 100) {
  return Uint8Array.from([0x90 | clampChannel(channel), clamp7(note), clamp7(velocity)]);
}

export function encodeNoteOff(channel, note, velocity = 0) {
  return Uint8Array.from([0x80 | clampChannel(channel), clamp7(note), clamp7(velocity)]);
}

export function encodeControlChange(channel, cc, value) {
  return Uint8Array.from([0xb0 | clampChannel(channel), clamp7(cc), clamp7(value)]);
}

export const encodeClock = () => Uint8Array.from([MIDI_CLOCK]);
export const encodeStart = () => Uint8Array.from([MIDI_START]);
export const encodeStop = () => Uint8Array.from([MIDI_STOP]);

/**
 * Ausgang mit Portauswahl und Noten-Tracking.
 *
 * @param {object} o
 * @param {() => Array<{id:string,name:string,send:(bytes:Uint8Array)=>void}>} [o.getPorts]
 * @param {number} [o.channel] 0-basiert (0 = Kanal 1)
 */
export function createMidiOutput({ getPorts = () => [], channel = 0 } = {}) {
  let ports = [];
  let port = null;
  const open = new Map(); // note -> velocity (klingende Noten)

  const refreshPorts = () => {
    try {
      ports = Array.isArray(getPorts()) ? getPorts() : [];
    } catch (err) {
      ports = [];
    }
    return ports;
  };

  const send = (bytes) => {
    if (!port || typeof port.send !== 'function') return false;
    try {
      port.send(bytes);
      return true;
    } catch (err) {
      return false;
    }
  };

  return {
    get port() {
      return port;
    },
    get isOpen() {
      return !!port;
    },
    list() {
      refreshPorts();
      return ports.filter((p) => p && typeof p.send === 'function').map((p) => ({ id: p.id, name: p.name }));
    },
    select(id) {
      refreshPorts();
      if (id === null || id === undefined || id === '') {
        port = null;
        return true;
      }
      const found = ports.find((p) => p && p.id === id && typeof p.send === 'function');
      if (!found) return false;
      port = found;
      return true;
    },
    noteOn(note, velocity = 1, ch = channel) {
      if (!port) return false;
      const n = clamp7(note);
      /* Aufrufer dürfen Velocity als 0…1 oder 0…127 übergeben. */
      const raw = Number(velocity);
      const norm = !Number.isFinite(raw) ? 1 : raw > 1 ? raw / 127 : raw;
      const vel = clamp7(Math.max(1, Math.min(1, norm) * 127));
      if (open.has(n)) send(encodeNoteOff(ch, n));
      open.set(n, vel);
      return send(encodeNoteOn(ch, n, vel));
    },
    noteOff(note, ch = channel) {
      if (!port) return false;
      const n = clamp7(note);
      open.delete(n);
      return send(encodeNoteOff(ch, n, 0));
    },
    cc(cc, amount01 = 0, ch = channel) {
      if (!port) return false;
      return send(encodeControlChange(ch, cc, Math.max(0, Math.min(1, Number(amount01) || 0)) * 127));
    },
    clock() {
      return send(encodeClock());
    },
    start() {
      return send(encodeStart());
    },
    stop() {
      return send(encodeStop());
    },
    /** Alles aus: offene Noten schließen. */
    panic() {
      if (!port) return false;
      for (const n of [...open.keys()]) send(encodeNoteOff(channel, n, 0));
      open.clear();
      return true;
    },
    openNotes() {
      return [...open.keys()];
    },
  };
}
