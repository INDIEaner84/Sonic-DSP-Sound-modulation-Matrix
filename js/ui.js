/* Sonic DSP — UI Bausteine
 * Knobs, Segment-Schalter, Mod-Wheel, Modulationsmatrix, Keyboard, Scope.
 */

import { SOURCES, DESTS, clamp, DRUM_KIT } from './state.js';
import { INSTRUMENTS } from './project.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const KNOB_ARC = 'M 11.272 36.728 A 18 18 0 1 1 36.728 36.728';
const KNOB_ARC_LEN = 18 * ((270 * Math.PI) / 180);

/* ------------------------------------------------------------- Formatierung */

export const fmt = {
  hz: (v) => (v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : Math.round(v) + ' Hz'),
  sec: (v) => (v < 1 ? Math.round(v * 1000) + ' ms' : v.toFixed(2) + ' s'),
  pct: (v) => Math.round(v * 100) + ' %',
  cents: (v) => (v > 0 ? '+' : '') + Math.round(v) + ' ct',
  oct: (v) => (v > 0 ? '+' : '') + v + ' OCT',
  rate: (v) => (v < 1 ? v.toFixed(2) : v.toFixed(1)) + ' Hz',
  num: (v) => String(Math.round(v * 10) / 10),
};

/* ---------------------------------------------------------------- SVG-Helfer */

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) el.setAttribute(k, String(attrs[k]));
  return el;
}

/* -------------------------------------------------------------------- Knobs */

export function createKnob(parent, o) {
  const opts = {
    min: 0,
    max: 1,
    step: 0,
    curve: 'lin',
    format: (v) => String(v),
    sensitivity: 170,
    ...o,
  };

  const wrap = document.createElement('div');
  wrap.className = 'knob-wrap';

  const knob = document.createElement('div');
  knob.className = 'knob';
  knob.tabIndex = 0;
  knob.setAttribute('role', 'slider');
  knob.setAttribute('aria-label', opts.label || '');
  knob.setAttribute('aria-valuemin', String(opts.min));
  knob.setAttribute('aria-valuemax', String(opts.max));

  const svg = svgEl('svg', { viewBox: '0 0 48 48', 'aria-hidden': 'true' });
  const track = svgEl('path', { d: KNOB_ARC, class: 'k-track' });
  const fill = svgEl('path', { d: KNOB_ARC, class: 'k-fill' });
  fill.style.strokeDasharray = String(KNOB_ARC_LEN);
  const cap = svgEl('circle', { cx: 24, cy: 24, r: 13, class: 'k-cap' });
  const needle = svgEl('line', { x1: 24, y1: 24, x2: 24, y2: 11.5, class: 'k-needle' });
  const dot = svgEl('circle', { cx: 24, cy: 24, r: 1.8, class: 'k-dot' });
  svg.append(track, fill, cap, needle, dot);

  const valueEl = document.createElement('div');
  valueEl.className = 'k-value';

  knob.appendChild(svg);
  wrap.appendChild(knob);
  wrap.appendChild(valueEl);

  if (opts.label) {
    const labelEl = document.createElement('div');
    labelEl.className = 'k-label';
    labelEl.textContent = opts.label;
    wrap.appendChild(labelEl);
  }

  let value = clamp(opts.value != null ? opts.value : opts.min, opts.min, opts.max);

  const toNorm = (v) =>
    opts.curve === 'log'
      ? Math.log(Math.max(v, opts.min) / opts.min) / Math.log(opts.max / opts.min)
      : (v - opts.min) / (opts.max - opts.min);

  const fromNorm = (n) => {
    let v = opts.curve === 'log' ? opts.min * Math.pow(opts.max / opts.min, n) : opts.min + (opts.max - opts.min) * n;
    if (opts.step) v = Math.round(v / opts.step) * opts.step;
    return clamp(v, opts.min, opts.max);
  };

  function render() {
    const n = clamp(toNorm(value), 0, 1);
    fill.style.strokeDashoffset = String(KNOB_ARC_LEN * (1 - n));
    needle.setAttribute('transform', `rotate(${-135 + 270 * n} 24 24)`);
    valueEl.textContent = opts.format(value);
    knob.setAttribute('aria-valuenow', String(Math.round(value * 1000) / 1000));
  }

  function commit() {
    render();
    if (opts.onChange) opts.onChange(value);
  }

  function setValue(v, silent = false) {
    const nv = clamp(Number(v) || 0, opts.min, opts.max);
    if (opts.step) {
      const snapped = clamp(Math.round(nv / opts.step) * opts.step, opts.min, opts.max);
      value = snapped;
    } else {
      value = nv;
    }
    if (silent) render();
    else commit();
  }

  /* Drag */
  knob.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    knob.focus();
    knob.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startN = clamp(toNorm(value), 0, 1);
    knob.classList.add('dragging');

    let dragTouched = false;
    const onMove = (ev) => {
      const fine = ev.shiftKey ? 0.22 : 1;
      const n = clamp(startN - ((ev.clientY - startY) / opts.sensitivity) * fine, 0, 1);
      const nv = fromNorm(n);
      if (nv !== value) {
        if (!dragTouched) {
          dragTouched = true;
          if (opts.onBefore) opts.onBefore();
        }
        value = nv;
        commit();
      }
    };
    const onUp = () => {
      knob.classList.remove('dragging');
      knob.removeEventListener('pointermove', onMove);
      knob.removeEventListener('pointerup', onUp);
      knob.removeEventListener('pointercancel', onUp);
    };
    knob.addEventListener('pointermove', onMove);
    knob.addEventListener('pointerup', onUp);
    knob.addEventListener('pointercancel', onUp);
  });

  knob.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const dir = e.deltaY > 0 ? -1 : 1;
      const n = clamp(toNorm(value) + dir * (e.shiftKey ? 0.004 : 0.02), 0, 1);
      if (opts.onBefore) opts.onBefore();
      value = fromNorm(n);
      commit();
    },
    { passive: false }
  );

  knob.addEventListener('keydown', (e) => {
    const big = e.shiftKey ? 0.1 : 0.02;
    let n = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') n = clamp(toNorm(value) + big, 0, 1);
    if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') n = clamp(toNorm(value) - big, 0, 1);
    if (e.key === 'Home') n = 0;
    if (e.key === 'End') n = 1;
    if (n !== null) {
      e.preventDefault();
      if (opts.onBefore) opts.onBefore();
      value = fromNorm(n);
      commit();
    }
  });

  knob.addEventListener('dblclick', () => {
    const def = opts.def != null ? opts.def : opts.value;
    if (def != null) {
      if (opts.onBefore) opts.onBefore();
      value = clamp(def, opts.min, opts.max);
      commit();
    }
  });

  parent.appendChild(wrap);
  render();

  return {
    el: wrap,
    get value() {
      return value;
    },
    set: (v, silent = true) => setValue(v, silent),
  };
}

/* -------------------------------------------------------- Segment-Schalter */

export function createSeg(parent, { options, value, onChange }) {
  const root = document.createElement('div');
  root.className = 'seg';
  let current = value;

  const buttons = options.map((opt) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'seg-btn';
    b.textContent = opt.label;
    b.title = opt.v;
    if (opt.v === current) b.classList.add('on');
    b.addEventListener('click', () => {
      current = opt.v;
      buttons.forEach((x) => x.classList.toggle('on', x === b));
      if (onChange) onChange(current);
    });
    root.appendChild(b);
    return b;
  });

  parent.appendChild(root);

  return {
    el: root,
    get value() {
      return current;
    },
    set(v) {
      current = v;
      buttons.forEach((b, i) => b.classList.toggle('on', options[i].v === v));
    },
  };
}

/* ---------------------------------------------------------------- Mod-Wheel */

export function createWheel(root, { value = 0, onChange }) {
  root.tabIndex = 0;
  root.setAttribute('role', 'slider');
  root.setAttribute('aria-label', 'Mod Wheel');
  root.setAttribute('aria-valuemin', '0');
  root.setAttribute('aria-valuemax', '1');
  const fill = root.querySelector('.wheel-fill');
  const handle = root.querySelector('.wheel-handle');
  let v = clamp(value, 0, 1);

  function render() {
    root.style.setProperty('--v', String(v));
    if (fill) fill.style.height = v * 100 + '%';
    if (handle) handle.style.bottom = `calc(${v * 100}% - 7px)`;
    root.setAttribute('aria-valuenow', v.toFixed(2));
  }

  function set(nv, fire = true) {
    v = clamp(nv, 0, 1);
    render();
    if (fire && onChange) onChange(v);
  }

  root.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    root.focus();
    root.setPointerCapture(e.pointerId);
    const rect = root.getBoundingClientRect();
    set(1 - (e.clientY - rect.top) / rect.height);
    const onMove = (ev) => {
      const r = root.getBoundingClientRect();
      set(1 - (ev.clientY - r.top) / r.height);
    };
    const onUp = () => {
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerup', onUp);
      root.removeEventListener('pointercancel', onUp);
    };
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
  });

  root.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      set(v + (e.deltaY > 0 ? -0.05 : 0.05));
    },
    { passive: false }
  );

  root.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      set(v + 0.05);
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      set(v - 0.05);
    }
  });

  root.addEventListener('dblclick', () => set(0));

  render();
  return { el: root, set: (nv) => set(nv, false), get value() { return v; } };
}

/* ------------------------------------------------------- Modulationsmatrix */

export function createMatrix(root, { getPatch, onChange, beforeChange }) {
  root.innerHTML = '';
  const grid = document.createElement('div');
  grid.className = 'mx';
  grid.style.gridTemplateColumns = '108px repeat(' + DESTS.length + ', minmax(40px, 1fr))';

  const corner = document.createElement('div');
  corner.className = 'mx-corner';
  corner.innerHTML = '<span>SRC</span><span class="mx-corner-dest">DEST →</span>';
  grid.appendChild(corner);

  const destMeters = {};
  const destHeads = {};
  for (const d of DESTS) {
    const h = document.createElement('div');
    h.className = 'mx-dest';
    h.dataset.dest = d.id;
    const label = document.createElement('span');
    label.className = 'mx-dest-label';
    label.textContent = d.label;
    const led = document.createElement('i');
    led.className = 'mx-led';
    h.append(led, label);
    grid.appendChild(h);
    destMeters[d.id] = led;
    destHeads[d.id] = h;
  }

  const srcLeds = {};
  const srcHeads = {};
  const cells = [];

  for (const s of SOURCES) {
    const label = document.createElement('div');
    label.className = 'mx-src';
    label.dataset.src = s.id;
    label.style.setProperty('--c', s.color);
    const led = document.createElement('i');
    led.className = 'mx-src-led';
    const text = document.createElement('span');
    text.textContent = s.label;
    label.append(led, text);
    grid.appendChild(label);
    srcLeds[s.id] = led;
    srcHeads[s.id] = label;

    for (const d of DESTS) {
      const key = `${s.id}:${d.id}`;
      const cell = document.createElement('div');
      cell.className = 'mx-cell';
      cell.dataset.src = s.id;
      cell.dataset.dest = d.id;
      cell.dataset.key = key;
      cell.tabIndex = 0;
      cell.setAttribute('role', 'spinbutton');
      cell.setAttribute('aria-label', `${s.label} → ${d.label}`);
      cell.style.setProperty('--c', s.color);

      const val = document.createElement('span');
      val.className = 'mx-val';
      const bar = document.createElement('span');
      bar.className = 'mx-bar';
      const barFill = document.createElement('i');
      bar.appendChild(barFill);
      const glow = document.createElement('i');
      glow.className = 'mx-glow';

      cell.append(val, bar, glow);
      grid.appendChild(cell);

      const cellRef = { el: cell, val, barFill, glow, src: s.id, dest: d.id, key };
      cells.push(cellRef);

      const readAmount = () => {
        const patch = getPatch();
        const a = patch && patch.matrix ? patch.matrix[key] : 0;
        return typeof a === 'number' ? a : 0;
      };

      const paint = () => {
        const a = readAmount();
        const n = clamp(a / 100, -1, 1);
        val.textContent = a === 0 ? '·' : (a > 0 ? '+' : '') + Math.round(a);
        cell.classList.toggle('neg', a < 0);
        cell.classList.toggle('pos', a > 0);
        if (a >= 0) {
          barFill.style.left = '50%';
          barFill.style.width = n * 50 + '%';
        } else {
          barFill.style.left = 50 + n * 50 + '%';
          barFill.style.width = -n * 50 + '%';
        }
        cell.setAttribute('aria-valuenow', String(Math.round(a)));
      };
      cellRef.paint = paint;

      const write = (a) => {
        const nv = clamp(Math.round(a), -100, 100);
        const patch = getPatch();
        if (patch) patch.matrix[key] = nv;
        paint();
        if (onChange) onChange(key, nv);
      };

      cell.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        cell.focus();
        cell.setPointerCapture(e.pointerId);
        const startY = e.clientY;
        const startA = readAmount();
        cell.classList.add('dragging');
        let touched = false;

        const onMove = (ev) => {
          const fine = ev.shiftKey ? 0.2 : 1;
          const a = clamp(startA - (ev.clientY - startY) * 0.9 * fine, -100, 100);
          if (!touched && Math.abs(ev.clientY - startY) > 1) {
            touched = true;
            if (beforeChange) beforeChange();
          }
          write(a);
        };
        const onUp = () => {
          cell.classList.remove('dragging');
          cell.removeEventListener('pointermove', onMove);
          cell.removeEventListener('pointerup', onUp);
          cell.removeEventListener('pointercancel', onUp);
        };
        cell.addEventListener('pointermove', onMove);
        cell.addEventListener('pointerup', onUp);
        cell.addEventListener('pointercancel', onUp);
      });

      cell.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const step = e.shiftKey ? 1 : 5;
          write(readAmount() + (e.deltaY > 0 ? -step : step));
        },
        { passive: false }
      );

      cell.addEventListener('dblclick', () => write(0));

      cell.addEventListener('keydown', (e) => {
        const step = e.shiftKey ? 1 : 5;
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          write(readAmount() + step);
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          write(readAmount() - step);
        } else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
          e.preventDefault();
          write(0);
        }
      });

      cell.addEventListener('mouseenter', () => {
        cells.forEach((c) => {
          c.el.classList.toggle('hl', c.src === s.id || c.dest === d.id);
        });
        srcHeads[s.id].classList.add('hl');
        destHeads[d.id].classList.add('hl');
      });
      cell.addEventListener('mouseleave', () => {
        cells.forEach((c) => c.el.classList.remove('hl'));
        Object.values(srcHeads).forEach((h) => h.classList.remove('hl'));
        Object.values(destHeads).forEach((h) => h.classList.remove('hl'));
      });

      paint();
    }
  }

  root.appendChild(grid);

  return {
    el: grid,
    refresh() {
      cells.forEach((c) => c.paint());
    },
    setActivity(src, sums) {
      if (!src) return;
      const patch = getPatch();
      for (const c of cells) {
        const a = (patch && patch.matrix[c.key]) || 0;
        if (!a) {
          if (c.glow.style.opacity !== '0') c.glow.style.opacity = '0';
          continue;
        }
        const intensity = Math.min(1, Math.abs((src[c.src] || 0) * (a / 100)));
        c.glow.style.opacity = String(intensity);
        c.glow.style.transform = `scaleX(${Math.max(0.04, intensity)})`;
      }
      for (const d of DESTS) {
        const v = sums ? Math.abs(sums[d.id] || 0) : 0;
        destMeters[d.id].style.transform = `scaleY(${Math.min(1, v)})`;
        destMeters[d.id].style.opacity = String(0.15 + Math.min(1, v) * 0.85);
      }
      for (const s of SOURCES) {
        const v = Math.abs(src[s.id] || 0);
        srcLeds[s.id].style.transform = `scaleX(${Math.max(0.12, Math.min(1, v))})`;
        srcLeds[s.id].style.opacity = String(0.2 + Math.min(1, v) * 0.8);
      }
    },
  };
}

/* ---------------------------------------------------------------- Keyboard */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const WHITE_SEMIS = [0, 2, 4, 5, 7, 9, 11];
const BLACK_OFFSETS = [
  { semi: 1, after: 0 },
  { semi: 3, after: 1 },
  { semi: 6, after: 3 },
  { semi: 8, after: 4 },
  { semi: 10, after: 5 },
];

export function noteName(n) {
  return NOTE_NAMES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
}

export function createKeyboard(root, { base = 48, octaves = 2, onNoteOn, onNoteOff }) {
  let start = base;
  const held = new Map(); // pointerId -> note

  function press(note, el, velocity) {
    if (el) el.classList.add('active');
    if (onNoteOn) onNoteOn(note, velocity);
  }
  function lift(note, el) {
    if (el) el.classList.remove('active');
    if (onNoteOff) onNoteOff(note);
  }

  function build() {
    root.innerHTML = '';
    const totalWhites = WHITE_SEMIS.length * octaves;
    const whiteWidth = 100 / totalWhites;
    const blackWidth = whiteWidth * 0.62;
    let whiteIndex = 0;

    for (let o = 0; o < octaves; o++) {
      for (const semi of WHITE_SEMIS) {
        const note = start + o * 12 + semi;
        const key = document.createElement('div');
        key.className = 'key white';
        key.dataset.note = String(note);
        if (semi === 0) {
          const name = document.createElement('span');
          name.className = 'key-name';
          name.textContent = noteName(note);
          key.appendChild(name);
        }
        root.appendChild(key);
        whiteIndex++;
      }
    }

    whiteIndex = 0;
    for (let o = 0; o < octaves; o++) {
      for (const b of BLACK_OFFSETS) {
        const note = start + o * 12 + b.semi;
        const key = document.createElement('div');
        key.className = 'key black';
        key.dataset.note = String(note);
        key.style.left = (o * WHITE_SEMIS.length + b.after + 1) * whiteWidth - blackWidth / 2 + '%';
        key.style.width = blackWidth + '%';
        root.appendChild(key);
      }
    }

    root.querySelectorAll('.key').forEach((key) => {
      const note = Number(key.dataset.note);
      key.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const rect = key.getBoundingClientRect();
        const velocity = clamp(0.35 + ((e.clientY - rect.top) / rect.height) * 0.65, 0.2, 1);
        key.setPointerCapture(e.pointerId);
        held.set(e.pointerId, note);
        key.classList.add('active');
        if (onNoteOn) onNoteOn(note, velocity);
      });
      const end = (e) => {
        if (held.has(e.pointerId)) {
          held.delete(e.pointerId);
          key.classList.remove('active');
          if (onNoteOff) onNoteOff(note);
        }
      };
      key.addEventListener('pointerup', end);
      key.addEventListener('pointercancel', end);
    });
  }

  build();

  return {
    setBase(nb) {
      start = nb;
      build();
    },
    get base() {
      return start;
    },
    pressExternal(note) {
      const el = root.querySelector(`.key[data-note="${note}"]`);
      if (el) el.classList.add('active');
    },
    releaseExternal(note) {
      const el = root.querySelector(`.key[data-note="${note}"]`);
      if (el) el.classList.remove('active');
    },
    releaseAll() {
      held.clear();
      root.querySelectorAll('.key.active').forEach((k) => k.classList.remove('active'));
    },
  };
}

/* ------------------------------------------------------------------- Scope */

export class Scope {
  constructor(canvas, { engine, meterFill, stateEl, dbEl }) {
    this.canvas = canvas;
    this.engine = engine;
    this.meterFill = meterFill;
    this.stateEl = stateEl;
    this.dbEl = dbEl;
    this.g = canvas.getContext('2d');
    this.buf = new Float32Array(2048);
    this.dpr = 1;
    this.resize();
    if (window.ResizeObserver) {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    this.w = Math.max(2, Math.round(rect.width));
    this.h = Math.max(2, Math.round(rect.height));
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw() {
    const g = this.g;
    const w = this.w;
    const h = this.h;
    g.clearRect(0, 0, w, h);

    /* Raster */
    g.strokeStyle = 'rgba(150, 175, 205, 0.09)';
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < 8; i++) {
      const x = Math.round((w * i) / 8) + 0.5;
      g.moveTo(x, 0);
      g.lineTo(x, h);
    }
    for (let j = 1; j < 4; j++) {
      const y = Math.round((h * j) / 4) + 0.5;
      g.moveTo(0, y);
      g.lineTo(w, y);
    }
    g.stroke();

    g.strokeStyle = 'rgba(150, 175, 205, 0.18)';
    g.beginPath();
    g.moveTo(0, h / 2 + 0.5);
    g.lineTo(w, h / 2 + 0.5);
    g.stroke();

    const an = this.engine.analyser;
    if (!an) {
      g.fillStyle = 'rgba(127, 140, 156, 0.45)';
      g.font = '600 11px ui-monospace, Menlo, monospace';
      g.textAlign = 'left';
      g.fillText('AUDIO OFF — START DRÜCKEN', 10, h / 2 - 8);
      if (this.stateEl) this.stateEl.textContent = 'AUDIO OFF';
      if (this.dbEl) this.dbEl.textContent = '−∞ dB';
      if (this.meterFill) this.meterFill.style.width = '0%';
      return;
    }

    if (this.buf.length !== an.fftSize) this.buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(this.buf);
    const buf = this.buf;

    let rms = 0;
    for (let i = 0; i < buf.length; i++) rms += buf[i] * buf[i];
    rms = Math.sqrt(rms / buf.length);

    /* Trigger-Suche für stabiles Bild */
    let startIdx = 0;
    const searchEnd = Math.floor(buf.length * 0.4);
    for (let i = 1; i < searchEnd; i++) {
      if (buf[i - 1] <= 0 && buf[i] > 0) {
        startIdx = i;
        break;
      }
    }
    const span = Math.floor(buf.length * 0.55);

    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, '#ff7a29');
    grad.addColorStop(0.5, '#ffb245');
    grad.addColorStop(1, '#54d7c7');
    g.strokeStyle = grad;
    g.lineWidth = 1.7;
    g.lineJoin = 'round';
    g.shadowColor = 'rgba(255, 178, 69, 0.45)';
    g.shadowBlur = 10;
    g.beginPath();
    for (let i = 0; i < span; i++) {
      const v = buf[startIdx + i] || 0;
      const x = (i / (span - 1)) * w;
      const y = h / 2 - v * (h * 0.46);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    g.shadowBlur = 0;

    const db = rms > 0.00001 ? 20 * Math.log10(rms) : -Infinity;
    const norm = clamp((db + 54) / 54, 0, 1);
    if (this.meterFill) this.meterFill.style.width = Math.round(norm * 100) + '%';
    if (this.dbEl) this.dbEl.textContent = db === -Infinity ? '−∞ dB' : db.toFixed(1) + ' dB';
    if (this.stateEl) {
      this.stateEl.textContent = rms > 0.002 ? 'SIGNAL' : 'IDLE';
    }
  }
}

/* -------------------------------------------------------------- LFO-Preview */

const shapeAt = (shape, p) => {
  switch (shape) {
    case 'sine':
      return Math.sin(p * Math.PI * 2);
    case 'tri':
      return 1 - 4 * Math.abs(((p + 0.25) % 1) - 0.5);
    case 'saw':
      return 2 * p - 1;
    case 'square':
      return p < 0.5 ? 1 : -1;
    case 'random':
      return p < 0.5 ? 0.55 : -0.55;
    default:
      return 0;
  }
};

export class LfoPreview {
  constructor(canvas, engine, which, color, getPatch) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.engine = engine;
    this.which = which;
    this.color = color;
    this.getPatch = getPatch || (() => null);
    this.w = 1;
    this.h = 1;
    this.dpr = 1;
    this.resize();
    if (window.ResizeObserver) {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    this.w = Math.max(2, rect.width);
    this.h = Math.max(2, rect.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw() {
    const g = this.g;
    const w = this.w;
    const h = this.h;
    const is1 = this.which === 'lfo1';
    const patch = this.getPatch();
    const shape = is1 ? (patch ? patch.lfo1.shape : 'sine') : (patch ? patch.lfo2.shape : 'tri');
    const phase = is1 ? this.engine.lfo1.phase : this.engine.lfo2.phase;
    const rate = is1 ? this.engine.lfoRate.lfo1 : this.engine.lfoRate.lfo2;

    g.clearRect(0, 0, w, h);
    g.strokeStyle = 'rgba(150, 175, 205, 0.16)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(0, h / 2 + 0.5);
    g.lineTo(w, h / 2 + 0.5);
    g.stroke();

    const cycles = 2;
    const points = 120;
    g.beginPath();
    for (let i = 0; i <= points; i++) {
      const p = (i / points) * cycles;
      const v = shapeAt(shape, p % 1);
      const x = (i / points) * w;
      const y = h / 2 - v * (h * 0.4);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.strokeStyle = this.color;
    g.globalAlpha = 0.55;
    g.lineWidth = 1.4;
    g.stroke();
    g.globalAlpha = 1;

    const px = (phase % 1) * (w / cycles);
    const pv = shapeAt(shape, phase % 1);
    const py = h / 2 - pv * (h * 0.4);
    g.beginPath();
    g.arc(px, py, 3, 0, Math.PI * 2);
    g.fillStyle = this.color;
    g.shadowColor = this.color;
    g.shadowBlur = 8;
    g.fill();
    g.shadowBlur = 0;

    g.fillStyle = 'rgba(200, 215, 230, 0.7)';
    g.font = '600 9px ui-monospace, Menlo, monospace';
    g.textAlign = 'right';
    g.fillText(rate < 10 ? rate.toFixed(2) + ' Hz' : Math.round(rate) + ' Hz', w - 2, 10);
  }
}

/* ------------------------------------------------------------- Mini-Slider */

export function createSlider(parent, { label = '', min = 0, max = 1, value = 0, format = (v) => String(v), onChange }) {
  const wrap = document.createElement('div');
  wrap.className = 'slider-wrap';

  const top = document.createElement('div');
  top.className = 'slider-top';
  const lab = document.createElement('span');
  lab.className = 'slider-label';
  lab.textContent = label;
  const val = document.createElement('span');
  val.className = 'slider-val';
  top.append(lab, val);

  const slider = document.createElement('div');
  slider.className = 'slider';
  slider.tabIndex = 0;
  slider.setAttribute('role', 'slider');
  slider.setAttribute('aria-label', label);
  const fill = document.createElement('div');
  fill.className = 'slider-fill';
  const handle = document.createElement('div');
  handle.className = 'slider-handle';
  slider.append(fill, handle);

  wrap.append(top, slider);
  parent.appendChild(wrap);

  let v = clamp(value, min, max);

  function render() {
    const n = (v - min) / (max - min || 1);
    fill.style.width = n * 100 + '%';
    handle.style.left = `calc(${n * 100}% - 5px)`;
    val.textContent = format(v);
    slider.setAttribute('aria-valuenow', String(v));
  }

  function set(nv, fire = true) {
    v = clamp(nv, min, max);
    render();
    if (fire && onChange) onChange(v);
  }

  function fromClientX(clientX) {
    const r = slider.getBoundingClientRect();
    return min + ((clientX - r.left) / (r.width || 1)) * (max - min);
  }

  slider.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    slider.focus();
    slider.setPointerCapture(e.pointerId);
    set(fromClientX(e.clientX));
    const onMove = (ev) => set(fromClientX(ev.clientX));
    const onUp = () => {
      slider.removeEventListener('pointermove', onMove);
      slider.removeEventListener('pointerup', onUp);
      slider.removeEventListener('pointercancel', onUp);
    };
    slider.addEventListener('pointermove', onMove);
    slider.addEventListener('pointerup', onUp);
    slider.addEventListener('pointercancel', onUp);
  });

  slider.addEventListener('keydown', (e) => {
    const step = (max - min) / 20;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      set(v + step);
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      set(v - step);
    }
  });

  slider.addEventListener('dblclick', () => set(min));

  render();
  return { el: wrap, set: (nv) => set(nv, false), get value() { return v; } };
}

/* ------------------------------------------------------------- Loop-Leiste */

const TAKE_COLORS = ['#ffb245', '#54d7c7', '#a98bff', '#7bd88f', '#ff7a9c', '#8ab4ff'];

export class ClipStrip {
  constructor(canvas, { clock, getClip, badgeEl }) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.clock = clock;
    this.getClip = getClip;
    this.badgeEl = badgeEl;
    this._badge = '';
    this.dpr = 1;
    this.resize();
    if (window.ResizeObserver) {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    this.w = Math.max(2, Math.round(rect.width));
    this.h = Math.max(2, Math.round(rect.height));
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw() {
    const g = this.g;
    const w = this.w;
    const h = this.h;
    const clock = this.clock;
    const bars = clock.bars;

    g.clearRect(0, 0, w, h);

    /* Hintergrund + Takt-Raster */
    g.fillStyle = 'rgba(8, 11, 15, 0.72)';
    g.fillRect(0, 0, w, h);

    for (let b = 0; b <= bars * 4; b++) {
      const x = Math.round((b / (bars * 4)) * w) + 0.5;
      const isBar = b % 4 === 0;
      g.strokeStyle = isBar ? 'rgba(160, 185, 210, 0.22)' : 'rgba(160, 185, 210, 0.08)';
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, isBar ? 0 : h * 0.62);
      g.lineTo(x, h);
      g.stroke();
    }

    const clip = this.getClip();
    const events = clip ? clip.events : [];
    const loopTicks = clock.loopTicks;

    if (!events.length) {
      g.fillStyle = 'rgba(127, 140, 156, 0.5)';
      g.font = '600 9px ui-monospace, Menlo, monospace';
      g.textAlign = 'left';
      g.fillText('REC DRÜCKEN → LOOP AUFNEHMEN', 10, h / 2 + 3);
    } else {
      let lo = 127;
      let hi = 0;
      for (const ev of events) {
        lo = Math.min(lo, ev.note);
        hi = Math.max(hi, ev.note);
      }
      if (hi - lo < 12) {
        const mid = (hi + lo) / 2;
        lo = Math.round(mid - 6);
        hi = Math.round(mid + 6);
      }
      lo -= 1;
      hi += 1;
      const padY = 4;
      const noteH = Math.max(2, Math.min(6, (h - padY * 2) / (hi - lo)));
      const takeIndex = new Map();
      clip.takes.forEach((t, i) => takeIndex.set(t.id, i));

      for (const ev of events) {
        const x = (ev.tick / loopTicks) * w;
        const nw = Math.max(2.5, (ev.dur / loopTicks) * w - 1);
        const y = padY + (1 - (ev.note - lo) / (hi - lo)) * (h - padY * 2 - noteH);
        const idx = takeIndex.get(ev.take) || 0;
        g.fillStyle = TAKE_COLORS[idx % TAKE_COLORS.length];
        g.globalAlpha = 0.85;
        g.fillRect(x, y, Math.min(nw, w - x), noteH);
      }
      g.globalAlpha = 1;
    }

    /* Playhead */
    const pos = clock.position();
    if (pos.running) {
      const x = Math.round(pos.phase * w) + 0.5;
      g.strokeStyle = pos.counting ? 'rgba(255, 178, 69, 0.5)' : 'rgba(255, 255, 255, 0.85)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, h);
      g.stroke();
      if (!pos.counting) {
        g.fillStyle = 'rgba(255, 255, 255, 0.9)';
        g.beginPath();
        g.moveTo(x - 3, 0);
        g.lineTo(x + 3, 0);
        g.lineTo(x, 4);
        g.closePath();
        g.fill();
      }
    }

    /* Aufnahme-Rahmen */
    if (clock.recording) {
      g.strokeStyle = 'rgba(255, 95, 109, 0.75)';
      g.lineWidth = 1.5;
      g.strokeRect(0.75, 0.75, w - 1.5, h - 1.5);
      g.fillStyle = 'rgba(255, 95, 109, 0.85)';
      g.beginPath();
      g.arc(w - 9, 9, 4, 0, Math.PI * 2);
      g.fill();
    }

    /* Badge */
    if (this.badgeEl) {
      const noteCount = clip ? clip.count : 0;
      const takeCount = clip ? clip.takeCount : 0;
      const text = clock.running
        ? pos.counting
          ? `COUNT-IN ${pos.countdown} · ${bars} Bars`
          : `${bars} Bars · ${noteCount} Noten · ${takeCount} Takes`
        : `${bars} Bars · ${noteCount} Noten${takeCount ? ` · ${takeCount} Takes` : ' · leer'}`;
      if (text !== this._badge) {
        this._badge = text;
        this.badgeEl.textContent = text;
      }
    }
  }
}

/* --------------------------------------------------------------- Spur-Liste */

/**
 * Spurenliste: Auswahl, Mute/Solo, Pegel, Umbenennen, Löschen (zweistufig).
 * Die Liste wird bei jeder Änderung neu aufgebaut – bei max. 8 Spuren günstig
 * und ohne inkrementelle Zustandssynchronisation.
 */
export function createTrackList(root, {
  getTracks,
  getActiveId,
  onSelect,
  onMute,
  onSolo,
  onGain,
  onSend,
  onDrive,
  onInstrument,
  getClipCount,
  onRename,
  onDelete,
}) {
  const list = document.createElement('div');
  list.className = 'tracks';
  root.appendChild(list);

  let pendingDeleteId = null;
  let pendingTimer = null;

  function clearPending() {
    pendingDeleteId = null;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  }

  function build() {
    clearPending();
    list.innerHTML = '';
    const tracks = getTracks();
    const activeId = getActiveId();

    tracks.forEach((track, index) => {
      const row = document.createElement('div');
      row.className = 'track-row' + (track.id === activeId ? ' active' : '');
      row.dataset.id = track.id;
      row.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button, input')) return;
        onSelect(track.id);
      });

      const idx = document.createElement('span');
      idx.className = 'track-index';
      idx.textContent = String(index + 1).padStart(2, '0');

      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'track-name';
      name.textContent = track.name;
      name.title = 'Doppelklick zum Umbenennen';
      name.addEventListener('dblclick', () => startRename(row, track, name));

      const patchName = document.createElement('span');
      patchName.className = 'track-patch';
      patchName.textContent = track.patchName || 'Init';

      const notes = document.createElement('span');
      notes.className = 'track-notes';
      const count = getClipCount ? getClipCount(track) : 0;
      notes.textContent = count ? `${count} ♪` : '–';

      const mute = document.createElement('button');
      mute.type = 'button';
      mute.className = 'track-btn mute' + (track.mute ? ' on' : '');
      mute.textContent = 'M';
      mute.title = 'Mute';
      mute.setAttribute('aria-pressed', String(!!track.mute));
      mute.addEventListener('click', () => onMute(track.id));

      const solo = document.createElement('button');
      solo.type = 'button';
      solo.className = 'track-btn solo' + (track.solo ? ' on' : '');
      solo.textContent = 'S';
      solo.title = 'Solo';
      solo.setAttribute('aria-pressed', String(!!track.solo));
      solo.addEventListener('click', () => onSolo(track.id));

      const gainWrap = document.createElement('div');
      gainWrap.className = 'track-gain';
      const gain = document.createElement('input');
      gain.type = 'range';
      gain.min = '0';
      gain.max = '1.5';
      gain.step = '0.01';
      gain.value = String(track.gain);
      gain.title = 'Spurpegel';
      gain.setAttribute('aria-label', `Pegel ${track.name}`);
      gain.addEventListener('input', () => onGain(track.id, Number(gain.value)));
      gainWrap.appendChild(gain);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'track-btn del';
      del.textContent = '×';
      del.title = 'Spur löschen (zweimal klicken)';
      del.addEventListener('click', () => {
        if (getTracks().length <= 1) {
          del.classList.add('shake');
          setTimeout(() => del.classList.remove('shake'), 400);
          return;
        }
        if (pendingDeleteId === track.id) {
          clearPending();
          onDelete(track.id);
          return;
        }
        clearPending();
        pendingDeleteId = track.id;
        del.classList.add('confirm');
        del.textContent = '?';
        pendingTimer = setTimeout(() => {
          pendingDeleteId = null;
          pendingTimer = null;
          del.classList.remove('confirm');
          del.textContent = '×';
        }, 2500);
      });

      const extras = document.createElement('div');
      extras.className = 'track-extras';

      const instrument = document.createElement('label');
      instrument.className = 'track-instrument';
      const instrumentLabel = document.createElement('span');
      instrumentLabel.textContent = 'INST';
      const instrumentSelect = document.createElement('select');
      instrumentSelect.className = 'mini-select track-instrument-select';
      instrumentSelect.setAttribute('aria-label', `Instrument ${track.name}`);
      INSTRUMENTS.forEach(({ id: value, label }) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        instrumentSelect.appendChild(option);
      });
      instrumentSelect.value = track.instrument || 'synth';
      instrumentSelect.addEventListener('change', () => onInstrument(track.id, instrumentSelect.value));
      instrument.append(instrumentLabel, instrumentSelect);

      const sends = document.createElement('div');
      sends.className = 'track-sends';
      [
        ['delay', 'DLY', 'Delay-Anteil'],
        ['reverb', 'REV', 'Reverb-Anteil'],
      ].forEach(([kind, tagText, title]) => {
        const wrap = document.createElement('label');
        wrap.className = 'track-send';
        const tag = document.createElement('span');
        tag.textContent = tagText;
        const input = document.createElement('input');
        input.type = 'range';
        input.min = '0';
        input.max = '1';
        input.step = '0.01';
        input.className = `track-send-input ${kind}`;
        input.value = String((track.sends && track.sends[kind]) || 0);
        input.title = title;
        input.setAttribute('aria-label', `${title} ${track.name}`);
        input.addEventListener('input', () => onSend(track.id, kind, Number(input.value)));
        wrap.append(tag, input);
        sends.appendChild(wrap);
      });

      const driveWrap = document.createElement('label');
      driveWrap.className = 'track-send';
      const driveTag = document.createElement('span');
      driveTag.textContent = 'DRV';
      const driveInput = document.createElement('input');
      driveInput.type = 'range';
      driveInput.min = '0';
      driveInput.max = '1';
      driveInput.step = '0.01';
      driveInput.className = 'track-send-input drive';
      driveInput.value = String((track.insert && track.insert.drive) || 0);
      driveInput.title = 'Drive (Insert-Sättigung)';
      driveInput.setAttribute('aria-label', `Drive ${track.name}`);
      driveInput.addEventListener('input', () => onDrive(track.id, Number(driveInput.value)));
      driveWrap.append(driveTag, driveInput);
      sends.appendChild(driveWrap);

      extras.append(instrument, sends);
      row.append(idx, name, patchName, notes, mute, solo, gainWrap, del, extras);
      list.appendChild(row);
    });
  }

  function startRename(row, track, button) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'track-name-input';
    input.value = track.name;
    input.maxLength = 24;
    button.replaceWith(input);
    input.focus();
    input.select();

    let done = false;
    const commit = (cancel = false) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      if (!cancel && value) onRename(track.id, value.slice(0, 24));
      else build();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') commit(false);
      if (e.key === 'Escape') commit(true);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => commit(false));
  }

  build();
  return { build, el: list };
}

/* -------------------------------------------------------------------- Pads */

/**
 * Pad-Raster für das Drum-Kit (8 Pads). Klick/Enter löst `onTrigger(note, label)` aus;
 * eingehende MIDI-Noten können über `flash(note)` dieselbe Optik zeigen.
 */
export function createPads(root, { onTrigger } = {}) {
  const grid = document.createElement('div');
  grid.className = 'pads';
  const buttons = new Map();

  for (const pad of DRUM_KIT) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pad';
    button.dataset.note = String(pad.note);
    button.setAttribute('aria-label', `${pad.label} (Note ${pad.note})`);
    const label = document.createElement('span');
    label.className = 'pad-label';
    label.textContent = pad.label;
    const num = document.createElement('span');
    num.className = 'pad-note';
    num.textContent = String(pad.note);
    button.append(label, num);
    button.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      trigger(pad.note);
    });
    buttons.set(pad.note, button);
    grid.appendChild(button);
  }

  function trigger(note) {
    const button = buttons.get(note) || [...buttons.values()][0];
    if (button) flash(note, button);
    if (onTrigger) onTrigger(note);
  }

  function flash(note, element) {
    const button = element || buttons.get(note);
    if (!button) return;
    button.classList.add('hit');
    setTimeout(() => button.classList.remove('hit'), 110);
  }

  root.appendChild(grid);
  return {
    el: grid,
    trigger,
    flash: (note) => flash(note),
    /** Pad-Optik an das Instrument der aktiven Spur anpassen. */
    setInstrument(instrument) {
      grid.dataset.instrument = instrument || 'synth';
    },
  };
}

/* ----------------------------------------------------------- Noten-Editor */

/**
 * Noten-Editor (Mini-Piano-Roll) für den Clip der aktiven Spur.
 *
 * Operationen sind rein auf Events bezogen und werden über Callbacks an die App
 * gemeldet — der Editor kennt weder Projekt noch Audio:
 *   onChange({ type: 'add'|'move'|'resize'|'remove', event?, ... })
 *
 * Bedienung:
 *   leerer Platz + Ziehen   → neue Note (Dauer aus der Ziehweite)
 *   Note greifen (Mitte)    → verschieben (Tick + Tonhöhe)
 *   Note rechte Kante       → verlängern/verkürzen
 *   Note rechtsklick        → löschen
 *   Rad über Velocity-Slot  → Velocity der Note (nach Auswahl)
 */
export function createNoteEditor(root, { getClip, getLoopTicks, getStep, onEdit, onChange } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'ne';
  const canvas = document.createElement('canvas');
  canvas.className = 'ne-canvas';
  canvas.setAttribute('aria-label', 'Noten-Editor');
  canvas.tabIndex = 0;
  wrap.appendChild(canvas);

  const side = document.createElement('div');
  side.className = 'ne-side';
  const sideLabel = document.createElement('div');
  sideLabel.className = 'ne-side-label';
  sideLabel.textContent = 'VEL';
  const sideBar = document.createElement('div');
  sideBar.className = 'ne-side-bar';
  const sideFill = document.createElement('div');
  sideFill.className = 'ne-side-fill';
  sideBar.appendChild(sideFill);
  side.append(sideLabel, sideBar);
  wrap.appendChild(side);

  const info = document.createElement('div');
  info.className = 'ne-info';
  info.textContent = 'Note: leerer Platz = zeichnen · greifen = verschieben · Kante = Länge · Rechtsklick = löschen';
  wrap.appendChild(info);

  root.appendChild(wrap);

  const g = canvas.getContext('2d');
  let dpr = 1;
  let W = 2;
  let H = 2;
  let selected = null;
  let drag = null; // { kind: 'move'|'resize'|'new', ev, startTick, startDur, startNote, startX, startY }
  let lo = 48;
  let hi = 72;
  let lastLayout = null;

  function loopTicks() {
    const v = getLoopTicks ? getLoopTicks() : 0;
    return v > 0 ? v : 1920;
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    W = Math.max(80, Math.round(rect.width || 600));
    H = Math.max(80, Math.round(rect.height || 220));
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  const PAD_L = 30;
  const PAD_T = 8;

  function layout() {
    const clip = getClip ? getClip() : null;
    const events = clip ? clip.events.filter((e) => e.dur > 0) : [];
    let minN = 48;
    let maxN = 72;
    for (const ev of events) {
      if (ev.note < minN) minN = ev.note;
      if (ev.note > maxN) maxN = ev.note;
    }
    /* Immer ein paar Töne Rand, damit man auch außerhalb zeichnen kann. */
    lo = Math.max(0, minN - 4);
    hi = Math.min(127, Math.max(maxN + 4, lo + 12));
    const rows = hi - lo + 1;
    const noteH = Math.max(6, Math.min(14, (H - PAD_T * 2) / rows));
    const x0 = PAD_L;
    const w = Math.max(10, W - PAD_L - 6);
    return { events, rows, noteH, x0, w, loopT: loopTicks() };
  }

  const tickToX = (tick, L) => L.x0 + (tick / L.loopT) * L.w;
  const xToTick = (x, L) => ((x - L.x0) / L.w) * L.loopT;
  const noteToY = (note, L) => PAD_T + (hi - note) * L.noteH;
  const yToNote = (y, L) => Math.round(hi - (y - PAD_T) / L.noteH);

  function draw() {
    const L = layout();
    lastLayout = L;
    g.clearRect(0, 0, W, H);

    /* Hintergrund */
    g.fillStyle = 'rgba(6, 9, 13, 0.9)';
    g.fillRect(0, 0, W, H);

    /* Raster: Takte (breit) und Quantize-Schritte (fein) */
    const barTicks = 1920;
    const step = getStep ? Math.max(1, getStep()) : 120;
    g.lineWidth = 1;
    for (let t = 0; t <= L.loopT; t += step) {
      const x = Math.round(tickToX(t, L)) + 0.5;
      const isBar = t % barTicks === 0;
      const isBeat = t % 480 === 0;
      g.strokeStyle = isBar ? 'rgba(150,175,205,0.30)' : isBeat ? 'rgba(150,175,205,0.16)' : 'rgba(150,175,205,0.07)';
      g.beginPath();
      g.moveTo(x, PAD_T);
      g.lineTo(x, H - PAD_T);
      g.stroke();
    }

    /* Tonhöhen-Zeilen (schwarz/weiß) */
    for (let n = lo; n <= hi; n++) {
      const y = noteToY(n, L);
      const black = [1, 3, 6, 8, 10].includes(n % 12);
      if (black) {
        g.fillStyle = 'rgba(255,255,255,0.025)';
        g.fillRect(PAD_L, y, L.w, L.noteH);
      }
      if (n % 12 === 0) {
        g.fillStyle = 'rgba(150,175,205,0.55)';
        g.font = '8px ui-monospace, Menlo, monospace';
        g.textAlign = 'left';
        g.fillText('C' + (Math.floor(n / 12) - 1), 4, y + L.noteH - 2);
      }
    }

    /* Noten */
    for (const ev of L.events) {
      const x = tickToX(ev.tick, L);
      const x2 = tickToX(ev.tick + ev.dur, L);
      const y = noteToY(ev.note, L);
      const w = Math.max(4, x2 - x);
      const h = Math.max(5, L.noteH - 1);
      const sel = ev === selected;
      g.fillStyle = sel ? 'rgba(84,215,199,0.95)' : `rgba(255,178,69,${0.45 + ev.vel * 0.5})`;
      g.fillRect(x, y, w, h);
      g.strokeStyle = sel ? '#e8fff9' : 'rgba(0,0,0,0.45)';
      g.lineWidth = 1;
      g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }

    /* Auswahl-Leiste rechts (Velocity) */
    sideFill.style.height = selected ? Math.round(selected.vel * 100) + '%' : '0%';
    sideLabel.textContent = selected ? `VEL ${Math.round(selected.vel * 100)}` : 'VEL';
  }

  function hit(x, y) {
    const L = lastLayout || layout();
    const edge = 5;
    for (let i = L.events.length - 1; i >= 0; i--) {
      const ev = L.events[i];
      const x1 = tickToX(ev.tick, L);
      const x2 = tickToX(ev.tick + ev.dur, L);
      const y1 = noteToY(ev.note, L);
      const y2 = y1 + Math.max(5, L.noteH - 1);
      if (y < y1 - 2 || y > y2 + 2 || x < x1 - edge || x > x2 + edge) continue;
      if (x >= x2 - edge) return { kind: 'resize', ev };
      return { kind: 'body', ev };
    }
    return null;
  }

  function localPos(e) {
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 2) {
      const { x, y } = localPos(e);
      const h = hit(x, y);
      if (h) {
        selected = null;
        if (onEdit) onEdit({ type: 'remove', event: h.ev });
        draw();
      }
      return;
    }
    if (e.button !== 0) return;
    const L = lastLayout || layout();
    const { x, y } = localPos(e);
    const h = hit(x, y);
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
    if (h) {
      selected = h.ev;
      drag = {
        kind: h.kind === 'resize' ? 'resize' : 'move',
        ev: h.ev,
        startTick: h.ev.tick,
        startDur: h.ev.dur,
        startNote: h.ev.note,
        startX: x,
        startY: y,
        moved: false,
      };
      draw();
      return;
    }
    /* Leerer Platz: neue Note, Länge folgt der Maus beim Ziehen. */
    const tick = Math.max(0, Math.min(L.loopT - 1, Math.round(xToTick(x, L))));
    const note = Math.max(0, Math.min(127, yToNote(y, L)));
    selected = null;
    drag = { kind: 'new', tick, note, startX: x, startY: y, moved: false };
  });

  canvas.addEventListener('pointermove', (e) => {
    const L = lastLayout || layout();
    const { x, y } = localPos(e);
    if (drag) {
      if (Math.abs(x - drag.startX) > 2 || Math.abs(y - drag.startY) > 2) drag.moved = true;
      if (drag.kind === 'new') {
        const tick = Math.max(0, Math.min(L.loopT - 1, Math.round(xToTick(x, L))));
        const note = Math.max(0, Math.min(127, yToNote(y, L)));
        drag.tick = tick;
        drag.note = note;
        drawPreview(drag, L);
      } else if (drag.kind === 'move') {
        const dTick = Math.round((x - drag.startX) / L.w * L.loopT);
        const dNote = -Math.round((y - drag.startY) / L.noteH);
        const maxTick = Math.max(0, L.loopT - 1);
        const next = Math.max(0, Math.min(maxTick, drag.startTick + dTick));
        const nextNote = Math.max(0, Math.min(127, drag.startNote + dNote));
        if (next !== drag.ev.tick || nextNote !== drag.ev.note) {
          drag.ev.tick = next;
          drag.ev.note = nextNote;
          drag.moved = true;
          draw();
        }
      } else if (drag.kind === 'resize') {
        const dTick = Math.round((x - drag.startX) / L.w * L.loopT);
        const nextDur = Math.max(1, drag.startDur + dTick);
        if (nextDur !== drag.ev.dur) {
          drag.ev.dur = nextDur;
          drag.moved = true;
          draw();
        }
      }
      return;
    }
    const h = hit(x, y);
    canvas.style.cursor = h ? (h.kind === 'resize' ? 'ew-resize' : 'grab') : 'crosshair';
  });

  function drawPreview(d, L) {
    draw();
    const x = tickToX(d.tick, L);
    const y = noteToY(d.note, L);
    g.fillStyle = 'rgba(84,215,199,0.45)';
    g.fillRect(x, y, Math.max(4, 24), Math.max(5, L.noteH - 1));
  }

  function commitDrag(e) {
    if (!drag) return;
    const L = lastLayout || layout();
    const d = drag;
    drag = null;
    if (d.kind === 'new') {
      const step = getStep ? Math.max(1, getStep()) : 120;
      const dur = Math.max(step, Math.round((e && e.clientX ? (localPos(e).x - d.startX) : 0) / L.w * L.loopT) || step);
      if (onEdit) onEdit({ type: 'add', note: d.note, tick: d.tick, dur });
    } else if (d.kind === 'move' && d.moved) {
      if (onEdit) onEdit({ type: 'move', event: d.ev, tick: d.ev.tick, note: d.ev.note });
    } else if (d.kind === 'resize' && d.moved) {
      if (onEdit) onEdit({ type: 'resize', event: d.ev, dur: d.ev.dur });
    }
    draw();
  }

  canvas.addEventListener('pointerup', (e) => {
    if (canvas.releasePointerCapture) {
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch (err) {
        /* egal */
      }
    }
    commitDrag(e);
  });
  canvas.addEventListener('pointercancel', () => {
    drag = null;
    draw();
  });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  /* Rad über dem Editor: Velocity der ausgewählten Note. */
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (!selected) return;
      e.preventDefault();
      const next = Math.max(0.05, Math.min(1, selected.vel + (e.deltaY < 0 ? 0.05 : -0.05)));
      selected.vel = next;
      if (onEdit) onEdit({ type: 'velocity', event: selected, vel: next });
      draw();
    },
    { passive: false }
  );

  canvas.addEventListener('keydown', (e) => {
    if (!selected) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      const ev = selected;
      selected = null;
      if (onEdit) onEdit({ type: 'remove', event: ev });
      draw();
    }
  });

  if (typeof window !== 'undefined' && window.ResizeObserver) {
    const ro = new ResizeObserver(() => resize());
    ro.observe(canvas);
  }

  const api = {
    el: wrap,
    canvas,
    resize,
    refresh() {
      const clip = getClip ? getClip() : null;
      if (selected && clip && !clip.takeOf(selected)) selected = null;
      draw();
      if (onChange) onChange({ selected, count: clip ? clip.count : 0 });
    },
    select(ev) {
      selected = ev || null;
      draw();
    },
    get selection() {
      return selected;
    },
  };

  resize();
  return api;
}
