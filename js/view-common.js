/* Sonic DSP — gemeinsame Bausteine der neuen Bereiche
 * ----------------------------------------------------------------------------
 * Kleine Helfer, die alle Bereiche brauchen: Uhr, Ton-Ausgabe, Markierungen an
 * der Tastatur, Formulierung von Messwerten.
 *
 * Wichtig: **Zeitbasis** ist die AudioContext-Zeit, wenn eine Engine läuft.
 * Nur wenn keine läuft (z. B. Tests ohne Audio), fällt sie auf
 * performance.now()/Date.now() zurück. Das ist die einzige Stelle, an der das
 * entschieden wird — damit Messung und Klang nie auseinanderlaufen.
 */

/** Liefert `{ now(), schedule(fn, seconds) }` auf Basis der Engine. */
export function createClock(engine) {
  let fallbackStart = null;

  const perf = () => (typeof performance !== 'undefined' && performance.now
    ? performance.now() / 1000
    : Date.now() / 1000);

  return {
    /** Sekunden auf derselben Achse wie die Engine. */
    now() {
      if (engine && engine.ctx && typeof engine.ctx.currentTime === 'number') {
        return engine.ctx.currentTime;
      }
      if (fallbackStart == null) fallbackStart = perf();
      return perf() - fallbackStart;
    },
    get live() {
      return !!(engine && engine.ctx);
    },
  };
}

/** Rahmen für wiederholtes Zeichnen, ohne zu überladen. */
export function createTicker(cb, { everyMs = 33 } = {}) {
  let raf = null;
  let last = 0;
  let stopped = false;
  const loop = (t) => {
    if (stopped) return;
    raf = requestAnimationFrame(loop);
    if (t - last < everyMs) return;
    last = t;
    cb(t / 1000);
  };
  raf = requestAnimationFrame(loop);
  return {
    stop() {
      stopped = true;
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      raf = null;
    },
  };
}

/** Zeit in Sekunden → lesbare Millisekunden mit Vorzeichen. */
export function ms(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  const m = Math.round(v * 1000);
  return `${m > 0 ? '+' : ''}${m} ms`;
}

export function percent(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${Math.round(v * 100)} %`;
}

/** Zahl einfärben nach Qualität (für die Metrik-Kacheln). */
export function qualityClass(absMs) {
  if (absMs == null) return '';
  if (absMs <= 20) return 'good';
  if (absMs <= 50) return 'warn';
  return 'bad';
}

/** Element mit Text und Klasse erzeugen (kurz, ohne innerHTML). */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** Optionen in ein <select> füllen. */
export function fillSelect(select, options, selected) {
  if (!select) return;
  select.innerHTML = '';
  for (const o of options) {
    const opt = document.createElement('option');
    opt.value = String(o.value ?? o.id);
    opt.textContent = o.label ?? o.name ?? String(o.value);
    if (o.disabled) opt.disabled = true;
    select.appendChild(opt);
  }
  if (selected != null) select.value = String(selected);
}

/** Kleinste gemeinsame Anzeige für „was gerade läuft". */
export function setTag(node, text, kind = '') {
  if (!node) return;
  node.textContent = text;
  node.className = 'tag' + (kind ? ` tag-${kind}` : '');
}

/**
 * Spielt eine Notenfolge über die Engine vor.
 *
 * `notes`: [{ midi, time, dur }] — `time` relativ zum Start in Sekunden.
 * `trackId`: welche Spur (Klang). Fehlt sie, wird die aktive Spur genutzt.
 *
 * Rückgabe: `{ stop() }` — bricht weitere geplante Noten ab (schon klingende
 * werden freigegeben).
 */
export function playSequence(engine, notes, { trackId = null, onNote = null, now = null } = {}) {
  const ctx = engine && engine.ctx;
  if (!ctx) return { stop() {}, ok: false, reason: 'Audio nicht gestartet' };
  const base = now != null ? now : ctx.currentTime + 0.08;
  const voices = [];
  const timers = [];

  for (const n of notes) {
    const at = base + Math.max(0, n.time || 0);
    const dur = Math.max(0.05, n.dur || 0.25);
    const voice = engine.noteOn(trackId, n.midi, n.velocity ?? 0.8, at);
    if (voice) {
      voices.push(voice);
      if (typeof voice.scheduleRelease === 'function') voice.scheduleRelease(at + dur);
      else engine.scheduleRelease(voice, at + dur);
    }
    if (onNote) {
      const delay = Math.max(0, (at - ctx.currentTime) * 1000);
      timers.push(setTimeout(() => onNote({ ...n, at }), delay));
    }
  }

  let stopped = false;
  return {
    ok: true,
    get stopped() {
      return stopped;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const t of timers) clearTimeout(t);
      const t0 = ctx.currentTime;
      for (const v of voices) if (v && !v.released) v.release(t0);
    },
  };
}

/** Speicherhelfer, der kaputte Daten ehrlich meldet statt zu werfen. */
export function readJson(key, fallback = null) {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    if (!raw) return { data: fallback, errors: [] };
    return { data: JSON.parse(raw), errors: [] };
  } catch (err) {
    return { data: fallback, errors: [`Gespeicherte Daten (${key}) nicht lesbar: ${err.message}`] };
  }
}

export function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
