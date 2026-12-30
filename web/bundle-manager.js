// Bundle ZIP downloader, SHA-256 verifier, Cache API store, and non-destructive
// update checker for arduino-compiler-wasm.
//
// Frontend ships UI only; each board family's compiler engine (cores, built-in
// libraries, packed libraries, and toolchain binary) is downloaded once through
// the Cloudflare Worker CORS proxy as a single SHA-256-verified `.zip` bundle,
// cached in the browser Cache API, and reused until the user approves an update.

export const BUNDLE_PROXY_BASE =
  'https://arduino-wasm-proxy.muhd-danish9661.workers.dev';
export const BUNDLE_CACHE_NAME = 'arduino-wasm-bundles-v1';
const META_STORAGE_KEY = 'arduino-wasm-bundle-meta-v1';

const ESP32_XTENSA_RE = /(?:^|[:\-_])esp32(?:s3)?(?:$|[:\-_])/i;
const ESP32_RV32_RE = /esp32(?:c3|c5|c6|h2|p4|s31)/i;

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
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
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
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(BUNDLE_CACHE_NAME);
    const match = await cache.match(bundleCacheUrl(meta.slot, meta.version));
    return !!match;
  } catch {
    return false;
  }
}

export async function fetchLatestManifest({ proxyBase = BUNDLE_PROXY_BASE, tag = 'latest' } = {}) {
  const url = `${proxyBase.replace(/\/+$/, '')}/${encodeURIComponent(tag)}/SHA256SUMS.txt`;
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to fetch release SHA256SUMS.txt (${res.status}) from ${url}`);
  }
  const text = await res.text();
  const parsed = parseSha256Sums(text);
  if (!parsed.version || parsed.entries.size === 0) {
    throw new Error('Release SHA256SUMS.txt was empty or missing arduino-compiler-wasm ZIP entries');
  }
  return { ...parsed, tag, url };
}

/**
 * Download a family bundle ZIP via the Cloudflare Worker proxy, verify its
 * SHA-256 against SHA256SUMS.txt, store it in Cache API, and evict older
 * cached versions of the same slot.
 */
export async function downloadAndCacheBundle({
  entry,
  proxyBase = BUNDLE_PROXY_BASE,
  onProgress = () => {},
} = {}) {
  if (!entry?.filename || !entry?.sha256 || !entry?.version) {
    throw new Error('downloadAndCacheBundle requires a manifest entry with filename, sha256, and version');
  }
  const tag = `v${entry.version}`;
  const url = `${proxyBase.replace(/\/+$/, '')}/${encodeURIComponent(tag)}/${encodeURIComponent(entry.filename)}`;
  onProgress({ phase: 'download', loaded: 0, total: 0, pct: 0, filename: entry.filename, version: entry.version });

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to download ${entry.filename} (${res.status})`);
  }

  const total = Number(res.headers.get('Content-Length') || 0);
  const chunks = [];
  let loaded = 0;

  if (res.body?.getReader) {
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
      onProgress({ phase: 'download', loaded, total, pct, filename: entry.filename, version: entry.version });
    }
  } else {
    const ab = await res.arrayBuffer();
    const u8 = new Uint8Array(ab);
    chunks.push(u8);
    loaded = u8.byteLength;
  }

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }

  onProgress({ phase: 'verify', loaded, total: total || loaded, pct: 99, filename: entry.filename, version: entry.version });
  const actualSha = await sha256Hex(bytes);
  if (actualSha !== entry.sha256.toLowerCase()) {
    throw new Error(
      `SHA-256 mismatch for ${entry.filename}: expected ${entry.sha256.slice(0, 12)}…, got ${actualSha.slice(0, 12)}…`,
    );
  }

  const meta = {
    slot: entry.slot || bundleSlotKey(entry.backend, entry.family),
    backend: entry.backend,
    family: entry.family,
    version: entry.version,
    filename: entry.filename,
    sha256: actualSha,
    size: bytes.byteLength,
    cachedAt: Date.now(),
    sourceUrl: url,
  };

  if (typeof caches !== 'undefined') {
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

  onProgress({ phase: 'ready', loaded: bytes.byteLength, total: bytes.byteLength, pct: 100, filename: entry.filename, version: entry.version, sha256: actualSha });
  return { meta, bytes };
}

/**
 * Non-destructively check whether a newer release ZIP exists for (backend, family).
 * Never overwrites the cached bundle — callers prompt the user before updating.
 */
export async function checkBundleUpdate(backend, family, { proxyBase = BUNDLE_PROXY_BASE } = {}) {
  const cached = (await hasCachedBundle(backend, family)) ? getCachedBundleMeta(backend, family) : null;
  try {
    const manifest = await fetchLatestManifest({ proxyBase });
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
    return { status: 'offline', cached, latest: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export function formatBytes(n) {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}
