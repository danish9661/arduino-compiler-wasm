/**
 * Live PlatformIO Registry v3 library resolver & tarball fetcher for Chrome.
 * `https://api.registry.platformio.org` serves `access-control-allow-origin: *`,
 * so libraries outside our 200 packed catalog can be fetched, SHA-256 verified,
 * and unpacked in-browser with zero server.
 */

const PIO_REGISTRY_API = 'https://api.registry.platformio.org/v3';

function parseTarEntries(tarBytes) {
  const files = [];
  const dec = new TextDecoder();
  let off = 0;
  let longName = null;
  while (off + 512 <= tarBytes.length) {
    const hdr = tarBytes.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = dec.decode(hdr.subarray(0, 100)).replace(/\0.*$/, '');
    const prefix = dec.decode(hdr.subarray(345, 500)).replace(/\0.*$/, '');
    const sizeStr = dec.decode(hdr.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const typeFlag = hdr[156];
    const size = parseInt(sizeStr || '0', 8) || 0;
    const dataStart = off + 512;
    const dataEnd = dataStart + size;
    const nextOff = dataStart + Math.ceil(size / 512) * 512;
    if (typeFlag === 76) { // GNU LongLink 'L'
      longName = dec.decode(tarBytes.subarray(dataStart, dataEnd)).replace(/\0.*$/, '');
    } else if (typeFlag === 0 || typeFlag === 48) { // regular file
      const name = longName || (prefix ? `${prefix}/${rawName}` : rawName);
      longName = null;
      files.push({ name: name.replace(/^\.\//, ''), bytes: tarBytes.slice(dataStart, dataEnd) });
    } else {
      longName = null;
    }
    off = nextOff;
  }
  return files;
}

async function gunzipBytes(gzBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser lacks DecompressionStream(gzip) needed to unpack PlatformIO .tar.gz');
  }
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(gzBytes);
  writer.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}

async function sha256Hex(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Parse a `lib_deps` entry like `bblanchon/ArduinoJson@^7.0.0` or `Wire`. */
export function parsePioLibSpec(raw) {
  let s = String(raw ?? '').trim();
  if (!s || /^https?:\/\//i.test(s) || /^symlink:\/\//i.test(s)) return null;
  let version = null;
  const atIdx = s.lastIndexOf('@');
  if (atIdx > 0) {
    version = s.slice(atIdx + 1).trim();
    s = s.slice(0, atIdx).trim();
  }
  let owner = null;
  let name = s;
  if (s.includes('/')) {
    const parts = s.split('/');
    owner = parts[0].trim();
    name = parts.slice(1).join('/').trim();
  }
  if (!name) return null;
  return { raw: String(raw).trim(), owner, name, version };
}

/** Resolve package metadata from PlatformIO Registry API v3. */
export async function resolvePioRegistryPackage(specOrString, { fetchFn = fetch } = {}) {
  const spec = typeof specOrString === 'string' ? parsePioLibSpec(specOrString) : specOrString;
  if (!spec) throw new Error(`Invalid PlatformIO library spec: ${specOrString}`);

  let owner = spec.owner;
  let name = spec.name;
  if (!owner) {
    const searchUrl = `${PIO_REGISTRY_API}/search?query=${encodeURIComponent(`type:library name:${name}`)}&limit=5`;
    const sr = await fetchFn(searchUrl);
    if (!sr.ok) throw new Error(`PlatformIO Registry search HTTP ${sr.status} for "${name}"`);
    const sdata = await sr.json();
    const hit = (sdata.items ?? []).find((it) => it.name?.toLowerCase() === name.toLowerCase()) ?? sdata.items?.[0];
    if (!hit) throw new Error(`Library "${name}" not found on PlatformIO Registry`);
    owner = hit.owner?.username ?? hit.owner;
    name = hit.name;
  }

  const pkgUrl = `${PIO_REGISTRY_API}/packages/${encodeURIComponent(owner)}/library/${encodeURIComponent(name)}`;
  const r = await fetchFn(pkgUrl);
  if (!r.ok) throw new Error(`PlatformIO Registry HTTP ${r.status} for ${owner}/${name}`);
  const pkg = await r.json();
  const versions = Array.isArray(pkg.versions) ? pkg.versions : [];
  if (!versions.length) throw new Error(`No published versions for ${owner}/${name}`);

  let chosen = versions[0];
  if (spec.version) {
    const cleanVer = spec.version.replace(/^[~^=><\s]+/, '');
    chosen = versions.find((v) => v.name === cleanVer)
      ?? versions.find((v) => String(v.name ?? '').startsWith(cleanVer.split('.')[0]))
      ?? versions[0];
  }
  const file = (chosen.files ?? []).find((f) => /\.tar\.gz$/i.test(f.name || f.download_url || '')) ?? chosen.files?.[0];
  if (!file?.download_url) throw new Error(`No tarball download_url for ${owner}/${name}@${chosen.name}`);

  return {
    owner,
    name,
    version: chosen.name ?? chosen.version,
    downloadUrl: file.download_url,
    sha256: file.checksum?.sha256 ?? null,
    size: file.size ?? null,
    fileName: file.name ?? `${name}.tar.gz`,
  };
}

/** Download, SHA-256 verify, and extract a PlatformIO library tarball in-browser.
 *  Note: `dl.registry.piolabs.com` rejects browser User-Agents with HTTP 403, so
 *  we automatically retry through an optional `proxyUrl` (e.g. Cloudflare Worker
 *  setting `User-Agent: PlatformIO/6.1.16`) if direct fetch returns 403. */
export async function fetchPioLibrary(specOrString, { fetchFn = fetch, onProgress = null, proxyUrl = null } = {}) {
  const meta = await resolvePioRegistryPackage(specOrString, { fetchFn });
  onProgress?.({ phase: 'download', message: `Downloading ${meta.owner}/${meta.name}@${meta.version} from PlatformIO Registry…` });
  let r = await fetchFn(meta.downloadUrl);
  const effectiveProxy = proxyUrl ?? (typeof globalThis !== 'undefined' ? globalThis.__bundleConfig?.pioProxyUrl : null);
  if (r.status === 403 && effectiveProxy) {
    const proxied = `${String(effectiveProxy).replace(/\/+$/, '')}?url=${encodeURIComponent(meta.downloadUrl)}`;
    r = await fetchFn(proxied);
  }
  if (r.status === 403) {
    throw new Error(
      `PlatformIO CDN rejected browser User-Agent (HTTP 403) for ${meta.owner}/${meta.name}@${meta.version}. `
      + `Configure window.__bundleConfig.pioProxyUrl (forwarding User-Agent: PlatformIO/6.1.16) or upload the library ZIP.`,
    );
  }
  if (!r.ok) throw new Error(`HTTP ${r.status} downloading ${meta.downloadUrl}`);
  const gzBytes = new Uint8Array(await r.arrayBuffer());

  if (meta.sha256) {
    const actual = await sha256Hex(gzBytes);
    if (actual !== meta.sha256.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${meta.owner}/${meta.name}@${meta.version}: expected ${meta.sha256}, got ${actual}`);
    }
  }

  onProgress?.({ phase: 'extract', message: `Unpacking ${meta.name}@${meta.version}…` });
  const tarBytes = await gunzipBytes(gzBytes);
  const rawFiles = parseTarEntries(tarBytes);

  // Strip optional single top-level directory prefix from archive entries.
  const firstSegs = new Set(rawFiles.map((f) => f.name.split('/')[0]));
  const stripPrefix = firstSegs.size === 1 && rawFiles.every((f) => f.name.includes('/'));
  const files = rawFiles
    .map((f) => ({
      name: stripPrefix ? f.name.slice(f.name.indexOf('/') + 1) : f.name,
      bytes: f.bytes,
    }))
    .filter((f) => f.name && /\.(h|hpp|c|cpp|cc|cxx|S|s|json|properties)$/i.test(f.name));

  return { ...meta, files };
}
