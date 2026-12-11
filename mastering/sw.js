/* ============================================================================
 * Indieaner Mastering Studio — Service Worker
 * ----------------------------------------------------------------------------
 * Offline-App-Shell-Caching. Strategie:
 *  - App-Shell (HTML/CSS/JS/Icons/Manifest): stale-while-revalidate
 *  - Alles andere: network mit Cache-Fallback
 * Audiodaten werden NIE gecacht (sie sind lokal im Speicher des Nutzers).
 * Keine Cloud, keine externen Hosts — der Cache enthält nur eigene Dateien.
 * ========================================================================== */

const CACHE_VERSION = 'mastering-v3';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './js/app.js',
  './js/analysis.js',
  './js/charts.js',
  './js/decision.js',
  './js/dsp-core.js',
  './js/export.js',
  './js/import.js',
  './js/mix.js',
  './js/music.js',
  './js/player.js',
  './js/tutorial.js',
  './vendor/fflate.js',
  './js/processing.js',
  './js/qa.js',
  './js/report.js',
  './js/storage.js',
  './js/wav.js',
  './icons/icon.svg',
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
  // Nur eigene Origin — niemals externe oder Audio-Streams cachen
  if (url.origin !== self.location.origin) return;
  if (!/\.(html|css|js|webmanifest|svg|png|ico|json|woff2?)$/i.test(url.pathname) && !url.pathname.endsWith('/')) return;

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
