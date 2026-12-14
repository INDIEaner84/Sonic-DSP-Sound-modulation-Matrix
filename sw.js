/* Sonic DSP — Service Worker (Offline-Betrieb, keine Fremdassets)
 *
 * Strategie: „cache-first, mit Netz-Auffrischung" für die Shell (HTML, JS, CSS,
 * Manifest, Icons); alles andere (z. B. vom Nutzer geladene .sf2-Dateien) wird
 * nicht abgefangen. Bei jedem Start wird der Cache aufgefrischt, damit neue
 * Stände nach einem Neuladen ankommen — die Datei ist bewusst klein und dumm.
 */

const CACHE = 'sonicdsp-v1';
const SHELL = [
  './',
  './index.html',
  './css/style.css',
  './manifest.webmanifest',
  './js/main.js',
  './js/audio.js',
  './js/clip.js',
  './js/clock.js',
  './js/history.js',
  './js/pwa.js',
  './js/templates.js',
  './js/bounce.js',
  './js/arp.js',
  './js/midi-out.js',
  './js/midi-input.js',
  './js/midi-io.js',
  './js/project.js',
  './js/recorder.js',
  './js/sampler.js',
  './js/sf2.js',
  './js/state.js',
  './js/ui.js',
  './js/wav.js',
  './assets/icons/icon-192.svg',
  './assets/icons/icon-512.svg',
  './assets/icons/icon-maskable.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached || new Response('Offline', { status: 503, statusText: 'Offline' }));
      /* Cache zuerst, im Hintergrund auffrischen — schnell und trotzdem aktuell. */
      return cached || network;
    })
  );
});
