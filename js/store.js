// On-device persistence: the whole app state as one record in IndexedDB.
// Falls back to localStorage if IndexedDB is unavailable.

const DB_NAME = 'goal-tracker';
const STORE = 'kv';
const KEY = 'state';

function openDb() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) return reject(new Error('no indexedDB'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbp = null;
const db = () => (dbp = dbp || openDb());

export async function loadState() {
  try {
    const d = await db();
    return await new Promise((resolve, reject) => {
      const r = d.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      r.onsuccess = () => resolve(r.result ? JSON.parse(r.result) : null);
      r.onerror = () => reject(r.error);
    });
  } catch {
    try { const s = localStorage.getItem(DB_NAME); return s ? JSON.parse(s) : null; } catch { return null; }
  }
}

export async function saveState(state) {
  const json = JSON.stringify(state);
  try {
    const d = await db();
    await new Promise((resolve, reject) => {
      const tx = d.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(json, KEY);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    localStorage.setItem(DB_NAME, json);
  }
}

// Ask the browser not to evict our data.
export async function requestPersistence() {
  try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch { }
  return false;
}

// Small settings (client id etc.) kept separately from state.
export function getSetting(k, d = null) {
  try { const v = localStorage.getItem('gt.' + k); return v === null ? d : JSON.parse(v); } catch { return d; }
}
export function setSetting(k, v) {
  try { localStorage.setItem('gt.' + k, JSON.stringify(v)); } catch { }
}
