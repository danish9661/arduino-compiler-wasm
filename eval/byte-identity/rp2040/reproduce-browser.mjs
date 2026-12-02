// Deterministic local replay of the REAL browser clang.wasm/lld build.
//
// Reads read-only main/ artifacts only; writes evidence into this worktree.
// Provenance:
//   clang.wasm   /home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3
//   packs        main dist/packs/... (hash-pinned in web/board-runtime.json)
//   plan.json    from the pruned pack, expanded with the same tokens as
//                web/full-worker.js:planBuild()
//   source       web/preprocess.js applied to eval/picoemu/candidate/sketch.ino
//   host         web/wasi.js + createWasiImports (the browser's WASI host)
// No fabrication: every hash below is computed from bytes actually built here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/web/wasi.js';
import { preprocess } from '/home/danish1075/Pictures/wasm-compiler/web/preprocess.js';
import { packageELF } from '/home/danish1075/Pictures/wasm-compiler/web/elf-package.js';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const TC = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const enc = new TextEncoder();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const TOOLCHAIN = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const BOARD = process.argv[2] ?? 'pico2';
const BOARDS = {
  pico: {
    fqbn: 'rp2040:rp2040:rpipico',
    full: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br',
    fullSha: 'f7348fdfe73e788bf781e5b0803111441bfba4b6de85e9b566d0ccc4f61482db',
    pruned: 'dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br',
    prunedSha: 'bed96fbfd2e84715e1b1a2c65dc8a1741e36f143b9ae818f3ec960986776e587',
    browserElf: 'f2489eb1f9d2fa2e4551f101d0d4a82d7848a5a86109f36939a69306436a339c',
    browserUf2: 'ed93f20c68dfdfaecc39c872666605565c325ae39c9bed49aeabf627cf371da7',
    arch: 'm0+',
  },
  pico2: {
    fqbn: 'rp2040:rp2040:rpipico2',
    full: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277/pack.tar.br',
    fullSha: '5e437dd70098c628c4c9637435a6e20c4217040129772b99a998475de8fe0a66',
    pruned: 'dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277/pack.tar.br',
    prunedSha: '9d6d01cea431377b63c7ea21c688d2d2e77506dccf4c6b7a9b349972b972375c',
    browserElf: 'c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641',
    browserUf2: 'bc1492d667fe6b8176d1b33e7b0976a14c18bee91fef7ed3bcb1ab24cbcca87f',
    arch: 'm33',
  },
};
const cfg = BOARDS[BOARD];
if (!cfg) throw new Error(`unknown board ${BOARD}`);

function parseTar(bytes) {
  const files = new Map();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const dec = new TextDecoder('latin1');
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100);
    const prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0' && size) {
      files.set(prefix ? `${prefix}/${name}` : name, bytes.slice(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

function readPinned(file, want, root = TC) {
  const bytes = fs.readFileSync(path.join(root, file));
  const got = sha(bytes);
  if (got !== want) throw new Error(`${file}: sha ${got} != pinned ${want}`);
  return bytes;
}

function vfs() {
  const files = new Map();
  for (const [p, bytes] of parseTar(zlib.gunzipSync(readPinned('include.tgz', TOOLCHAIN['include.tgz'])))) files.set(p, bytes);
  return files;
}

function expand(argv, values) {
  return argv.flatMap((a) => {
    for (const [k, v] of Object.entries(values)) {
      if (a === k) return v;
      if (a.includes(k)) return [a.replace(k, v[0])];
    }
    return [a];
  });
}

function runTool(module, files, tool, args, outPath) {
  const host = new WASIHost({
    args: [tool, ...args], env: {}, files,
    preopens: ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'],
  });
  const imports = createWasiImports(host);
  const exit = (() => {
    const instance = new WebAssembly.Instance(module, imports);
    host.attach(instance);
    try { instance.exports._start(); return 0; }
    catch (e) { if (e instanceof WasiExitError) return e.code; throw e; }
  })();
  return {
    tool, args, exit, stdout: host.output.stdout, stderr: host.output.stderr,
    bytes: files.get(outPath)?.slice() ?? null,
  };
}

const wasmBytes = readPinned('clang.wasm', TOOLCHAIN['clang.wasm']);
const module = await WebAssembly.compile(wasmBytes);
const files = vfs();
const pruned = parseTar(zlib.brotliDecompressSync(readPinned(cfg.pruned, cfg.prunedSha, MAIN)));
const full = parseTar(zlib.brotliDecompressSync(readPinned(cfg.full, cfg.fullSha, MAIN)));
// same mount order as full-worker.js: pruned first, full last (full wins)
for (const pack of [pruned, full]) for (const [p, b] of pack) files.set('/' + p.replace(/^\/+/, ''), b);
const plan = JSON.parse(new TextDecoder().decode(pruned.get('plan.json')));

// The browser editor's first tab is named main.ino; its #line marker is part
// of the DWARF .debug_line_str bytes. Using a different tab name yields a
// byte-different ELF (the UF2 is unaffected). Verified by section diff.
const TAB = process.env.TAB_NAME ?? 'main.ino';
const rawSource = fs.readFileSync(path.join(HERE, '../picoemu/candidate/sketch.ino'), 'utf8');
const pre = preprocess([{ name: TAB, source: rawSource }]);
files.set('/build/sketch.cpp', enc.encode(pre.source));

const compile = plan.steps.find((s) => s.id === 'sketch' || s.tool === 'clang');
const link = plan.steps.find((s) => s.id === 'link' || s.tool === 'ld.lld');
const compileArgv = expand(compile.argv, {
  '{{INCLUDES}}': (plan.includes ?? []).map((d) => '-I/' + String(d).replace(/^-I/, '').replace(/^\/+/, '')),
  '{{DEFINES}}': plan.defines ?? [],
  '{{IN}}': ['/build/sketch.cpp'],
  '{{OUT}}': ['/build/sketch.o'],
});
const c = runTool(module, files, 'clang', compileArgv, '/build/sketch.o');
if (c.exit !== 0 || !c.bytes) throw new Error(`clang failed: exit ${c.exit}\n${c.stderr}`);
const objectSha = sha(c.bytes);
const linkArgv = expand(link.argv, {
  '{{LINKER_SCRIPT}}': ['/link/memmap_default.ld'],
  '{{OBJS}}': (plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? '/build/sketch.o' : p),
  '{{LIBS}}': plan.libraries ?? [],
  '{{OUT}}': ['/build/app.elf'],
});
const l = runTool(module, files, 'ld.lld', linkArgv, '/build/app.elf');
if (l.exit !== 0 || !l.bytes) throw new Error(`ld.lld failed: exit ${l.exit}\n${l.stderr.slice(-4000)}`);
const elf = l.bytes;
const elfSha = sha(elf);
// full-worker.js checks ONLY these two paths. The RP2040 packs store boot2 at
// /link/boot2.bin, so the browser's UF2 has no prepended stage-2 blob; copying
// that exactly is required for byte identity (and is a browser behaviour, not
// a claim that the UF2 boots on hardware).
const boot2 = files.get('/boot2.bin') ?? files.get('/lnk/boot2.bin') ?? null;
const pkg = packageELF(elf, 'rp2040', { boot2 });
const uf2Sha = sha(pkg.bytes);

const result = {
  schema: 1, board: BOARD, fqbn: cfg.fqbn, generatedAt: new Date().toISOString(),
  provenance: 'local deterministic replay of web/wasi.js + hash-pinned clang.wasm + main dist packs + main web/preprocess.js; NOT a compile service',
  inputs: {
    sketch: { path: 'eval/picoemu/candidate/sketch.ino', sha256: sha(Buffer.from(rawSource)) },
    preprocessed: { sha256: sha(Buffer.from(pre.source)), bytes: Buffer.byteLength(pre.source) },
    toolchain: Object.fromEntries(Object.entries(TOOLCHAIN).map(([f, want]) => [f, { sha256: want, verified: sha(fs.readFileSync(path.join(TC, f))) === want }])),
    packs: {
      full: { sha256: cfg.fullSha, verified: sha(fs.readFileSync(path.join(MAIN, cfg.full))) === cfg.fullSha },
      pruned: { sha256: cfg.prunedSha, verified: sha(fs.readFileSync(path.join(MAIN, cfg.pruned))) === cfg.prunedSha },
    },
    plan: { sha256: sha(Buffer.from(JSON.stringify(plan))), flagsHash: plan.flagsHash, steps: plan.steps.map((s) => `${s.id}:${s.tool}`) },
  },
  steps: [
    { name: 'clang (plan.json) -> sketch.o', exit: c.exit, argc: compileArgv.length, objectBytes: c.bytes.length, objectSha256: objectSha, stderrTail: c.stderr.slice(-500) },
    { name: 'ld.lld (plan.json) -> app.elf', exit: l.exit, argc: linkArgv.length, elfBytes: elf.length, elfSha256: elfSha, stderrTail: l.stderr.slice(-500) },
  ],
  artifact: { elfBytes: elf.length, elfSha256: elfSha, uf2Bytes: pkg.bytes.length, uf2Sha256: uf2Sha, uf2FamilyId: pkg.familyId ?? null },
  recordedBrowser: { elfSha256: cfg.browserElf, uf2Sha256: cfg.browserUf2 },
  match: { elf: elfSha === cfg.browserElf, uf2: uf2Sha === cfg.browserUf2 },
};
fs.mkdirSync(path.join(HERE, 'out'), { recursive: true });
fs.writeFileSync(path.join(HERE, 'out', `replay-${BOARD}.json`), JSON.stringify(result, null, 2) + '\n');
fs.writeFileSync(path.join(HERE, 'out', `replay-${BOARD}.elf`), elf);
fs.writeFileSync(path.join(HERE, 'out', `replay-${BOARD}.uf2`), pkg.bytes);
console.log(JSON.stringify({ board: BOARD, objectSha, elfSha, uf2Sha, matchesBrowser: result.match, stderrTail: l.stderr.slice(-200) }, null, 2));
