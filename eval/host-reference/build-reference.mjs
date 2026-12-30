#!/usr/bin/env node
// Host reference builder for the browser compile artifacts (rp2040 + esp32).
//
// This is the reusable, documented entry point derived from the byte-identity
// proofs in main eval/byte-identity/rp2040/reproduce-browser.mjs and
// eval/byte-identity/esp32/route2-wasm-host.mjs. It does NOT reimplement the
// build plan: the exact plan.json from the hash-pinned core pack, the exact
// expanded argv and the exact JS image writers are reused. Every input is read
// read-only from main (or the pinned out-of-repo toolchain cache); only --out
// is written.
//
// SCOPE: compile-artifact reproducibility only. No engine run, no L2 claim,
// no `ready` claim, no L3. See README.md for the hash-check contract.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAIN = process.env.WASM_COMPILER_MAIN ?? REPO;
const TC = process.env.WASM_COMPILER_TOOLCHAIN ?? path.join(REPO, 'toolchain/clang-v3');

const enc = new TextEncoder();
const dec = new TextDecoder('latin1');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const shaFile = (p) => sha(fs.readFileSync(p));
const imp = (p) => import(pathToFileURL(p).href);

// ---------------------------------------------------------------------------
// CLI: --family rp2040|esp32 --board pico|pico2|c3|c6 --source <ino> --out <dir>
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') out.help = true;
    else if (flag === '--check') out.check = true; // exit 1 if the reference does not match the recorded browser
    else if (['--family', '--board', '--source', '--out'].includes(flag)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new Error(`${flag} requires a value`);
      out[flag.slice(2)] = value;
    } else throw new Error(`unknown argument: ${flag}`);
  }
  return out;
}

const USAGE = `Usage: node eval/host-reference/build-reference.mjs \\
  --family rp2040|esp32 --board pico|pico2|c3|c6 --source <sketch.ino> --out <dir> [--check]

Writes reference artifacts and reference.json into <dir>. reads main read-only.
--check makes a mismatch against the recorded browser hashes a non-zero exit.
`;

const cli = parseArgs(process.argv.slice(2));
if (cli.help) { console.log(USAGE); process.exit(0); }
const { family, board, source: sourceArg, out: outArg } = cli;
if (!family || !board || !sourceArg || !outArg) {
  console.error(USAGE);
  throw new Error('--family, --board, --source and --out are all required');
}
const BOARD_FAMILY = { pico: 'rp2040', pico2: 'rp2040', c3: 'esp32', c6: 'esp32' };
if (!['rp2040', 'esp32'].includes(family)) throw new Error(`--family must be rp2040 or esp32 (got ${family})`);
if (BOARD_FAMILY[board] !== family) throw new Error(`--board ${board} does not belong to family ${family}`);
const sourcePath = path.resolve(sourceArg);
if (!fs.existsSync(sourcePath)) throw new Error(`--source not found: ${sourcePath}`);
const outDir = path.resolve(outArg);
// A failed rebuild must not leave a previous successful artifact/manifest
// behind in the same --out directory: stale bytes look like a fresh reference.
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const rawSource = fs.readFileSync(sourcePath, 'utf8');

// ---------------------------------------------------------------------------
// Browser host + image writer libraries: imported from main, never copied.
// ---------------------------------------------------------------------------
const { WASIHost, createWasiImports, WasiExitError } = await imp(path.join(MAIN, 'web/wasi.js'));
const { preprocess } = await imp(path.join(MAIN, 'web/preprocess.js'));
const { packageELF } = await imp(path.join(MAIN, 'web/elf-package.js'));
const espWasi = await imp(path.join(MAIN, 'eval/byte-identity/esp32/lib/wasi.mjs'));
const { makeEspImage, mergeEspImage } = await imp(path.join(MAIN, 'eval/byte-identity/esp32/lib/esp32-image.mjs'));

// Shared pinned toolchain (identical hashes in both proofs).
const TOOLCHAIN = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const verifiedToolchain = Object.fromEntries(Object.entries(TOOLCHAIN).map(([file, want]) => {
  const got = shaFile(path.join(TC, file));
  if (got !== want) throw new Error(`${file}: sha ${got} != pinned ${want}`);
  return [file, { sha256: want, verified: true }];
}));
const wasmBytes = fs.readFileSync(path.join(TC, 'clang.wasm'));
const module = await WebAssembly.compile(wasmBytes);

function readPinned(file, want, root = TC) {
  const bytes = fs.readFileSync(path.join(root, file));
  const got = sha(bytes);
  if (got !== want) throw new Error(`${file}: sha ${got} != pinned ${want}`);
  return bytes;
}

function parseTar(bytes) {
  const files = new Map();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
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

// ---------------------------------------------------------------------------
// rp2040: exact reproduce-browser.mjs plan expansion + UF2 packaging.
// ---------------------------------------------------------------------------
const RP2040 = {
  pico: {
    fqbn: 'rp2040:rp2040:rpipico',
    full: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br',
    fullSha: 'f7348fdfe73e788bf781e5b0803111441bfba4b6de85e9b566d0ccc4f61482db',
    pruned: 'dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br',
    prunedSha: 'bf23be7df4ed0ab7a079b8049e9038ce3091420389cc608e5f213e240ceece27',
    browserBuild: 'eval/picoemu/candidate/pico/browser-build.json',
    browserElf: 'eval/picoemu/candidate/pico/pico.elf',
    browserUf2: 'eval/picoemu/candidate/pico/pico.uf2',
  },
  pico2: {
    fqbn: 'rp2040:rp2040:rpipico2',
    full: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277/pack.tar.br',
    fullSha: '5e437dd70098c628c4c9637435a6e20c4217040129772b99a998475de8fe0a66',
    pruned: 'dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277/pack.tar.br',
    prunedSha: '9d6d01cea431377b63c7ea21c688d2d2e77506dccf4c6b7a9b349972b972375c',
    browserBuild: 'eval/picoemu/candidate/pico2/browser-build.json',
    browserElf: 'eval/picoemu/candidate/pico2/pico2.elf',
    browserUf2: 'eval/picoemu/candidate/pico2/pico2.uf2',
  },
};

function rp2040Files() {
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

const PREOPENS = ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'];
function runTool(hostCtor, importsCtor, ExitError, files, tool, args, outPath) {
  const host = new hostCtor({ args: [tool, ...args], env: {}, files, preopens: PREOPENS });
  const exit = (() => {
    const instance = new WebAssembly.Instance(module, importsCtor(host));
    host.attach(instance);
    try { instance.exports._start(); return 0; }
    catch (e) { if (e instanceof ExitError) return e.code; throw e; }
  })();
  return { tool, args, exit, stdout: host.output.stdout, stderr: host.output.stderr,
    bytes: files.get(outPath)?.slice() ?? null };
}

async function buildRp2040() {
  const cfg = RP2040[board];
  const files = rp2040Files();
  const pruned = parseTar(zlib.brotliDecompressSync(readPinned(cfg.pruned, cfg.prunedSha, MAIN)));
  const full = parseTar(zlib.brotliDecompressSync(readPinned(cfg.full, cfg.fullSha, MAIN)));
  // same mount order as full-worker.js: pruned first, full last (full wins)
  for (const pack of [pruned, full]) for (const [p, b] of pack) files.set('/' + p.replace(/^\/+/, ''), b);
  const plan = JSON.parse(new TextDecoder().decode(pruned.get('plan.json')));

  // The browser editor's first tab is named main.ino; its #line marker is part
  // of the DWARF .debug_line_str bytes (TAB_NAME probe evidence in main).
  const tab = process.env.TAB_NAME ?? 'main.ino';
  const pre = preprocess([{ name: tab, source: rawSource }]);
  files.set('/build/sketch.cpp', enc.encode(pre.source));

  const compileStep = plan.steps.find((s) => s.id === 'sketch' || s.tool === 'clang');
  const linkStep = plan.steps.find((s) => s.id === 'link' || s.tool === 'ld.lld');
  const compileArgv = expand(compileStep.argv, {
    '{{INCLUDES}}': (plan.includes ?? []).map((d) => '-I/' + String(d).replace(/^-I/, '').replace(/^\/+/, '')),
    '{{DEFINES}}': plan.defines ?? [],
    '{{IN}}': ['/build/sketch.cpp'],
    '{{OUT}}': ['/build/sketch.o'],
  });
  const c = runTool(WASIHost, createWasiImports, WasiExitError, files, 'clang', compileArgv, '/build/sketch.o');
  if (c.exit !== 0 || !c.bytes) throw new Error(`clang failed: exit ${c.exit}\n${c.stderr}`);
  const linkArgv = expand(linkStep.argv, {
    '{{LINKER_SCRIPT}}': ['/link/memmap_default.ld'],
    '{{OBJS}}': (plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? '/build/sketch.o' : p),
    '{{LIBS}}': plan.libraries ?? [],
    '{{OUT}}': ['/build/app.elf'],
  });
  const l = runTool(WASIHost, createWasiImports, WasiExitError, files, 'ld.lld', linkArgv, '/build/app.elf');
  if (l.exit !== 0 || !l.bytes) throw new Error(`ld.lld failed: exit ${l.exit}\n${l.stderr.slice(-4000)}`);
  const elf = l.bytes;
  // full-worker.js checks ONLY these two paths. The RP2040 packs store boot2
  // at /link/boot2.bin, so the browser UF2 has no prepended stage-2 blob.
  const boot2 = files.get('/boot2.bin') ?? files.get('/lnk/boot2.bin') ?? null;
  const pkg = packageELF(elf, 'rp2040', { boot2 });

  const browserBuild = JSON.parse(fs.readFileSync(path.join(MAIN, cfg.browserBuild), 'utf8'));
  const recorded = {
    elfSha256: browserBuild.artifact.sha256,
    uf2Sha256: browserBuild.packaged.sha256,
    elfFile: path.join(MAIN, cfg.browserElf),
    uf2File: path.join(MAIN, cfg.browserUf2),
  };
  return {
    family, board, fqbn: cfg.fqbn,
    inputs: {
      source: { path: sourcePath, sha256: sha(Buffer.from(rawSource)), bytes: Buffer.byteLength(rawSource) },
      preprocessed: { tab, sha256: sha(Buffer.from(pre.source)), bytes: Buffer.byteLength(pre.source) },
      toolchain: verifiedToolchain,
      packs: {
        full: { rel: cfg.full, sha256: cfg.fullSha, verified: true },
        pruned: { rel: cfg.pruned, sha256: cfg.prunedSha, verified: true },
      },
      plan: { sha256: sha(Buffer.from(JSON.stringify(plan))), flagsHash: plan.flagsHash,
        steps: plan.steps.map((s) => `${s.id}:${s.tool}`) },
    },
    steps: [
      { name: 'clang (plan.json) -> sketch.o', exit: c.exit, argc: compileArgv.length,
        bytes: c.bytes.length, sha256: sha(c.bytes) },
      { name: 'ld.lld (plan.json) -> app.elf', exit: l.exit, argc: linkArgv.length,
        bytes: elf.length, sha256: sha(elf) },
      { name: 'packageELF -> uf2', bytes: pkg.bytes.length, sha256: sha(pkg.bytes),
        familyId: pkg.familyId ?? null, boot2: boot2 ? sha(boot2) : null },
    ],
    artifacts: [
      { name: 'app.elf', alias: `${board}.elf`, bytes: elf.length, sha256: sha(elf), data: Buffer.from(elf) },
      { name: 'firmware.uf2', alias: `${board}.uf2`, bytes: pkg.bytes.length, sha256: sha(pkg.bytes), data: Buffer.from(pkg.bytes) },
    ],
    recorded,
    match: { elf: sha(elf) === recorded.elfSha256, uf2: sha(pkg.bytes) === recorded.uf2Sha256 },
  };
}

// ---------------------------------------------------------------------------
// esp32: exact route2-wasm-host.mjs plan expansion + esptool-compatible writer.
// ---------------------------------------------------------------------------
const ESP32_FLAGS = 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2';
const ESP32 = {
  c3: {
    rel: 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c3/cb661e7bf54c/pack.tar.br',
    sha256: '10454f37abad063bcea32b27132211efb5913143d0cb835d893d0d5c4277c25a',
    overlay: { rel: 'web/assets/esp32/c3-overlay.tar.br', sha256: '13f1400e5ddc136d61443814a04ba8e42ad644ee05dac5d414e8c61c8031a2fb' },
    metaBoard: 'esp32c3',
  },
  c6: {
    rel: 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c6/cb661e7bf54c/pack.tar.br',
    sha256: '0d13cf762b906bc9222ee832e6978ca9205546725b9c8cb9a32cf77529a5e830',
    overlay: null,
    metaBoard: 'esp32c6',
  },
};
const SYSROOT_SHA = '746d0ca227068aa735d6f1f70dd6d428f7e8efd2141c5db0dbb667be6637831d';
const ESP_ARCH = 'riscv32-esp-elf';
const ESP_SRC = '/build/sketch.cpp';
const ESP_OBJ = '/build/sketch.o';
const ESP_ELF = '/build/app.elf';
const DRIVER_ONLY = new Set([
  '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
  '--no-warn-rwx-segments', '--warn-common', '-EL',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw',
]);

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
    const rawName = str(0, 100), prefix = str(345, 500);
    const name = ('/' + (prefix ? `${prefix}/${rawName}` : rawName)).replace(/^\/\.\//, '/').replace(/\/+/g, '/');
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '5') dirs.add(name.replace(/\/$/, ''));
    else if (String.fromCharCode(h[156]) === '0' && size) files.set(name, tar.slice(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { files, dirs };
}

function runEspTool(files, tool, args, outputPath) {
  const host = new espWasi.WASIHost({ args: [tool, ...args], env: {}, files, preopens: PREOPENS });
  const instance = new WebAssembly.Instance(module, espWasi.createWasiImports(host));
  host.attach(instance);
  let exit = 0, trapped = false, thrown = null;
  try { instance.exports._start(); }
  catch (e) {
    if (e instanceof espWasi.WasiExitError) exit = e.code;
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
    '-target', ESP_ARCH, '-fintegrated-as', '-nostdinc++', `--sysroot=/sysroot/${ESP_ARCH}`,
    '-isystem', `/sysroot/${ESP_ARCH}/include/c++/14.2.0`,
    '-isystem', `/sysroot/${ESP_ARCH}/include/c++/14.2.0/${ESP_ARCH}`,
    '-isystem', `/sysroot/lib/gcc/${ESP_ARCH}/14.2.0/include`,
    '-isystem', `/sysroot/lib/gcc/${ESP_ARCH}/14.2.0/include-fixed`,
  ];
  for (const tok of target.compile.argv) {
    if (tok === '{{IN}}') argv.push(ESP_SRC);
    else if (tok === '{{OUT}}') argv.push(ESP_OBJ);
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
    if (tok === '{{OBJS}}') { argv.push(ESP_OBJ, '/obj/core.a'); continue; }
    if (tok === '{{LIBS}}') { argv.push(...libs); continue; }
    if (tok === '{{OUT}}') { argv.push('-o', ESP_ELF); continue; }
    argv.push(tok);
  }
  return { argv, resolved: libs.length, total: target.libs.length };
}

async function buildEsp32() {
  const cfg = ESP32[board];
  const fqbn = `esp32:esp32:esp32${board}`;
  const core = readVerified(cfg.rel, cfg.sha256);
  const sys = readVerified('web/assets/esp32/rv32-sysroot.tar.br', SYSROOT_SHA);
  const overlay = cfg.overlay ? readVerified(cfg.overlay.rel, cfg.overlay.sha256) : null;
  const plan = JSON.parse(new TextDecoder().decode(core.files.get('plan.json')));
  if (plan.flagsHash !== ESP32_FLAGS) throw new Error('core flagsHash mismatch');
  const target = plan.targets[fqbn];
  if (!target) throw new Error('FQBN absent from plan');

  const files = new Map();
  const gz = parseGzTar(fs.readFileSync(path.join(TC, 'include.tgz')));
  for (const [p, b] of gz.files) files.set(p, b);
  for (const pack of [core, sys, overlay].filter(Boolean)) {
    for (const [p, b] of pack.files) files.set('/' + p.replace(/^\/+/, ''), b);
  }
  // Same browser preprocess as the rp2040 proof. Verified byte-identical to the
  // browser-captured browser-c3-preprocessed.cpp (sha 01849e31…) for the canary.
  const pre = preprocess([{ name: 'main.ino', source: rawSource }]);
  files.set(ESP_SRC, enc.encode(pre.source));

  const cArgv = compileArgv(target);
  // The browser appends every harvested token of the default Arduino-IDE
  // options after the plan compile argv (full-ui.js: optionTokens).
  const opts = JSON.parse(fs.readFileSync(path.join(MAIN, 'web/board-options.json'), 'utf8'));
  const boardOpts = opts.boards.find((b) => b.fqbn === fqbn);
  if (!boardOpts) throw new Error(`board-options.json has no FQBN ${fqbn}`);
  const optionTokens = [];
  for (const menu of boardOpts.menus) {
    if (!menu.available) continue;
    const selected = menu.options.find((o) => o.default);
    if (selected) optionTokens.push(...(selected.planInputs ?? []).map((p) => p.token));
  }
  cArgv.push(...optionTokens);
  const compile = runEspTool(files, 'clang', cArgv, ESP_OBJ);
  if (compile.exit !== 0 || compile.trapped || !compile.bytesBuffer) {
    throw new Error(`clang failed exit=${compile.exit} trapped=${compile.trapped} stderr=${compile.stderr}`);
  }
  const l = linkArgv(target, files);
  if (board === 'c6') {
    // Exact espBuild() C6 shim: discard .fini_array and relax one lld check.
    files.set('/lnk/fini-discard.ld', enc.encode('SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n'));
    l.argv.push('-T', '/lnk/fini-discard.ld', '--no-check-sections');
  }
  const link = runEspTool(files, 'ld.lld', l.argv, ESP_ELF);
  if (link.exit !== 0 || link.trapped || !link.bytesBuffer) {
    throw new Error(`ld.lld failed exit=${link.exit} trapped=${link.trapped} stderr=${link.stderr}`);
  }
  const elf = new Uint8Array(link.bytesBuffer);
  const app = await makeEspImage(elf, { chip: board, flashMode: 'dio', flashSize: '4MB',
    flashFreq: '80m', elfSha256Offset: 0xb0 });
  const merged = mergeEspImage({
    bootloader: files.get('/lnk/bootloader.bin'), partitions: files.get('/lnk/partitions.bin'),
    bootApp0: files.get('/lnk/boot_app0.bin'), app,
  }, board, 4 * 1024 * 1024);

  const md = JSON.parse(fs.readFileSync(path.join(MAIN, 'eval/l2-esp-emu/candidate/build-metadata.json'), 'utf8')).boards[cfg.metaBoard];
  const recorded = {
    elfSha256: md.artifact.sha256,
    appBinSha256: md.merged.appBinSha256,
    mergedSha256: md.merged.sha256,
    mergedFile: path.join(MAIN, md.merged.file),
  };
  return {
    family, board, fqbn,
    inputs: {
      source: { path: sourcePath, sha256: sha(Buffer.from(rawSource)), bytes: Buffer.byteLength(rawSource) },
      preprocessed: { tab: 'main.ino', sha256: sha(Buffer.from(pre.source)), bytes: Buffer.byteLength(pre.source) },
      toolchain: verifiedToolchain,
      packs: {
        core: { rel: core.rel, sha256: core.sha256, verified: true },
        sysroot: { rel: sys.rel, sha256: sys.sha256, verified: true },
        overlay: overlay ? { rel: overlay.rel, sha256: overlay.sha256, verified: true } : null,
      },
      plan: { sha256: sha(Buffer.from(JSON.stringify(plan))), flagsHash: plan.flagsHash,
        targets: Object.keys(plan.targets).length },
      optionTokens,
      linkArgvTail: l.argv.slice(-4),
      resolvedLibs: l.resolved,
      libTokens: l.total,
    },
    steps: [
      { name: 'clang (plan.json) -> sketch.o', exit: compile.exit, bytes: compile.bytes, sha256: sha(new Uint8Array(compile.bytesBuffer)) },
      { name: 'ld.lld (plan.json) -> app.elf', exit: link.exit, bytes: elf.length, sha256: sha(elf) },
      { name: 'JS writer -> app.bin', bytes: app.length, sha256: sha(app) },
      { name: 'JS writer -> merged.bin', bytes: merged.bytes.length, sha256: sha(merged.bytes), placed: merged.placed },
    ],
    artifacts: [
      { name: 'app.elf', alias: `${board}.elf`, bytes: elf.length, sha256: sha(elf), data: Buffer.from(elf) },
      { name: 'app.bin', bytes: app.length, sha256: sha(app), data: Buffer.from(app) },
      { name: 'merged.bin', alias: `${board}-merged.bin`, bytes: merged.bytes.length, sha256: sha(merged.bytes), data: Buffer.from(merged.bytes) },
    ],
    recorded,
    match: {
      elf: sha(elf) === recorded.elfSha256,
      app: sha(app) === recorded.appBinSha256,
      merged: sha(merged.bytes) === recorded.mergedSha256,
    },
  };
}

// ---------------------------------------------------------------------------
// Emit reference artifacts + manifest.
// ---------------------------------------------------------------------------
const result = family === 'rp2040' ? await buildRp2040() : await buildEsp32();
fs.mkdirSync(outDir, { recursive: true });
for (const a of result.artifacts) {
  fs.writeFileSync(path.join(outDir, a.name), a.data);
  if (a.alias) fs.writeFileSync(path.join(outDir, a.alias), a.data);
}
const manifest = {
  schema: 1,
  kind: 'host-reference',
  family: result.family,
  board: result.board,
  fqbn: result.fqbn,
  generatedAt: new Date().toISOString(),
  provenance: 'host replay of the exact hash-pinned clang.wasm/lld plan + JS image writer; INPUTS READ-ONLY FROM MAIN; NOT a compile service',
  inputs: result.inputs,
  steps: result.steps,
  artifacts: result.artifacts.map(({ data, ...meta }) => meta),
  recordedBrowser: result.recorded,
  match: result.match,
  verdict: Object.values(result.match).every(Boolean) ? 'byte-identical-to-recorded-browser' : 'source-differs-from-recorded-canary-or-mismatch',
  banner: 'Host/browser reproducibility only. NOT GCC parity. No L3, no ready.',
};
fs.writeFileSync(path.join(outDir, 'reference.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({
  family: manifest.family, board: manifest.board,
  artifacts: manifest.artifacts.map((a) => ({ name: a.name, sha256: a.sha256, bytes: a.bytes })),
  recordedBrowser: manifest.recordedBrowser,
  match: manifest.match, verdict: manifest.verdict,
}, null, 2));
if (cli.check && manifest.verdict !== 'byte-identical-to-recorded-browser') process.exitCode = 1;
