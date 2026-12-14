/* Sonic DSP — PWA-Anmeldung
 * Registriert den Service Worker nur, wenn der Browser es anbietet und die
 * Seite nicht über file:// läuft. Fehler sind kein Bruch der App.
 */

export async function registerServiceWorker({ url = './sw.js' } = {}) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return { ok: false, reason: 'kein Service Worker in diesem Browser' };
  }
  if (typeof location !== 'undefined' && location.protocol === 'file:') {
    return { ok: false, reason: 'file:// — Service Worker nicht erlaubt' };
  }
  try {
    const reg = await navigator.serviceWorker.register(url);
    return { ok: true, registration: reg };
  } catch (err) {
    return { ok: false, reason: err && err.message ? err.message : 'Registrierung fehlgeschlagen' };
  }
}
