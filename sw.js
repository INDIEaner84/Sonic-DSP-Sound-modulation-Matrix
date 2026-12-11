/* ============================================================================
 * Sonic DSP — Service Worker
 * ----------------------------------------------------------------------------
 * Offline-First-App-Shell. Strategie:
 *  - Shell (HTML/CSS/JS/Assets): stale-while-revalidate — sofort aus dem Cache,
 *    im Hintergrund aktualisiert.
 *  - Alles andere auf eigener Origin: erst Netz, dann Cache.
 *  - Fremde Hosts und Audiodaten werden NIE gecacht.
 *
 * Wichtig: Bei jeder Änderung an Dateien im SHELL muss CACHE_VERSION erhöht
 * werden. Sonst behalten installierte Clients die alte Fassung — genau der
 * Fehler, der bei Offline-Apps am schwersten zu finden ist.
 * ========================================================================== */

const CACHE_VERSION = 'sonicdsp-v2';

const SHELL = [
  './',
  './index.html',
  './css/style.css',

  /* Kern */
  './js/main.js',
  './js/state.js',
  './js/project.js',
  './js/audio.js',
  './js/clock.js',
  './js/ui.js',
  './js/clip.js',
  './js/recorder.js',
  './js/midi-input.js',
  './js/midi-io.js',
  './js/wav.js',
  './js/sf2.js',
  './js/sampler.js',

  /* Erweiterung: reine Logik */
  './js/theory.js',
  './js/melody.js',
  './js/rhythm.js',
  './js/scoring.js',
  './js/game.js',
  './js/learning.js',
  './js/loopstation.js',
  './js/solo-capture.js',
  './js/improvisation.js',

  /* Erweiterung: Bereiche */
  './js/views.js',
  './js/view-common.js',
  './js/view-learn.js',
  './js/view-loop.js',
  './js/view-rhythm.js',
  './js/view-game.js',
  './js/view-impro.js',

  /* Demo-Instrument (lokal erzeugt, keine Cloud) */
  './assets/instruments/indieaner-demo-synth.sf2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch((err) => console.warn('[SW] Shell-Cache unvollständig:', err.message)),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  /* Nur eigene Origin — niemals externe Hosts oder Streams cachen. */
  if (url.origin !== self.location.origin) return;
  if (!/\.(html|css|js|webmanifest|svg|png|ico|json|sf2|woff2?)$/i.test(url.pathname)
    && !url.pathname.endsWith('/')) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || network;
    }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});
