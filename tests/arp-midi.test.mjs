/* Arpeggiator, Skalen/Akkorde und MIDI-Ausgang — reine Logik, kein Browser. */
import { test, eq, assert, near, setFile } from './harness.mjs';
import {
  SCALES,
  SCALE_IDS,
  CHORDS,
  CHORD_IDS,
  ARP_DEFAULTS,
  ARP_MODES,
  ARP_RATES,
  ARP_LIMITS,
  arpRateTicks,
  arpSequence,
  chordNotes,
  snapToScale,
} from '../js/arp.js';
import {
  encodeNoteOn,
  encodeNoteOff,
  encodeControlChange,
  encodeClock,
  encodeStart,
  encodeStop,
  createMidiOutput,
  MIDI_CLOCK,
  MIDI_START,
  MIDI_STOP,
} from '../js/midi-out.js';

setFile('arp-midi');

/* ------------------------------------------------------------------ Skalen */

test('Skalen und Akkorde sind vollständig deklariert', () => {
  assert(SCALES.length >= 4);
  eq(new Set(SCALE_IDS).size, SCALE_IDS.length, 'Skalen-IDs eindeutig');
  eq(new Set(CHORD_IDS).size, CHORD_IDS.length, 'Akkord-IDs eindeutig');
  eq(CHORD_IDS.includes('min'), true);
  eq(SCALE_IDS.includes('major'), true);
});

test('snapToScale: Noten auf die Tonleiter rasten, Grenzen bleiben', () => {
  /* C-Dur: C D E F G A B */
  eq(snapToScale(60, { root: 0, scale: 'major' }), 60, 'C bleibt C');
  eq(snapToScale(61, { root: 0, scale: 'major' }), 60, 'C# rutscht auf C');
  eq(snapToScale(62, { root: 0, scale: 'major' }), 62, 'D bleibt D');
  eq(snapToScale(66, { root: 0, scale: 'major' }), 65, 'F# rutscht auf F');
  eq(snapToScale(0, { root: 0, scale: 'major' }), 0, 'Grenze unten');
  eq(snapToScale(127, { root: 0, scale: 'major' }), 127, 'Grenze oben');
  eq(snapToScale(61, { root: 2, scale: 'major' }), 61, 'mit D als Grundton ist C# erlaubt');
  eq(snapToScale(61, { root: 0, scale: 'quatsch' }), 61, 'unbekannte Skala ändert nichts');
});

test('chordNotes: Akkordtöne passend zum Typ, optional auf Tonleiter geschnappt', () => {
  eq(chordNotes(60, { type: 'maj' }), [60, 64, 67]);
  eq(chordNotes(60, { type: 'min' }), [60, 63, 67]);
  eq(chordNotes(60, { type: 'maj7' }), [60, 64, 67, 71]);
  eq(chordNotes(60, { type: 'sus4' }), [60, 65, 67]);
  eq(chordNotes(60, { type: 'pow5' }), [60, 67]);
  eq(chordNotes(60, { type: 'min7' }), [60, 63, 67, 70]);
  eq(chordNotes(200, { type: 'maj' }), [127, 127, 127], 'wird auf 127 geklemmt');
  eq(chordNotes(60, { type: 'unbekannt' }), [60, 63, 67], 'unbekannter Typ fällt auf Moll zurück');
  const snapped = chordNotes(60, { type: 'minor', scale: 'major', scaleRoot: 0 });
  eq(snapped, [60, 62, 67], 'Moll-Dreiklang auf C-Dur geschnappt: C, D, G');
  for (const n of snapped) eq(snapToScale(n, { root: 0, scale: 'major' }), n, 'alle Töne in C-Dur');
});

/* --------------------------------------------------------------------- Arp */

test('arpSequence: up läuft aufsteigend über die gedrückten Noten', () => {
  const seq = arpSequence({ held: [64, 60, 67], from: 0, to: 480, arp: { mode: 'up', rate: '1/16', gate: 0.5, octaves: 1 } });
  eq(seq.map((s) => s.note), [60, 64, 67, 60], 'sortiert aufsteigend, läuft weiter');
  eq(seq.map((s) => s.tick), [0, 120, 240, 360]);
  eq(seq[0].dur, 60, 'Gate 0.5 von 120 Ticks');
  eq(seq.length, 4);
});

test('arpSequence: down, updown und Oktavbereich', () => {
  const down = arpSequence({ held: [60, 64, 67], from: 0, to: 360, arp: { mode: 'down', rate: '1/16', octaves: 1 } });
  eq(down.map((s) => s.note), [67, 64, 60]);

  const updown = arpSequence({ held: [60, 64, 67], from: 0, to: 600, arp: { mode: 'updown', rate: '1/16', octaves: 1 } });
  eq(updown.map((s) => s.note), [60, 64, 67, 64, 60]);

  const oct = arpSequence({ held: [60, 64], from: 0, to: 480, arp: { mode: 'up', rate: '1/16', octaves: 2 } });
  eq(oct.map((s) => s.note), [60, 64, 72, 76], 'zweite Oktave = +12');
});

test('arpSequence: asplayed behält die Anschlagreihenfolge, random ist deterministisch mit rand', () => {
  const asplayed = arpSequence({ held: [67, 60, 64], from: 0, to: 360, arp: { mode: 'asplayed', rate: '1/16' } });
  eq(asplayed.map((s) => s.note), [67, 60, 64]);

  const seq1 = arpSequence({ held: [60, 62, 64, 65], from: 0, to: 480, arp: { mode: 'random', rate: '1/16' }, rand: () => 0.42 });
  const seq2 = arpSequence({ held: [60, 62, 64, 65], from: 0, to: 480, arp: { mode: 'random', rate: '1/16' }, rand: () => 0.42 });
  eq(seq1, seq2, 'gleiche Zufallsquelle ⇒ gleiche Folge');
  for (const s of seq1) assert([60, 62, 64, 65].includes(s.note), 'nur gehaltene Noten');
  eq(seq1.length, 4);
});

test('arpSequence: leere Eingabe, gleiche Noten, Grenzen', () => {
  eq(arpSequence({ held: [], from: 0, to: 480 }), []);
  eq(arpSequence({ held: [60], from: 100, to: 100 }), [], 'leeres Fenster');
  const dup = arpSequence({ held: [60, 60, 64], from: 0, to: 240, arp: { rate: '1/16' } });
  eq(dup.map((s) => s.note), [60, 64], 'gleiche Noten zählen einmal');

  const clamped = arpSequence({
    held: [60],
    from: 0,
    to: 240,
    arp: { rate: '1/16', gate: 99, octaves: 99 },
  });
  assert(clamped.every((s) => s.dur <= 120), 'Gate-Schranke greift');
  const lowness = arpSequence({ held: [120], from: 0, to: 240, arp: { rate: '1/16', octaves: 3 } });
  assert(lowness.every((s) => s.note <= 127), 'Noten bleiben ≤ 127');
});

test('arpSequence: Raster beginnt am nächsten Rasterpunkt, Geschwindigkeit folgt rate', () => {
  eq(arpRateTicks('1/8'), 240);
  eq(arpRateTicks('1/16'), 120);
  eq(arpRateTicks('1/32'), 60);
  eq(arpRateTicks('quatsch'), 120, 'Fallback 1/16');
  const seq = arpSequence({ held: [60], from: 130, to: 400, arp: { rate: '1/16' } });
  eq(seq[0].tick, 240, 'erster Punkt ≥ from');
  eq(seq.map((s) => s.tick), [240, 360]);
  eq(ARP_RATES.length, 3);
  eq(ARP_MODES.length, 5);
  eq(ARP_DEFAULTS.enabled, false);
  eq(ARP_LIMITS.maxHeld, 16);
});

/* -------------------------------------------------------------- MIDI-Ausgang */

test('MIDI-Bytes: Note an/aus, CC, Clock, Start/Stop', () => {
  eq([...encodeNoteOn(0, 60, 100)], [0x90, 60, 100]);
  eq([...encodeNoteOn(4, 64, 127)], [0x94, 64, 127]);
  eq([...encodeNoteOff(0, 60)], [0x80, 60, 0]);
  eq([...encodeNoteOff(9, 36, 64)], [0x89, 36, 64], 'Release-Velocity');
  eq([...encodeControlChange(2, 74, 127)], [0xb2, 74, 127]);
  eq([...encodeClock()], [MIDI_CLOCK]);
  eq([...encodeStart()], [MIDI_START]);
  eq([...encodeStop()], [MIDI_STOP]);
  /* Klemmen und Kanalgrenze */
  eq([...encodeNoteOn(15, 200, 999)], [0x9f, 127, 127]);
  eq([...encodeNoteOn(-3, -1, -5)], [0x90, 0, 0]);
});

test('MIDI-Ausgang: Gerät wählen, senden, ohne Gerät sauber false', () => {
  const sent = [];
  const ports = [
    { id: 'a', name: 'Nektar Impact', send: (bytes) => sent.push({ port: 'a', bytes: [...bytes] }) },
    { id: 'b', name: 'Tastatur', send: (bytes) => sent.push({ port: 'b', bytes: [...bytes] }) },
  ];
  const out = createMidiOutput({ getPorts: () => ports });
  eq(out.list().map((p) => p.name), ['Nektar Impact', 'Tastatur']);
  eq(out.port, null, 'anfangs kein Gerät');
  eq(out.select('a'), true);
  eq(out.port.name, 'Nektar Impact');
  eq(out.select('gibtsnicht'), false);
  eq(out.port.name, 'Nektar Impact', 'unbekannte Auswahl ändert nichts');

  eq(out.noteOn(60, 0.8, 1), true);
  eq(out.noteOn(61, 0.8, 1), true);
  eq(out.noteOff(61, 1), true);
  eq(out.cc(74, 0.5, 0), true);
  eq(out.clock(), true);
  eq(out.start(), true);
  eq(out.stop(), true);
  eq(sent.length, 7);
  eq(sent[0], { port: 'a', bytes: [0x91, 60, 102] }, 'Kanal 2 (0x91), Velocity 0.8 → 102');
  eq(sent[2].bytes, [0x81, 61, 0]);
  eq(sent[3].bytes, [0xb0, 74, 64]);
  eq(sent[4].bytes, [MIDI_CLOCK]);
  eq(sent[5].bytes, [MIDI_START]);
  eq(sent[6].bytes, [MIDI_STOP]);

  /* Alles aus sendet Note-Off für klingende Noten. */
  sent.length = 0;
  out.panic();
  eq(sent.length, 1, 'nur 60 war noch offen (61 wurde per noteOff geschlossen)');
  assert(sent.every((s) => s.bytes[0] === 0x80), 'nur Note-Off');

  /* Kein Port ⇒ nichts passiert, kein Fehler. */
  const none = createMidiOutput({ getPorts: () => [] });
  eq(none.select('a'), false);
  eq(none.noteOn(60), false);
  eq(none.clock(), false);
  eq(none.isOpen, false);

  /* Gerät ohne send-Methode wird nicht gewählt. */
  const broken = createMidiOutput({ getPorts: () => [{ id: 'x', name: 'kaputt' }] });
  eq(broken.select('x'), false, 'Port ohne send() ist unbrauchbar');
});
