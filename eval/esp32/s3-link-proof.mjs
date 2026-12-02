#!/usr/bin/env node
// Deterministic, offline reproduction of the browser ESP32-S3 SSD1306 link
// using the EXACT ld.lld argv built by main web/full-worker.js espBuild() from
// the harvested plan.json. Everything consumed here is read-only from main
// dist/packs + the pinned x32-sysroot asset; no web/upstream file is edited.
//
//   node test/s3-link-proof.mjs            # baseline + fixed, full proof
//   node test/s3-link-proof.mjs --baseline # only reproduce the browser error
//
// Writes test/s3-link-proof.json (hashes and verbatim stderr).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WASIHost, createWasiImports, WasiExitError } from '../web/wasi.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const FQBN = 'esp32:esp32:esp32s3';
const WASM = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3/clang.wasm';
const EXPECT_WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const CORE_FLAGS = 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2';
const CORE_PACK = 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32s3/cb661e7bf54c/pack.tar.br';
const LIBS = [
  ['Wire', '3.3.10'],
  ['SPI', '3.3.10'],
  ['Adafruit_BusIO', '1.17.4'],
  ['Adafruit_GFX_Library', '2.0.0'],
  ['Adafruit_SSD1306', '2.5.18'],
];
const SRC = '/build/sketch.cpp';
const OBJ = '/build/sketch.o';
const ELF = '/build/app.elf';
const PREOPENS = ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'];

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();

function readVerifiedPack(rel, expectedSha) {
  const abs = path.join(MAIN, rel);
  const br = fs.readFileSync(abs);
  const got = sha(br);
  if (expectedSha && got !== expectedSha) {
    throw new Error(`${rel}: sha256 ${got} != manifest ${expectedSha}`);
  }
  const tar = zlib.brotliDecompressSync(br);
  const files = new Map();
  let off = 0;
  const dec = new TextDecoder('latin1');
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    const type = str(156, 157) || '0';
    if (type === '0' || type === '\x00') {
      files.set(full, tar.slice(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { rel, brBytes: br.length, brSha256: got, tarBytes: tar.length, tarSha256: sha(tar), files };
}

function runTool(module, files, tool, args, outputPath) {
  const host = new WASIHost({ args: [tool, ...args], env: {}, files, preopens: PREOPENS });
  const instance = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(instance);
  let exit = 0, trapped = false, thrown = null;
  try {
    if (typeof instance.exports._start !== 'function') throw new Error('guest has no _start');
    instance.exports._start();
  } catch (e) {
    if (e instanceof WasiExitError) exit = e.code;
    else { trapped = true; thrown = `${e.name}: ${e.message}`; }
  }
  const out = outputPath ? (files.get(outputPath) ?? null) : null;
  return { tool, argv: [tool, ...args], exit, trapped, thrown,
    stdout: host.output.stdout, stderr: host.output.stderr,
    bytes: out?.byteLength ?? null, bytesBuffer: out ? out.slice().buffer : null };
}

function buildCompileArgv(target, libDirs) {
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
    '-target', 'xtensa-esp-elf', '-fintegrated-as', '-nostdinc++',
    '--sysroot=/sysroot/xtensa-esp-elf',
    '-isystem', '/sysroot/xtensa-esp-elf/include/c++/14.2.0',
    '-isystem', '/sysroot/xtensa-esp-elf/include/c++/14.2.0/xtensa-esp-elf',
    '-isystem', '/sysroot/lib/gcc/xtensa-esp-elf/14.2.0/include',
    '-isystem', '/sysroot/lib/gcc/xtensa-esp-elf/14.2.0/include-fixed',
  ];
  for (const tok of target.compile.argv) {
    if (tok === '{{IN}}') argv.push(SRC);
    else if (tok === '{{OUT}}') argv.push(OBJ);
    else if (tok === '{{INCLUDES}}') argv.push(...target.includes.map(remap));
    else argv.push(remap(tok));
  }
  argv.push(...libDirs.map((d) => '-I' + d));
  return argv;
}

const DRIVER_ONLY = new Set([
  '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
  '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw',
]);

function buildLinkArgv(target, files, libObjects) {
  const libs = target.libs.map((t) => `/lnk/lib${t.slice(2)}.a`).filter((p) => files.has(p));
  const la = target.link.argv;
  const argv = [];
  for (let i = 0; i < la.length; i++) {
    const tok = la[i];
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
      || tok === '-o' || tok.startsWith('-march=')) continue;
    if (tok === '-T') { argv.push('-T', '/lnk/' + la[++i]); continue; }
    if (tok === '{{OBJS}}') { argv.push(OBJ, '/obj/core.a', ...libObjects); continue; }
    if (tok === '{{LIBS}}') { argv.push(...libs); continue; }
    if (tok === '{{OUT}}') { argv.push('-o', ELF); continue; }
    argv.push(tok);
  }
  return { argv, resolvedLibs: libs.length, libTokens: target.libs.length };
}

const SKETCH = `#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
void setup() {
  Wire.begin(8, 9);
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.println(F("S3 LINK PROOF"));
  display.display();
}
void loop() { delay(1000); }
`;

function uniqueLldErrors(stderr) {
  return [...new Set(stderr.split('\n').filter((l) => l.startsWith('ld.lld: error:')).map((l) => l.slice('ld.lld: error: '.length)))];
}

function elfInfo(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = Array.from(bytes.subarray(0, 4)).map((b) => b.toString(16).padStart(2, '0')).join('');
  return { magic, machine: dv.getUint16(18, true), type: dv.getUint16(16, true), size: bytes.byteLength, sha256: sha(bytes) };
}

async function main() {
  const wantBaseline = process.argv.includes('--baseline');
  const wasmBytes = fs.readFileSync(WASM);
  if (sha(wasmBytes) !== EXPECT_WASM_SHA) throw new Error('clang.wasm hash mismatch');
  const module = await WebAssembly.compile(wasmBytes);

  const manifest = JSON.parse(fs.readFileSync(path.join(MAIN, 'data/fqbns/esp32-esp32-esp32s3/libraries.json'), 'utf8'));
  const libManifest = new Map(manifest.rows.map((r) => [r.name.replaceAll(' ', '_'), r.pack]));
  const core = readVerifiedPack(CORE_PACK);
  const plan = JSON.parse(new TextDecoder().decode(core.files.get('plan.json')));
  const target = plan.targets[FQBN];
  if (!target) throw new Error('FQBN absent from plan');
  if (plan.flagsHash !== CORE_FLAGS) throw new Error('flagsHash mismatch');

  const files = new Map();
  for (const [p, b] of core.files) files.set('/' + p, b);
  const sys = readVerifiedPack('web/assets/esp32/x32-sysroot.tar.br',
    '2568fa7adff2fb507b6b34aed933c9587bb71966cba253d6ebb0f28ccd766161');
  for (const [p, b] of sys.files) files.set('/' + p, b);
  const packReport = [{ ...core, fileCount: core.files.size }, { ...sys, fileCount: sys.files.size }];
  const libObjects = [];
  const libDirs = [];
  for (const [name, version] of LIBS) {
    const p = libManifest.get(name);
    if (!p) throw new Error(`no manifest row for ${name}`);
    const pack = readVerifiedPack(p.repoPath, p.sha256);
    for (const [f, b] of pack.files) {
      files.set('/' + f, b);
      if (f.startsWith('obj/') && /\.o$/i.test(f)) libObjects.push('/' + f);
      if (f.startsWith('include/') && /\.(h|hpp|hh)$/i.test(f)) {
        const d = '/' + f.slice(0, f.lastIndexOf('/'));
        if (!libDirs.includes(d)) libDirs.push(d);
      }
    }
    packReport.push({ ...pack, fileCount: pack.files.size, name, version });
  }

  const objCache = path.join(ROOT, 'scratch/s3-sketch.o');
  let compile;
  if (process.env.S3_REUSE_OBJ === '1' && fs.existsSync(objCache)) {
    const cached = fs.readFileSync(objCache);
    compile = { exit: 0, trapped: false, argv: [], stderr: '',
      bytesBuffer: cached.buffer.slice(cached.byteOffset, cached.byteOffset + cached.byteLength) };
    files.set(OBJ, new Uint8Array(compile.bytesBuffer));
  } else {
    files.set(SRC, enc.encode(SKETCH));
    compile = runTool(module, files, 'clang', buildCompileArgv(target, libDirs), OBJ);
    if (compile.exit !== 0 || compile.trapped) {
      console.error(compile.stderr.slice(0, 6000));
      throw new Error(`clang failed exit=${compile.exit} trapped=${compile.trapped}`);
    }
    fs.mkdirSync(path.dirname(objCache), { recursive: true });
    fs.writeFileSync(objCache, new Uint8Array(compile.bytesBuffer));
  }

  const link = buildLinkArgv(target, files, libObjects);
  const baseline = runTool(module, files, 'ld.lld', link.argv, ELF);
  files.delete(ELF);
  const baselineErrors = uniqueLldErrors(baseline.stderr);
  console.log(`baseline: ld.lld exit=${baseline.exit} errors=${baselineErrors.length}`);
  for (const e of baselineErrors.slice(0, 6)) console.log('  ' + e);
  if (!baselineErrors.some((e) => e.includes("unable to move location counter (0x40374000) backward to 0x0 for section '.iram0.vectors'"))) {
    throw new Error('baseline did not reproduce the exact browser error');
  }
  const result = {
    kind: 's3-ssd1306-link-proof', fqbn: FQBN,
    wasm: { bytes: wasmBytes.length, sha256: EXPECT_WASM_SHA },
    packs: packReport.map(({ rel, brBytes, brSha256, tarBytes, tarSha256, fileCount, name, version }) =>
      ({ rel, name, version, brBytes, brSha256, tarBytes, tarSha256, fileCount })),
    compile: { exit: compile.exit, argvTokens: compile.argv.length,
      argvSha256: sha(enc.encode(JSON.stringify(compile.argv))), objBytes: compile.bytes,
      objSha256: compile.bytesBuffer ? sha(new Uint8Array(compile.bytesBuffer)) : null },
    linkArgvTokens: link.argv.length, linkArgvSha256: sha(enc.encode(JSON.stringify(link.argv))),
    resolvedLibs: link.resolvedLibs, libTokens: link.libTokens,
    baseline: { exit: baseline.exit, trapped: baseline.trapped, stderrSha256: sha(enc.encode(baseline.stderr)),
      errors: baselineErrors, elf: null },
    fixed: null,
  };
  if (wantBaseline) {
    fs.writeFileSync(path.join(ROOT, 'test/s3-link-proof.json'), JSON.stringify(result, null, 2) + '\n');
    console.log('wrote test/s3-link-proof.json (baseline only)');
    return;
  }

  // Fixed: the aux overlay mounts a pack-local lld-compatible sections.ld at
  // the exact -T path (/lnk/sections.ld), overriding Wire's byte-identical
  // copy of the real IDF qio_qspi script.
  const overlayPath = path.join(ROOT, 'assets/esp32/s3-overlay.tar.br');
  if (!fs.existsSync(overlayPath)) throw new Error('s3-overlay.tar.br not built; run test/build-s3-overlay.mjs');
  const overlayBr = fs.readFileSync(overlayPath);
  const overlayProv = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/esp32/s3-overlay.json'), 'utf8'));
  if (sha(overlayBr) !== overlayProv.output.brSha256) throw new Error('overlay br sha does not match provenance');
  const overlay = readVerifiedPack(path.relative(MAIN, overlayPath), sha(overlayBr));
  if (overlay.tarBytes !== overlayProv.output.tarBytes || overlay.tarSha256 !== overlayProv.output.tarSha256)
    throw new Error('overlay tar hash does not match provenance');
  let fixedScript = overlay.files.get('lnk/sections.ld');
  if (sha(fixedScript) !== overlayProv.output.memberSha256)
    throw new Error('overlay script hash does not match provenance');
  if (process.env.S3_OVERLAY_SCRIPT) fixedScript = fs.readFileSync(process.env.S3_OVERLAY_SCRIPT);
  files.set('/lnk/sections.ld', fixedScript);
  files.delete(ELF);
  const extraFlags = (process.env.S3_LDFLAGS ?? '').split(',').filter(Boolean);
  const outIdx = link.argv.lastIndexOf('-o');
  const fixedArgv = [...link.argv.slice(0, outIdx), ...extraFlags, ...link.argv.slice(outIdx)];
  const fixed = runTool(module, files, 'ld.lld', fixedArgv, ELF);
  const fixedErrors = uniqueLldErrors(fixed.stderr);
  const elfBytes = fixed.bytesBuffer ? new Uint8Array(fixed.bytesBuffer) : null;
  const info = elfBytes ? elfInfo(elfBytes) : null;
  // Count strong vs weak undefined symbols from the ELF symtab the linker
  // just produced (llvm-nm --undefined-only --format=posix: "name U" vs
  // "name w"), not from a guessed list.
  let strongUndefined = null, weakUndefined = null;
  if (elfBytes) {
    const tmp = path.join(ROOT, 'scratch/s3-fixed.elf');
    fs.mkdirSync(path.dirname(tmp), { recursive: true });
    fs.writeFileSync(tmp, elfBytes);
    const { execFileSync } = await import('node:child_process');
    const nm = execFileSync('/usr/bin/llvm-nm', ['--undefined-only', '--format=posix', tmp], { encoding: 'utf8' });
    strongUndefined = 0; weakUndefined = 0;
    for (const line of nm.split('\n')) {
      const f = line.trim().split(/\s+/);
      if (f[1] === 'U') strongUndefined++;
      else if (f[1] === 'w') weakUndefined++;
    }
  }
  console.log(`fixed: ld.lld exit=${fixed.exit} errors=${fixedErrors.length} elf=${info ? info.size : 'none'} strongUndefined=${strongUndefined}`);
  for (const e of fixedErrors.slice(0, 6)) console.log('  ' + e);
  result.fixed = {
    overlay: { rel: 'assets/esp32/s3-overlay.tar.br', brBytes: overlayBr.length, brSha256: sha(overlayBr),
      tarBytes: overlay.tarBytes, tarSha256: overlay.tarSha256,
      sectionScriptSha256: sha(overlay.files.get('lnk/sections.ld')),
      sectionScriptBytes: overlay.files.get('lnk/sections.ld').byteLength },
    exit: fixed.exit, trapped: fixed.trapped, errors: fixedErrors,
    stderrSha256: sha(enc.encode(fixed.stderr)), stderrHead: fixed.stderr.slice(0, 4000),
    elf: info, strongUndefined, weakUndefined,
  };
  fs.writeFileSync(path.join(ROOT, 'test/s3-link-proof.json'), JSON.stringify(result, null, 2) + '\n');
  const ok = baselineErrors.length > 0 && fixed.exit === 0 && !fixed.trapped
    && fixedErrors.length === 0 && info?.magic === '7f454c46' && info?.machine === 94
    && strongUndefined === 0;
  console.log(ok ? 'ALL PASS' : 'FAIL');
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
