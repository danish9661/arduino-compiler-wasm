import { assetUrl } from './base-url.js';
import { buildLittleFsImage } from './littlefs-writer.js';
// Browser-side ESP32 filesystem image resolver. Uses harvested mklittlefs images
// when the exact file-set hash matches esp32-fs.json, and builds a real LittleFS
// v2.1 image in-browser for any custom user `data/` files.
import * as fflate from './vendor/fflate.js';

export const E_NO_FS_WRITER = 'E_NO_FS_WRITER';
const canonicalJSON = (v) => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',') + '}';
};
export async function sha256Hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export class FSImageError extends Error {
  constructor(code, message, detail = {}) {
    super(message); this.name = 'FSImageError'; this.code = code; this.detail = detail;
  }
}

/** files: [{name, bytes:ArrayBuffer|Uint8Array}]. Returns null for an empty set. */
export async function resolveFSImage(files, scheme = 'default', fqbn = 'esp32:esp32:esp32') {
  if (!files?.length) return null;
  const res = await fetch(assetUrl('/esp32-fs.json'));
  if (!res.ok) throw new FSImageError(E_NO_FS_WRITER, `filesystem catalog unavailable: HTTP ${res.status}`);
  const catalog = await res.json();
  const entry = catalog.entries.find((e) => e.scheme === scheme && e.fqbn === fqbn);
  if (!entry) {
    throw new FSImageError(E_NO_FS_WRITER,
      `no harvested LittleFS image for partition scheme ${scheme} / ${fqbn}; no bytes were fabricated`,
      { scheme, fqbn });
  }
  const map = {};
  for (const f of files) {
    if (!f.name || f.name.includes('/') || f.name.includes('\\')) {
      throw new FSImageError(E_NO_FS_WRITER, `unsafe data file name: ${f.name}`);
    }
    const bytes = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes);
    map[f.name] = await sha256Hex(bytes);
  }
  const fileSetSha = await sha256Hex(new TextEncoder().encode(canonicalJSON(map)));
  if (fileSetSha !== entry.fileSetSha256) {
    const imageBytes = buildLittleFsImage(files, { size: entry.spiffs.size });
    const imageSha = await sha256Hex(imageBytes);
    return {
      scheme, fqbn, fileSetSha256: fileSetSha,
      url: null, bytes: imageBytes.byteLength, sha256: imageSha,
      offset: entry.spiffs.offset, size: entry.spiffs.size,
      partitionTable: entry.partitionTable,
      tool: 'littlefs-js',
      imageBytes,
    };
  }
  const url = assetUrl(`/esp32-fs/image/${encodeURIComponent(scheme)}.bin`);
  // The dev server pins X-FS-SHA256 on this route, but a plain static host
  // (GitHub Pages) cannot emit custom headers. Fetch the real harvested bytes
  // and verify the pinned hash/size here as well; the worker re-verifies the
  // same bytes before flashing. Nothing is fabricated or accepted unverified.
  const imageRes = await fetch(url);
  if (!imageRes.ok) throw new FSImageError(E_NO_FS_WRITER, `harvested FS image unavailable: HTTP ${imageRes.status}`);
  const image = new Uint8Array(await imageRes.arrayBuffer());
  const serverHash = imageRes.headers.get('X-FS-SHA256');
  if ((serverHash && serverHash !== entry.image.sha256)
    || image.byteLength !== entry.image.bytes
    || await sha256Hex(image) !== entry.image.sha256) {
    throw new FSImageError(E_NO_FS_WRITER, 'harvested FS image failed hash/size verification');
  }
  return {
    scheme, fqbn, fileSetSha256: fileSetSha,
    url, bytes: entry.image.bytes, sha256: entry.image.sha256,
    offset: entry.spiffs.offset, size: entry.spiffs.size,
    partitionTable: entry.partitionTable,
    tool: entry.tool,
  };
}
