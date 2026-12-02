import { assetUrl } from './base-url.js';
// Browser half of the source-identity GCC-only fallback contract documented in
// main docs/gcc-only-libraries.md and implemented in packs/gcc-fallback.mjs.
// No GCC-in-browser, no runtime server, no fabricated object bytes: a prebuilt
// CI GCC pack is selected ONLY when the uploaded ZIP's canonical source sha256
// is identical to the catalog entry for name@version@family@flagsHash.
import * as fflate from './vendor/fflate.js';

export const GCC_SOURCE_MISMATCH = 'GCC_SOURCE_MISMATCH';
export const GCC_PACK_NOT_FOUND = 'GCC_PACK_NOT_FOUND';
export const GCC_PACK_INTEGRITY = 'GCC_PACK_INTEGRITY';
export const keyOf = ({ name, version, family = 'avr', flagsHash }) =>
  `${name}@${version}@${family}@${flagsHash}`;
export const logLineFor = (name, version) =>
  `source verified identical to catalog ${name}@${version} — using CI GCC pack (clang cannot compile this source)`;

function canonicalJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  return '{' + Object.keys(value).sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJSON(value[k])}`).join(',') + '}';
}
async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Same recipe as packs/gcc-fallback.mjs sourceTreeSha256FromZip: canonical JSON
 *  of { relativePath: sha256(bytes) } over every file, one common root stripped. */
export async function canonicalSourceSha256(zipBytes) {
  const unzipped = fflate.unzipSync(zipBytes);
  let entries = Object.entries(unzipped)
    .filter(([p]) => !p.endsWith('/'))
    .map(([p, bytes]) => [p.replace(/^\.?\//, ''), bytes]);
  if (!entries.length) throw new Error('source tree is empty — refusing to hash');
  const roots = new Set(entries.map(([p]) => p.split('/')[0]));
  if (roots.size === 1 && !entries.some(([p]) => p.split('/').length === 1)) {
    const root = [...roots][0];
    entries = entries.map(([p, bytes]) => [p.slice(root.length + 1), bytes]);
  }
  const map = {};
  for (const [p, bytes] of entries) {
    if (map[p] !== undefined) throw new Error(`duplicate canonical source path: ${p}`);
    map[p] = await sha256Hex(bytes);
  }
  return sha256Hex(new TextEncoder().encode(canonicalJSON(map)));
}

export class GCCFallbackError extends Error {
  constructor(code, message, detail = {}) {
    super(message);
    this.name = 'GCCFallbackError';
    this.code = code;
    this.detail = detail;
  }
}

/** Return null when the uploaded library is NOT a GCC-only catalog entry: the
 *  normal clang path remains available. A named error is raised for a source
 *  mismatch, a missing pack or a failed hash verification. */
export async function maybeResolveGCCFallback({
  zipBytes, name, version, family = 'avr', flagsHash,
}) {
  if (!name || !version || !flagsHash) return null;
  const key = keyOf({ name, version, family, flagsHash });
  const res = await fetch(assetUrl('/gcc-fallback/catalog.json'));
  if (!res.ok) throw new GCCFallbackError(GCC_PACK_NOT_FOUND, `GCC catalog unavailable: HTTP ${res.status}`);
  const catalog = await res.json();
  const entry = catalog.entries[key];
  if (!entry) return null; // not a GCC-only library: no fallback claim
  const clangStderr = catalog.clangStderr ?? entry.clangStderr ?? '';
  const actual = await canonicalSourceSha256(zipBytes);
  if (actual !== entry.sourceSha256) {
    const message = `source sha256 mismatch for ${key}: uploaded ZIP = ${actual}, catalog = ${entry.sourceSha256}.\n`
      + 'requires a CI-built pack for this source; in-page clang cannot compile it.\n'
      + `exact clang stderr follows:\n${clangStderr}`;
    throw new GCCFallbackError(GCC_SOURCE_MISMATCH, message,
      { clangStderr, expectedSha256: entry.sourceSha256, actualSha256: actual });
  }
  if (entry.name !== name || entry.version !== version || entry.family !== family || entry.flagsHash !== flagsHash) {
    throw new GCCFallbackError(GCC_PACK_INTEGRITY, `catalog entry key does not match its fields: ${key}`);
  }
  // Static hosts publish the pinned .tar.br sources transcoded to raw gzip;
  // the dev server serves both encodings. assetUrl keeps the project-site
  // (GitHub Pages) prefix, and getPack() rewrites .tar.br -> .tar.gz anyway.
  const url = assetUrl(`/gcc-fallback/pack/${encodeURIComponent(key)}/pack.tar.gz`);
  const head = await fetch(url, { method: 'HEAD' });
  if (!head.ok) {
    throw new GCCFallbackError(GCC_PACK_INTEGRITY, `CI GCC pack unavailable: HTTP ${head.status}`, { clangStderr });
  }
  // Only the dev server can send X-Pack-SHA256 (pinned to the SOURCE artifact);
  // a static host cannot emit custom headers. When present it must match. The
  // Content-Length of a .tar.gz route is the gzip length, not entry.bytes, so
  // it is deliberately not compared here. Integrity is enforced afterwards by
  // getPack(), which re-hashes every file in meta.json after decompression.
  const headerSha = head.headers.get('X-Pack-SHA256');
  if (headerSha && headerSha !== entry.sha256) {
    throw new GCCFallbackError(GCC_PACK_INTEGRITY, 'CI GCC pack hash header mismatch', {
      clangStderr, expectedSha256: entry.sha256,
    });
  }
  const logLine = logLineFor(name, version);
  return {
    schema: 1, name, version, family, flagsHash, key,
    sourceSha256: actual, sha256: entry.sha256, bytes: entry.bytes,
    url, logLine, verified: true,
  };
}
