#!/usr/bin/env node
// Static dev server for the browser compile demo.
//
// The toolchain is NOT in this repo and NOT our build: it is the hash-pinned
// permanent REFERENCE cache at /home/.../wasm-compiler-cache/toolchain/clang-v3
// (symlinked at /tmp/opencode/reference-toolchain). We serve its immutable bytes
// with the exact Content-Length and the hash in a header, so the worker can
// pin its Cache API entry to the same artifact. No request-time compiling here.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ESP32_ASSETS } from './esp32-assets.js';

const WEB = path.dirname(fileURLToPath(import.meta.url));
// Repo root derived from this file's location (web/..), overridable for
// worktree layouts. Pack paths are repo-relative (`dist/...`); older registry
// snapshots recorded absolute host paths — relPackPath() normalises both.
const MAIN = process.env.MAIN_ROOT || path.resolve(WEB, '..');
const LOCAL_TOOLCHAIN = path.join(MAIN, 'toolchain/clang-v3');
const LEGACY_TOOLCHAIN = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const TOOLCHAIN = process.env.TOOLCHAIN_DIR
  || (fs.existsSync(path.join(LOCAL_TOOLCHAIN, 'clang.wasm')) ? LOCAL_TOOLCHAIN : LEGACY_TOOLCHAIN);
const LOCAL_GCC_AVR = path.join(MAIN, 'toolchain/gcc-avr');
const GCC_AVR = process.env.GCC_AVR_DIR
  || (fs.existsSync(path.join(LOCAL_GCC_AVR, 'tools/avr-gcc.wasm')) ? LOCAL_GCC_AVR : '');
const relPackPath = (p) => {
  const s = String(p ?? '');
  const i = s.indexOf('dist/');
  return (i >= 0 ? s.slice(i) : s).replace(/^\/+/, '');
};
const STORE = path.join(MAIN, 'dist/library-store');

// Dev-only transcode of the pinned .tar.br sources into the .tar.gz bytes the
// browser fetches on static hosts. The source hash is verified before any
// transcoding; X-Pack-SHA256 stays the pinned SOURCE artifact digest so the
// client's header check matches its manifest. No tracked dist asset is changed.
const gzipTranscodeCache = new Map();
const gzipTranscodePending = new Map();
function sendPack(req, res, out, sha, extraHeaders, asGzip) {
  res.writeHead(200, {
    'Content-Type': asGzip ? 'application/gzip' : 'application/x-tar',
    ...(asGzip ? {} : { 'Content-Encoding': 'br' }),
    'Content-Length': String(out.length),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Pack-SHA256': sha,
    ...extraHeaders,
  });
  if (req.method === 'HEAD') { res.end(); return; }
  res.end(out);
}
function packResponse(req, res, buf, sha, extraHeaders, asGzip) {
  if (!asGzip) { sendPack(req, res, buf, sha, extraHeaders, false); return; }
  const cached = gzipTranscodeCache.get(sha);
  if (cached) { sendPack(req, res, cached, sha, extraHeaders, true); return; }
  // Transcode off the event loop. The old synchronous brotli+gzip calls
  // blocked every other pack/asset request for ~2 s on the 25 MB ESP32 pack,
  // which made a parallel cold build look serial in local timings.
  const pending = gzipTranscodePending.get(sha);
  if (pending) { pending.push({ req, res, extraHeaders }); return; }
  const waiters = [{ req, res, extraHeaders }];
  gzipTranscodePending.set(sha, waiters);
  zlib.brotliDecompress(buf, (err, tar) => {
    if (err) {
      gzipTranscodePending.delete(sha);
      for (const w of waiters) { w.res.writeHead(500); w.res.end(`pack transcode failed: ${err.message}`); }
      return;
    }
    zlib.gzip(tar, { level: 6 }, (err2, out) => {
      gzipTranscodePending.delete(sha);
      if (err2) {
        for (const w of waiters) { w.res.writeHead(500); w.res.end(`pack transcode failed: ${err2.message}`); }
        return;
      }
      gzipTranscodeCache.set(sha, out);
      for (const w of waiters) sendPack(w.req, w.res, out, sha, w.extraHeaders, true);
    });
  });
}

const STM32_SYSROOT = {
  file: path.join(WEB, 'stm32-sysroot.tar.br'),
  bytes: 3540557,
  sha256: '2208b80d1f8f1c1218ea4dd1c6f7bea0308f3c29cc27a1bc5b026346c7484aca',
};
// Immutable, hash-pinned packs from the main lane's real CI output. Nothing is
// copied into this worktree; the dev server only serves verified bytes.
const PACKS = {
  'avr-uno': {
    file: path.join(MAIN, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno/c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br'),
    bytes: 950205,
    sha256: 'c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224',
    name: 'arduino:avr:uno',
  },
  'rp2040-pico-full': {
    file: path.join(MAIN, 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br'),
    bytes: 2426725,
    sha256: '6477476435722efde7abbf4cb0831fa7da5dc9d09d983586fb60ba47b4914e2d',
    name: 'rp2040:rp2040:rpipico (full headers)',
  },
  'rp2040-pico-pruned': {
    file: path.join(MAIN, 'dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br'),
    bytes: 2355764,
    sha256: 'bf23be7df4ed0ab7a079b8049e9038ce3091420389cc608e5f213e240ceece27',
    name: 'rp2040:rp2040:rpipico (pruned headers + archive + plan)',
  },
  'stm32-f1-bluepill_f103c8': {
    file: path.join(MAIN, 'dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-GenF1-pnum=BLUEPILL_F103C8/5509950b606e/pack.tar.br'),
    bytes: 3373834,
    sha256: '8ed7121555716d366c58aaf44d4ebe19044aa05d8814fb90438f0fc21e0a5422',
    name: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  },
  'esp32-classic': {
    file: path.join(MAIN, 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br'),
    bytes: 25568431,
    sha256: 'd50a923843df3d13a58c52bf035f13727f3f41dc73da214e605cebd54071cf27',
    name: 'esp32:esp32:esp32 (real CI core pack)',
  },
  'esp32-c3': {
    file: path.join(MAIN, 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c3/cb661e7bf54c/pack.tar.br'),
    bytes: 27451665,
    sha256: '093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470',
    name: 'esp32:esp32:esp32c3 (real CI core pack)',
  },
};
// Full-UI pack index: generated from real packs in main dist/. Every entry is
// verified by exact size + sha256 on every request. Legacy PACKS above stay the
// authoritative route for the existing suites; the index covers the rest.
const PACK_FILES = JSON.parse(fs.readFileSync(path.join(WEB, 'pack-files.json'), 'utf8')).files;
// Authoritative FQBN registry + 100-row manifests from read-only main. These
// are the ONLY source for the browser board list and library table.
const FQBN_REGISTRY = JSON.parse(fs.readFileSync(path.join(MAIN, 'data/fqbns.json'), 'utf8'));
// Source-identity GCC fallback catalog (FastLED AVR). The pack is selected only
// when an uploaded ZIP's canonical source tree is byte-identical.
const GCC_CATALOG = JSON.parse(fs.readFileSync(path.join(MAIN, 'dist/gcc-fallback/catalog.json'), 'utf8'));
const ESP32_FS = JSON.parse(fs.readFileSync(path.join(WEB, 'esp32-fs.json'), 'utf8'));
const MAIN_PACKS = new Map();

for (const b of FQBN_REGISTRY.fqbns) {
  if (b.corePack?.repoPath) {
    MAIN_PACKS.set(relPackPath(b.corePack.repoPath), { bytes: b.corePack.bytes, sha256: b.corePack.sha256, name: b.fqbn });
  }
  // Family-header dedup layers (corePack.layers + board-runtime pruned packs'
  // layers) are served through the same /packs/main/ route with hash checks.
  for (const layer of b.corePack?.layers ?? []) {
    if (layer?.repoPath) {
      MAIN_PACKS.set(relPackPath(layer.repoPath), { bytes: layer.bytes, sha256: layer.sha256, name: layer.key ?? b.fqbn });
    }
  }
  const manifestPath = path.join(MAIN, b.libraryManifest);
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const row of [...(manifest.rows ?? []), ...(manifest.extensions ?? [])]) {
      const repoPath = row.pack?.repoPath ?? row.pack?.path;
      if (row.status === 'packed' && repoPath) {
        MAIN_PACKS.set(relPackPath(repoPath), {
          bytes: row.pack.bytes, sha256: row.pack.sha256,
          name: `${row.name}@${row.pack.version}`,
        });
      }
    }
  }
}
try {
  const runtime = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
  for (const b of runtime.boards ?? []) {
    for (const p of b.packs ?? []) {
      for (const layer of p.layers ?? []) {
        if (layer?.repoPath) {
          MAIN_PACKS.set(relPackPath(layer.repoPath), { bytes: layer.bytes, sha256: layer.sha256, name: layer.key ?? p.key });
        }
      }
    }
  }
} catch { /* board-runtime is optional for layer registration */ }
let storeIndex = null;
function packEntry(key) {
  if (!storeIndex) {
    const entries = JSON.parse(fs.readFileSync(path.join(STORE, 'store.json'), 'utf8')).entries;
    storeIndex = new Map(Object.entries(entries).map(([k, e]) => [k, {
      ...e, file: path.join(STORE, k, 'pack.tar.br'),
    }]));
  }
  return storeIndex.get(key);
}
const EXPECTED = {
  'clang.wasm': { bytes: 80735841, sha256: '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5', type: 'application/wasm' },
  'include.tgz': { bytes: 1111224, sha256: '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d', type: 'application/gzip' },
};
// Published beside the bytes by the Pages workflow; served from the repo
// locally so the banner's license link works on both origins.
const TOOLCHAIN_DOCS = {
  'LICENSE-LLVM.txt': 'text/plain; charset=utf-8',
  'LICENSE-MIT-clang-headers.txt': 'text/plain; charset=utf-8',
  'LICENSE-wasi-libc.txt': 'text/plain; charset=utf-8',
  'ATTRIBUTION-clang-wasm.md': 'text/markdown; charset=utf-8',
};
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const verification = {};
for (const [name, want] of Object.entries(EXPECTED)) {
  const file = path.join(TOOLCHAIN, name);
  try {
    const st = fs.statSync(file);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    verification[name] = {
      bytes: st.size, sha256: hash,
      ok: st.size === want.bytes && hash === want.sha256,
    };
  } catch (e) {
    verification[name] = { bytes: 0, sha256: null, ok: false, error: e.message };
  }
}

const portArgIndex = process.argv.indexOf('--port');
const port = Number(process.env.PORT ?? (portArgIndex >= 0 ? process.argv[portArgIndex + 1] : 8791));
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/api/health') {
    const ok = Object.values(verification).every(v => v.ok);
    res.writeHead(ok ? 200 : 503, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({
      ok,
      toolchain: {
        version: 'clang-v3',
        path: TOOLCHAIN,
        provenance: 'reference clang.wasm + include.tgz from our mirror — NOT our build; no L2 / no ready claim',
        files: verification,
      },
      web: WEB,
      packs: {
        main: MAIN,
        core: 'avr-uno (950205 B, sha c4c2bd78…); rp2040-pico full+pruned; stm32-f1 (sha 8ed71215…); esp32-classic + esp32-c3 real CI packs',
        stm32F1: '8ed7121555716d366c58aaf44d4ebe19044aa05d8814fb90438f0fc21e0a5422',
        esp32Aux: Object.fromEntries(Object.entries(ESP32_ASSETS).map(([k, v]) => [k, `${v.bytes} B sha=${v.sha256.slice(0, 12)}`])),
        libraryStore: path.join(STORE, 'store.json'),
      },
    }, null, 2) + '\n');
    return;
  }

  if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }

  // Optional local AVR GCC-WASM toolchain bundle (same-origin, zero CORS issues).
  if (pathname === '/toolchain/gcc-avr/status.json') {
    const body = JSON.stringify({
      available: Boolean(GCC_AVR),
      boards: ['arduino:avr:uno', 'arduino:avr:nano:cpu=atmega328old', 'arduino:avr:mega:cpu=atmega2560', 'arduino:avr:leonardo'],
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  if (pathname.startsWith('/toolchain/gcc-avr/')) {
    if (!GCC_AVR) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('AVR GCC-WASM bundle not configured (set GCC_AVR_DIR or unpack to toolchain/gcc-avr)');
      return;
    }
    const rel = pathname.slice('/toolchain/gcc-avr/'.length);
    const full = path.resolve(GCC_AVR, rel);
    if (!full.startsWith(path.resolve(GCC_AVR) + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      res.writeHead(404); res.end('not found'); return;
    }
    const ext = path.extname(full).toLowerCase();
    const mime = ext === '.wasm' ? 'application/wasm'
      : ext === '.mjs' || ext === '.js' ? 'text/javascript; charset=utf-8'
      : ext === '.tar' ? 'application/x-tar'
      : 'application/octet-stream';
    const stat = fs.statSync(full);
    res.writeHead(200, {
      'Content-Type': mime,
      'Content-Length': String(stat.size),
      'Cache-Control': 'public, max-age=3600',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(full).pipe(res);
    return;
  }

  // The local dev server publishes every pack, so the deployment availability
  // file is an explicit empty list rather than a 404. The UI then keeps full
  // fallback enabled locally (the Pages deployment uses the real file).
  if (pathname === '/pack-availability.json') {
    const body = Buffer.from(JSON.stringify({
      schema: 1,
      source: 'web/dev-server.mjs',
      note: 'local dev server: every referenced pack is published, full-pack fallback stays available',
      unpublished: [],
    }, null, 2) + '\n');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-cache',
    });
    res.end(body);
    return;
  }

  // Verified FQBN registry and the 100-row manifest for a selected board.
  // Both are pure read-only main data; nothing is regenerated at request time.
  if (pathname === '/fqbns.json') {
    const buf = fs.readFileSync(path.join(MAIN, 'data/fqbns.json'));
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-cache',
      'X-Fqbn-Registry': 'read-only main data/fqbns.json',
    });
    res.end(buf);
    return;
  }
  const fqbnManifest = /^\/(?:data\/)?fqbns\/([A-Za-z0-9._-]+)\/libraries\.json$/.exec(pathname);
  if (fqbnManifest) {
    const entry = FQBN_REGISTRY.fqbns.find((b) => b.slug === fqbnManifest[1]);
    if (!entry) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('unknown FQBN slug'); return; }
    const buf = fs.readFileSync(path.join(MAIN, entry.libraryManifest));
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-cache',
      'X-Fqbn-Manifest': entry.fqbn,
    });
    res.end(buf);
    return;
  }

  // Engine data: core-library policy and the generated library index. Both
  // are read-only main data; the UI fetches the policy, the engine/API reads
  // the index.
  if (pathname === '/data/core-libraries.json' || pathname === '/libraries/index.json') {
    const file = pathname === '/data/core-libraries.json'
      ? path.join(MAIN, 'data/core-libraries.json')
      : path.join(MAIN, 'libraries/index.json');
    let buf;
    try { buf = fs.readFileSync(file); }
    catch (e) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end(`not found: ${pathname}`); return; }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-cache',
      'X-Engine-Data': path.relative(MAIN, file),
    });
    res.end(buf);
    return;
  }

  // Pure engine modules imported by the browser. The same files are the npm
  // package's source, so the UI and a Node adapter cannot drift.
  if (pathname.startsWith('/src/engine/')) {
    const rel = pathname.slice('/src/engine/'.length);
    const base = path.join(MAIN, 'src/engine');
    const file = path.resolve(base, rel);
    if (!file.startsWith(base + path.sep) || !file.endsWith('.js')) {
      res.writeHead(403, { 'Content-Type': 'text/plain' }); res.end('forbidden'); return;
    }
    let buf;
    try { buf = fs.readFileSync(file); }
    catch (e) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME['.js'],
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
    return;
  }

  // Harvested, hash-pinned ESP32 filesystem evidence (real partition table +
  // real mklittlefs image). Served only for exact harvested keys.
  if (pathname === '/esp32-fs.json') {
    const buf = fs.readFileSync(path.join(WEB, 'esp32-fs.json'));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(buf.length), 'Cache-Control': 'no-cache' });
    res.end(buf); return;
  }
  const fsAsset = /^\/esp32-fs\/(partition-table|image)\/([A-Za-z0-9._-]+)\.bin$/.exec(pathname);
  if (fsAsset) {
    const entry = ESP32_FS.entries.find((e) => e.scheme === fsAsset[2]);
    const spec = entry && (fsAsset[1] === 'partition-table' ? entry.partitionTable : entry.image);
    if (!spec) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('unknown FS asset'); return; }
    let buf;
    try { buf = fs.readFileSync(path.join(WEB, spec.file)); }
    catch (e) { res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(e.message); return; }
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    if (hash !== spec.sha256 || buf.length !== spec.bytes) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end('FS asset hash/size mismatch'); return;
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream',
      'Content-Length': String(buf.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-FS-SHA256': hash, 'X-FS-Provenance': 'real mklittlefs / installed core partition table' });
    if (req.method === 'HEAD') { res.end(); return; }
    res.end(buf); return;
  }
  // Static GCC-only catalog. The UI uses it for source-identity matching only;
  // clang never runs inside GCC and no object bytes are invented.
  if (pathname === '/gcc-fallback/catalog.json') {
    const buf = fs.readFileSync(path.join(MAIN, 'dist/gcc-fallback/catalog.json'));
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'no-cache',
      'X-GCC-Catalog': 'read-only main dist/gcc-fallback/catalog.json',
    });
    res.end(buf);
    return;
  }
  const gccPack = /^\/gcc-fallback\/pack\/([^/]+)\/pack\.tar\.(br|gz)$/.exec(pathname);
  if (gccPack) {
    const entry = GCC_CATALOG.entries[gccPack[1]];
    if (!entry) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('unknown GCC fallback pack'); return; }
    let buf;
    try { buf = fs.readFileSync(path.join(MAIN, entry.packPath)); }
    catch (e) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end(`GCC pack unreadable: ${e.message}`);
      return;
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== entry.sha256 || buf.length !== entry.bytes) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('GCC fallback pack hash/size mismatch');
      return;
    }
    packResponse(req, res, buf, sha, {
      'X-Pack-Key': gccPack[1],
      'X-Pack-Name': `${entry.name}@${entry.version} (CI GCC pack)`,
      'X-Pack-Provenance': 'read-only main dist/gcc-fallback - real CI GCC pack, source identity verified',
    }, gccPack[2] === 'gz');
    return;
  }

  // Immutable packs referenced by the registry/100-row manifests. A path is
  // served only if it is listed there, and its exact size + sha256 are checked.
  if (pathname.startsWith('/packs/main/')) {
    const repoPath = relPackPath(decodeURIComponent(pathname.slice('/packs/main/'.length)));
    const sourcePath = repoPath.replace(/\.tar\.gz$/, '.tar.br');
    const spec = MAIN_PACKS.get(sourcePath);
    if (!spec || sourcePath.includes('..') || !/pack\.tar\.(br|gz)$/.test(repoPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('pack not in verified FQBN registry');
      return;
    }
    let buf;
    try { buf = fs.readFileSync(path.join(MAIN, sourcePath)); }
    catch (e) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end(`pack unreadable: ${e.message}`);
      return;
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== spec.sha256 || buf.length !== spec.bytes) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end(`registry pack hash/size mismatch: ${sourcePath}`);
      return;
    }
    packResponse(req, res, buf, sha, {
      'X-Pack-Key': sourcePath,
      'X-Pack-Name': spec.name,
      'X-Pack-Provenance': 'read-only main dist - real CI pack, NOT our build',
    }, repoPath.endsWith('.tar.gz'));
    return;
  }

  if (pathname.startsWith('/toolchain/clang-v3/')) {
    const name = pathname.slice('/toolchain/clang-v3/'.length);
    if (TOOLCHAIN_DOCS[name]) {
      try {
        const buf = fs.readFileSync(path.join(MAIN, 'toolchain', name));
        res.writeHead(200, {
          'Content-Type': TOOLCHAIN_DOCS[name],
          'Content-Length': String(buf.length),
          'Cache-Control': 'no-cache',
        });
        if (req.method === 'HEAD') { res.end(); return; }
        res.end(buf);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
      }
      return;
    }
    const want = EXPECTED[name];
    if (!want || name.includes('/') || name.includes('\\')) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return;
    }
    const v = verification[name];
    if (!v?.ok) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end(`toolchain asset ${name} failed hash verification`);
      return;
    }
    res.writeHead(200, {
      'Content-Type': want.type,
      'Content-Length': String(v.bytes), // exact, never chunked — progress reads it
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Toolchain-Version': 'clang-v3',
      'X-Toolchain-SHA256': v.sha256,
      'X-Toolchain-Provenance': 'reference artifact, NOT our build',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(path.join(TOOLCHAIN, name)).pipe(res);
    return;
  }

  // Real CI packs from main dist/. .tar.gz routes are served as raw gzip so
  // the worker uses the same decode path as on GitHub Pages.
  if (pathname === '/stm32-sysroot.tar.br' || pathname === '/stm32-sysroot.tar.gz') {
    let buf;
    try { buf = fs.readFileSync(STM32_SYSROOT.file); }
    catch (e) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(`sysroot unreadable: ${e.message}`); return;
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== STM32_SYSROOT.sha256 || buf.length !== STM32_SYSROOT.bytes) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end('STM32 sysroot hash/size mismatch'); return;
    }
    packResponse(req, res, buf, sha, {
      'X-Sysroot-Sha256': sha,
      'X-Sysroot-From': 'pinned xpack-arm-none-eabi-gcc 14.2.1 newlib+GCC headers',
    }, pathname.endsWith('.tar.gz'));
    return;
  }

  if (pathname === '/packs/store.json' || pathname === '/packs/catalog.json') {
    const file = pathname.endsWith('store.json')
      ? path.join(STORE, 'store.json')
      : path.join(MAIN, 'dist/packs/catalog.json');
    const buf = fs.readFileSync(file);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(buf.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
    res.end(buf);
    return;
  }
  let pack = null;
  let packKey = null;
  const packSuffix = /\/pack\.tar\.(br|gz)$/.exec(pathname);
  if (pathname.startsWith('/packs/core/') && packSuffix) {
    packKey = pathname.slice('/packs/core/'.length, -packSuffix[0].length);
    pack = PACKS[packKey];
  } else if (pathname.startsWith('/packs/lib/') && packSuffix) {
    packKey = pathname.slice('/packs/lib/'.length, -packSuffix[0].length);
    pack = packEntry(packKey);
  }
  if (!pack && packKey && PACK_FILES[packKey]) {
    const spec = PACK_FILES[packKey];
    pack = { file: path.join(MAIN, spec.file), bytes: spec.bytes, sha256: spec.sha256, name: spec.name };
  }
  if (packKey && (pathname.startsWith('/packs/core/') || pathname.startsWith('/packs/lib/'))) {
    if (!pack) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('unknown pack'); return; }
    let buf;
    try { buf = fs.readFileSync(pack.file); }
    catch (e) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(`pack unreadable: ${e.message}`); return;
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== pack.sha256 || buf.length !== pack.bytes) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(`pack hash/size mismatch: ${packKey}`); return;
    }
    packResponse(req, res, buf, sha, {
      'X-Pack-Key': packKey,
      'X-Pack-Name': pack.name ?? packKey.split('@')[0],
      'X-Pack-Provenance': 'main dist/packs - real CI pack, NOT our build',
    }, pathname.endsWith('.tar.gz'));
    return;
  }

  // Hash-pinned auxiliary ESP32 packs (GCC sysroot headers, lld overlays).
  // .tar.gz routes are served as raw gzip for the worker to decode.
  const auxSuffix = /\.tar\.(br|gz)$/.exec(pathname);
  if (pathname.startsWith('/packs/esp32/') && auxSuffix) {
    const key = pathname.slice('/packs/esp32/'.length, -auxSuffix[0].length);
    const spec = ESP32_ASSETS[key];
    if (!spec || key.includes('/') || key.includes('\\')) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('unknown esp32 aux pack'); return;
    }
    const file = path.join(WEB, 'assets', 'esp32', `${key}.tar.br`);
    let buf;
    try { buf = fs.readFileSync(file); }
    catch (e) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(`aux pack unreadable: ${e.message}`); return;
    }
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== spec.sha256 || buf.length !== spec.bytes) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end(`aux pack hash/size mismatch: ${key}`); return;
    }
    packResponse(req, res, buf, sha, {
      'X-Pack-Key': key,
      'X-Pack-Unpacked-SHA256': crypto.createHash('sha256').update(zlib.brotliDecompressSync(buf)).digest('hex'),
      'X-Pack-Provenance': 'deterministic copy/repack of pinned toolchain + main-lane inputs',
    }, pathname.endsWith('.tar.gz'));
    return;
  }

  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.resolve(WEB, rel);
  if (!file.startsWith(WEB + path.sep) && file !== path.join(WEB, 'index.html')) {
    res.writeHead(403); res.end(); return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Content-Length': String(st.size),
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log(`web demo: http://127.0.0.1:${port}/`);
  console.log(`toolchain: ${TOOLCHAIN} (reference, not our build)`);
  for (const [name, v] of Object.entries(verification)) {
    console.log(`  ${v.ok ? 'OK  ' : 'FAIL'} ${name}: ${v.bytes} B sha=${v.sha256?.slice(0, 12) ?? 'n/a'}`);
  }
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
