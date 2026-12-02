// Honest decomposition of the GCC(cli) vs clang.wasm(browser) parity question.
//
// Everything here is built from real bytes in this worktree / read-only main.
// It answers three separable questions with sha256 values:
//   1. same source text + same ABI flags: do GCC and pinned clang emit the
//      same object? (codegen / DWARF)
//   2. same object input + same core/libs: does GNU ld and pinned ld.lld emit
//      the same ELF? (section layout / build-id / linker script)
//   3. does either route reach the arduino-cli GCC reference artifact hash?
// No fabricated hashes, no relabelling, no L3, no ready claim.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/web/wasi.js';
import { packageELF } from '/home/danish1075/Pictures/wasm-compiler/web/elf-package.js';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const TC = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REF = path.join(HERE, 'ref/build-rpipico2');
const OUT = path.join(HERE, 'out');
fs.mkdirSync(OUT, { recursive: true });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
const BOARD = {
  full: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277/pack.tar.br',
  fullSha: '5e437dd70098c628c4c9637435a6e20c4217040129772b99a998475de8fe0a66',
  pruned: 'dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277/pack.tar.br',
  prunedSha: '9d6d01cea431377b63c7ea21c688d2d2e77506dccf4c6b7a9b349972b972375c',
  browserElf: 'c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641',
  browserUf2: 'bc1492d667fe6b8176d1b33e7b0976a14c18bee91fef7ed3bcb1ab24cbcca87f',
  gccElf: '3e026d80d491f1c50c5fe6ca5a2bb08eb4728f35a214c458f95a5e1bc7b069c0',
  gccUf2: '4388427c5c8f31b6131b0ab73fb6617a9e4de982ba7c8ef4832bb99ad3ba6914',
};
const TOOLCHAIN = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const readPinned = (file, want, root) => {
  const b = fs.readFileSync(path.join(root, file));
  if (sha(b) !== want) throw new Error(`${file}: hash mismatch`);
  return b;
};
function parseTar(bytes) {
  const files = new Map();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => new TextDecoder('latin1').decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0' && size) files.set(prefix ? `${prefix}/${name}` : name, bytes.slice(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
function baseVfs() {
  const files = new Map();
  for (const [p, b] of parseTar(zlib.gunzipSync(readPinned('include.tgz', TOOLCHAIN['include.tgz'], TC)))) files.set(p, b);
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
  const host = new WASIHost({ args: [tool, ...args], env: {}, files,
    preopens: ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'] });
  const imports = createWasiImports(host);
  const instance = new WebAssembly.Instance(module, imports);
  host.attach(instance);
  let exit = 0;
  try { instance.exports._start(); } catch (e) { if (e instanceof WasiExitError) exit = e.code; else throw e; }
  return { tool, exit, stderr: host.output.stderr, bytes: files.get(outPath)?.slice() ?? null, args };
}
function sections(file) {
  const text = spawnSync('llvm-readelf', ['-SW', file], { encoding: 'utf8' }).stdout;
  const out = {};
  for (const line of text.split('\n')) {
    const m = /\[\s*\d+\]\s+(\.\S+)\s+(\S+)\s+[0-9a-f]+\s+[0-9a-f]+\s+([0-9a-f]+)/.exec(line);
    if (m) out[m[1]] = { type: m[2], size: parseInt(m[3], 16) };
  }
  return out;
}
function byteDiff(a, b) {
  const n = Math.min(a.length, b.length);
  let diff = 0, first = -1;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) { diff++; if (first < 0) first = i; }
  return { firstDifference: first, differingBytesInCommonPrefix: diff, lengthA: a.length, lengthB: b.length };
}

const module = await WebAssembly.compile(readPinned('clang.wasm', TOOLCHAIN['clang.wasm'], TC));
const pruned = parseTar(zlib.brotliDecompressSync(readPinned(BOARD.pruned, BOARD.prunedSha, MAIN)));
const full = parseTar(zlib.brotliDecompressSync(readPinned(BOARD.full, BOARD.fullSha, MAIN)));
const plan = JSON.parse(new TextDecoder().decode(pruned.get('plan.json')));
const gccSource = fs.readFileSync(path.join(REF, 'sketch/sketch.ino.cpp'));
const compileStep = plan.steps.find((s) => s.id === 'sketch');
const linkStep = plan.steps.find((s) => s.id === 'link');

// --- wasm clang: compile the EXACT arduino-cli-generated source -------------
const files = baseVfs();
for (const pack of [pruned, full]) for (const [p, b] of pack) files.set('/' + p.replace(/^\/+/, ''), b);
files.set('/build/sketch.cpp', gccSource);
const compileArgv = expand(compileStep.argv, {
  '{{INCLUDES}}': (plan.includes ?? []).map((d) => '-I/' + String(d).replace(/^-I/, '').replace(/^\/+/, '')),
  '{{DEFINES}}': plan.defines ?? [],
  '{{IN}}': ['/build/sketch.cpp'], '{{OUT}}': ['/build/sketch.o'],
});
const clang1 = runTool(module, files, 'clang', compileArgv, '/build/sketch.o');
if (clang1.exit !== 0 || !clang1.bytes) throw new Error(`clang failed ${clang1.exit}: ${clang1.stderr.slice(-2000)}`);
const clangObj = clang1.bytes;
// determinism control: same tool, same input, fresh instance + fresh FS
const files2 = baseVfs();
for (const pack of [pruned, full]) for (const [p, b] of pack) files2.set('/' + p.replace(/^\/+/, ''), b);
files2.set('/build/sketch.cpp', gccSource);
const clang2 = runTool(module, files2, 'clang', compileArgv, '/build/sketch.o');
const clangDeterministic = sha(clang1.bytes ?? new Uint8Array()) === sha(clang2.bytes ?? new Uint8Array());

// --- native GCC: exact compile_commands.json arguments ----------------------
const cc = JSON.parse(fs.readFileSync(path.join(REF, 'compile_commands.json'), 'utf8'));
const sketchEntry = cc.find((e) => e.file.endsWith('sketch.ino.cpp'));
if (!sketchEntry) throw new Error('no sketch compile command');
const gccObjPath = path.join(REF, 'sketch/sketch.ino.cpp.o');
const gccObj = fs.readFileSync(gccObjPath);
// Re-run the exact argv as a determinism control into a worktree path.
const gccArgs = [...sketchEntry.arguments];
const outIdx = gccArgs.lastIndexOf('-o');
if (outIdx < 0) throw new Error('no -o in GCC command');
const gccRetryPath = path.join(OUT, 'gcc-sketch-retry.o');
gccArgs[outIdx + 1] = gccRetryPath;
const gccRun = spawnSync(gccArgs[0], gccArgs.slice(1), { cwd: sketchEntry.directory, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const gccRetry = fs.existsSync(gccRetryPath) ? fs.readFileSync(gccRetryPath) : null;
const gccDeterministic = gccRetry !== null && sha(gccRetry) === sha(gccObj);
fs.writeFileSync(path.join(OUT, 'clang-sketch-gccsource.o'), clangObj);

// --- link both objects with the pinned ld.lld, exact plan link argv ----------
function linkWithLld(objectBytes) {
  const f = baseVfs();
  for (const pack of [pruned, full]) for (const [p, b] of pack) f.set('/' + p.replace(/^\/+/, ''), b);
  f.set('/build/sketch.o', objectBytes);
  const argv = expand(linkStep.argv, {
    '{{LINKER_SCRIPT}}': ['/link/memmap_default.ld'],
    '{{OBJS}}': (plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? '/build/sketch.o' : p),
    '{{LIBS}}': plan.libraries ?? [], '{{OUT}}': ['/build/app.elf'],
  });
  const r = runTool(module, f, 'ld.lld', argv, '/build/app.elf');
  if (r.exit !== 0 || !r.bytes) throw new Error(`ld.lld failed ${r.exit}: ${r.stderr.slice(-2000)}`);
  return r;
}
const lldGcc = linkWithLld(gccObj);
const lldClang = linkWithLld(clangObj);
fs.writeFileSync(path.join(OUT, 'lld-with-gcc-sketch.elf'), lldGcc.bytes);
fs.writeFileSync(path.join(OUT, 'lld-with-clang-sketch.elf'), lldClang.bytes);

// --- link the clang object with the reference GNU ld (same paths as CLI) ----
const verbose = fs.readFileSync(path.join(HERE, 'ref/compile-rpipico2-verbose.log'), 'utf8');
const linkCmdLine = verbose.split('\n').find((l) => l.includes('arm-none-eabi-g++ ') && l.includes('-Wl,--start-group'));
if (!linkCmdLine) throw new Error('no GNU link command in verbose log');
// shell-like tokenisation: honour quotes and backslash escapes (the CLI
// writes e.g. "-DUSB_MANUFACTURER=\"Raspberry Pi\"" for the defines).
const tokens = (() => {
  const out = []; let cur = ''; let quote = null; let esc = false;
  for (const ch of linkCmdLine) {
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (quote) { if (ch === quote) quote = null; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
})();
const clangObjInRef = path.join(REF, 'sketch/clang-sketch-gnu-link.o');
fs.writeFileSync(clangObjInRef, clangObj);
const gnuOut = path.join(REF, 'sketch.ino.clang-object-gnu-ld.elf');
const VERBOSE = path.join(HERE, 'ref/build-rpipico2-verbose');
const verboseObj = path.join(VERBOSE, 'sketch/sketch.ino.cpp.o');
const verboseElf = path.join(VERBOSE, 'sketch.ino.elf');
const gnuTokens = tokens.map((t) => {
  if (t === verboseObj) return clangObjInRef;
  if (t === verboseElf) return gnuOut;
  if (t.startsWith('-Wl,-Map,')) return '-Wl,-Map,' + path.join(OUT, 'gnu-clang-object.map');
  return t;
});
const gnu = spawnSync(gnuTokens[0], gnuTokens.slice(1), { cwd: sketchEntry.directory, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const gnuElf = fs.existsSync(gnuOut) ? fs.readFileSync(gnuOut) : null;

const uf2 = (elf, boot2Path) => {
  const b = boot2Path ? fs.readFileSync(boot2Path) : null;
  return packageELF(elf, 'rp2040', { boot2: b });
};
const elfSections = (buf, name) => { fs.writeFileSync(path.join(OUT, name), buf); return sections(path.join(OUT, name)); };
const gccElfBytes = fs.readFileSync(path.join(REF, 'sketch.ino.elf'));
const browserElf = fs.readFileSync(path.join(HERE, '../picoemu/candidate/pico2/pico2.elf'));

const report = {
  schema: 1, generatedAt: new Date().toISOString(), board: 'rp2040:rp2040:rpipico2',
  provenance: 'real builds in this worktree; clang.wasm/lld from hash-pinned reference toolchain; GCC from arduino-cli 1.5.1 + rp2040 6.0.0',
  honesty: 'No codegen/linker parity is claimed. This decomposes the observed hash differences.',
  inputs: {
    gccSource: { path: path.relative(HERE, path.join(REF, 'sketch/sketch.ino.cpp')), sha256: sha(gccSource) },
    compileArgvSha256: sha(Buffer.from(JSON.stringify(compileArgv))),
    linkArgvSha256: sha(Buffer.from(JSON.stringify(linkStep.argv))),
    planFlagsHash: plan.flagsHash,
  },
  objects: {
    gcc: { sha256: sha(gccObj), bytes: gccObj.length, deterministicOnRetry: gccDeterministic,
      retrySha256: gccRetry ? sha(gccRetry) : null, sections: elfSections(gccObj, 'gcc-sketch.o') },
    clangWasm: { sha256: sha(clangObj), bytes: clangObj.length, deterministicOnRetry: clangDeterministic,
      retrySha256: sha(clang2.bytes ?? new Uint8Array()), sections: elfSections(clangObj, 'clang-sketch.o'),
      note: 'pinned clang 22.1.4 from espressif/llvm-project via WASI host, exact plan sketch argv' },
    byteDiffGccVsClang: byteDiff(gccObj, clangObj),
  },
  links: {
    referenceGccLd: { sha256: sha(gccElfBytes), bytes: gccElfBytes.length, elfBuildId: buildId(gccElfBytes) },
    browserPinnedLld: { sha256: sha(browserElf), bytes: browserElf.length, elfBuildId: buildId(browserElf) },
    pinnedLldWithGccSketchObject: { sha256: sha(lldGcc.bytes), bytes: lldGcc.bytes.length,
      equalsReferenceElf: sha(lldGcc.bytes) === sha(gccElfBytes) },
    pinnedLldWithClangSketchObject: { sha256: sha(lldClang.bytes), bytes: lldClang.bytes.length,
      equalsBrowserElf: sha(lldClang.bytes) === sha(browserElf) },
    gnuLdWithClangSketchObject: gnuElf ? {
      sha256: sha(gnuElf), bytes: gnuElf.length, exit: gnu.status,
      equalsReferenceElf: sha(gnuElf) === sha(gccElfBytes),
      stderrTail: gnu.stderr.slice(-500),
    } : { error: 'GNU link did not produce an ELF', exit: gnu.status, stderrTail: gnu.stderr.slice(-1000) },
  },
  uf2: {
    referenceGcc: { sha256: sha(fs.readFileSync(path.join(REF, 'sketch.ino.uf2'))), bytes: fs.statSync(path.join(REF, 'sketch.ino.uf2')).size },
    browserPinned: { sha256: sha(fs.readFileSync(path.join(HERE, '../picoemu/candidate/pico2/pico2.uf2'))) },
    lldWithGccObject: (() => { const u = uf2(lldGcc.bytes, null); return { sha256: sha(u.bytes), bytes: u.bytes.length }; })(),
    lldWithClangObject: (() => { const u = uf2(lldClang.bytes, null); return { sha256: sha(u.bytes), bytes: u.bytes.length }; })(),
  },
  verdict: {
    gccEqualsBrowserElf: sha(gccElfBytes) === sha(browserElf),
    gccEqualsBrowserUf2: sha(fs.readFileSync(path.join(REF, 'sketch.ino.uf2'))) === sha(fs.readFileSync(path.join(HERE, '../picoemu/candidate/pico2/pico2.uf2'))),
    reason: 'compiled and/or linked by different programs; see objects/links sections for measured hashes and section sizes',
  },
};
function buildId(bytes) {
  // GNU build-id note: name "GNU\0" followed by the hash bytes.
  const b = Buffer.from(bytes);
  const i = b.indexOf(Buffer.from([0x47, 0x4e, 0x55, 0x00, 0x03, 0x00, 0x00, 0x00]));
  return i < 0 ? null : b.subarray(i + 8, i + 28).toString('hex');
}
fs.writeFileSync(path.join(OUT, 'parity-proof.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
