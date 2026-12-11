/* HTTP-Smoke-Test — prüft die App über die echte Server-Auslieferung.
 * ----------------------------------------------------------------------------
 * Warum es das gibt: Die jsdom-Tests laden `index.html` direkt von der Platte
 * und hängen `main.js` manuell ein. Damit bleiben Fehler unsichtbar, die erst
 * beim echten Ausliefern entstehen: falscher MIME-Typ, fehlende Datei im
 * Cache-Verzeichnis, 404 auf ein Modul, kaputter Service-Worker-Eintrag.
 *
 * Dieses Skript holt **alles über HTTP** vom laufenden Server, startet die App
 * in jsdom und schaltet alle sechs Bereiche durch.
 *
 * Ehrliche Grenze: jsdom führt keinen Web-Audio-Graph aus und rendert kein
 * Layout. Ein grüner Lauf heißt „die App startet und läuft ohne Fehler",
 * nicht „es klingt gut" und nicht „es sieht gut aus".
 *
 * Aufruf:
 *   PORT=3000 node server.cjs &          # Server starten
 *   node tools/smoke-http.mjs            # Prüfung
 *
 * Der Port kann über SMOKE_PORT gesetzt werden (Standard 3000).
 */

import { JSDOM, VirtualConsole } from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.SMOKE_PORT || 3000);
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '  OK  ' : '  FAIL'} ${msg}`);
  if (!cond) failures += 1;
};

/* ---------------------------------------------------- 1. Auslieferung prüfen */

const jsFiles = fs.readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js'));
const badDelivery = [];
for (const f of jsFiles) {
  const res = await fetch(`${BASE}/js/${f}`);
  const type = res.headers.get('content-type') || '';
  const body = await res.text();
  if (!res.ok || !/javascript/i.test(type) || body.length < 10) {
    badDelivery.push(`${f}: ${res.status} ${type} ${body.length}B`);
  }
}
ok(badDelivery.length === 0,
  `${jsFiles.length} Skripte über HTTP ausgeliefert${badDelivery.length ? ` — ${badDelivery.join('; ')}` : ''}`);

/* Service-Worker-Shell: jede Datei muss erreichbar sein, sonst bricht
 * Offline-Betrieb genau dort. */
const sw = await (await fetch(`${BASE}/sw.js`)).text();
const shell = sw.slice(sw.indexOf('const SHELL'), sw.indexOf('];', sw.indexOf('const SHELL')));
const shellPaths = [...shell.matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]).filter(Boolean);
const badShell = [];
for (const rel of shellPaths) {
  const res = await fetch(`${BASE}/${rel}`);
  if (!res.ok) badShell.push(`${rel} (${res.status})`);
}
ok(badShell.length === 0,
  `Service-Worker-Shell vollständig (${shellPaths.length} Einträge)${badShell.length ? ` — fehlt: ${badShell.join(', ')}` : ''}`);

const cacheVersion = /CACHE_VERSION\s*=\s*'([^']+)'/.exec(sw);
ok(!!cacheVersion, `CACHE_VERSION gesetzt (${cacheVersion ? cacheVersion[1] : '—'})`);

/* ------------------------------------------ 2. App in jsdom starten (per HTTP) */

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push(`jsdom: ${e.message}`));
vc.on('error', (...a) => errors.push(`console.error: ${a.join(' ')}`));

const html = (await (await fetch(`${BASE}/`)).text())
  .replace(/<script type="module" src="\/?js\/main\.js"><\/script>/, '');

const dom = new JSDOM(html, { url: `${BASE}/`, pretendToBeVisual: true, virtualConsole: vc });
const { window } = dom;
const doc = window.document;

const gradient = () => ({ addColorStop() {} });
window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
  get: (t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient'
    ? gradient
    : k === 'measureText' ? () => ({ width: 10 }) : () => {}),
  set: () => true,
});
window.Element.prototype.setPointerCapture = () => {};

/* jsdom hat keine Web-Audio-API. Die Attrappe aus der Test-Suite protokolliert,
 * was geplant würde — sie klingt nicht. */
const { FakeAudioContext } = await import('../tests/support/fake-audio.mjs');
window.AudioContext = FakeAudioContext;
window.URL.createObjectURL = () => 'blob:smoke';
window.URL.revokeObjectURL = () => {};

for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node',
  'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage']) {
  const value = key === 'window' ? window
    : key === 'document' ? doc
      : key === 'localStorage' ? window.localStorage
        : window[key];
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

const mod = await import(`${ROOT}/js/main.js?smoke=${Date.now()}`);
await new Promise((r) => setTimeout(r, 300));

ok(errors.length === 0, `Start ohne Konsolenfehler (${errors.length})${errors[0] ? ` — ${errors[0].slice(0, 140)}` : ''}`);
ok(!!mod.engine, 'Engine instanziiert');

const modeSelect = doc.getElementById('gameMode');
ok(modeSelect && modeSelect.options.length === 6,
  `GAME-Modi gefüllt (${modeSelect ? modeSelect.options.length : 0}/6)`);
const presetSelect = doc.getElementById('presetSelect');
ok(presetSelect && presetSelect.options.length > 0,
  `Presets gefüllt (${presetSelect ? presetSelect.options.length : 0})`);

/* ------------------------------------------------------------- 3. Audio-Gate */

doc.getElementById('gateBtn').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
await new Promise((r) => setTimeout(r, 400));
ok(doc.getElementById('gate').classList.contains('hidden'), 'Audio-Gate gibt nach Klick frei');
ok(!!mod.engine.ctx, 'AudioContext vorhanden');

/* ------------------------------------------------------- 4. Alle Bereiche */

let switched = 0;
for (const area of ['play', 'learn', 'loop', 'rhythm', 'game', 'impro']) {
  try {
    mod.views.go(area);
    await new Promise((r) => setTimeout(r, 120));
    const block = doc.querySelector(`.area-view[data-area="${area}"]`);
    if (block && !block.hidden) switched += 1;
    else ok(false, `Bereich ${area} wird nicht sichtbar`);
  } catch (err) {
    ok(false, `Bereich ${area} wirft: ${err.message}`);
  }
}
ok(switched === 6, `Alle sechs Bereiche umschaltbar (${switched}/6)`);
ok(errors.length === 0,
  `Konsolenfehler nach Rundgang (${errors.length})${errors[0] ? ` — ${errors[0].slice(0, 160)}` : ''}`);

console.log(failures === 0
  ? '\nSmoke bestanden. Grenze: kein Audio gehört, kein Layout gesehen.'
  : `\nSmoke: ${failures} Fehler.`);
process.exit(failures ? 1 : 0);
