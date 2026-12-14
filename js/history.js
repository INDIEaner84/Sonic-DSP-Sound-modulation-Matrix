/* Sonic DSP — Undo/Redo-Historie
 *
 * Sichert Schnappschüsse des Projekts (JSON-Form) und stellt sie zurück.
 * Bewusst einfach und ohne DOM: die Historie kennt nur „vorher/nachher" und
 * einen Deckel; was gesichert wird, entscheidet der Aufrufer.
 *
 * Vertrag:
 *   - `snapshot()` liefert eine JSON-fähige Sicherung (serialize(project)).
 *   - `push(label, before)` legt den Zustand VOR der Änderung ab; die aktuelle
 *     Fassung ist immer der „Jetzt"-Stand.
 *   - `undo()` / `redo()` geben den wiederherzustellenden Schnappschuss zurück
 *     (oder null) — das Zurückschreiben macht der Aufrufer.
 *   - Zusammenfassen: gleiche `label`-Folge innerhalb von `coalesceMs` wird zu
 *     einem Eintrag (z. B. ein Knob-Drag ist viele kleine Änderungen).
 */

export function createHistory({ limit = 60, coalesceMs = 0 } = {}) {
  const max = Math.max(1, Math.floor(limit));
  let past = []; // { label, snapshot }
  let future = [];
  let lastLabel = null;
  let lastAt = -Infinity;

  return {
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
    get size() {
      return past.length;
    },
    /** Kurztext für die Oberfläche („Rückgängig: Notiz verschieben"). */
    get undoLabel() {
      return past.length ? past[past.length - 1].label : null;
    },
    get redoLabel() {
      return future.length ? future[future.length - 1].label : null;
    },
    labels() {
      return { past: past.map((e) => e.label), future: future.map((e) => e.label) };
    },

    /**
     * Zustand vor einer Änderung merken.
     * @param {string} label kurze, deutsche Beschreibung
     * @param {object} before Schnappschuss NACH der letzten Änderung (= Zustand vor dieser)
     * @param {number} [now] Zeit in ms für das Zusammenfassen
     */
    push(label, before, now = 0) {
      if (before == null) return false;
      if (label === lastLabel && coalesceMs > 0 && now - lastAt <= coalesceMs && past.length) {
        /* Gleiche Aktion im selben Zeitfenster: nur den Zeitstempel nachziehen. */
        lastAt = now;
        return false;
      }
      past.push({ label: String(label || 'Änderung'), snapshot: before });
      if (past.length > max) past = past.slice(past.length - max);
      future = [];
      lastLabel = label;
      lastAt = now;
      return true;
    },

    /** Rückgängig: liefert den Schnappschuss, der wiederhergestellt werden soll. */
    undo(current) {
      if (!past.length) return null;
      const entry = past.pop();
      future.push({ label: entry.label, snapshot: current });
      if (future.length > max) future = future.slice(future.length - max);
      lastLabel = null;
      return entry;
    },

    /** Wiederholen: liefert den Schnappschuss und merkt den jetzigen als rückgängig. */
    redo(current) {
      if (!future.length) return null;
      const entry = future.pop();
      past.push({ label: entry.label, snapshot: current });
      if (past.length > max) past = past.slice(0, max);
      lastLabel = null;
      return entry;
    },

    reset() {
      past = [];
      future = [];
      lastLabel = null;
      lastAt = -Infinity;
    },
  };
}
