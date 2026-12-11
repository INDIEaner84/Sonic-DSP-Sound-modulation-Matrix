/* ============================================================================
 * Indieaner Mastering Studio — Canvas Visualisierungen
 * ----------------------------------------------------------------------------
 * Alle Zeichenfunktionen arbeiten ausschließlich mit übergebenen Messdaten.
 * Keine Dummy-Kurven, keine simulierten Werte. HiDPI-fähig.
 * ========================================================================== */

const C = {
  bg: '#05070a',
  grid: '#161d27',
  gridStrong: '#202a38',
  text: '#66748a',
  accent: '#5eead4',
  accent2: '#38bdf8',
  warm: '#fbbf24',
  danger: '#f87171',
  ok: '#4ade80',
  dim: '#2a3444',
};

/** Setzt Canvas-Auflösung auf Geräte-Pixel und liefert 2D-Kontext. */
export function setupCanvas(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width || canvas.clientWidth || 600));
  const h = Math.max(1, Math.round(rect.height || canvas.clientHeight || 150));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* ─────────────────────────────────────────────── Wellenform + Playhead */

/**
 * Zeichnet eine Wellenform aus Min/Max-Peaks pro Pixel.
 * `peaks`: Float32Array [min0,max0,min1,max1,...]
 */
export function drawWaveform(canvas, peaks, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  const mid = h / 2;
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);

  // Nulllinie
  ctx.strokeStyle = C.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, mid + 0.5);
  ctx.lineTo(w, mid + 0.5);
  ctx.stroke();

  if (!peaks || peaks.length === 0) {
    ctx.fillStyle = C.text;
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Keine Wellenformdaten', w / 2, mid - 6);
    return;
  }
  const buckets = peaks.length / 2;
  const color = opts.color || C.accent;
  const playedWidth = opts.progress ? w * opts.progress : 0;

  for (let i = 0; i < buckets; i++) {
    const x = (i / buckets) * w;
    const bw = Math.max(1, w / buckets);
    const min = peaks[i * 2];
    const max = peaks[i * 2 + 1];
    const y1 = mid - max * mid * 0.94;
    const y2 = mid - min * mid * 0.94;
    ctx.fillStyle = x < playedWidth ? color : opts.dimColor || C.dim;
    ctx.fillRect(x, y1, bw, Math.max(1, y2 - y1));
  }

  // Playhead
  if (opts.progress > 0 && opts.progress < 1) {
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(playedWidth, 0);
    ctx.lineTo(playedWidth, h);
    ctx.stroke();
  }

  // Struktur-Overlay (Abschnitte)
  if (opts.sections && opts.sections.length) {
    for (const s of opts.sections) {
      const x0 = (s.startSec / opts.durationSec) * w;
      const x1 = (s.endSec / opts.durationSec) * w;
      ctx.fillStyle = s.color || 'rgba(56,189,248,.08)';
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
      ctx.strokeStyle = 'rgba(56,189,248,.3)';
      ctx.beginPath();
      ctx.moveTo(x0 + 0.5, 0);
      ctx.lineTo(x0 + 0.5, h);
      ctx.stroke();
    }
  }
  // Beat-Grid
  if (opts.beats && opts.beats.length && opts.durationSec) {
    ctx.strokeStyle = 'rgba(94,234,212,.25)';
    for (const b of opts.beats) {
      const x = (b / opts.durationSec) * w;
      ctx.beginPath();
      ctx.moveTo(x, h - 5);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
  }
}

/** Berechnet Min/Max-Peaks pro Pixel-Bucket für die Wellenform. */
export function computeWaveformPeaks(channels, buckets = 1200) {
  const n = channels[0].length;
  const step = n / buckets;
  const out = new Float32Array(buckets * 2);
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * step);
    const end = Math.min(n, Math.floor((b + 1) * step));
    let min = 0, max = 0;
    for (const ch of channels) {
      for (let i = start; i < end; i++) {
        const v = ch[i];
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    out[b * 2] = min;
    out[b * 2 + 1] = max;
  }
  return out;
}

/* ────────────────────────────────────────────────────── Frequenzspektrum */

/**
 * Zeichnet ein Spektrum logarithmisch (20 Hz – 20 kHz) mit dB-Skala.
 * `curve`: linear magnitudes (0..1) aus analyzeAudio().spectrum.curve
 * `binHz`: Frequenzauflösung pro Punkt
 */
export function drawSpectrum(canvas, curve, binHz, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  const padL = 34, padR = 8, padT = 8, padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);

  const fMin = 20, fMax = 20000;
  const logMin = Math.log10(fMin), logMax = Math.log10(fMax);
  const xForHz = (hz) => padL + ((Math.log10(Math.max(fMin, hz)) - logMin) / (logMax - logMin)) * plotW;

  const dbMin = opts.dbMin ?? -84, dbMax = opts.dbMax ?? 0;
  const yForDb = (db) => padT + plotH - ((Math.max(dbMin, Math.min(dbMax, db)) - dbMin) / (dbMax - dbMin)) * plotH;

  // Gitter: Frequenz
  ctx.strokeStyle = C.grid;
  ctx.fillStyle = C.text;
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'center';
  for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    const x = xForHz(hz);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();
    ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : `${hz}`, x, h - 5);
  }
  // Gitter: Pegel
  ctx.textAlign = 'right';
  for (let db = dbMax; db >= dbMin; db -= 12) {
    const y = yForDb(db);
    ctx.strokeStyle = C.grid;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + plotW, y);
    ctx.stroke();
    ctx.fillStyle = C.text;
    ctx.fillText(`${db}`, padL - 5, y + 3);
  }

  if (!curve || curve.length === 0) return;

  // Band-Overlays
  if (opts.bands) {
    const colors = ['rgba(248,113,113,.05)', 'rgba(251,191,36,.05)', 'rgba(74,222,128,.04)', 'rgba(94,234,212,.04)', 'rgba(56,189,248,.04)', 'rgba(167,139,250,.05)', 'rgba(244,114,182,.04)'];
    opts.bands.forEach((b, i) => {
      const x0 = xForHz(b.lowHz);
      const x1 = xForHz(b.highHz);
      ctx.fillStyle = colors[i % colors.length];
      ctx.fillRect(x0, padT, Math.max(1, x1 - x0), plotH);
    });
  }

  // Spektrum-Kurve
  const n = curve.length;
  const points = [];
  for (let i = 0; i < n; i++) {
    const hz = (i + 1) * binHz;
    if (hz < fMin) continue;
    if (hz > fMax) break;
    const db = curve[i] > 1e-9 ? 20 * Math.log10(curve[i]) : -100;
    points.push([xForHz(hz), yForDb(db)]);
  }

  if (points.length > 1) {
    // Füllung
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, 'rgba(94,234,212,.28)');
    grad.addColorStop(1, 'rgba(94,234,212,.01)');
    ctx.beginPath();
    ctx.moveTo(points[0][0], padT + plotH);
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.lineTo(points[points.length - 1][0], padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Linie
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.strokeStyle = C.accent;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  // Vergleichskurve (Referenz)
  if (opts.compareCurve && opts.compareBinHz) {
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < opts.compareCurve.length; i++) {
      const hz = (i + 1) * opts.compareBinHz;
      if (hz < fMin || hz > fMax) continue;
      const db = opts.compareCurve[i] > 1e-9 ? 20 * Math.log10(opts.compareCurve[i]) : -100;
      const x = xForHz(hz), y = yForDb(db);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = C.warm;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([3, 3]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

/* ─────────────────────────────────────────────────────────── LUFS-Verlauf */

export function drawLoudness(canvas, shortTerm, momentary, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  const padL = 34, padR = 8, padT = 10, padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);

  const dbMin = opts.dbMin ?? -36, dbMax = opts.dbMax ?? 0;
  const duration = opts.durationSec || (shortTerm?.length ? shortTerm[shortTerm.length - 1].timeSec : 1) || 1;
  const xFor = (t) => padL + (t / duration) * plotW;
  const yFor = (db) => padT + plotH - ((Math.max(dbMin, Math.min(dbMax, db)) - dbMin) / (dbMax - dbMin)) * plotH;

  ctx.strokeStyle = C.grid;
  ctx.fillStyle = C.text;
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'right';
  for (let db = dbMax; db >= dbMin; db -= 6) {
    const y = yFor(db);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke();
    ctx.fillText(`${db}`, padL - 5, y + 3);
  }
  ctx.textAlign = 'center';
  const step = duration > 240 ? 60 : duration > 60 ? 15 : 5;
  for (let t = 0; t <= duration; t += step) {
    const x = xFor(t);
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH); ctx.stroke();
    ctx.fillText(formatTimeShort(t), x, h - 5);
  }

  const line = (series, color, width = 1.5) => {
    if (!series || series.length < 2) return;
    ctx.beginPath();
    let started = false;
    for (const pt of series) {
      if (!Number.isFinite(pt.lufs)) continue;
      const x = xFor(pt.timeSec), y = yFor(pt.lufs);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  };
  line(momentary, C.accent2, 1);
  line(shortTerm, C.accent, 1.8);

  // Ziel-Linie
  if (Number.isFinite(opts.targetLufs)) {
    const y = yFor(opts.targetLufs);
    ctx.strokeStyle = 'rgba(251,191,36,.55)';
    ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = C.warm;
    ctx.textAlign = 'left';
    ctx.font = '9px ui-monospace, monospace';
    ctx.fillText(`Ziel ${opts.targetLufs} LUFS`, padL + 4, y - 4);
  }
}

/* ─────────────────────────────────────────────────────────────── Dynamik */

export function drawDynamics(canvas, shortTerm, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  const padL = 34, padR = 8, padT = 10, padB = 16;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  if (!shortTerm || shortTerm.length < 2) {
    ctx.fillStyle = C.text;
    ctx.font = '11px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('Zu wenig Messdaten', w / 2, h / 2);
    return;
  }
  const duration = opts.durationSec || shortTerm[shortTerm.length - 1].timeSec || 1;
  const values = shortTerm.map((s) => s.lufs).filter(Number.isFinite);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const minV = Math.min(...values), maxV = Math.max(...values);
  const dbMin = Math.floor(minV - 2), dbMax = Math.ceil(maxV + 2);
  const xFor = (t) => padL + (t / duration) * plotW;
  const yFor = (db) => padT + plotH - ((db - dbMin) / Math.max(1, dbMax - dbMin)) * plotH;

  ctx.strokeStyle = C.grid;
  ctx.fillStyle = C.text;
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'right';
  for (let db = dbMax; db >= dbMin; db -= Math.max(2, Math.round((dbMax - dbMin) / 4))) {
    const y = yFor(db);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke();
    ctx.fillText(`${db}`, padL - 5, y + 3);
  }

  // Fläche unter Kurve
  ctx.beginPath();
  ctx.moveTo(xFor(shortTerm[0].timeSec), padT + plotH);
  for (const s of shortTerm) if (Number.isFinite(s.lufs)) ctx.lineTo(xFor(s.timeSec), yFor(s.lufs));
  ctx.lineTo(xFor(shortTerm[shortTerm.length - 1].timeSec), padT + plotH);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, padT, 0, padT + plotH);
  g.addColorStop(0, 'rgba(56,189,248,.22)');
  g.addColorStop(1, 'rgba(56,189,248,.02)');
  ctx.fillStyle = g;
  ctx.fill();

  // Kurve
  ctx.beginPath();
  let started = false;
  for (const s of shortTerm) {
    if (!Number.isFinite(s.lufs)) continue;
    const x = xFor(s.timeSec), y = yFor(s.lufs);
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = C.accent2; ctx.lineWidth = 1.4; ctx.stroke();

  // Mittelwert
  const ym = yFor(mean);
  ctx.strokeStyle = 'rgba(94,234,212,.5)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(padL, ym); ctx.lineTo(padL + plotW, ym); ctx.stroke();
  ctx.setLineDash([]);
}

/* ─────────────────────────────────────────────────────── Korrelationsverlauf */

export function drawCorrelation(canvas, series, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  const padL = 30, padR = 8, padT = 8, padB = 14;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);

  const yFor = (v) => padT + plotH - ((v + 1) / 2) * plotH;
  // Nulllinie (Korrelation 0)
  ctx.strokeStyle = C.gridStrong;
  ctx.beginPath(); ctx.moveTo(padL, yFor(0)); ctx.lineTo(padL + plotW, yFor(0)); ctx.stroke();
  ctx.fillStyle = C.text;
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.fillText('+1', padL - 5, yFor(1) + 3);
  ctx.fillText('0', padL - 5, yFor(0) + 3);
  ctx.fillText('−1', padL - 5, yFor(-1) + 3);

  if (!series || series.length < 2) {
    ctx.fillStyle = C.text; ctx.font = '10px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(opts.emptyText || 'Mono — Korrelation nicht anwendbar', w / 2, h / 2);
    return;
  }
  ctx.beginPath();
  series.forEach((pt, i) => {
    const x = padL + (i / (series.length - 1)) * plotW;
    const y = yFor(pt.v);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = C.accent; ctx.lineWidth = 1.3; ctx.stroke();

  // Warnschwelle 0.1
  const yw = yFor(0.1);
  ctx.strokeStyle = 'rgba(251,191,36,.4)';
  ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(padL, yw); ctx.lineTo(padL + plotW, yw); ctx.stroke();
  ctx.setLineDash([]);
}

/* ───────────────────────────────────────────── Beats / Onsets / Struktur */

export function drawBeatGrid(canvas, onsets, beats, durationSec) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  const padT = 10, padB = 16;
  const plotH = h - padT - padB;
  ctx.fillStyle = C.text;
  ctx.font = '9px system-ui';
  ctx.textAlign = 'center';
  ctx.fillText('Onsets', w / 2, h - 4);

  if (!durationSec) return;
  // Onsets als Striche
  ctx.strokeStyle = 'rgba(56,189,248,.5)';
  for (const t of onsets || []) {
    const x = (t / durationSec) * w;
    ctx.beginPath(); ctx.moveTo(x, padT + plotH * 0.55); ctx.lineTo(x, padT + plotH); ctx.stroke();
  }
  // Beats als hellere Striche oben
  ctx.strokeStyle = C.accent;
  ctx.lineWidth = 1.4;
  for (const t of beats || []) {
    const x = (t / durationSec) * w;
    ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + plotH * 0.42); ctx.stroke();
  }
  ctx.lineWidth = 1;
  // Zeitachse
  const step = durationSec > 240 ? 60 : durationSec > 60 ? 15 : 5;
  ctx.fillStyle = C.text; ctx.font = '9px ui-monospace, monospace';
  for (let t = 0; t <= durationSec; t += step) {
    const x = (t / durationSec) * w;
    ctx.fillText(formatTimeShort(t), Math.min(w - 12, Math.max(12, x)), h - 15);
  }
}

export function drawStructure(canvas, sections, durationSec, opts = {}) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  if (!sections || sections.length === 0 || !durationSec) {
    ctx.fillStyle = C.text; ctx.font = '11px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('Keine Abschnitte erkannt', w / 2, h / 2);
    return;
  }
  const padT = 12;
  const blockH = h - padT - 22;
  const palette = ['#5eead4', '#38bdf8', '#a78bfa', '#f472b6', '#fbbf24', '#4ade80', '#fb923c'];

  sections.forEach((s, i) => {
    const x0 = (s.startSec / durationSec) * w;
    const x1 = (s.endSec / durationSec) * w;
    const bw = Math.max(2, x1 - x0);
    const color = palette[i % palette.length];
    ctx.globalAlpha = s.key ? 0.78 : 0.4;
    ctx.fillStyle = color;
    roundRect(ctx, x0 + 1, padT, Math.max(1, bw - 2), blockH, 3);
    ctx.fill();
    ctx.globalAlpha = 1;

    // Label (nur wenn Platz)
    const label = opts.labelOf ? opts.labelOf(s) : s.label;
    if (bw > 34) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0 + 2, padT, bw - 4, blockH);
      ctx.clip();
      ctx.fillStyle = '#05070a';
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(label, x0 + 6, padT + 14);
      if (bw > 52) {
        ctx.font = '9px ui-monospace, monospace';
        ctx.globalAlpha = 0.75;
        ctx.fillText(`${formatTimeShort(s.startSec)}`, x0 + 6, padT + 26);
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  });

  // Zeitachse
  ctx.fillStyle = C.text;
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'center';
  const step = durationSec > 240 ? 60 : 30;
  for (let t = 0; t <= durationSec; t += step) {
    const x = (t / durationSec) * w;
    ctx.fillText(formatTimeShort(t), Math.min(w - 14, Math.max(14, x)), h - 5);
  }
}

/* ────────────────────────────────────────────────────────────── Chroma */

export function drawChroma(canvas, chroma, noteNames) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  const padB = 18, padT = 8;
  const plotH = h - padT - padB;
  const n = 12;
  const gap = 3;
  const bw = (w - gap * (n + 1)) / n;
  const max = Math.max(...chroma, 0.0001);
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'center';
  for (let i = 0; i < n; i++) {
    const v = chroma[i] / max;
    const bh = Math.max(1, v * plotH);
    const x = gap + i * (bw + gap);
    const y = padT + plotH - bh;
    const grad = ctx.createLinearGradient(0, y, 0, padT + plotH);
    grad.addColorStop(0, '#5eead4');
    grad.addColorStop(1, 'rgba(56,189,248,.35)');
    ctx.fillStyle = grad;
    roundRect(ctx, x, y, bw, bh, 2);
    ctx.fill();
    ctx.fillStyle = C.text;
    ctx.fillText(noteNames[i], x + bw / 2, h - 5);
  }
}

/* ──────────────────────────────────────────── Gain-Reduction-Overlay */

export function drawGainReduction(canvas, grDb, hopSec) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.fillStyle = C.bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = C.text;
  ctx.font = '10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  if (!grDb || grDb.length < 2) {
    ctx.fillText('Keine Gain-Reduction-Daten (Compressor inaktiv)', w / 2, h / 2);
    return;
  }
  const minGr = Math.min(...grDb, -0.1);
  const padL = 32, padB = 12;
  const plotW = w - padL - 6;
  const plotH = h - 10 - padB;
  const yFor = (v) => 10 + (v / minGr) * plotH; // 0 → oben, minGr → unten

  ctx.strokeStyle = C.grid;
  ctx.beginPath(); ctx.moveTo(padL, 10.5); ctx.lineTo(padL + plotW, 10.5); ctx.stroke();
  ctx.fillStyle = C.text;
  ctx.font = '9px ui-monospace, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(`${minGr.toFixed(1)}`, padL - 4, h - 14);
  ctx.fillText('0', padL - 4, 14);

  ctx.beginPath();
  ctx.moveTo(padL, 10);
  for (let i = 0; i < grDb.length; i++) {
    const x = padL + (i / (grDb.length - 1)) * plotW;
    ctx.lineTo(x, yFor(Math.min(0, grDb[i])));
  }
  ctx.lineTo(padL + plotW, 10);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, 10, 0, 10 + plotH);
  g.addColorStop(0, 'rgba(251,191,36,.05)');
  g.addColorStop(1, 'rgba(251,191,36,.35)');
  ctx.fillStyle = g;
  ctx.fill();

  ctx.beginPath();
  for (let i = 0; i < grDb.length; i++) {
    const x = padL + (i / (grDb.length - 1)) * plotW;
    const y = yFor(Math.min(0, grDb[i]));
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = C.warm;
  ctx.lineWidth = 1.2;
  ctx.stroke();
}

/* ────────────────────────────────────────────────────────── Hilfsfunktionen */

export function formatTimeShort(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

/** Klickposition → Sekunden (für interaktive Charts). */
export function canvasTimeAt(canvas, clientX, durationSec) {
  const rect = canvas.getBoundingClientRect();
  const rel = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return rel * durationSec;
}

export const COLORS = C;
