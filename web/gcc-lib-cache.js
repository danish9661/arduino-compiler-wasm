// Browser IndexedDB cache for GCC-WASM compiled library artifacts (.o/.a).
// Implements the 3-layer strategy:
//   1. Precompiled invariant base libs (`core.a`, `libfsp.a`, `libpico.a`, `esp32*-libs`).
//   2. Compile unmodified third-party/user library sources on first build inside GCC-WASM.
//   3. Cache compiled `.o`/`.a` here keyed strictly by `(name@version, gccVersion, flagsHash)`
//      so repeat builds are instant and any board option or flag change automatically misses.

const DB_NAME = 'gcc-wasm-lib-cache';
const DB_VERSION = 1;
const STORE_NAME = 'artifacts';

export function gccLibCacheKey({ name, version, gccVersion, flagsHash }) {
  if (!name || !version || !gccVersion || !flagsHash) {
    throw new Error('gccLibCacheKey requires name, version, gccVersion, and flagsHash');
  }
  return `${name}@${version}@${gccVersion}@${flagsHash}`;
}

function openDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// In-memory fallback for Node/test environments without IndexedDB.
const memoryFallback = new Map();

export async function getCachedGccLib(spec) {
  const key = gccLibCacheKey(spec);
  const db = await openDb();
  if (!db) return memoryFallback.get(key) ?? null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function putCachedGccLib(spec, entry) {
  const key = gccLibCacheKey(spec);
  const record = {
    key,
    name: spec.name,
    version: spec.version,
    gccVersion: spec.gccVersion,
    flagsHash: spec.flagsHash,
    sourceSha256: entry.sourceSha256 ?? null,
    files: entry.files, // Map-serialized array of [vfsPath, Uint8Array] or { [path]: Uint8Array }
    cachedAt: Date.now(),
  };
  const db = await openDb();
  if (!db) {
    memoryFallback.set(key, record);
    return record;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve(record);
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearGccLibCache() {
  memoryFallback.clear();
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
