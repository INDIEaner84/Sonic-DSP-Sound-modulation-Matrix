/* ============================================================================
 * Indieaner Mastering Studio — Storage (IndexedDB)
 * ----------------------------------------------------------------------------
 * Bewusstes Speichermanagement:
 *  - Projekte: Metadaten + Analyse-Snapshots + Processing-Profil
 *  - Audiodaten werden NICHT standardmäßig in IndexedDB dupliziert
 *    (kein Voll-PCM-Blob) — nur auf ausdrücklichen Wunsch ("Audio einbetten")
 *  - Presets: kleine JSON-Objekte
 *  - Einstellungen: ein JSON-Objekt
 *  - Speicherplatz-Kontrolle über navigator.storage.estimate()
 *
 * Stores: 'projects' (key: id), 'presets' (key: id), 'settings' (key: 'app'),
 *         'audio' (key: projectId — nur wenn eingebettet)
 * Schema-Version: 1
 * ========================================================================== */

const DB_NAME = 'indieaner-mastering';
const DB_VERSION = 1;

let dbPromise = null;

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('IndexedDB nicht verfügbar'));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('presets')) db.createObjectStore('presets', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('audio')) db.createObjectStore('audio', { keyPath: 'projectId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB öffnen fehlgeschlagen'));
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const os = t.objectStore(store);
    let result;
    try { result = fn(os); } catch (err) { reject(err); return; }
    t.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaktion abgebrochen'));
  }));
}

const req = (r) => ({ __req: r });

/* ---------------------------------------------------------------- Projekte */

export async function saveProject(project) {
  const record = {
    ...project,
    id: project.id || `proj-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    savedAt: new Date().toISOString(),
    schemaVersion: 1,
  };
  await tx('projects', 'readwrite', (os) => os.put(record));
  return record;
}

export async function listProjects() {
  const all = await tx('projects', 'readonly', (os) => req(os.getAll()));
  return (all || []).sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
}

export async function getProject(id) {
  return tx('projects', 'readonly', (os) => req(os.get(id)));
}

export async function deleteProject(id) {
  await tx('projects', 'readwrite', (os) => os.delete(id));
  try { await tx('audio', 'readwrite', (os) => os.delete(id)); } catch { /* kein Audio vorhanden */ }
  return true;
}

/* ----------------------------------------------------------------- Presets */

export async function savePreset(preset) {
  const record = { ...preset, id: preset.id || `preset-${Date.now()}`, savedAt: new Date().toISOString(), schemaVersion: 1 };
  await tx('presets', 'readwrite', (os) => os.put(record));
  return record;
}
export async function listPresets() {
  const all = await tx('presets', 'readonly', (os) => req(os.getAll()));
  return (all || []).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}
export async function deletePreset(id) {
  await tx('presets', 'readwrite', (os) => os.delete(id));
  return true;
}

/* ------------------------------------------------------------- Einstellungen */

const DEFAULT_SETTINGS = {
  id: 'app',
  theme: 'dark',
  exportProfile: 'streaming',
  exportProfileCustom: null,
  targetLufs: -14,
  truePeakDb: -1.0,
  dither: true,
  autoAnalyzeMusic: true,
  abLoudnessMatch: true,
  showAdvanced: false,
  updatedAt: null,
};

export async function loadSettings() {
  const s = await tx('settings', 'readonly', (os) => req(os.get('app')));
  return { ...DEFAULT_SETTINGS, ...(s || {}) };
}
export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch, id: 'app', updatedAt: new Date().toISOString() };
  await tx('settings', 'readwrite', (os) => os.put(next));
  return next;
}

/* ------------------------------------------------- Audioeinbettung (opt-in) */

/**
 * Bettet Audio ein — NUR auf ausdrückliche Nutzerentscheidung, da dies
 * die Datei in IndexedDB dupliziert. Speichert WAV-16-bit-Kopie, damit der
 * Platzbedarf kontrollierbar bleibt (~50 % gegenüber 32-Float).
 */
export async function embedAudio(projectId, channels, sampleRate, encodeWavFn) {
  const buffer = encodeWavFn(channels, sampleRate, 16, { dither: true });
  const record = { projectId, buffer, sampleRate, bitDepth: 16, byteLength: buffer.byteLength, savedAt: new Date().toISOString() };
  await tx('audio', 'readwrite', (os) => os.put(record));
  return { byteLength: buffer.byteLength };
}
export async function loadEmbeddedAudio(projectId) {
  return tx('audio', 'readonly', (os) => req(os.get(projectId)));
}
export async function hasEmbeddedAudio(projectId) {
  const rec = await loadEmbeddedAudio(projectId);
  return !!rec;
}

/* -------------------------------------------------------- Speicherverwaltung */

/** Speicherplatz-Übersicht (Browser-Schätzung + tatsächlicher DB-Bedarf). */
export async function storageStatus() {
  const out = { persisted: false, quotaBytes: null, usageBytes: null, dbUsageBytes: 0, breakdown: {} };
  try {
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      out.quotaBytes = est.quota ?? null;
      out.usageBytes = est.usage ?? null;
    }
    if (navigator.storage?.persisted) out.persisted = await navigator.storage.persisted();
  } catch { /* Schätzung nicht verfügbar */ }
  try {
    out.breakdown.projects = (await listProjects()).length;
    out.breakdown.presets = (await listPresets()).length;
    const audio = await tx('audio', 'readonly', (os) => req(os.getAll()));
    out.breakdown.embeddedAudio = (audio || []).length;
    out.dbUsageBytes = (audio || []).reduce((s, a) => s + (a.byteLength || 0), 0);
  } catch { /* DB evtl. nicht verfügbar */ }
  out.text = out.usageBytes !== null
    ? `${(out.usageBytes / 1048576).toFixed(1)} MB belegt${out.quotaBytes ? ` von ${(out.quotaBytes / 1048576).toFixed(0)} MB` : ''}`
    : 'Nicht verfügbar';
  return out;
}

/** Fordert persistenten Speicher an (schützt vor automatischer Löschung). */
export async function requestPersistence() {
  if (navigator.storage?.persist) return navigator.storage.persist();
  return false;
}

/** Löscht eingebettete Audiodaten (Projekte/Metadaten bleiben). */
export async function clearEmbeddedAudio() {
  const all = await tx('audio', 'readonly', (os) => req(os.getAll()));
  const t = await openDb().then((db) => db.transaction('audio', 'readwrite'));
  for (const rec of all || []) t.objectStore('audio').delete(rec.projectId);
  return (all || []).length;
}

/** Exportiert alle Projekte+Presets als JSON-Sicherung. */
export async function exportBackup() {
  return {
    app: 'Indieaner Mastering Studio',
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: await listProjects(),
    presets: await listPresets(),
    settings: await loadSettings(),
  };
}

/* ═══════════════════════════════════════════════════════ Backup einlesen ══ */

/**
 * Liest ein zuvor exportiertes Backup zurück in die Datenbank.
 *
 * Regeln (bewusst konservativ):
 *  - Es wird **nichts gelöscht**. Ein Projekt mit gleicher ID wird
 *    überschrieben, alles andere bleibt erhalten.
 *  - Unbekannte Felder werden ignoriert, nicht abgelehnt — ein Backup aus
 *    einer neueren Version soll wenigstens die bekannten Teile einlesen.
 *  - Eingebettetes Audio ist NICHT Teil eines Backups (bewusst, siehe
 *    `exportBackup`). Nach dem Einlesen fehlt es und wird als solches
 *    angezeigt, statt stillschweigend zu fehlen.
 *
 * Rückgabe: { projects, presets, settings: boolean }
 */
export async function importBackup(backup) {
  if (!backup || typeof backup !== 'object') {
    throw new Error('Backup ist kein Objekt.');
  }
  if (backup.app && backup.app !== 'Indieaner Mastering Studio') {
    throw new Error(`Fremdes Backup: "${backup.app}".`);
  }
  const counts = { projects: 0, presets: 0, settings: false };

  for (const project of Array.isArray(backup.projects) ? backup.projects : []) {
    if (!project || !project.id) continue;
    await saveProject(project);
    counts.projects += 1;
  }
  for (const preset of Array.isArray(backup.presets) ? backup.presets : []) {
    if (!preset || !preset.id) continue;
    await savePreset(preset);
    counts.presets += 1;
  }
  if (backup.settings && typeof backup.settings === 'object') {
    const { id, updatedAt, ...patch } = backup.settings;
    // Lernfortschritt bewusst NICHT aus dem Backup übernehmen: Er gehört zur
    // Person am Gerät, nicht zum Projekt.
    delete patch.tutorialProgress;
    await saveSettings(patch);
    counts.settings = true;
  }
  return counts;
}
