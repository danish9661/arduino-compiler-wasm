#!/usr/bin/env node
// ROUTE 2 — honest reproducibility test.
//
// Build the ESP32-C3 canary on the NODE host using the EXACT same pinned
// clang.wasm / ld.lld guest (via our WASI host) and the EXACT same JS esptool
// writer that the browser used, then compare sha256 against the browser
// artifact recorded in main eval/l2-esp-emu/candidate/build-metadata.json.
//
// This does NOT claim GCC==clang parity. It only proves that, given the same
// toolchain + writer + inputs, the host and the browser produce the same bytes.
// Read-only use of main/dist, main/web and the out-of-repo toolchain cache.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { WASIHost, createWasiImports, WasiExitError } from './lib/wasi.mjs';
import { makeEspImage, mergeEspImage } from './lib/esp32-image.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CACHE = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const WASM = path.join(CACHE, 'clang.wasm');
const INCLUDE = path.join(CACHE, 'include.tgz');
const EXPECT_WASM = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const CORE_FLAGS = 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2';
const CHIP = process.env.CHIP || 'c3';
if (!['c3', 'c6'].includes(CHIP)) throw new Error('CHIP must be c3 or c6');
const FQBN = `esp32:esp32:esp32${CHIP}`;
const ARCH = 'riscv32-esp-elf';
const PACKS = {
  c3: { rel: 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c3/cb661e7bf54c/pack.tar.br',
    sha256: '093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470',
    overlay: { rel: 'web/assets/esp32/c3-overlay.tar.br', sha256: '13f1400e5ddc136d61443814a04ba8e42ad644ee05dac5d414e8c61c8031a2fb' } },
  c6: { rel: 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c6/cb661e7bf54c/pack.tar.br',
    sha256: '04b766bda56b4488524fad09c7828df3ac4e798ba9d1574d98d122b91970bac1', overlay: null },
};
const SRC = '/build/sketch.cpp';
const OBJ = '/build/sketch.o';
const ELF = '/build/app.elf';
const PREOPENS = ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'];
const DRIVER_ONLY = new Set([
  '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
  '--no-warn-rwx-segments', '--warn-common', '-EL',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw',
]);

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
const dec = new TextDecoder('latin1');

function readVerified(rel, expected) {
  const br = fs.readFileSync(path.join(MAIN, rel));
  const got = sha(br);
  if (expected && got !== expected) throw new Error(`${rel}: sha ${got} != ${expected}`);
  const tar = zlib.brotliDecompressSync(br);
  const files = new Map();
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') {
      files.set(prefix ? `${prefix}/${name}` : name, tar.slice(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { rel, sha256: got, files };
}

function parseGzTar(bytes) {
  const files = new Map();
  const dirs = new Set();
  const tar = zlib.gunzipSync(bytes);
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const raw = str(0, 100), prefix = str(345, 500);
    const name = ('/' + (prefix ? `${prefix}/${raw}` : raw)).replace(/^\/\.\//, '/').replace(/\/+/g, '/');
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '5') dirs.add(name.replace(/\/$/, ''));
    else if (String.fromCharCode(h[156]) === '0' && size) files.set(name, tar.slice(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { files, dirs };
}

function runTool(module, files, tool, args, outputPath) {
  const host = new WASIHost({ args: [tool, ...args], env: {}, files, preopens: PREOPENS });
  const instance = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(instance);
  let exit = 0, trapped = false, thrown = null;
  try { instance.exports._start(); }
  catch (e) {
    if (e instanceof WasiExitError) exit = e.code;
    else { trapped = true; thrown = `${e.name}: ${e.message}`; }
  }
  const out = outputPath ? files.get(outputPath) ?? null : null;
  return { tool, argv: [tool, ...args], exit, trapped, thrown,
    stderr: host.output.stderr.slice(0, 4000), bytes: out?.byteLength ?? null,
    bytesBuffer: out ? out.slice().buffer : null };
}

function compileArgv(target) {
  const ipIdx = target.includes.indexOf('-iprefix');
  const idfPrefix = ipIdx >= 0 ? target.includes[ipIdx + 1] : null;
  if (!idfPrefix) throw new Error('plan has no -iprefix root');
  const remap = (tok) => {
    if (tok === idfPrefix) return '/inc/idf/';
    if (tok.startsWith(idfPrefix)) return '/inc/idf/' + tok.slice(idfPrefix.length);
    if (tok.startsWith('-I/tmp/')) return '-I/project';
    if (tok.includes('/qio_qspi/include')) return '-I/inc/qio';
    if (tok.includes('/cores/esp32')) return '-I/inc/core';
    if (tok.includes('/variants/')) return '-I/inc/variant';
    return tok;
  };
  const argv = [
    '-target', ARCH, '-fintegrated-as', '-nostdinc++', `--sysroot=/sysroot/${ARCH}`,
    '-isystem', `/sysroot/${ARCH}/include/c++/14.2.0`,
    '-isystem', `/sysroot/${ARCH}/include/c++/14.2.0/${ARCH}`,
    '-isystem', `/sysroot/lib/gcc/${ARCH}/14.2.0/include`,
    '-isystem', `/sysroot/lib/gcc/${ARCH}/14.2.0/include-fixed`,
  ];
  for (const tok of target.compile.argv) {
    if (tok === '{{IN}}') argv.push(SRC);
    else if (tok === '{{OUT}}') argv.push(OBJ);
    else if (tok === '{{INCLUDES}}') argv.push(...target.includes.map(remap));
    else argv.push(remap(tok));
  }
  return argv;
}

function linkArgv(target, files) {
  const libs = target.libs.map((t) => `/lnk/lib${t.slice(2)}.a`).filter((p) => files.has(p));
  const la = target.link.argv;
  const argv = [];
  for (let i = 0; i < la.length; i++) {
    const tok = la[i];
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
      || tok === '-o' || tok.startsWith('-march=')) continue;
    if (tok === '-T') { argv.push('-T', '/lnk/' + la[++i]); continue; }
    if (tok === '{{OBJS}}') { argv.push(OBJ, '/obj/core.a'); continue; }
    if (tok === '{{LIBS}}') { argv.push(...libs); continue; }
    if (tok === '{{OUT}}') { argv.push('-o', ELF); continue; }
    argv.push(tok);
  }
  return { argv, resolved: libs.length, total: target.libs.length };
}

async function main() {
  const wasmBytes = fs.readFileSync(WASM);
  if (sha(wasmBytes) !== EXPECT_WASM) throw new Error('clang.wasm hash mismatch');
  const module = await WebAssembly.compile(wasmBytes);
  const packCfg = PACKS[CHIP];
  const core = readVerified(packCfg.rel, packCfg.sha256);
  const sys = readVerified('web/assets/esp32/rv32-sysroot.tar.br',
    '746d0ca227068aa735d6f1f70dd6d428f7e8efd2141c5db0dbb667be6637831d');
  const overlay = packCfg.overlay ? readVerified(packCfg.overlay.rel, packCfg.overlay.sha256) : null;
  const plan = JSON.parse(new TextDecoder().decode(core.files.get('plan.json')));
  if (plan.flagsHash !== CORE_FLAGS) throw new Error('core flagsHash mismatch');
  const target = plan.targets[FQBN];
  if (!target) throw new Error('FQBN absent from plan');

  const files = new Map();
  const gz = parseGzTar(fs.readFileSync(INCLUDE));
  for (const [p, b] of gz.files) files.set(p, b);
  for (const pack of [core, sys, overlay].filter(Boolean)) {
    for (const [p, b] of pack.files) files.set('/' + p.replace(/^\/+/, ''), b);
  }
  // The browser compiles the UI-preprocessed sketch (preprocess.js injects
  // #include <Arduino.h>, the setup/loop prototypes and #line 1 "main.ino"),
  // not the raw .ino bytes. Use the bytes captured from the real browser when
  // present; otherwise derive them deterministically from the pinned canary.
  const captured = path.resolve('eval/byte-identity/out/browser-c3-preprocessed.cpp');
  const rawPath = path.join(MAIN, 'eval/l2-esp-emu/candidate/canary.ino');
  const raw = fs.readFileSync(rawPath, 'utf8');
  const derived = ['#include <Arduino.h>', 'void setup();', 'void loop();', '#line 1 "main.ino"',
    raw.replace(/^\s*#include\s*<Arduino\.h>\s*$/gm, '')].join('\n') + '\n';
  const sourceBytes = fs.existsSync(captured)
    ? fs.readFileSync(captured)
    : Buffer.from(derived, 'utf8');
  if (fs.existsSync(captured) && !sourceBytes.toString('utf8').includes('#line 1 "main.ino"')) {
    throw new Error('captured preprocessed source is missing the browser #line directive');
  }
  if (fs.existsSync(captured) && sha(sourceBytes) !== sha(Buffer.from(derived, 'utf8'))) {
    throw new Error('captured preprocessed source differs from deterministic derivation');
  }
  const sourcePath = fs.existsSync(captured) ? captured : rawPath;
  files.set(SRC, sourceBytes);

  const cArgv = compileArgv(target);
  // The browser appends every harvested token of the default Arduino-IDE
  // options (full-ui.js: optionTokens) after the plan compile argv. Reproduce
  // that exactly; the defaults are read from main's board-options.json.
  const opts = JSON.parse(fs.readFileSync(path.join(MAIN, 'web/board-options.json'), 'utf8'));
  const boardOpts = opts.boards.find((b) => b.fqbn === FQBN);
  const optionTokens = [];
  for (const menu of boardOpts.menus) {
    if (!menu.available) continue;
    const selected = menu.options.find((o) => o.default);
    if (selected) optionTokens.push(...(selected.planInputs ?? []).map((p) => p.token));
  }
  cArgv.push(...optionTokens);
  const compile = runTool(module, files, 'clang', cArgv, OBJ);
  if (compile.exit !== 0 || compile.trapped || !compile.bytesBuffer) {
    throw new Error(`clang failed exit=${compile.exit} trapped=${compile.trapped} stderr=${compile.stderr}`);
  }
  const l = linkArgv(target, files);
  if (CHIP === 'c6') {
    // Exact espBuild() C6 shim: discard .fini_array like the GNU ld reference
    // and relax the one lld section-range check. Both are real lld options.
    files.set('/lnk/fini-discard.ld', enc.encode('SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n'));
    l.argv.push('-T', '/lnk/fini-discard.ld', '--no-check-sections');
  }
  const link = runTool(module, files, 'ld.lld', l.argv, ELF);
  if (link.exit !== 0 || link.trapped || !link.bytesBuffer) {
    throw new Error(`ld.lld failed exit=${link.exit} trapped=${link.trapped} stderr=${link.stderr}`);
  }
  const elf = new Uint8Array(link.bytesBuffer);
  const app = await makeEspImage(elf, { chip: CHIP, flashMode: 'dio', flashSize: '4MB', flashFreq: '80m', elfSha256Offset: 0xb0 });
  const merged = mergeEspImage({
    bootloader: files.get('/lnk/bootloader.bin'), partitions: files.get('/lnk/partitions.bin'),
    bootApp0: files.get('/lnk/boot_app0.bin'), app,
  }, CHIP, 4 * 1024 * 1024);
  const outDir = path.resolve('eval/byte-identity/out');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, `route2-${CHIP}-app.elf`), elf);
  fs.writeFileSync(path.join(outDir, `route2-${CHIP}-app.bin`), app);
  fs.writeFileSync(path.join(outDir, `route2-${CHIP}-merged.bin`), merged.bytes);

  const md = JSON.parse(fs.readFileSync(path.join(MAIN, 'eval/l2-esp-emu/candidate/build-metadata.json'), 'utf8')).boards[`esp32${CHIP}`];
  const browserMerged = fs.readFileSync(path.join(MAIN, `eval/l2-esp-emu/candidate/esp32${CHIP}/merged.bin`));
  const result = {
    route: 'route-2: same pinned clang.wasm/lld guest + same JS writer, host vs browser',
    chip: CHIP,
    toolchain: { wasm: WASM, sha256: sha(wasmBytes), expected: EXPECT_WASM },
    inputs: {
      corePack: { rel: core.rel, sha256: core.sha256 },
      sysroot: { rel: sys.rel, sha256: sys.sha256 },
      overlay: overlay ? { rel: overlay.rel, sha256: overlay.sha256 } : null,
      optionTokens,
      linkArgvTail: l.argv.slice(-4),
      flagsHash: plan.flagsHash, resolvedLibs: l.resolved, libTokens: l.total,
      source: { path: sourcePath, sha256: sha(sourceBytes), bytes: sourceBytes.length },
    },
    steps: [
      { name: 'clang -> sketch.o', exit: compile.exit, bytes: compile.bytes, sha256: sha(new Uint8Array(compile.bytesBuffer)), argv: compile.argv },
      { name: 'ld.lld -> app.elf', exit: link.exit, bytes: link.bytes, sha256: sha(elf), argv: link.argv },
      { name: 'JS writer -> app.bin', bytes: app.length, sha256: sha(app) },
      { name: 'JS writer -> merged.bin', bytes: merged.bytes.length, sha256: sha(merged.bytes), placed: merged.placed },
    ],
    browser: {
      elfSha256: md.artifact.sha256, appBinSha256: md.merged.appBinSha256, mergedSha256: md.merged.sha256,
      downloadedMergedSha256: sha(browserMerged),
    },
    match: {
      elf: sha(elf) === md.artifact.sha256,
      app: sha(app) === md.merged.appBinSha256,
      merged: sha(merged.bytes) === md.merged.sha256,
      downloadedMerged: sha(merged.bytes) === sha(browserMerged),
    },
    verdict: null,
    banner: 'Host/browser reproducibility only. NOT GCC parity. No L3, no ready.',
  };
  result.verdict = Object.values(result.match).every(Boolean) ? 'host-browser-byte-identical' : 'host-browser-mismatch';
  fs.writeFileSync(path.join(outDir, `route2-result-${CHIP}.json`), JSON.stringify(result, null, 2) + '\n');
  fs.writeFileSync(path.join(outDir, 'route2-result.json'), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
  if (result.verdict !== 'host-browser-byte-identical') process.exitCode = 1;
}
main().catch((e) => { console.error(`route2: ${e.stack || e}`); process.exitCode = 2; });
