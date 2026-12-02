#!/usr/bin/env node
// Reusable LOCAL reference builder — byte-identical replay of the browser build.
//
// Uses the EXACT same hash-pinned clang.wasm/ld.lld guest, the SAME in-memory
// WASI host as the browser (main/web/wasi.js), the SAME expanded plan argv from
// the real core/library packs, the SAME UI-preprocessed source, and the SAME
// header mounts (include.tgz + pinned STM32 sysroot + packs).
// No -isystem/--gcc-toolchain shim is added: the browser does not add one.
//
//   node build.mjs --board=pico --capture=pico-spi-wire
//   node build.mjs --board=esp32c3 --capture=esp32c3-spi-wire
//   node build.mjs --all
//
// Extended in this worktree with rp2040 + esp32 families. Reads read-only
// main/ + cache; writes only under this worktree.
// This is NOT a GCC comparison and NOT an L1/L2/L3 or ready claim: it proves
// host/browser byte identity for the clang.wasm toolchain only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/web/wasi.js';
import { packageELF } from '/home/danish1075/Pictures/wasm-compiler/web/elf-package.js';
import { makeEspImage, mergeEspImage } from '/home/danish1075/Pictures/wasm-compiler/eval/byte-identity/esp32/lib/esp32-image.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const TC = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAP = path.join(HERE, 'capture');
const OUT = path.join(HERE, 'out');
const enc = new TextEncoder();
const dec = new TextDecoder('latin1');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const PREOPENS = ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'];

const TOOLCHAIN = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const STM32_SYSROOT = {
  rel: 'web/stm32-sysroot.tar.br',
  sha256: '2208b80d1f8f1c1218ea4dd1c6f7bea0308f3c29cc27a1bc5b026346c7484aca',
};

// Board config is derived from read-only main data, not from memory.
const FQBN_REGISTRY = JSON.parse(fs.readFileSync(path.join(MAIN, 'data/fqbns.json'), 'utf8'));
const RUNTIME = JSON.parse(fs.readFileSync(path.join(MAIN, 'web/board-runtime.json'), 'utf8'));
const boards = Array.isArray(RUNTIME) ? RUNTIME : (RUNTIME.boards ?? Object.values(RUNTIME));
const runtimeFor = (fqbn) => boards.find((b) => b.fqbn === fqbn);
const BOARDS = {
  f1: { fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', family: 'stm32', sysroot: true, libManifest: 'data/fqbns/stm32-genf1-bluepill-f103c8/libraries.json' },
  f411: { fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE', family: 'stm32', sysroot: true, libManifest: 'data/fqbns/stm32-nucleo64-nucleo-f411re/libraries.json' },
  'avr-uno': { fqbn: 'arduino:avr:uno', family: 'avr', sysroot: false, libManifest: 'data/fqbns/arduino-avr-uno/libraries.json' },
  pico: { fqbn: 'rp2040:rp2040:rpipico', family: 'rp2040', sysroot: false, libManifest: 'data/fqbns/rp2040-rp2040-rpipico/libraries.json' },
  pico2: { fqbn: 'rp2040:rp2040:rpipico2', family: 'rp2040', sysroot: false, libManifest: 'data/fqbns/rp2040-rp2040-rpipico2/libraries.json' },
  esp32c3: { fqbn: 'esp32:esp32:esp32c3', family: 'esp32', chip: 'c3', libManifest: 'data/fqbns/esp32-esp32-esp32c3/libraries.json' },
  esp32c6: { fqbn: 'esp32:esp32:esp32c6', family: 'esp32', chip: 'c6', libManifest: 'data/fqbns/esp32-esp32-esp32c6/libraries.json' },
};

function readVerified(file, want, root = MAIN) {
  const bytes = fs.readFileSync(path.join(root, file));
  const got = sha(bytes);
  if (want && got !== want) throw new Error(`${file}: sha ${got} != pinned ${want}`);
  return bytes;
}

/** Same tar parser as main/web/toolchain.js: leading '/' and prefix fields. */
function parseTarVfs(bytes) {
  const files = new Map();
  const dirs = new Set();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = ('/' + (str(345, 500) ? `${str(345, 500)}/${str(0, 100)}` : str(0, 100)))
      .replace(/^\/\.\//, '/').replace(/\/+/g, '/');
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    const type = String.fromCharCode(h[156]);
    if (type === '5') dirs.add(name.replace(/\/$/, ''));
    else if (type === '0' && size) files.set(name, bytes.slice(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { files, dirs };
}

/** Same pack tar parser as main/web/toolchain.js: paths are pack-relative. */
function parsePackTar(bytes) {
  const files = new Map();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') {
      files.set(prefix ? `${prefix}/${name}` : name, bytes.slice(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

function baseVfs() {
  const files = new Map();
  const tar = parseTarVfs(zlib.gunzipSync(readVerified('include.tgz', TOOLCHAIN['include.tgz'], TC)));
  for (const [p, bytes] of tar.files) files.set(p, bytes);
  return files;
}

function packFor(fqbn) {
  const e = FQBN_REGISTRY.fqbns.find((b) => b.fqbn === fqbn);
  if (!e?.corePack?.repoPath) throw new Error(`${fqbn}: no core pack in main data/fqbns.json`);
  return { name: e.fqbn, rel: e.corePack.repoPath, sha256: e.corePack.sha256,
    flagsHash: e.corePack.flagsHash, bytes: e.corePack.bytes };
}

function libraryPacks(cfg, capture, skip) {
  const manifest = JSON.parse(fs.readFileSync(path.join(MAIN, cfg.libManifest), 'utf8'));
  const rows = manifest.rows ?? manifest.libraries ?? [];
  const out = [];
  for (const p of capture.packs) {
    if (skip.has(p.name)) continue; // core / pruned core / aux already mounted separately
    const row = rows.find((r) => r.name === p.name);
    const repoPath = row?.pack?.repoPath ?? row?.pack?.path;
    if (!repoPath) throw new Error(`library ${p.name}: no packed row in ${cfg.libManifest}`);
    if (row.status !== 'packed') throw new Error(`library ${p.name}: manifest row is ${row.status}`);
    const spec = { name: p.name, rel: repoPath, sha256: row.pack.sha256,
      flagsHash: row.pack.flagsHash, bytes: row.pack.bytes };
    if (p.flagsHash && p.flagsHash !== spec.flagsHash) {
      throw new Error(`library ${p.name}: browser flagsHash ${p.flagsHash} != manifest ${spec.flagsHash}`);
    }
    out.push(spec);
  }
  return out;
}

/** Core (and RP2040 pruned core) specs come from read-only main runtime data. */
function corePacks(cfg) {
  // STM32/AVR use the pack pinned in data/fqbns.json (main build.mjs contract);
  // RP2040/ESP32 need the runtime's full+pruned / aux layout.
  if (cfg.family === 'stm32' || cfg.family === 'avr') {
    const e = FQBN_REGISTRY.fqbns.find((b) => b.fqbn === cfg.fqbn);
    if (!e?.corePack?.repoPath) throw new Error(`${cfg.fqbn}: no core pack in data/fqbns.json`);
    return [{ name: cfg.fqbn, rel: e.corePack.repoPath, sha256: e.corePack.sha256,
      flagsHash: e.corePack.flagsHash, kind: 'core' }];
  }
  const rt = runtimeFor(cfg.fqbn);
  if (!rt) throw new Error(`${cfg.fqbn}: absent from web/board-runtime.json`);
  const out = [];
  for (const p of rt.packs ?? []) {
    if (!p.path) continue;
    out.push({ name: p.key ?? p.path, rel: p.path, sha256: p.sha256,
      flagsHash: p.flagsHash, kind: p.kind });
  }
  return out;
}

function auxPacks(cfg) {
  const rt = runtimeFor(cfg.fqbn);
  const map = {
    'rv32-sysroot': 'web/assets/esp32/rv32-sysroot.tar.br',
    'c3-overlay': 'web/assets/esp32/c3-overlay.tar.br',
  };
  return (rt?.auxPacks ?? []).map((p) => {
    const rel = map[p.key];
    if (!rel) throw new Error(`${cfg.fqbn}: unknown aux pack ${p.key}`);
    return { name: p.key, rel, sha256: p.sha256, unpackedSha256: p.unpackedSha256, files: p.files };
  });
}

function mountPack(files, spec) {
  const tar = parsePackTar(zlib.brotliDecompressSync(readVerified(spec.rel, spec.sha256, MAIN)));
  for (const [p, bytes] of tar) files.set('/' + p.replace(/^\/+/, ''), bytes);
  const planBytes = tar.get('plan.json');
  const plan = planBytes ? JSON.parse(new TextDecoder().decode(planBytes)) : null;
  return { pack: { ...spec, files: tar, plan }, count: tar.size };
}

function runTool(module, files, tool, args, outPath) {
  const host = new WASIHost({ args: [tool, ...args], env: {}, files, preopens: PREOPENS });
  const instance = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(instance);
  let exit = 0, trapped = false, thrown = null;
  try { instance.exports._start(); }
  catch (e) {
    if (e instanceof WasiExitError) exit = e.code;
    else { trapped = true; thrown = `${e.name}: ${e.message}`; }
  }
  const out = outPath ? files.get(outPath) ?? null : null;
  return {
    tool, argv: [tool, ...args], exit, trapped, thrown,
    stdout: host.output.stdout, stderr: host.output.stderr,
    bytesBuffer: out ? out.slice().buffer : null,
  };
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

function libIncludeDirs(libPacks) {
  const dirs = [];
  for (const { pack } of libPacks) {
    if (Array.isArray(pack.plan?.includeDirs) && pack.plan.includeDirs.length) continue;
    for (const [p] of pack.files) {
      if (p.startsWith('include/') && /\.(h|hpp|hh|hxx)$/i.test(p)) {
        const d = p.slice(0, p.lastIndexOf('/'));
        if (!dirs.includes(d)) dirs.push(d);
      }
    }
  }
  return dirs;
}

/** Derive the argv from the pack plans exactly as main/web/full-worker.js does. */
function deriveArgv(cfg, core, libs, capture, vfsFiles = null) {
  const plan = core.plan;
  const optionTokens = (capture.options ?? []).flatMap((o) => o.tokens ?? []);
  const SRC = '/build/sketch.cpp', OBJ = '/build/sketch.o', ELF = '/build/app.elf';
  if (cfg.family === 'esp32') {
    const target = plan.targets?.[cfg.fqbn];
    if (!target) throw new Error(`${cfg.fqbn}: absent from core plan targets[]`);
    const ipIdx = target.includes.indexOf('-iprefix');
    const idfPrefix = ipIdx >= 0 ? target.includes[ipIdx + 1] : null;
    if (!idfPrefix) throw new Error(`${cfg.fqbn}: plan has no -iprefix root`);
    const remap = (tok) => {
      if (tok === idfPrefix) return '/inc/idf/';
      if (tok.startsWith(idfPrefix)) return '/inc/idf/' + tok.slice(idfPrefix.length);
      if (tok.startsWith('-I/tmp/')) return '-I/project';
      if (tok.includes('/qio_qspi/include')) return '-I/inc/qio';
      if (tok.includes('/cores/esp32')) return '-I/inc/core';
      if (tok.includes('/variants/')) return '-I/inc/variant';
      return tok;
    };
    const arch = 'riscv32-esp-elf';
    const compileArgv = ['-target', arch, '-fintegrated-as', '-nostdinc++',
      `--sysroot=/sysroot/${arch}`,
      '-isystem', `/sysroot/${arch}/include/c++/14.2.0`,
      '-isystem', `/sysroot/${arch}/include/c++/14.2.0/${arch}`,
      '-isystem', `/sysroot/lib/gcc/${arch}/14.2.0/include`,
      '-isystem', `/sysroot/lib/gcc/${arch}/14.2.0/include-fixed`];
    for (const tok of target.compile.argv) {
      if (tok === '{{IN}}') compileArgv.push(SRC);
      else if (tok === '{{OUT}}') compileArgv.push(OBJ);
      else if (tok === '{{INCLUDES}}') compileArgv.push(...target.includes.map(remap));
      else compileArgv.push(remap(tok));
    }
    const libIncludes = [], libObjects = [];
    for (const { pack } of libs) {
      for (const [p] of pack.files) {
        if (p.startsWith('include/') && /\.(h|hpp|hh)$/i.test(p)) {
          const d = '/' + p.slice(0, p.lastIndexOf('/'));
          if (!libIncludes.includes(d)) libIncludes.push(d);
        } else if (p.startsWith('obj/') && /\.o$/i.test(p)) libObjects.push('/' + p);
      }
    }
    compileArgv.push(...libIncludes.map((d) => '-I' + d), ...optionTokens);

    const DRIVER_ONLY = new Set(['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address',
      '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
      '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
      '-mfix-esp32-psram-cache-strategy=memw']);
    // Libraries in /lnk are resolved from the mounted core pack contents.
    const resolved = target.libs.map((t) => `/lnk/lib${t.slice(2)}.a`)
      .filter((p) => !vfsFiles || vfsFiles.has(p));
    const la = target.link.argv, linkArgv = [];
    for (let i = 0; i < la.length; i++) {
      const tok = la[i];
      if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
        || tok === '-o' || tok.startsWith('-march=')) continue;
      if (tok === '-T') { linkArgv.push('-T', '/lnk/' + la[++i]); continue; }
      if (tok === '{{OBJS}}') { linkArgv.push(OBJ, '/obj/core.a', ...libObjects); continue; }
      if (tok === '{{LIBS}}') { linkArgv.push(...resolved); continue; }
      if (tok === '{{OUT}}') { linkArgv.push('-o', ELF); continue; }
      linkArgv.push(tok);
    }
    if (cfg.chip === 'c6') {
      linkArgv.push('-T', '/lnk/fini-discard.ld', '--no-check-sections');
    }
    return [
      { tool: 'clang', argv: ['clang', ...compileArgv] },
      { tool: 'ld.lld', argv: ['ld.lld', ...linkArgv] },
    ];
  }
  if (cfg.family === 'stm32') {
    const includeDirs = [...new Set([
      ...(plan.includes ?? []).map((d) => String(d).replace(/^-I/, '')),
      ...libs.flatMap((l) => l.pack.plan?.includeDirs ?? []),
      ...libIncludeDirs(libs),
      ...(capture.tabs ?? []).filter((t) => /\.h$/i.test(t.name)).map((t) => '/build/' + t.name),
    ])];
    const values = {
      '{{INCLUDES}}': includeDirs.map((d) => '-I/' + String(d).replace(/^\/+/, '')),
      '{{DEFINES}}': plan.defines ?? [],
      '{{IN}}': [SRC], '{{OUT}}': [OBJ],
      '{{LINK_SCRIPT}}': ['/' + String(plan.linkerScript ?? '').replace(/^\/+/, '')],
      '{{OBJS}}': [...new Set([
        ...(plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? OBJ : p),
        ...libs.flatMap((l) => l.pack.plan?.artifacts?.objects ?? l.pack.plan?.objects ?? [])
          .map((p) => '/' + String(p).replace(/^\/+/, '')),
      ])],
      '{{LIBS}}': plan.libraries ?? [],
    };
    return plan.steps.filter((s) => s.tool !== 'llvm-objcopy').map((s) => {
      const v = { ...values,
        '{{IN}}': [s.id === 'link' ? OBJ : s.id === 'objcopy' ? ELF : SRC],
        '{{OUT}}': [s.id === 'sketch' ? OBJ : s.id === 'link' ? ELF : '/build/app.bin'] };
      const argv = expand(s.argv, v);
      if (s.tool === 'clang') argv.push(...optionTokens);
      return { tool: s.tool, argv: [s.tool, ...argv] };
    });
  }
  // generic-avr / generic-rp2040 (planBuild)
  const isRp = cfg.family === 'rp2040';
  const includeTokens = [...new Set([
    ...(plan.includeDirs ?? []),
    ...(plan.includes ?? []).map((d) => String(d).replace(/^-I/, '')),
    ...libs.flatMap((l) => l.pack.plan?.includeDirs ?? []),
    ...libIncludeDirs(libs),
  ])].map((d) => '-I/' + String(d).replace(/^\/+/, ''));
  const libObjects = libs.flatMap((l) => l.pack.plan?.artifacts?.objects ?? [])
    .map((p) => '/' + String(p).replace(/^\/+/, ''));
  const compileValues = {
    '{{INCLUDES}}': includeTokens, '{{DEFINES}}': plan.defines ?? [],
    '{{IN}}': [SRC], '{{OUT}}': [OBJ],
  };
  const script = isRp ? '/link/memmap_default.ld'
    : '/' + String(plan.artifacts?.script ?? plan.linkerScript ?? '').replace(/^\/+/, '');
  const linkValues = {
    '{{LINK_SCRIPT}}': [script], '{{LINKER_SCRIPT}}': [script],
    '{{CRT}}': ['/' + String(plan.artifacts?.crt ?? '').replace(/^\/+/, '')],
    '{{OBJS}}': isRp
      ? [...(plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? OBJ : p), ...libObjects]
      : [OBJ, ...libObjects],
    '{{CORE}}': ['/' + String(plan.artifacts?.core ?? '').replace(/^\/+/, '')],
    '{{LIBS}}': (isRp ? plan.libraries ?? [] : plan.artifacts?.libs ?? [])
      .map((p) => '/' + String(p).replace(/^\/+/, '')),
    '{{OUT}}': [ELF],
  };
  const compile = plan.steps.find((s) => s.id === 'sketch' || s.tool === 'clang');
  const link = plan.steps.find((s) => s.id === 'link' || s.tool === 'ld.lld');
  const cArgv = [...expand(compile.argv, compileValues)];
  if ((capture.tabs ?? []).some((t) => /\.h$/i.test(t.name))) cArgv.push('-I/build');
  cArgv.push(...optionTokens);
  return [
    { tool: compile.tool, argv: [compile.tool, ...cArgv] },
    { tool: link.tool, argv: [link.tool, ...expand(link.argv, linkValues)] },
  ];
}

async function buildOnce(board, cfg, capture, module, mountSpecs) {
  const files = baseVfs();
  // clang's own builtin headers must win over GCC namesakes. The browser
  // captures this map from the base VFS BEFORE the sysroot is mounted.
  const builtins = cfg.sysroot ? [...files].filter(([p]) => p.startsWith('/usr/include/__')
    || /^\/usr\/include\/arm_(acle|neon)/.test(p)) : [];
  if (cfg.sysroot) {
    const sys = parseTarVfs(zlib.brotliDecompressSync(readVerified(STM32_SYSROOT.rel, STM32_SYSROOT.sha256)));
    for (const [p, bytes] of sys.files) files.set(p, bytes);
    for (const [p, bytes] of builtins) files.set(p, bytes);
  }
  const mounted = [];
  for (const spec of mountSpecs.packs) mounted.push(mountPack(files, spec));
  // The ESP32-C6 lld shim is a VFS file in the browser before the link step.
  if (cfg.chip === 'c6') {
    files.set('/lnk/fini-discard.ld',
      enc.encode('SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n'));
  }
  files.set('/build/sketch.cpp', enc.encode(capture.preprocessedSource));

  const steps = [];
  for (const capStep of capture.steps.filter((s) => s.tool === 'clang' || s.tool === 'ld.lld')) {
    if (!capStep.argv) throw new Error(`${board}: captured step ${capStep.name} has no argv`);
    const outIdx = capStep.argv.lastIndexOf('-o');
    if (outIdx < 0) throw new Error(`${board}: no -o in ${capStep.name}`);
    const outPath = capStep.argv[outIdx + 1];
    const r = runTool(module, files, capStep.argv[0], capStep.argv.slice(1), outPath);
    const got = r.bytesBuffer ? sha(new Uint8Array(r.bytesBuffer)) : null;
    steps.push({
      name: capStep.name, tool: r.tool, exit: r.exit, trapped: r.trapped, thrown: r.thrown,
      argv: r.argv, bytes: r.bytesBuffer?.byteLength ?? null, sha256: got,
      expectedSha256: capStep.sha256 ?? null,
      argvMatchesBrowser: JSON.stringify(r.argv) === JSON.stringify(capStep.argv),
      stderrTail: r.stderr?.slice(-400) ?? '',
    });
    if (r.exit !== 0 || r.trapped || !r.bytesBuffer) {
      throw new Error(`${board}: ${capStep.name} failed exit=${r.exit} trapped=${r.trapped}\n${r.stderr?.slice(-2000)}`);
    }
  }
  const elf = files.get('/build/app.elf');
  if (!elf) throw new Error(`${board}: link produced no ELF`);
  const elfSha = sha(elf);
  if (cfg.family === 'esp32') {
    const flashMode = capture.merged?.flashMode ?? 'dio';
    const flashSize = capture.merged?.flashSize ?? '4MB';
    const flashFreq = capture.merged?.flashFreq ?? '80m';
    const app = await makeEspImage(elf, { chip: cfg.chip, flashMode, flashSize, flashFreq,
      elfSha256Offset: 0xb0 });
    const padTo = Number.parseInt(flashSize, 10) * 1024 * 1024 || 4 * 1024 * 1024;
    const merged = mergeEspImage({
      bootloader: files.get('/lnk/bootloader.bin'),
      partitions: files.get('/lnk/partitions.bin'),
      bootApp0: files.get('/lnk/boot_app0.bin'),
      app,
    }, cfg.chip, padTo);
    return {
      steps, mounted,
      elf: { bytes: elf.length, sha256: elfSha },
      packaged: { kind: 'merged', name: `${cfg.chip}-merged.bin`, bytes: merged.bytes.length,
        sha256: sha(merged.bytes) },
      app: { bytes: app.length, sha256: sha(app) },
      elfBytes: elf.slice(), pkgBytes: merged.bytes.slice(),
      vfsFiles: files.size,
    };
  }
  const pkg = packageELF(elf.slice(), cfg.family, {
    boot2: files.get('/boot2.bin') ?? files.get('/lnk/boot2.bin') ?? null,
  });
  const pkgSha = sha(pkg.bytes);
  return {
    steps, mounted,
    elf: { bytes: elf.length, sha256: elfSha },
    packaged: { kind: pkg.kind, name: `${cfg.fqbn}.${pkg.kind}`, bytes: pkg.bytes.length, sha256: pkgSha },
    elfBytes: elf.slice(), pkgBytes: pkg.bytes.slice(),
    vfsFiles: files.size,
  };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const all = process.argv.includes('--all');
  if (all) {
    let fails = 0;
    for (const board of Object.keys(BOARDS)) {
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), `--board=${board}`], {
        stdio: 'inherit', cwd: process.cwd(),
      });
      if (r.status !== 0) fails++;
    }
    process.exitCode = fails ? 1 : 0;
    return;
  }
  const board = process.argv.find((a) => a.startsWith('--board='))?.slice('--board='.length);
  if (!board || !BOARDS[board]) throw new Error(`use --all or --board=${Object.keys(BOARDS).join('|')}`);
  const cfg = BOARDS[board];
  const captureName = process.argv.find((a) => a.startsWith('--capture='))?.slice('--capture='.length);
  const capturePath = path.join(CAP, `${captureName ?? board}.json`);
  const capture = JSON.parse(fs.readFileSync(capturePath, 'utf8'));
  if (capture.fqbn !== cfg.fqbn) throw new Error(`${board}: capture fqbn mismatch`);
  if (!capture.preprocessedSource) throw new Error(`${board}: capture has no preprocessed source`);

  const toolchain = Object.fromEntries(Object.entries(TOOLCHAIN).map(([f, want]) => {
    const got = sha(fs.readFileSync(path.join(TC, f)));
    return [f, { sha256: got, expected: want, verified: got === want }];
  }));
  if (Object.values(toolchain).some((v) => !v.verified)) throw new Error(`${board}: toolchain hash mismatch`);

  const cores = corePacks(cfg);
  if (!cores.length) throw new Error(`${board}: no core pack in web/board-runtime.json`);
  const fullCore = cores.find((p) => p.kind === 'core') ?? cores[0];
  if (cfg.family === 'rp2040' || cfg.family === 'esp32') {
    const registryCore = packFor(cfg.fqbn);
    if (fullCore.sha256 !== registryCore.sha256 || fullCore.rel !== registryCore.rel) {
      throw new Error(`${board}: runtime core pack differs from data/fqbns.json`);
    }
  }
  const rt = runtimeFor(cfg.fqbn);
  const skip = new Set([cfg.fqbn, ...cores.map((p) => p.name),
    ...(rt?.auxPacks ?? []).map((p) => p.key)]);
  const libSpecs = libraryPacks(cfg, capture, skip);
  if (libSpecs.length < 2) throw new Error(`${board}: expected two library packs, got ${libSpecs.length}`);
  const auxSpecs = cfg.family === 'esp32' ? auxPacks(cfg) : [];
  // The browser mounts the pruned RP2040 core first and the full core last.
  const coreMountOrder = cfg.family === 'rp2040' ? [...cores].reverse() : cores;
  const packs = [...coreMountOrder, ...libSpecs, ...auxSpecs];

  const wasmBytes = readVerified('clang.wasm', TOOLCHAIN['clang.wasm'], TC);
  const module = await WebAssembly.compile(wasmBytes);

  // Derive argv from the real pack plans and assert it equals the browser argv.
  const vfsPaths = new Set();
  for (const spec of packs) {
    const tar = parsePackTar(zlib.brotliDecompressSync(readVerified(spec.rel, spec.sha256, MAIN)));
    for (const p of tar.keys()) vfsPaths.add('/' + p.replace(/^\/+/, ''));
  }
  const derivedMounts = [];
  for (const spec of [...coreMountOrder, ...libSpecs]) {
    const tar = parsePackTar(zlib.brotliDecompressSync(readVerified(spec.rel, spec.sha256, MAIN)));
    const planBytes = tar.get('plan.json');
    if (!planBytes) throw new Error(`${board}: ${spec.rel}: pack has no plan.json (${tar.size} files)`);
    derivedMounts.push({ pack: { ...spec, files: tar, plan: JSON.parse(new TextDecoder().decode(planBytes)) } });
  }
  // full-worker.js uses corePacks[1] (the PRUNED core) plan when a pruned
  // sibling is present, so derive from the first mounted plan on RP2040.
  const coreDerived = cfg.family === 'rp2040'
    ? derivedMounts[0]
    : derivedMounts.find((m) => m.pack.rel === fullCore.rel)
      ?? derivedMounts.find((m) => m.pack.kind === 'core');
  if (!coreDerived) throw new Error(`${board}: no full core pack with plan.json`);
  const libDerived = derivedMounts.filter((m) => libSpecs.some((s) => s.rel === m.pack.rel));
  const derived = deriveArgv(cfg, coreDerived.pack, libDerived, capture, vfsPaths);
  const browserArgv = capture.steps.filter((s) => s.tool === 'clang' || s.tool === 'ld.lld').map((s) => ({ tool: s.tool, argv: s.argv }));
  const argvDerivationMatch = JSON.stringify(derived) === JSON.stringify(browserArgv);

  const first = await buildOnce(board, cfg, capture, module, { packs });
  // Determinism: a second independent build with a fresh VFS + fresh instances.
  const second = await buildOnce(board, cfg, capture, module, { packs });
  const deterministic = first.elf.sha256 === second.elf.sha256
    && first.packaged.sha256 === second.packaged.sha256;

  const browserPackaged = cfg.family === 'esp32' ? capture.merged : capture.packaged;
  if (!browserPackaged) throw new Error(`${board}: capture has no packaged artifact`);
  const match = {
    elf: first.elf.sha256 === capture.artifact.sha256,
    packaged: first.packaged.sha256 === browserPackaged.sha256,
    app: cfg.family === 'esp32' ? first.app.sha256 === capture.merged.appBinSha256 : null,
  };
  const evidence = {
    schema: 1, board, fqbn: cfg.fqbn, family: cfg.family,
    generatedAt: new Date().toISOString(),
    purpose: 'LOCAL reference builder vs REAL browser artifact (same pinned clang.wasm/lld, same plan, same source)',
    banner: 'Host/browser reproducibility only. NOT GCC parity. No L1/L2/L3 verdict, no ready flag.',
    inputs: {
      toolchain,
      toolchainPath: TC,
      wasiHost: 'main/web/wasi.js (the browser WASI host), node ES module',
      source: { sha256: sha(Buffer.from(capture.preprocessedSource, 'utf8')),
        bytes: Buffer.byteLength(capture.preprocessedSource),
        kind: 'UI-preprocessed source captured from window.__fullPreprocessed.source',
        sourceSha256: capture.sourceSha256, tabs: capture.tabs?.map((t) => t.name) ?? [] },
      sysroot: cfg.sysroot ? { ...STM32_SYSROOT, verified: sha(fs.readFileSync(path.join(MAIN, STM32_SYSROOT.rel))) === STM32_SYSROOT.sha256 } : null,
      packs: packs.map((p) => ({ name: p.name, rel: p.rel, sha256: p.sha256, flagsHash: p.flagsHash ?? null,
        kind: p.kind ?? null, verified: sha(fs.readFileSync(path.join(MAIN, p.rel))) === p.sha256 })),
      selectedLibraries: libSpecs.map((p) => p.name),
      argvDerivationMatch,
      derivedArgv: derived, browserArgv,
      includedFlags: { isystemAdded: false, gccToolchainAdded: false },
    },
    steps: first.steps.map((s) => ({ name: s.name, tool: s.tool, exit: s.exit, trapped: s.trapped,
      bytes: s.bytes, sha256: s.sha256, expectedSha256: s.expectedSha256,
      argvMatchesBrowser: s.argvMatchesBrowser, argc: s.argv.length, stderrTail: s.stderrTail })),
    artifact: {
      elf: { ...first.elf, sha256Browser: capture.artifact.sha256, match: match.elf },
      packaged: { ...first.packaged, sha256Browser: browserPackaged.sha256, match: match.packaged },
      app: first.app ? { ...first.app, sha256Browser: capture.merged.appBinSha256, match: match.app } : null,
      vfsFiles: first.vfsFiles,
    },
    determinism: { secondElfSha256: second.elf.sha256, secondPackagedSha256: second.packaged.sha256, identical: deterministic },
    verdict: (match.elf && match.packaged && match.app !== false && deterministic && argvDerivationMatch
      && first.steps.every((s) => s.argvMatchesBrowser && s.exit === 0))
      ? 'host-browser-byte-identical' : 'host-browser-mismatch',
    blockers: [],
  };
  if (!match.elf) evidence.blockers.push(`ELF sha ${first.elf.sha256} != browser ${capture.artifact.sha256}`);
  if (!match.packaged) evidence.blockers.push(`packaged ${first.packaged.kind} sha ${first.packaged.sha256} != browser ${browserPackaged.sha256}`);
  if (match.app === false) evidence.blockers.push(`app.bin sha ${first.app.sha256} != browser ${capture.merged.appBinSha256}`);
  if (!deterministic) evidence.blockers.push('second local build differed from first');
  if (!argvDerivationMatch) evidence.blockers.push('argv derived from pack plans differs from browser argv');

  // A custom --capture must not overwrite the canonical evidence artifacts.
  const stem = captureName ?? board;
  fs.writeFileSync(path.join(OUT, `${stem}.elf`), first.elfBytes);
  const ext = first.packaged.kind === 'hex' ? 'hex' : 'bin';
  const pkgOut = cfg.family === 'esp32' ? `${stem}-merged.bin` : `${stem}.${ext}`;
  fs.writeFileSync(path.join(OUT, pkgOut), first.pkgBytes);
  const evPath = path.join(HERE, `evidence-${stem}.json`);
  fs.writeFileSync(evPath, JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({
    board, verdict: evidence.verdict,
    elf: { local: first.elf.sha256, browser: capture.artifact.sha256, match: match.elf },
    packaged: { kind: first.packaged.kind, local: first.packaged.sha256, browser: browserPackaged.sha256, match: match.packaged },
    app: first.app ? { local: first.app.sha256, browser: capture.merged.appBinSha256, match: match.app } : null,
    deterministic, argvDerivationMatch, blockers: evidence.blockers,
  }, null, 2));
  if (evidence.verdict !== 'host-browser-byte-identical') process.exitCode = 1;
}

main().catch((e) => { console.error(`${path.basename(fileURLToPath(import.meta.url))}: ${e.stack || e}`); process.exitCode = 2; });
