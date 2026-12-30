// Lazy browser loader for standalone RP2040/RP2350 `picotool.wasm` (`.elf` -> exact `.uf2`).
// Fetches from the live Cloudflare Worker CORS proxy and caches in Cache API.

import { GCC_WASM_PROXY_BASE } from './gcc-toolchain.js';

export const PICOTOOL_ARCHIVE_URL = `${GCC_WASM_PROXY_BASE}/picotool-wasm-2.2.0.tar.gz`;
const CACHE_NAME = 'gcc-wasm-v1';

let _modulePromise = null;

function extractTarEntries(tarBytes) {
  const out = new Map();
  const dec = new TextDecoder();
  let off = 0;
  while (off + 512 <= tarBytes.length) {
    const hdr = tarBytes.subarray(off, off + 512);
    if (hdr[0] === 0) break;
    const name = dec.decode(hdr.subarray(0, 100)).replace(/\0.*$/, '');
    const sizeStr = dec.decode(hdr.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const size = sizeStr ? parseInt(sizeStr, 8) : 0;
    const typeFlag = String.fromCharCode(hdr[156] || 48);
    off += 512;
    if (typeFlag === '0' || typeFlag === '\0') {
      out.set(name.replace(/^\.\//, ''), tarBytes.slice(off, off + size));
    }
    off += Math.ceil(size / 512) * 512;
  }
  return out;
}

async function gunzip(bytes) {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function loadArchive(url = PICOTOOL_ARCHIVE_URL) {
  let bytes = null;
  if (typeof caches !== 'undefined') {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(url);
    if (hit) bytes = new Uint8Array(await hit.arrayBuffer());
  }
  if (!bytes) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch picotool archive (${res.status}): ${url}`);
    bytes = new Uint8Array(await res.arrayBuffer());
    if (typeof caches !== 'undefined') {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/gzip' } }));
    }
  }
  return extractTarEntries(await gunzip(bytes));
}

export async function loadPicotool(url = PICOTOOL_ARCHIVE_URL) {
  if (!_modulePromise) {
    _modulePromise = (async () => {
      const files = await loadArchive(url);
      const mjsBytes = files.get('picotool.mjs');
      const wasmBytes = files.get('picotool.wasm');
      if (!mjsBytes || !wasmBytes) throw new Error('picotool archive missing picotool.mjs/picotool.wasm');
      const blobUrl = URL.createObjectURL(new Blob([mjsBytes], { type: 'text/javascript' }));
      const factory = (await import(/* @vite-ignore */ blobUrl)).default;
      const module = await WebAssembly.compile(wasmBytes);
      return { factory, module };
    })();
  }
  return _modulePromise;
}

export async function elfToUf2(elfBytes, { family = 'rp2040', url = PICOTOOL_ARCHIVE_URL } = {}) {
  const { factory, module } = await loadPicotool(url);
  let stderr = '';
  const inst = await factory({
    noInitialRun: true,
    noExitRuntime: false,
    printErr: (s) => { stderr += `${s}\n`; },
    instantiateWasm: (imports, ok) => {
      WebAssembly.instantiate(module, imports).then((i) => ok(i, module));
      return {};
    },
    preRun: [(m) => {
      m.FS.writeFile('/in.elf', elfBytes instanceof Uint8Array ? elfBytes : new Uint8Array(elfBytes));
    }],
  });
  const argv = ['uf2', 'convert', '--family', family, '/in.elf', '/out.uf2'];
  let status = 0;
  try {
    status = inst.callMain(argv);
  } catch (e) {
    if (typeof e?.status === 'number') status = e.status;
    else throw e;
  }
  if (status !== 0) {
    throw new Error(`picotool uf2 convert failed (${status}):\n${stderr}`);
  }
  return inst.FS.readFile('/out.uf2');
}
