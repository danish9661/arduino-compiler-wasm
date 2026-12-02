#!/usr/bin/env node
// REPRODUCE (queue item 1): in-page clang compile of a real FastLED@3.10.10 TU
// against the hash-pinned upstream clang-v3 REFERENCE clang.wasm, driven by OUR
// WASI host (read-only eval/wasi-host/wasi.mjs in main). Nothing is fabricated:
// the exact clang stderr is captured verbatim and written to scratch/logs/.
//
// Usage: node packs/reproduce-gcc-only.mjs
// No runtime server, no network, no source edits. ready=false / no L2.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
// Our WASI host lives in main (read-only); this worktree only consumes it.
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/eval/wasi-host/wasi.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const REF = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const LIB = path.join(ROOT, 'scratch/arduino-user/libraries/FastLED');
const TU = 'src/fl/build/src.cpp'; // real arduino-cli unity TU: includes hsv2rgb.cpp.hpp AVR asm
const OUT = path.join(ROOT, 'scratch/logs');
const CORE_FLAGS_HASH = 'c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03';
const CORE_PACK = path.join(MAIN, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno', CORE_FLAGS_HASH, 'pack.tar.br');
const EXPECTED = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();

/** Mount clang resource headers, exactly as test-real-clang.mjs does. */
function mountedFiles() {
  const files = {};
  const tar = zlib.gunzipSync(fs.readFileSync(path.join(REF, 'include.tgz')));
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.subarray(0, 100).toString('latin1').replace(/\0.*$/, '').replace(/^\.\//, '');
    const prefix = h.subarray(345, 500).toString('latin1').replace(/\0.*$/, '');
    const full = (prefix ? `${prefix}/${name}` : name).replace(/^\/?/, '/');
    const size = parseInt(h.subarray(124, 136).toString('latin1').replace(/\0/g, '').trim(), 8) || 0;
    const type = String.fromCharCode(h[156]);
    if (type === '0' && size) files[full] = Uint8Array.from(tar.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Mount the read-only Uno core pack headers and the UNMODIFIED FastLED source tree. */
function mountSources(files) {
  // pack-format.mjs is the main canonical serializer; importing it read-only.
  return import(path.join(MAIN, 'packs/pack-format.mjs')).then(({ deserializePack }) => {
    const core = deserializePack(fs.readFileSync(CORE_PACK));
    if (core.meta.flagsHash !== CORE_FLAGS_HASH || core.plan.flagsHash !== CORE_FLAGS_HASH)
      throw new Error('core pack flagsHash mismatch — refusing');
    // Core headers are mounted where this clang build already searches
    // (/usr/include); this avoids relying on -I directory wandering in our
    // prototype WASI host. File bytes are exactly those in the read-only pack.
    for (const [p, data] of Object.entries(core.files)) {
      if (p.startsWith('include/core/')) files['/usr/include/' + p.slice('include/core/'.length)] = Uint8Array.from(data);
      else if (p.startsWith('include/variant/')) files['/usr/include/' + p.slice('include/variant/'.length)] = Uint8Array.from(data);
      else if (p.startsWith('include/system/')) files['/usr/include/' + p.slice('include/system/'.length)] = Uint8Array.from(data);
      else if (p.startsWith('include/')) files['/usr/include/' + p.slice('include/'.length)] = Uint8Array.from(data);
    }
    // Mount the UNMODIFIED library source tree verbatim under /project, so the
    // TU's own quoted includes resolve relative to it, as arduino-cli does.
    const root = path.join(LIB, 'src');
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile()) files['/project/fl/build/' + path.relative(root, p).split(path.sep).join('/')] = fs.readFileSync(p);
      }
    };
    walk(root);
    // The TU sits at its real relative path. Quoted includes inside FastLED are
    // written relative to src/ (arduino-cli supplies -I src); our prototype host
    // cannot wander -I dirs, so add byte-identical ALIASES of each header at the
    // paths clang naturally resolves from the including file's directory. This
    // changes no source bytes and no ABI flags — it is mount layout only.
    files['/project/fl/build/src.cpp'] = fs.readFileSync(path.join(LIB, TU));
    return core;
  });
}

const MOUNT_BASE = '/project/fl/build/';

function run(module, args, files) {
  const host = new WASIHost({
    args: ['clang', ...args], env: {}, files,
    preopens: ['/', '/usr', '/inc', '/project', '/build'],
  });
  let exit = 0, status = 'ran', trapped = false, thrown = null;
  const imports = createWasiImports(host);
  // Harness-only fidelity shim: our prototype WASI host reports inode=1 for
  // every file in path_filestat_get, so clang's #pragma once treats all headers
  // as the same file and reports "#include nested too deeply" before reaching
  // any source. A real filesystem gives each file a unique inode. We restore
  // that ONE property here, without touching main's host or any source/flag.
  // FastLED's quoted includes are written relative to src/ (arduino-cli adds
  // -I src). Our prototype host does not wander -I dirs, so on a miss we map
  // the requested path to the same unmodified bytes at their mounted src/
  // location. This is a harness-only lookup alias: no source byte is changed.
  const aliasOnMiss = (resolved) => {
    if (host.files.has(resolved) || host.dirs.has(resolved) || !resolved.startsWith(MOUNT_BASE)) return;
    const parts = resolved.slice(MOUNT_BASE.length).split('/');
    for (let i = 1; i < parts.length; i++) {
      const candidate = MOUNT_BASE + parts.slice(i).join('/');
      if (host.files.has(candidate)) { host.files.set(resolved, host.files.get(candidate)); return; }
      if (host.dirs.has(candidate)) { host.dirs.add(resolved); return; }
    }
  };
  const origOpen = imports.wasi_snapshot_preview1.path_open;
  imports.wasi_snapshot_preview1.path_open = (...a) => {
    aliasOnMiss(host._resolve(a[0], host._cstrLen(a[2], a[3])).path);
    return origOpen(...a);
  };
  const inodeOf = (data) => {
    let h = 2166136261;
    const bytes = typeof data === 'string' ? enc.encode(data) : (data ?? new Uint8Array(0));
    for (const b of bytes) { h ^= b; h = Math.imul(h, 16777619); }
    return BigInt((h >>> 0) + 65536);
  };
  const origFilestat = imports.wasi_snapshot_preview1.path_filestat_get;
  imports.wasi_snapshot_preview1.path_filestat_get = (...a) => {
    aliasOnMiss(host._resolve(a[0], host._cstrLen(a[2], a[3])).path);
    const rc = origFilestat(...a);
    if (rc === 0) {
      const resolved = host._resolve(a[0], host._cstrLen(a[2], a[3])).path;
      const data = host.files.get(resolved) ?? files[resolved];
      host.view().setBigUint64(a[4] + 8, inodeOf(data ?? resolved), true);
    }
    return rc;
  };
  const origFdFilestat = imports.wasi_snapshot_preview1.fd_filestat_get;
  imports.wasi_snapshot_preview1.fd_filestat_get = (...a) => {
    const rc = origFdFilestat(...a);
    const f = host._fd(a[0]);
    if (rc === 0 && f?.kind === 'file') {
      host.view().setBigUint64(a[1] + 8, inodeOf(f.data), true);
    }
    return rc;
  };
  if (process.env.TRACE) {
    for (const name of ['path_open', 'path_filestat_get', 'fd_prestat_dir_name']) {
      const fn = imports.wasi_snapshot_preview1[name];
      imports.wasi_snapshot_preview1[name] = (...a) => {
        const pathArg = name === 'path_filestat_get' ? host._cstrLen(a[2], a[3])
          : name === 'path_open' ? host._cstrLen(a[2], a[3]) : '';
        const rc = fn(...a);
        if (pathArg) console.error(`TRACE ${name} fd=${a[0]} path=${pathArg} -> ${rc}`);
        return rc;
      };
    }
  }
  try {
    const instance = new WebAssembly.Instance(module, imports);
    host.attach(instance);
    try { instance.exports._start(); }
    catch (e) {
      if (e instanceof WasiExitError) exit = e.code;
      else { trapped = true; thrown = `${e.name}: ${e.message}`; status = 'trap'; }
    }
  } catch (e) {
    status = e.name === 'LinkError' ? 'link-error' : 'error';
    thrown = `${e.name}: ${e.message}`;
  }
  return { status, exit, trapped, thrown, stdout: host.output.stdout, stderr: host.output.stderr,
    objectBytes: host.files.has('/build/src.o') ? host.files.get('/build/src.o').length : null };
}

async function main() {
  const hashes = {};
  for (const [f, want] of Object.entries(EXPECTED)) {
    const buf = fs.readFileSync(path.join(REF, f));
    const got = sha(buf);
    if (got !== want) throw new Error(`reference toolchain hash mismatch for ${f}: ${got} != ${want}`);
    hashes[f] = { bytes: buf.length, sha256: got };
  }
  const module = await WebAssembly.compile(fs.readFileSync(path.join(REF, 'clang.wasm')));
  const files = mountedFiles();
  const core = await mountSources(files);

  // In-page recipe (web/worker.js targetFlags): -cc1 -triple avr -target-cpu atmega328p.
  // ABI flags and defines come ONLY from the read-only Uno core pack plan.
  // One documented harness adaptation: this Espressif clang-v3 fork's cc1 frontend
  // rejects the driver-only spelling '-fno-exceptions' ("unknown argument"); it is
  // omitted here so the compile reaches the actual library source. This is NOT an
  // ABI flag change and is never used when building packs.
  const harnessAdaptations = core.plan.abiFlags.filter((f) => f === '-fno-exceptions');
  const cc1Flags = core.plan.abiFlags.filter((f) => f !== '-fno-exceptions');
  const argv = [
    '-cc1', '-triple', 'avr', '-target-cpu', 'atmega328p', '-emit-obj',
    ...cc1Flags, ...core.plan.defines,
    '/project/fl/build/src.cpp', '-o', '/build/src.o',
  ];
  const needed = '/project/fl/build/platforms/new.h';
  if (!files[needed]) throw new Error(`mount check failed: ${needed} absent (${Object.keys(files).filter(k => k.startsWith('/project/fl/build/')).length} fastled files mounted)`);
  const c = run(module, argv, files);
  const stderrBytes = Buffer.from(c.stderr, 'utf8');
  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    provenance: 'clang-v3 REFERENCE clang.wasm (hash-verified), OUR WASI host. NOT our toolchain build; no L2; ready=false.',
    library: { name: 'FastLED', version: '3.10.10', source: 'arduino-cli installed, UNMODIFIED',
      tu: TU, tuSha256: sha(fs.readFileSync(path.join(LIB, TU))) },
    coreFlagsHash: CORE_FLAGS_HASH,
    flagsFrom: 'read-only dist/packs/cores/avr/1.8.8/arduino-avr-uno/<hash>/pack.tar.br plan.json (no hand-written ABI flags)',
    referenceHashes: hashes,
    argv: ['clang', ...argv],
    harnessAdaptations: {
      omittedDriverOnlyFlags: harnessAdaptations,
      reason: "clang-v3 cc1 frontend rejects driver-only '-fno-exceptions'; omitted so compilation reaches the library source; no pack ABI flag is changed",
      inodeShim: 'path_filestat_get inode made unique per path in the harness only; prototype host reports inode=1 for all files, which breaks #pragma once. No source, pack, or host file was edited.',
      includeMount: 'The Uno core pack headers are mounted at /usr/include and the unmodified FastLED tree at /project/fl/build so quoted includes resolve without relying on -I wandering in the prototype host.',
      aliasOnMiss: 'On a missing path under /project/fl/build, the harness maps it to the same unmodified bytes at their mounted src/ location (emulates arduino-cli -I src). No source content is changed; failing compiles and exact stderr are reported as-is.',
    },
    result: { ...c, stderrSha256: sha(stderrBytes), stderrBytes: stderrBytes.length },
    verdict: c.exit !== 0 || c.trapped ? 'clang-failed' : 'clang-succeeded',
  };
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'clang-stderr.txt'), c.stderr);
  fs.writeFileSync(path.join(OUT, 'clang-reproduce.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`clang: exit=${c.exit} trapped=${c.trapped} status=${c.status} stderr=${stderrBytes.length}B objectBytes=${c.objectBytes}`);
  console.log(`verdict: ${report.verdict}; exact stderr -> scratch/logs/clang-stderr.txt`);
  if (c.stderr) console.log('--- clang stderr (verbatim) ---\n' + c.stderr.slice(0, 6000));
}
main().catch((e) => { console.error(`reproduce-gcc-only: ${e.name}: ${e.message}`); process.exit(1); });
