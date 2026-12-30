// 3-tier GCC-WASM library accelerator (eliminates repeated ~2-3s/file source compiles):
//   Tier 1: Precompiled `.o`/`.a` pack inside the cached family bundle ZIP (0 ms compile).
//   Tier 2: Persistent IndexedDB cache keyed by (name@version, gccVersion, flagsHash) (0 ms compile).
//   Tier 3: Bounded parallel compile queue so uncached multi-file libraries pay the cost once.
import { openCachedBundleZip } from './bundle-manager.js';
import { getCachedGccLib, putCachedGccLib, gccLibCacheKey } from './gcc-lib-cache.js';

export function precompiledGccLibZipPath({ family, name, version, flagsHash }) {
  const safeName = String(name).replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeVer = String(version).replace(/[^a-zA-Z0-9._-]/g, '_');
  return `gcc-libs/${family}/${safeName}/${safeVer}/${flagsHash}.tar.gz`;
}

/**
 * Look up a library across Tier 1 (bundle ZIP precompiled pack) and Tier 2
 * (IndexedDB). Returns `{ tier, key, bytes|files }` on hit, or `null` on miss.
 */
export async function lookupGccLibraryArtifact(spec) {
  const key = gccLibCacheKey(spec);
  // Tier 1: precompiled archive shipped inside the cached family ZIP.
  if (spec.family) {
    try {
      const bundle = await openCachedBundleZip('gcc', spec.family);
      const rel = precompiledGccLibZipPath(spec);
      const bytes = bundle?.getBytes(rel);
      if (bytes) return { tier: 'zip-precompiled', key, bytes, path: rel };
    } catch {}
  }
  // Tier 2: persistent IndexedDB cache from an earlier browser build.
  try {
    const hit = await getCachedGccLib(spec);
    if (hit) return { tier: 'indexeddb', key, record: hit };
  } catch {}
  return null;
}

/**
 * Compile missing libraries using a bounded parallel runner (default 4 lanes)
 * and persist each compiled artifact straight into Tier 2 IndexedDB.
 */
export async function resolveAndCacheGccLibraries(specs, compileOne, { concurrency = 4 } = {}) {
  const results = new Array(specs.length);
  const missing = [];
  for (let i = 0; i < specs.length; i++) {
    const hit = await lookupGccLibraryArtifact(specs[i]);
    if (hit) results[i] = { spec: specs[i], ...hit };
    else missing.push(i);
  }
  let cursor = 0;
  const worker = async () => {
    while (cursor < missing.length) {
      const idx = missing[cursor++];
      const spec = specs[idx];
      const compiled = await compileOne(spec);
      await putCachedGccLib(spec, compiled);
      results[idx] = { spec, tier: 'compiled-and-cached', key: gccLibCacheKey(spec), record: compiled };
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker));
  return results;
}
