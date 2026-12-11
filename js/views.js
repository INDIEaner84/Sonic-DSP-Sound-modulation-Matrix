/* Sonic DSP — Bereichsnavigation
 * ----------------------------------------------------------------------------
 * Fünf Bereiche über derselben Engine: PLAY, LEARN, LOOP, RHYTHM, GAME.
 *
 * Entwurfsentscheidungen:
 *  - Ein Bereichswechsel **stoppt keine Musik**. Ein laufender Loop klingt
 *    weiter, wenn man nach LEARN schaut. Wer stoppen will, drückt Stop.
 *  - Jeder Bereich kann einen `onLeave`-Hook setzen, um Tastatur-Vorrang oder
 *    Wiedergabe freizugeben. GAME gibt z. B. das Keyboard beim Verlassen frei.
 *  - Der aktive Bereich wird in der URL (Hash) gespiegelt, damit ein Reload
 *    dort landet, wo man war. Kein History-Eintrag pro Wechsel (`replaceState`).
 */

export const AREAS = [
  { id: 'play', label: 'PLAY', sub: 'Synth & Keyboard' },
  { id: 'learn', label: 'LEARN', sub: 'Unterricht' },
  { id: 'loop', label: 'LOOP', sub: 'Loop Station' },
  { id: 'rhythm', label: 'RHYTHM', sub: 'Training' },
  { id: 'game', label: 'GAME', sub: 'Octave Duel' },
  /* IMPRO ist der sechste Bereich. Der Auftrag nennt fünf Hauptbereiche —
   * Improvisation gehört inhaltlich zu LEARN, ist aber ein eigenes Werkzeug
   * (Begleitung, Akkorde, freies Spiel) und wäre in der Lernansicht eingeengt.
   * Die Abweichung ist in docs/EXPANSION-ABSCHLUSS.md begründet. */
  { id: 'impro', label: 'IMPRO', sub: 'Frei spielen' },
];

const AREA_IDS = AREAS.map((a) => a.id);
export const isArea = (id) => AREA_IDS.includes(id);

/**
 * @param {object} o
 * @param {Document} o.doc
 * @param {string} o.initial
 * @param {(area:string)=>void} o.onChange
 */
export function createViews({ doc = document, initial = 'play', onChange = null } = {}) {
  let current = isArea(initial) ? initial : 'play';
  const hooks = new Map(); // area -> { onEnter, onLeave, onKey }
  const listeners = [];
  const tabs = new Map();

  doc.querySelectorAll('[data-area]').forEach((el) => {
    if (el.classList.contains('area-tab')) tabs.set(el.dataset.area, el);
  });

  function viewsOf(area) {
    return [...doc.querySelectorAll(`.area-view[data-area="${area}"]`)];
  }

  function apply(area, { silent = false } = {}) {
    for (const id of AREA_IDS) {
      const on = id === area;
      for (const view of viewsOf(id)) {
        view.hidden = !on;
        view.classList.toggle('is-active', on);
      }
      const tab = tabs.get(id);
      if (tab) {
        tab.classList.toggle('is-active', on);
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
      }
    }
  }

  function call(hook, area, ...args) {
    const entry = hooks.get(area);
    if (entry && typeof entry[hook] === 'function') {
      try {
        return entry[hook](...args);
      } catch (err) {
        /* Ein Bereich darf die Navigation nicht blockieren, nur weil sein
         * Hook wirft. Der Fehler wird gemeldet, nicht verschluckt. */
        console.error(`[Bereich ${area}] ${hook} fehlgeschlagen:`, err);
        return null;
      }
    }
    return null;
  }

  function go(area, { silent = false, focus = true } = {}) {
    if (!isArea(area)) return current;
    const previous = current;
    if (previous === area) return current;

    const veto = call('onLeave', previous, area);
    if (veto === false) return current;

    current = area;
    apply(area);
    call('onEnter', area, previous);

    if (focus) {
      const first = doc.querySelector(`.area-view[data-area="${area}"] .btn:not([disabled]), `
        + `.area-view[data-area="${area}"] .mini-select, `
        + `.area-view[data-area="${area}"] .rhythm-pad`);
      if (first && first.focus) first.focus({ preventScroll: true });
    }

    /* `location` kann je nach Umgebung global oder nur am Dokument hängen
     * (z. B. in einem eingebetteten Fenster). Beides wird bedient. */
    const loc = (doc.defaultView && doc.defaultView.location) || (typeof location !== 'undefined' ? location : null);
    if (loc && loc.hash !== `#${area}`) {
      try {
        (doc.defaultView && doc.defaultView.history ? doc.defaultView.history : history).replaceState(null, '', `#${area}`);
      } catch (err) {
        /* z. B. sandboxed iframe ohne History-Rechte — Navigation funktioniert weiter */
      }
    }
    if (!silent) for (const fn of listeners) fn(area, previous);
    return current;
  }

  for (const [area, tab] of tabs) {
    tab.addEventListener('click', () => go(area));
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const i = AREA_IDS.indexOf(area);
      const next = AREA_IDS[(i + (e.key === 'ArrowRight' ? 1 : AREA_IDS.length - 1)) % AREA_IDS.length];
      go(next);
      tabs.get(next)?.focus();
    });
  }

  apply(current);

  return {
    get current() {
      return current;
    },
    go,
    /** Bereich registrieren: { onEnter(next), onLeave(next) → false zum Abbrechen, onKey(ev) → true wenn verarbeitet } */
    register(area, hook) {
      if (!isArea(area)) return;
      hooks.set(area, hook || {});
    },
    onChange(fn) {
      if (typeof fn === 'function') listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    /**
     * Tastatur-Vorrang. Jeder Bereich kann eine Taste abfangen; der erste, der
     * `true` liefert, gewinnt. PLAY verarbeitet nicht (macht `main.js`).
     */
    handleKey(ev) {
      if (current === 'play') return false;
      const result = call('onKey', current, ev);
      return result === true;
    },
    /** Erneut anwenden (z. B. nachdem ein Bereich Inhalte gebaut hat). */
    refresh() {
      apply(current);
    },
    tabs,
  };
}

/** Startbereich aus dem Hash lesen. */
export function areaFromHash(hash = typeof location !== 'undefined' ? location.hash : '') {
  const id = String(hash || '').replace(/^#/, '');
  return isArea(id) ? id : 'play';
}
