// fs-writer — browser-ready, pure-JS API for REAL filesystem partition images.
//
// The caller supplies an ordered data-file set, a selected partition
// (offset/size/fs) and the pinned wasm bytes.  This module creates the
// preview-1 WASI host, writes the manifest/input files in memory, runs the
// matching real-C-library writer (littlefs or SPIFFS), verifies the tool
// hash, and returns the image bytes + sha256.  No WASI internals are exposed.
//
//   const { image, sha256 } = await createFilesystemImage({
//     files: [{ path: '/index.html', data: Uint8Array, mtime: 1700000000 }],
//     partition: { offset: 0x290000, size: 0x160000, fs: 'littlefs' },
//     rootTime: 1700000123,
//     wasmBytes: { littlefs: <Uint8Array>, spiffs: <Uint8Array> },
//   });
//
// On any missing/mismatched artifact or invalid input this throws a named
// FsWriterError (code E_NO_FS_WRITER).  It never fabricates image bytes.
import { WASIHost, WasiExitError, createWasiImports } from './fs-writer/wasi-browser.mjs';

export const PINNED = Object.freeze({
  littlefs: {
    name: 'mklittlefs.wasm', bytes: 247808,
    sha256: '1928df7f1d9e0dc8451137e128aa504afb9e484924880c412fe3d3e334f4fca4',
  },
  spiffs: {
    name: 'mkspiffs.wasm', bytes: 244190,
    sha256: '8046fdaafb39b2ee384ad61956d00bc505317762e7871d7171c95158c8de6a04',
  },
});

export class FsWriterError extends Error {
  constructor(detail) {
    super(detail);
    this.name = 'FsWriterError';
    this.code = 'E_NO_FS_WRITER';
  }
}
const noWriter = detail => { throw new FsWriterError(detail); };
const enc = new TextEncoder();

async function sha256(bytes) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** Derive {offset,size} from an Arduino ESP32 partitions.csv by subtype. */
export function parsePartitionTable(csvText, subtype = 'spiffs') {
  let offset = null, size = null;
  for (const raw of String(csvText).split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const cols = line.split(',').map(c => c.trim());
    if (cols.length < 4 || cols[1].toLowerCase() !== 'data') continue;
    if (cols[2].toLowerCase() !== subtype.toLowerCase()) continue;
    if (offset !== null) noWriter(`partition table has more than one data/${subtype} entry`);
    offset = Number(cols[3]);
    size = Number(cols[4]);
  }
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size))
    noWriter(`no data/${subtype} partition in table`);
  return { offset, size };
}

function normalizeFiles(files) {
  if (!Array.isArray(files) || files.length === 0) noWriter('empty or missing data-file set');
  const seen = new Set();
  return files.map((f, i) => {
    if (!f || typeof f.path !== 'string' || !f.path.startsWith('/') || f.path.endsWith('/'))
      noWriter(`invalid data-file path at index ${i}: ${f && f.path}`);
    if (seen.has(f.path)) noWriter(`duplicate data-file path: ${f.path}`);
    seen.add(f.path);
    const data = f.data instanceof Uint8Array ? f.data : (f.bytes instanceof Uint8Array ? f.bytes : null);
    if (!data) noWriter(`data-file ${f.path} has no Uint8Array bytes`);
    if (!Number.isSafeInteger(f.mtime)) noWriter(`data-file ${f.path} requires an explicit integer mtime`);
    return { path: f.path, data, mtime: Math.trunc(f.mtime), src: `f${i}` };
  });
}

async function resolveWasm(opts, fs) {
  const pin = PINNED[fs];
  let bytes = opts.wasmBytes && (opts.wasmBytes[fs] ?? opts.wasmBytes.get?.(fs));
  if (!bytes && opts.wasmUrls) {
    const url = opts.wasmUrls[fs] ?? opts.wasmUrls.get?.(fs);
    if (url && typeof globalThis.fetch === 'function') {
      const r = await globalThis.fetch(url);
      if (!r.ok) noWriter(`fetch ${url} failed with status ${r.status}`);
      bytes = new Uint8Array(await r.arrayBuffer());
    }
  }
  if (!bytes) noWriter(`pinned ${pin.name} bytes not supplied (pass wasmBytes or wasmUrls)`);
  bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (bytes.length !== pin.bytes) noWriter(`${pin.name} length ${bytes.length} != pinned ${pin.bytes}`);
  const got = await sha256(bytes);
  if (got !== pin.sha256) noWriter(`${pin.name} sha256 ${got} != pinned ${pin.sha256}`);
  return { bytes, sha256: got };
}

async function runWasi({ fs, toolArgs, files, toolName, toolBytes }) {
  const hostFiles = new Map();
  const lines = [];
  for (const f of files) {
    hostFiles.set(`/in/files/${f.src}`, f.data);
    lines.push(`${f.path}\t${f.data.length}\t${f.mtime}\t${f.src}`);
  }
  hostFiles.set('/in/manifest.txt', enc.encode(lines.join('\n') + '\n'));
  const host = new WASIHost({ args: [toolName, ...toolArgs], env: {}, preopens: ['/in', '/out'], files: hostFiles });
  let instance;
  try { ({ instance } = await WebAssembly.instantiate(toolBytes, createWasiImports(host))); }
  catch (e) { noWriter(`WASI instantiate failed: ${e.message}`); }
  host.attach(instance);
  let exitCode = 0;
  try { instance.exports._start(); }
  catch (e) {
    if (e instanceof WasiExitError) exitCode = e.code;
    else noWriter(`WASI guest trapped: ${e.message}`);
  }
  const stderr = host.output.stderr;
  if (exitCode !== 0) noWriter(`WASI tool exited ${exitCode}: ${stderr.slice(0, 400)}`);
  const image = host.files.get('/out/image.bin');
  if (!image) noWriter(`WASI tool produced no image (stderr: ${stderr.slice(0, 200)})`);
  return { image: image instanceof Uint8Array ? image : new Uint8Array(image), stderr };
}

/**
 * Emit a real filesystem image.  All parity-relevant inputs are explicit:
 * file order, per-file mtime, rootTime, partition offset/size and geometry.
 */
export async function createFilesystemImage(opts = {}) {
  const fs = opts.partition?.fs ?? opts.filesystem ?? 'littlefs';
  if (fs !== 'littlefs' && fs !== 'spiffs')
    noWriter(`unsupported filesystem ${JSON.stringify(fs)}; use "littlefs" or "spiffs"`);
  const offset = opts.partition?.offset ?? opts.offset;
  const size = opts.partition?.size ?? opts.size;
  if (!Number.isSafeInteger(offset) || offset < 0) noWriter('invalid partition offset');
  if (!Number.isSafeInteger(size) || size <= 0) noWriter('invalid partition size');
  if (offset % 0x1000 !== 0) noWriter(`partition offset ${offset} is not 4 KiB aligned`);

  const blockSize = opts.blockSize ?? 4096;
  const pageSize = opts.pageSize ?? 256;
  if (blockSize !== 4096 || pageSize !== 256)
    noWriter(`unsupported geometry block=${blockSize} page=${pageSize} (pinned tools: 4096/256)`);
  if (size % blockSize !== 0) noWriter(`partition size ${size} is not block-aligned (${blockSize})`);
  if (size < 8 * blockSize) noWriter('partition too small for filesystem metadata');
  if (!Number.isSafeInteger(opts.rootTime)) noWriter('explicit integer rootTime is required');
  const rootTime = Math.trunc(opts.rootTime);
  const files = normalizeFiles(opts.files);

  const { bytes: toolBytes, sha256: toolHash } = await resolveWasm(opts, fs);
  const toolArgs = fs === 'littlefs'
    ? ['/in/manifest.txt', '/in/files', '/out/image.bin', String(size), String(blockSize), String(rootTime)]
    : ['/in/manifest.txt', '/in/files', '/out/image.bin', String(size), String(blockSize), String(pageSize)];
  const { image, stderr } = await runWasi({
    fs, toolArgs, files, toolBytes,
    toolName: fs === 'littlefs' ? 'mklittlefs-wasi' : 'mkspiffs-wasi',
  });
  if (image.length !== size) noWriter(`image length ${image.length} != partition size ${size}`);
  const imageHash = await sha256(image);
  if (opts.expectedSha256 && opts.expectedSha256 !== imageHash)
    noWriter(`image sha256 ${imageHash} != expected ${opts.expectedSha256}`);

  return {
    image,
    sha256: imageHash,
    offset,
    size,
    fs,
    tool: { name: PINNED[fs].name, sha256: toolHash },
    geometry: { blockSize, pageSize },
    inputs: {
      order: files.map(f => f.path),
      mtimes: files.map(f => f.mtime),
      rootTime,
    },
    stderr,
  };
}

// Backwards-compatible name used by the first slice.
export const writeFilesystemImage = createFilesystemImage;
