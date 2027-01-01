// Bundle ZIP downloader, SHA-256 verifier, Cache API store, self-hosted/mirror
// fallback chain, local ZIP importer, and non-destructive update checker for
// arduino-compiler-wasm.
//
// Frontend ships UI only by default; developers can optionally host bundle ZIPs
// + SHA256SUMS.txt on their own frontend (`localBaseUrl`), pass custom mirror
// URLs (`proxyBases`), or let browsers stream from the Cloudflare Worker CORS
// proxy. EVERY source — including frontend-hosted and user-selected local ZIPs —
// is strictly SHA-256 verified before caching so tampered files are rejected.

export const BUNDLE_PROXY_BASE =
  'https://arduino-wasm-proxy.muhd-danish9661.workers.dev';
export const BUNDLE_CACHE_NAME = 'arduino-wasm-bundles-v1';
const META_STORAGE_KEY = 'arduino-wasm-bundle-meta-v1';

// In-memory cache of unzipped bundle maps keyed by `${cacheUrl}#${sha256}`.
const openedBundles = new Map();

const ESP32_XTENSA_RE = /(?:^|[:\-_])esp32(?:s3)?(?:$|[:\-_])/i;
const ESP32_RV32_RE = /esp32(?:c3|c5|c6|h2|p4|s31)/i;

export class BundleQuotaError extends Error {
  constructor(message, { status = 429, url = '' } = {}) {
    super(message);
    this.name = 'BundleQuotaError';
    this.code = 'WORKER_QUOTA_REACHED';
    this.status = status;
    this.url = url;
  }
}

export class BundleIntegrityError extends Error {
  constructor(message, { filename = '', expected = '', actual = '' } = {}) {
    super(message);
    this.name = 'BundleIntegrityError';
    this.code = 'SHA256_MISMATCH';
    this.filename = filename;
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * Resolve configured bundle sources in priority order:
 *   1. `localBaseUrl` (developer-hosted ZIPs + SHA256SUMS.txt in their frontend)
 *   2. Custom `proxyBases` array (self-hosted mirrors / R2 / S3 / own CF Worker)
 *   3. Default Cloudflare Worker CORS proxy
 *
 * Developers can override globally via `window.__bundleConfig = { localBaseUrl, proxyBases, expectedSha256 }`.
 */
export function resolveBundleSources(opts = {}) {
  const globalCfg = (typeof globalThis !== 'undefined' && globalThis.__bundleConfig) || {};
  const raw = [];
  const localBase = opts.localBaseUrl ?? globalCfg.localBaseUrl ?? null;
  if (localBase) raw.push({ kind: 'local', base: String(localBase).replace(/\/+$/, '') });
  if (opts.proxyBase) {
    raw.push({ kind: 'proxy', base: String(opts.proxyBase).replace(/\/+$/, '') });
  }
  const list = opts.proxyBases ?? globalCfg.proxyBases;
  if (Array.isArray(list)) {
    for (const b of list) {
      if (b) raw.push({ kind: 'proxy', base: String(b).replace(/\/+$/, '') });
    }
  }
  raw.push({ kind: 'proxy', base: BUNDLE_PROXY_BASE });

  const seen = new Set();
  const out = [];
  for (const s of raw) {
    const key = `${s.kind}:${s.base}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

export function getPinnedSha256(filename, opts = {}) {
  const globalCfg = (typeof globalThis !== 'undefined' && globalThis.__bundleConfig) || {};
  const map = opts.expectedSha256 ?? globalCfg.expectedSha256 ?? null;
  if (!map || typeof map !== 'object') return null;
  const val = map[filename];
  return typeof val === 'string' && /^[0-9a-fA-F]{64}$/.test(val.trim()) ? val.trim().toLowerCase() : null;
}

/**
 * Map a board FQBN / family string to its release ZIP family key:
 *   avr | rp2040 | stm32 | esp32-xtensa | esp32-rv32 | renesas
 */
export function resolveBundleFamily(family, fqbn = '') {
  const fam = String(family || '').toLowerCase();
  const id = String(fqbn || '').toLowerCase();
  if (fam === 'avr' || id.startsWith('arduino:avr:')) return 'avr';
  if (fam === 'renesas' || id.includes('renesas')) return 'renesas';
  if (fam === 'stm32' || id.includes('stm32')) return 'stm32';
  if (fam === 'rp2040' || fam === 'rp2350' || id.startsWith('rp2040:')) return 'rp2040';
  if (fam === 'esp32' || id.startsWith('esp32:')) {
    if (ESP32_RV32_RE.test(id) || ESP32_RV32_RE.test(fam)) return 'esp32-rv32';
    if (ESP32_XTENSA_RE.test(id) || fam === 'esp32-xtensa') return 'esp32-xtensa';
    return 'esp32-rv32';
  }
  return fam || 'avr';
}

export function bundleSlotKey(backend, family) {
  const b = backend === 'gcc' ? 'gcc' : 'clang';
  return `${b}-${family}`;
}

export function bundleCacheUrl(slotKey, version) {
  return `https://bundle.local/${encodeURIComponent(slotKey)}/${encodeURIComponent(version)}.zip`;
}

export function parseSha256Sums(text) {
  const entries = new Map();
  let version = null;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) continue;
    const sha256 = m[1].toLowerCase();
    const filename = m[2].trim();
    entries.set(filename, { filename, sha256 });
    if (!version) {
      const vm = filename.match(/^arduino-compiler-wasm-v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?)-(?:all|clang-|gcc-)/);
      if (vm) version = vm[1];
    }
  }
  return { version, entries };
}

export function pickBundleEntry(manifest, backend, family) {
  if (!manifest?.version || !manifest?.entries) return null;
  const slot = bundleSlotKey(backend, family);
  const filename = `arduino-compiler-wasm-v${manifest.version}-${slot}.zip`;
  const hit = manifest.entries.get(filename);
  if (hit) return { ...hit, version: manifest.version, slot, backend, family };
  return null;
}

export async function sha256Hex(bytes) {
  const buf = bytes instanceof ArrayBuffer
    ? bytes
    : (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? bytes.buffer
      : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyBytesSha256(bytes, expectedSha256, filename = 'bundle.zip') {
  const expected = String(expectedSha256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    throw new BundleIntegrityError(
      `Missing or invalid expected SHA-256 for ${filename} (refusing to trust unverified archive).`,
      { filename, expected, actual: '' },
    );
  }
  const actual = await sha256Hex(bytes);
  if (actual !== expected) {
    throw new BundleIntegrityError(
      `SHA-256 mismatch for ${filename}: expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…. File may be tampered or corrupted.`,
      { filename, expected, actual },
    );
  }
  return actual;
}

function readMetaStore() {
  try {
    const raw = localStorage.getItem(META_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeMetaStore(obj) {
  try {
    localStorage.setItem(META_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota/private mode errors; Cache API remains authoritative.
  }
}

export function getCachedBundleMeta(backend, family) {
  const slot = bundleSlotKey(backend, family);
  const store = readMetaStore();
  return store[slot] || null;
}

export async function hasCachedBundle(backend, family) {
  const meta = getCachedBundleMeta(backend, family);
  if (!meta) return false;
  if (meta.storage === 'opfs') {
    const file = await readBundleFromOpfs(meta.slot, meta.version);
    if (file) return true;
  }
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(BUNDLE_CACHE_NAME);
    const match = await cache.match(bundleCacheUrl(meta.slot, meta.version));
    return !!match;
  } catch {
    return false;
  }
}

const memoryBundleBytes = new Map();

async function storeVerifiedBundle({ slot, backend, family, version, filename, sha256, bytes, sourceUrl, originKind }) {
  const meta = {
    slot,
    backend,
    family,
    version,
    filename,
    sha256,
    size: bytes.byteLength,
    cachedAt: Date.now(),
    sourceUrl,
    originKind,
  };

  const globalCfg = (typeof globalThis !== 'undefined' && globalThis.__bundleConfig) || {};
  if (globalCfg.disableCache) {
    memoryBundleBytes.set(slot, { meta, bytes });
  } else if (typeof caches !== 'undefined') {
    const cache = await caches.open(BUNDLE_CACHE_NAME);
    const cacheKey = bundleCacheUrl(meta.slot, meta.version);
    await cache.put(
      cacheKey,
      new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Length': String(bytes.byteLength),
          'X-Bundle-Version': meta.version,
          'X-Bundle-Sha256': meta.sha256,
          'X-Bundle-Origin': meta.originKind,
        },
      }),
    );
    // Evict older cached versions for this same slot only after the new ZIP is verified and saved.
    const existing = await cache.keys();
    const slotPrefix = `https://bundle.local/${encodeURIComponent(meta.slot)}/`;
    for (const req of existing) {
      if (req.url.startsWith(slotPrefix) && req.url !== cacheKey) {
        await cache.delete(req);
      }
    }
  }

  const store = readMetaStore();
  store[meta.slot] = meta;
  writeMetaStore(store);
  try { navigator.storage?.persist?.().catch(() => {}); } catch {}
  return meta;
}

function manifestUrlForSource(source, tag) {
  return source.kind === 'local'
    ? `${source.base}/SHA256SUMS.txt`
    : `${source.base}/${encodeURIComponent(tag)}/SHA256SUMS.txt`;
}

function zipUrlForSource(source, entry) {
  return source.kind === 'local'
    ? `${source.base}/${encodeURIComponent(entry.filename)}`
    : `${source.base}/${encodeURIComponent(`v${entry.version}`)}/${encodeURIComponent(entry.filename)}`;
}

const manifestCache = new Map();
const MANIFEST_TTL_MS = 5 * 60 * 1000;

export async function fetchLatestManifest(opts = {}) {
  const tag = opts.tag || 'latest';
  const sources = resolveBundleSources(opts);
  const cacheKey = `${tag}|${sources.map((s) => `${s.kind}:${s.base}`).join(',')}`;
  if (!opts.forceRefresh) {
    const cached = manifestCache.get(cacheKey);
    if (cached && (Date.now() - cached.at) < MANIFEST_TTL_MS) {
      return cached.value;
    }
  }
  let lastErr = null;
  let quotaErr = null;

  for (const source of sources) {
    const url = manifestUrlForSource(source, tag);
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.status === 429 || res.status === 503) {
        quotaErr = new BundleQuotaError(
          `Bundle server rate limit reached (HTTP ${res.status}). Wait for reset, upload a local bundle .zip, or host your own mirror.`,
          { status: res.status, url },
        );
        lastErr = quotaErr;
        continue;
      }
      if (!res.ok) {
        lastErr = new Error(`Failed to fetch release SHA256SUMS.txt (${res.status}) from ${url}`);
        continue;
      }
      const text = await res.text();
      const parsed = parseSha256Sums(text);
      if (!parsed.version || parsed.entries.size === 0) {
        lastErr = new Error(`SHA256SUMS.txt from ${url} was empty or missing arduino-compiler-wasm ZIP entries`);
        continue;
      }
      const value = { ...parsed, tag, url, source };
      manifestCache.set(cacheKey, { at: Date.now(), value });
      return value;
    } catch (err) {
      lastErr = err;
    }
  }
  throw quotaErr || lastErr || new Error('Failed to fetch release SHA256SUMS.txt from all configured sources');
}

async function readStreamWithProgress(res, entry, onProgress) {
  const total = Number(res.headers.get('Content-Length') || 0);
  let prealloc = total > 0 ? new Uint8Array(total) : null;
  let chunks = prealloc ? null : [];
  let loaded = 0;

  if (res.body?.getReader) {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (prealloc) {
        if (loaded + value.byteLength <= prealloc.byteLength) {
          prealloc.set(value, loaded);
        } else {
          // Response exceeded Content-Length; fall back to chunk list.
          chunks = [prealloc.subarray(0, loaded), value];
          prealloc = null;
        }
      } else {
        chunks.push(value);
      }
      loaded += value.byteLength;
      const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
      onProgress({ phase: 'download', loaded, total, pct, filename: entry.filename, version: entry.version });
    }
  } else {
    const ab = await res.arrayBuffer();
    const u8 = new Uint8Array(ab);
    return { bytes: u8, loaded: u8.byteLength, total: total || u8.byteLength };
  }

  if (prealloc) {
    const bytes = loaded === prealloc.byteLength ? prealloc : prealloc.subarray(0, loaded);
    return { bytes, loaded, total: total || loaded };
  }

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    bytes.set(chunks[i], offset);
    offset += chunks[i].byteLength;
    chunks[i] = null;
  }
  return { bytes, loaded, total: total || loaded };
}

const OPFS_BUNDLE_THRESHOLD_BYTES = 128 * 1024 * 1024;

function canUseOpfs() {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
}

/**
 * Download a family bundle ZIP using the configured source chain
 * (`localBaseUrl` -> custom `proxyBases` -> default CF Worker), verify its
 * SHA-256 strictly in ALL cases (rejecting tampered files even from localBaseUrl),
 * store large archives (>= 128 MB) in OPFS (or smaller ones in Cache API), and
 * evict older cached versions of the same slot.
 */
export async function downloadAndCacheBundle({
  entry,
  onProgress = () => {},
  opfsThresholdBytes = OPFS_BUNDLE_THRESHOLD_BYTES,
  ...opts
} = {}) {
  if (!entry?.filename || !entry?.sha256 || !entry?.version) {
    throw new Error('downloadAndCacheBundle requires a manifest entry with filename, sha256, and version');
  }
  const pinnedSha = getPinnedSha256(entry.filename, opts);
  if (pinnedSha && pinnedSha !== entry.sha256.toLowerCase()) {
    throw new BundleIntegrityError(
      `Manifest SHA-256 mismatch for ${entry.filename}: pinned ${pinnedSha.slice(0, 12)}…, manifest ${entry.sha256.slice(0, 12)}….`,
      { filename: entry.filename, expected: pinnedSha, actual: entry.sha256.toLowerCase() },
    );
  }
  const expectedSha = pinnedSha || entry.sha256.toLowerCase();
  const slot = entry.slot || bundleSlotKey(entry.backend, entry.family);
  const sources = resolveBundleSources(opts);
  let lastErr = null;
  let quotaErr = null;

  for (const source of sources) {
    const url = zipUrlForSource(source, entry);
    onProgress({
      phase: 'download', loaded: 0, total: 0, pct: 0,
      filename: entry.filename, version: entry.version, originKind: source.kind,
    });
    let res;
    try {
      res = await fetch(url);
    } catch (err) {
      lastErr = err;
      continue;
    }
    if (res.status === 429 || res.status === 503) {
      quotaErr = new BundleQuotaError(
        `Cloudflare Worker daily request limit reached (HTTP ${res.status}). Retry later, upload a local bundle .zip, or configure a custom mirror.`,
        { status: res.status, url },
      );
      lastErr = quotaErr;
      continue;
    }
    if (!res.ok) {
      lastErr = new Error(`Failed to download ${entry.filename} (${res.status}) from ${url}`);
      continue;
    }

    const globalCfg = (typeof globalThis !== 'undefined' && globalThis.__bundleConfig) || {};
    const effectiveOpfsThreshold = opts.opfsThresholdBytes ?? globalCfg.opfsThresholdBytes ?? opfsThresholdBytes;
    const contentLength = Number(res.headers.get('Content-Length') || 0);
    const useOpfs = !globalCfg.disableOpfs
      && contentLength >= effectiveOpfsThreshold
      && canUseOpfs()
      && Boolean(res.body?.getReader);

    if (useOpfs) {
      const opfsRes = await streamBundleToOpfs(slot, entry.version, res.body, (loaded) => {
        const pct = contentLength > 0 ? Math.min(99, Math.round((loaded / contentLength) * 100)) : 0;
        onProgress({
          phase: 'download', loaded, total: contentLength, pct,
          filename: entry.filename, version: entry.version, originKind: source.kind, storage: 'opfs',
        });
      });
      if (opfsRes) {
        onProgress({
          phase: 'verify', loaded: opfsRes.bytesWritten, total: contentLength || opfsRes.bytesWritten, pct: 99,
          filename: entry.filename, version: entry.version, originKind: source.kind, storage: 'opfs',
        });
        const opfsFile = await readBundleFromOpfs(slot, entry.version);
        if (!opfsFile) {
          throw new Error(`Failed to read back streamed OPFS bundle ${opfsRes.fileName}`);
        }
        let actualSha;
        try {
          const buf = new Uint8Array(await opfsFile.arrayBuffer());
          actualSha = await verifyBytesSha256(buf, expectedSha, entry.filename);
        } catch (err) {
          await deleteBundleFromOpfs(slot, entry.version);
          throw err;
        }
        const meta = {
          slot,
          backend: entry.backend,
          family: entry.family,
          version: entry.version,
          filename: entry.filename,
          sha256: actualSha,
          size: opfsRes.bytesWritten,
          cachedAt: Date.now(),
          sourceUrl: url,
          originKind: source.kind,
          storage: 'opfs',
          opfsFileName: opfsRes.fileName,
        };
        const store = readMetaStore();
        store[meta.slot] = meta;
        writeMetaStore(store);
        await evictOtherOpfsBundles(slot, entry.version);
        try { navigator.storage?.persist?.().catch(() => {}); } catch {}
        onProgress({
          phase: 'ready', loaded: opfsRes.bytesWritten, total: opfsRes.bytesWritten, pct: 100,
          filename: entry.filename, version: entry.version, sha256: actualSha, originKind: source.kind, storage: 'opfs',
        });
        return { meta, bytes: null, opfs: opfsRes };
      }
    }

    const { bytes, loaded, total } = await readStreamWithProgress(res, entry, onProgress);
    onProgress({
      phase: 'verify', loaded, total, pct: 99,
      filename: entry.filename, version: entry.version, originKind: source.kind,
    });
    // Strict SHA-256 check on every origin — throws BundleIntegrityError if tampered.
    const actualSha = await verifyBytesSha256(bytes, expectedSha, entry.filename);

    onProgress({
      phase: 'store', loaded: bytes.byteLength, total: bytes.byteLength, pct: 99,
      filename: entry.filename, version: entry.version, originKind: source.kind,
    });
    const meta = await storeVerifiedBundle({
      slot,
      backend: entry.backend,
      family: entry.family,
      version: entry.version,
      filename: entry.filename,
      sha256: actualSha,
      bytes,
      sourceUrl: url,
      originKind: source.kind,
    });

    onProgress({
      phase: 'ready', loaded: bytes.byteLength, total: bytes.byteLength, pct: 100,
      filename: entry.filename, version: entry.version, sha256: actualSha, originKind: source.kind,
    });
    return { meta, bytes };
  }

  throw quotaErr || lastErr || new Error(`Failed to download ${entry.filename} from all configured sources`);
}

/**
 * Import a developer- or user-provided local `.zip` bundle (offline fallback or
 * self-supplied file). Strictly verifies SHA-256 against `expectedSha256` (or the
 * release manifest hash if omitted) and refuses to cache tampered archives.
 */
export async function importLocalBundleZip({
  file = null,
  bytes = null,
  backend,
  family,
  version = 'local',
  expectedSha256 = null,
  onProgress = () => {},
  ...opts
} = {}) {
  const filename = file?.name || `arduino-compiler-wasm-v${version}-${bundleSlotKey(backend, family)}.zip`;
  const raw = bytes
    ? (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
    : new Uint8Array(await file.arrayBuffer());

  let shaExpected = expectedSha256 || getPinnedSha256(filename, opts);
  let resolvedVersion = version;
  const vm = filename.match(/^arduino-compiler-wasm-v([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?)-(?:all|clang-|gcc-)/);
  if (vm) resolvedVersion = vm[1];

  if (!shaExpected) {
    // Try looking up the authoritative hash from SHA256SUMS.txt before trusting a local file.
    const manifest = await fetchLatestManifest(opts);
    const hit = manifest.entries.get(filename);
    if (!hit) {
      throw new BundleIntegrityError(
        `No SHA-256 hash found for "${filename}" in SHA256SUMS.txt. Supply the expected SHA-256 to prevent tampered bundles.`,
        { filename, expected: '', actual: '' },
      );
    }
    shaExpected = hit.sha256;
    resolvedVersion = manifest.version || resolvedVersion;
  }

  onProgress({ phase: 'verify', loaded: raw.byteLength, total: raw.byteLength, pct: 50, filename, version: resolvedVersion });
  const actualSha = await verifyBytesSha256(raw, shaExpected, filename);

  const slot = bundleSlotKey(backend, family);
  const meta = await storeVerifiedBundle({
    slot,
    backend,
    family,
    version: resolvedVersion,
    filename,
    sha256: actualSha,
    bytes: raw,
    sourceUrl: `local-file://${filename}`,
    originKind: 'local-file',
  });

  onProgress({ phase: 'ready', loaded: raw.byteLength, total: raw.byteLength, pct: 100, filename, version: resolvedVersion, sha256: actualSha });
  return { meta, bytes: raw };
}

/**
 * Non-destructively check whether a newer release ZIP exists for (backend, family).
 * Never overwrites the cached bundle — callers prompt the user before updating.
 */
export async function checkBundleUpdate(backend, family, opts = {}) {
  const cached = (await hasCachedBundle(backend, family)) ? getCachedBundleMeta(backend, family) : null;
  try {
    const manifest = await fetchLatestManifest(opts);
    const latest = pickBundleEntry(manifest, backend, family);
    if (!latest) {
      return { status: 'missing', cached, latest: null, manifest };
    }
    if (!cached) {
      return { status: 'none', cached: null, latest, manifest };
    }
    if (cached.sha256 === latest.sha256 && cached.version === latest.version) {
      return { status: 'up-to-date', cached, latest, manifest };
    }
    return { status: 'update-available', cached, latest, manifest };
  } catch (err) {
    if (err instanceof BundleQuotaError) {
      return { status: 'quota-exceeded', cached, latest: null, error: err.message };
    }
    return { status: 'offline', cached, latest: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

/**
 * Stream a large bundle ZIP directly into OPFS (Origin Private File System)
 * so huge archives like `esp32-rv32` (673 MB) avoid sitting in JS heap RAM.
 * Falls back cleanly to null when OPFS is unavailable.
 */
export async function streamBundleToOpfs(slot, version, readableStream, onProgress = null) {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory || !readableStream?.getReader) {
    return null;
  }
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('arduino-wasm-bundles', { create: true });
  const fileName = `${slot}-${version}.zip`;
  const fh = await dir.getFileHandle(fileName, { create: true });
  if (!fh.createWritable) return null;
  const writable = await fh.createWritable();
  const reader = readableStream.getReader();
  const FLUSH_BYTES = 4 * 1024 * 1024;
  let pending = [];
  let pendingBytes = 0;
  let bytesWritten = 0;
  let lastProgressAt = 0;
  const flush = async () => {
    if (pendingBytes === 0) return;
    let chunk;
    if (pending.length === 1) {
      chunk = pending[0];
    } else {
      chunk = new Uint8Array(pendingBytes);
      let off = 0;
      for (const p of pending) { chunk.set(p, off); off += p.byteLength; }
    }
    await writable.write(chunk);
    pending = [];
    pendingBytes = 0;
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending.push(value);
      pendingBytes += value.byteLength;
      bytesWritten += value.byteLength;
      if (pendingBytes >= FLUSH_BYTES) {
        await flush();
      }
      if (typeof onProgress === 'function' && (bytesWritten - lastProgressAt >= 2 * 1024 * 1024)) {
        lastProgressAt = bytesWritten;
        onProgress(bytesWritten);
      }
    }
    await flush();
    if (typeof onProgress === 'function') onProgress(bytesWritten);
    await writable.close();
  } catch (err) {
    await writable.abort?.();
    throw err;
  }
  return { fileName, bytesWritten };
}

export async function readBundleFromOpfs(slot, version) {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('arduino-wasm-bundles');
    const fh = await dir.getFileHandle(`${slot}-${version}.zip`);
    return await fh.getFile();
  } catch {
    return null;
  }
}

export async function deleteBundleFromOpfs(slot, version) {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return false;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('arduino-wasm-bundles');
    await dir.removeEntry(`${slot}-${version}.zip`);
    return true;
  } catch {
    return false;
  }
}

async function evictOtherOpfsBundles(slot, keepVersion) {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('arduino-wasm-bundles');
    const prefix = `${slot}-`;
    const keepName = `${slot}-${keepVersion}.zip`;
    if (typeof dir.entries !== 'function') return;
    for await (const [name] of dir.entries()) {
      if (name.startsWith(prefix) && name.endsWith('.zip') && name !== keepName) {
        await dir.removeEntry(name).catch(() => {});
      }
    }
  } catch {
    // Ignore eviction errors.
  }
}

async function findOpfsBundleHandle(backend, family = null) {
  if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('arduino-wasm-bundles');
    if (typeof dir.entries !== 'function') return null;
    const prefix = family
      ? `${bundleSlotKey(backend, family)}-`
      : (backend === 'gcc' ? 'gcc-' : 'clang-');
    const matches = [];
    for await (const [name, entry] of dir.entries()) {
      if (entry.kind === 'file' && name.startsWith(prefix) && name.endsWith('.zip')) {
        matches.push({ name, handle: entry });
      }
    }
    if (matches.length === 0) return null;
    matches.sort((a, b) => a.name.localeCompare(b.name));
    const chosen = matches[matches.length - 1];
    const file = await chosen.handle.getFile();
    const version = chosen.name.slice(prefix.length, -4);
    return { file, name: chosen.name, version, url: `https://opfs.local/${encodeURIComponent(chosen.name)}` };
  } catch {
    return null;
  }
}

function normalizeZipPath(p) {
  let s = String(p || '')
    .replace(/^https?:\/\/[^/]+/i, '')
    .replace(/[?#].*$/, '');
  try { s = decodeURIComponent(s); } catch {}
  return s
    .replace(/^\/+/, '')
    .replace(/^arduino-compiler-wasm\//i, '')
    .replace(/^packs\/main\//i, '')
    .replace(/\\/g, '/');
}

/**
 * Open a cached, SHA-256-verified bundle ZIP from Cache API or OPFS (works in
 * both window and Web Worker contexts without needing localStorage).
 */
export async function openCachedBundleZip(backend, family = null) {
  let targetUrl = null;
  let version = '';
  let sha256 = '';
  let memKey = null;
  let raw = null;

  if (!raw && memoryBundleBytes.size > 0) {
    const slotKey = family ? bundleSlotKey(backend, family) : null;
    const prefix = backend === 'gcc' ? 'gcc-' : 'clang-';
    for (const [k, entry] of memoryBundleBytes) {
      if ((slotKey && k === slotKey) || (!slotKey && k.startsWith(prefix))) {
        sha256 = entry.meta.sha256 || '';
        version = entry.meta.version || '';
        targetUrl = bundleCacheUrl(entry.meta.slot, version);
        memKey = `${targetUrl}#${sha256}`;
        if (openedBundles.has(memKey)) return openedBundles.get(memKey);
        raw = entry.bytes;
        break;
      }
    }
  }

  if (!raw && typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(BUNDLE_CACHE_NAME);
      const slotPrefix = family
        ? `https://bundle.local/${encodeURIComponent(bundleSlotKey(backend, family))}/`
        : `https://bundle.local/${encodeURIComponent(backend === 'gcc' ? 'gcc-' : 'clang-')}`;

      const keys = await cache.keys();
      const matches = keys.filter((req) => req.url.startsWith(slotPrefix));
      if (matches.length > 0) {
        const targetReq = matches[matches.length - 1];
        const resp = await cache.match(targetReq);
        if (resp) {
          sha256 = resp.headers.get('X-Bundle-Sha256') || '';
          version = resp.headers.get('X-Bundle-Version') || '';
          targetUrl = targetReq.url;
          memKey = `${targetUrl}#${sha256}`;
          if (openedBundles.has(memKey)) return openedBundles.get(memKey);
          raw = new Uint8Array(await resp.arrayBuffer());
        }
      }
    } catch {
      // Fall through to OPFS lookup.
    }
  }

  if (!raw) {
    const opfsHit = await findOpfsBundleHandle(backend, family);
    if (!opfsHit) return null;
    targetUrl = opfsHit.url;
    version = opfsHit.version;
    memKey = `${targetUrl}#${opfsHit.file.size}:${opfsHit.file.lastModified}`;
    if (openedBundles.has(memKey)) return openedBundles.get(memKey);
    sha256 = '';
    raw = new Uint8Array(await opfsHit.file.arrayBuffer());
  }

  const { unzipSync } = await import('./vendor/fflate.js');
  const rawEntries = unzipSync(raw);
  const files = new Map();
  for (const [k, v] of Object.entries(rawEntries)) {
    const norm = k.replace(/\\/g, '/').replace(/^\.\//, '');
    files.set(norm, v);
  }
  const handle = {
    url: targetUrl,
    version,
    sha256,
    files,
    getBytes(relPath) {
      const n = normalizeZipPath(relPath);
      const baseVariants = [n];
      if (n.includes(' ')) baseVariants.push(n.replace(/ /g, '_'));
      if (n.includes('_')) baseVariants.push(n.replace(/_/g, ' '));
      const candidates = [];
      for (const v of baseVariants) {
        candidates.push(v);
        if (v.endsWith('.tar.gz')) candidates.push(v.slice(0, -7) + '.tar.br');
        else if (v.endsWith('.tar.br')) candidates.push(v.slice(0, -7) + '.tar.gz');
      }
      for (const c of candidates) {
        if (files.has(c)) return files.get(c);
        for (const [k, v] of files) {
          if (k === c || k.endsWith(`/${c}`)) return v;
        }
      }
      return null;
    },
  };
  openedBundles.set(memKey, handle);
  return handle;
}

/**
 * Look up a request URL inside any cached verified bundle ZIP for `backend`
 * (optionally scoped to `family`). Returns a Response(bytes) on hit or null.
 */
export async function matchCachedBundleResponse(url, backend = 'clang', family = null) {
  const handle = await openCachedBundleZip(backend, family);
  if (!handle) return null;
  const bytes = handle.getBytes(url);
  if (!bytes) return null;
  const lower = String(url).toLowerCase();
  const contentType = lower.endsWith('.wasm') ? 'application/wasm'
    : lower.endsWith('.json') ? 'application/json; charset=utf-8'
      : lower.endsWith('.gz') || lower.endsWith('.tgz') ? 'application/gzip'
        : 'application/octet-stream';
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(bytes.byteLength),
      'X-Bundle-Source': handle.url,
      'X-Bundle-Sha256': handle.sha256,
    },
  });
}
