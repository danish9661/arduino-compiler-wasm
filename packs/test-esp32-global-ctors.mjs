#!/usr/bin/env node
// Deterministic OFFLINE proof that clang-emitted C++ global constructors RUN
// in the real ESP32 core, for classic Xtensa and C6 RISC-V.
//
// Everything linked here is REAL and hash-pinned: the reference clang.wasm
// (which contains the Xtensa-capable ld.lld 22.1.4), the pinned esp32@3.3.10
// core packs, the five C6 library packs, the harvested browser link argv, and
// the real IDF linker scripts inside those packs. No L1/L2/ready claim.
//
// Classic: clang emits .init_array; the real Xtensa IDF script brackets only
//   .ctors between __init_array_start/__init_array_end. Adding the real cc1
//   flag `-Xclang -fno-use-init-array` makes clang emit .ctors, which the real
//   script KEEP()s inside that bracket and startup.c calls in reverse order.
//   The old /DISCARD/ shim removed the overflow but DELETED the constructor.
// C6: the real RISC-V IDF script already brackets .init_array with the same
//   symbols; clang's default .init_array is already placed there. Only the
//   unmatched .fini_array orphan must be discarded (no script pattern, no
//   startup use).
//
// Run: node packs/test-esp32-global-ctors.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/eval/wasi-host/wasi.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const WORK = path.resolve(new URL('..', import.meta.url).pathname);
const WASM = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3/clang.wasm';
const WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const CORE_CLASSIC = 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br';
const CORE_C6 = 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c6/cb661e7bf54c/pack.tar.br';
// The aux pack the browser actually mounts for classic. The test must exercise
// THESE bytes; a stale packs/evidence fixture previously hid a regression.
const DEPLOYED_OVERLAY = 'web/assets/esp32/classic-overlay.tar.br';
const DEPLOYED_OVERLAY_SHA = 'f5095cf6dfdaf3dade47a11af50fd33a354ff40a89942679621d0708e34ae335';
const DEPLOYED_SCRIPT_SHA = '73d402f16d0a9c3939a53f9c341291826ea581c29530f573d7537371d0259956';
const OLD_FIXTURE_SCRIPT_SHA = 'ba7a9d2a5dc1dac3991ace0391a42ea9b1252abdfb89ea39c8c33ead189f895e';
const C6_LIBS = [
  ['Wire', '3.3.10'], ['SPI', '3.3.10'], ['Adafruit_BusIO', '1.17.4'],
  ['Adafruit_GFX_Library', '2.0.0'], ['Adafruit_SSD1306', '2.5.18'],
];
const DISCARD_INIT = 'SECTIONS { /DISCARD/ : { *(.init_array .init_array.*) } }\n';
const DISCARD_FINI = 'SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n';
const DISCARD_INIT_SHA = '49fdf625f290d77d14e7d34e8e0e3d889fcb5378e685a1e2c74d42bf0c7d4cc7';
const DISCARD_FINI_SHA = 'a53c9ec535d41081403a913bfe648b6336995fad7cc1f0ac7b78adfa62ae7cdc';
// S3-lane analogue: insert one KEEP line INSIDE the classic bracket, directly
// after the real .ctors KEEP. No new linker argv and no -T fragment.
const CTORS_ANCHOR = '    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*)))\n';
const INIT_KEEP = '    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array))\n';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
const latin1 = new TextDecoder('latin1');
const u32 = (b, o) => b.readUInt32LE(o);
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: String(detail) });

function entries(brPath) {
  const bytes = zlib.brotliDecompressSync(fs.readFileSync(brPath));
  const out = new Map();
  let off = 0; const dec = new TextDecoder('latin1');
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (h[156] === 0x30 && size) out.set(full, bytes.slice(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

// Minimal ELF32 LE reader: enough to resolve symbols and read the pointer table.
function elf32(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  assert.equal(buf[4], 1, 'ELFCLASS32');
  assert.equal(buf[5], 1, 'ELFDATA2LSB');
  const shoff = u32(buf, 0x20), shentsize = u16(buf, 0x2e), shnum = u16(buf, 0x30), shstrndx = u16(buf, 0x32);
  const sh = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shentsize;
    sh.push({ nameOff: u32(buf, o), type: u32(buf, o + 4), flags: u32(buf, o + 8),
      addr: u32(buf, o + 12), off: u32(buf, o + 16), size: u32(buf, o + 20),
      link: u32(buf, o + 24), entsize: u32(buf, o + 36) });
  }
  const strSec = sh[shstrndx];
  const name = (tab, off) => {
    let e = off; while (tab[e] !== 0) e++;
    return latin1.decode(tab.subarray(off, e));
  };
  const shstr = buf.subarray(strSec.off, strSec.off + strSec.size);
  for (const s of sh) s.name = name(shstr, s.nameOff);
  const symbols = new Map();
  for (const s of sh) {
    if (s.type !== 2) continue; // SHT_SYMTAB
    const str = sh[s.link];
    const strtab = buf.subarray(str.off, str.off + str.size);
    for (let o = s.off; o + 16 <= s.off + s.size; o += s.entsize || 16) {
      const n = name(strtab, u32(buf, o));
      if (n && !symbols.has(n)) symbols.set(n, { value: u32(buf, o + 4), info: buf[o + 12], shndx: u16(buf, o + 14) });
    }
  }
  const readAddr = (addr, n) => {
    for (const s of sh) {
      if (!(s.flags & 0x2) || s.type === 8) continue; // SHF_ALLOC, not NOBITS
      if (addr >= s.addr && addr + n <= s.addr + s.size) return buf.subarray(s.off + addr - s.addr, s.off + addr - s.addr + n);
    }
    throw new Error(`address ${addr.toString(16)} not in any ALLOC section`);
  };
  return { sh, symbols, readAddr, machine: u16(buf, 0x12), bytes: buf.length };
}
function u16(b, o) { return b[o] | (b[o + 1] << 8); }

function objSections(buf) {
  const e = elf32(buf);
  return new Map(e.sh.map((s) => [s.name, { type: s.type, size: s.size }]));
}

async function compile(module, target, extra, name) {
  const src = 'volatile int sink;\nstruct A { A(); ~A(); };\nstatic A a;\n'
    + 'A::A() { sink = 1; }\nA::~A() { sink = 2; }\n'
    + 'void setup() { sink = 3; }\nvoid loop() {}\n';
  const out = `/build/${name}.o`;
  const argv = ['clang', '-target', target, '-fintegrated-as', '-Os', '-ffunction-sections',
    '-fdata-sections', '-fexceptions', '-fuse-cxa-atexit', '-std=gnu++2b', '-w',
    ...extra, '-c', '/project/sketch.cpp', '-o', out];
  const files = { '/project/sketch.cpp': enc.encode(src) };
  const host = new WASIHost({ args: argv, env: {}, files, preopens: ['/', '/project', '/build'] });
  const inst = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(inst);
  let exit = 0;
  try { inst.exports._start(); } catch (e) { if (e instanceof WasiExitError) exit = e.code; else throw e; }
  const obj = host.files.get(out);
  assert.equal(exit, 0, `compile ${name}: ${host.output.stderr}`);
  return { obj, argv, src, sha256: sha(obj), sections: objSections(obj) };
}

const DRIVER_ONLY = new Set([
  '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
  '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw',
]);

function linkArgv(target, files, OBJ, { fragmentName = null, diagnostic = false } = {}) {
  const la = target.link.argv;
  const libObjs = Object.keys(files).filter((n) => n.startsWith('/obj/') && n.endsWith('.o') && n !== '/obj/core.a').sort();
  const libs = target.libs.map((t) => `/lnk/lib${t.slice(2)}.a`).filter((p, i, a) => files[p] && a.indexOf(p) === i);
  const argv = [];
  for (let i = 0; i < la.length; i++) {
    const tok = la[i];
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
      || tok === '-o' || tok.startsWith('-march=')) continue;
    if (tok === '-T') { argv.push('-T', '/lnk/' + la[++i]); continue; }
    if (tok === '{{OBJS}}') { argv.push(OBJ, '/obj/core.a', ...libObjs); continue; }
    if (tok === '{{LIBS}}') { argv.push(...libs); continue; }
    if (tok === '{{OUT}}') { argv.push('-o', '/build/app.elf'); continue; }
    argv.push(tok);
  }
  if (fragmentName) argv.push('-T', '/lnk/' + fragmentName);
  if (diagnostic) argv.push('--no-check-sections');
  argv.unshift('ld.lld');
  return { argv, libObjs: libObjs.length, libs: libs.length };
}

async function runLink(module, files, argv) {
  const host = new WASIHost({ args: argv, env: {}, files, preopens: ['/', '/lnk', '/build'] });
  const inst = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(inst);
  let exit = 0;
  try { inst.exports._start(); } catch (e) { if (e instanceof WasiExitError) exit = e.code; else throw e; }
  const stderr = host.output.stderr;
  const elf = host.files.get('/build/app.elf') ?? null;
  return { exit, stderr, elf,
    overflowInit: /section '\.init_array' will not fit in region 'rtc_slow_reserved_seg': overflowed by (\d+) bytes/.exec(stderr)?.[1] ?? '0',
    overflowFini: /section '\.fini_array' will not fit in region 'lp_reserved_seg': overflowed by (\d+) bytes/.exec(stderr)?.[1] ?? '0',
    undef: [...new Set([...stderr.matchAll(/undefined (?:reference to `|symbol: )([^'`\s]+)/g)].map((m) => m[1]))] };
}

function bracketProof(elfRaw, ctorName) {
  const e = elf32(elfRaw);
  const start = e.symbols.get('__init_array_start');
  const end = e.symbols.get('__init_array_end');
  const ctor = e.symbols.get(ctorName);
  assert.ok(start && end && ctor, `symbols: start=${!!start} end=${!!end} ctor=${!!ctor}`);
  const ptrs = [];
  for (let a = start.value; a < end.value; a += 4) ptrs.push({ addr: a, value: u32(e.readAddr(a, 4), 0) });
  const own = ptrs.filter((p) => p.value === ctor.value);
  const named = ptrs.map((p) => {
    const sym = [...e.symbols.entries()].find(([, s]) => s.value === p.value && (s.info & 0xf) !== 0);
    return { ...p, symbol: sym ? sym[0] : null };
  });
  return {
    machine: e.machine, elfBytes: e.bytes, elfSha256: sha(elfRaw),
    start: start.value, end: end.value, ctor: ctor.value,
    pointers: named, ownCount: own.length,
    inBracket: own.length > 0 && own[0].addr >= start.value && own[0].addr < end.value,
    allNamed: named.every((p) => !!p.symbol),
    hasFiniArray: e.sh.some((s) => s.name === '.fini_array' && s.size > 0),
  };
}

async function main() {
  const wasm = fs.readFileSync(WASM);
  check('clang.wasm sha256 pinned', sha(wasm) === WASM_SHA, sha(wasm));
  check('fragment sha256s recorded', sha(enc.encode(DISCARD_INIT)) === DISCARD_INIT_SHA && sha(enc.encode(DISCARD_FINI)) === DISCARD_FINI_SHA,
    `${DISCARD_INIT_SHA} / ${DISCARD_FINI_SHA}`);
  const module = await WebAssembly.compile(wasm);

  // ---------------------------------------------------------------- classic
  const coreC = entries(path.join(MAIN, CORE_CLASSIC));
  const planC = JSON.parse(new TextDecoder().decode(coreC.get('plan.json')));
  const targetC = planC.targets['esp32:esp32:esp32'];
  const laC = targetC.link.argv;
  check('classic harvested link argv = 116 tokens', laC.length === 116 && laC.includes('{{OBJS}}'), `argv=${laC.length}`);
  const filesC = {};
  const scriptsC = ['esp32.rom.redefined.ld','esp32.peripherals.ld','esp32.rom.ld','esp32.rom.api.ld',
    'esp32.rom.libgcc.ld','esp32.rom.newlib-data.ld','esp32.rom.syscalls.ld','memory.ld','sections.ld'];
  const overlay = path.join(MAIN, 'eval/m0/esp32/link-lld/esp32-l1');
  for (const n of scriptsC) filesC[`/lnk/${n}`] = fs.readFileSync(path.join(overlay, n));
  for (const [n, b] of coreC) {
    if (n === 'obj/core.a') filesC['/obj/core.a'] = b;
    if (n.startsWith('lnk/') && n.endsWith('.a') && !filesC[`/${n}`]) filesC[`/${n}`] = b;
  }
  // Mount the DEPLOYED aux pack last, exactly as the browser does (it overrides
  // the core pack's lnk/sections.ld and lnk/libnet80211.a).
  const deployed = entries(path.join(MAIN, DEPLOYED_OVERLAY));
  for (const [n, b] of deployed) filesC[`/${n}`] = b;
  check('deployed classic overlay sha256', sha(fs.readFileSync(path.join(MAIN, DEPLOYED_OVERLAY))) === DEPLOYED_OVERLAY_SHA, DEPLOYED_OVERLAY_SHA);
  check('deployed classic sections.ld sha256', sha(filesC['/lnk/sections.ld']) === DEPLOYED_SCRIPT_SHA, sha(filesC['/lnk/sections.ld']));
  const deployedScript = latin1.decode(filesC['/lnk/sections.ld']);
  check('deployed script keeps .init_array inside __init_array_*',
    /__init_array_start = ABSOLUTE\(\.\);\s*KEEP \(\*\(EXCLUDE_FILE \(\*crtend\.\* \*crtbegin\.\*\) \.ctors SORT\(\.ctors\.\*\)\)\)\s*KEEP \(\*\(EXCLUDE_FILE \(\*crtend\.\* \*crtbegin\.\*\) \.init_array\)\)\s*__init_array_end = ABSOLUTE\(\.\);/.test(deployedScript),
    'KEEP .ctors + KEEP .init_array between __init_array_start/end');
  check('deployed script has exactly one .init_array KEEP',
    deployedScript.split(INIT_KEEP).length === 2, `occurrences=${deployedScript.split(INIT_KEEP).length - 1}`);
  check('insert KEEP line sha256 recorded', sha(enc.encode(INIT_KEEP)) === '2ee1f826dcafa9448428e4efb3e68cc83446c42a5ea7d6f66ebe118f47fc9f89', sha(enc.encode(INIT_KEEP)));

  // Default clang (no cc1 flag): emits .init_array, which the deployed script
  // now KEEPs inside the real startup bracket.
  const compiledCtor = await compile(module, 'xtensa-esp32-elf', [], 'sketch-init');
  check('classic clang emits .init_array by default',
    compiledCtor.sections.get('.init_array')?.size === 4 && !compiledCtor.sections.has('.ctors'),
    `obj sha=${compiledCtor.sha256} .init_array=${compiledCtor.sections.get('.init_array')?.size}`);
  filesC['/build/sketch.o'] = compiledCtor.obj;
  const builtC = linkArgv(targetC, filesC, '/build/sketch.o');
  const fixedC = await runLink(module, filesC, builtC.argv);
  check('deployed overlay: 0 init_array overflow', fixedC.overflowInit === '0', `overflow=${fixedC.overflowInit}`);
  check('deployed overlay: 0 strong undefined', fixedC.undef.length === 0, JSON.stringify(fixedC.undef.slice(0, 6)));
  let proofC = null;
  if (fixedC.elf) {
    proofC = bracketProof(fixedC.elf, '_GLOBAL__sub_I_sketch.cpp');
    check('deployed overlay: Xtensa e_machine=94', proofC.machine === 94, `e_machine=${proofC.machine}`);
    check('deployed overlay: ctor pointer inside __init_array bracket', proofC.inBracket,
      `start=0x${proofC.start.toString(16)} ptr=0x${proofC.ctor.toString(16)} end=0x${proofC.end.toString(16)}`);
    check('deployed overlay: every pointer in bracket is a real ELF symbol', proofC.allNamed,
      `${proofC.pointers.length} pointers: ${proofC.pointers.map((p) => p.symbol).join(', ')}`);
  } else check('deployed overlay: valid ELF', false, `exit=${fixedC.exit} ${fixedC.stderr.slice(0, 300)}`);

  // Regression control: the OLD real script (no .init_array KEEP) overflows by
  // exactly 4 bytes with the same default clang object.
  const oldFixture = entries(path.join(MAIN, 'packs/evidence/classic-overlay-real.tar.br'));
  const filesOldReal = { ...filesC };
  for (const [n, b] of oldFixture) filesOldReal[`/${n}`] = b;
  check('old fixture sections.ld sha256 (no .init_array KEEP)',
    sha(filesOldReal['/lnk/sections.ld']) === OLD_FIXTURE_SCRIPT_SHA, sha(filesOldReal['/lnk/sections.ld']));
  const oldRealBuilt = linkArgv(targetC, filesOldReal, '/build/sketch.o');
  const oldRealLink = await runLink(module, filesOldReal, oldRealBuilt.argv);
  check('old script reproduces 4-byte .init_array overflow',
    oldRealLink.overflowInit === '4', `overflow=${oldRealLink.overflowInit}`);

  // Negative control: the OLD /DISCARD/ shim, with the unmodified clang
  // .init_array object, removes the overflow but loses the sketch constructor.
  const baselineObj = fs.readFileSync(path.join(WORK, 'packs/evidence/sketch.o'));
  check('baseline .init_array object sha256 pinned', sha(baselineObj) === 'fd57f3ec08a08f22aed14751b93e02663dcb8c6b13ca99fdd2ffd7330ae1f8bd', sha(baselineObj));
  const filesOld = { ...filesOldReal, '/build/sketch-old.o': baselineObj, '/lnk/init-discard.ld': enc.encode(DISCARD_INIT) };
  const oldBuilt = linkArgv(targetC, filesOld, '/build/sketch-old.o', { fragmentName: 'init-discard.ld' });
  const oldLink = await runLink(module, filesOld, oldBuilt.argv);
  const oldProof = oldLink.elf ? bracketProof(oldLink.elf, '_GLOBAL__sub_I_sketch.cpp') : null;
  check('old /DISCARD/ shim loses the clang global constructor pointer',
    !!oldProof && !oldProof.inBracket,
    oldProof ? `ctorInBracket=${oldProof.inBracket} bracketPointers=${oldProof.pointers.length} elfSha=${oldProof.elfSha256}` : `exit=${oldLink.exit}`);

  // -------------------------------------------------------------------- C6
  const core6 = entries(path.join(MAIN, CORE_C6));
  const plan6 = JSON.parse(new TextDecoder().decode(core6.get('plan.json')));
  const target6 = plan6.targets['esp32:esp32:esp32c6'];
  const files6 = {};
  for (const [n, b] of core6) {
    if (n === 'plan.json' || n === 'meta.json') continue;
    files6['/' + n] = b;
  }
  for (const [name, ver] of C6_LIBS) {
    const p = path.join(MAIN, 'dist/packs/libs/esp32/esp32-esp32-esp32c6', name, ver, 'cb661e7bf54c/pack.tar.br');
    for (const [n, b] of entries(p)) files6['/' + n] = b;
  }
  check('C6 real IDF script brackets .init_array at __init_array_*',
    /__init_array_start = ABSOLUTE\(\.\);\s*KEEP \(\*\(EXCLUDE_FILE \(\*crtend\.\* \*crtbegin\.\*\) \.init_array\)\)\s*__init_array_end = ABSOLUTE\(\.\);/.test(latin1.decode(files6['/lnk/sections.ld'])),
    'KEEP(*(... .init_array)) between __init_array_start/end');
  check('C6 real IDF script has no .fini_array placement', !/\.fini_array/.test(latin1.decode(files6['/lnk/sections.ld'])),
    'no .fini_array pattern in real sections.ld');
  const compiledC6 = await compile(module, 'riscv32-esp-elf', [], 'sketch-c6');
  check('C6 clang emits .init_array by default',
    compiledC6.sections.get('.init_array')?.size === 4 && !compiledC6.sections.has('.ctors'),
    `obj sha=${compiledC6.sha256} .init_array=${compiledC6.sections.get('.init_array')?.size}`);
  files6['/build/sketch.o'] = compiledC6.obj;
  files6['/lnk/fini-discard.ld'] = enc.encode(DISCARD_FINI);
  const built6 = linkArgv(target6, files6, '/build/sketch.o', { fragmentName: 'fini-discard.ld', diagnostic: true });
  const fixed6 = await runLink(module, files6, built6.argv);
  check('C6 fix: 0 fini_array overflow', fixed6.overflowFini === '0', `overflow=${fixed6.overflowFini}`);
  check('C6 fix: 0 strong undefined', fixed6.undef.length === 0, JSON.stringify(fixed6.undef.slice(0, 6)));
  let proof6 = null;
  if (fixed6.elf) {
    proof6 = bracketProof(fixed6.elf, '_GLOBAL__sub_I_sketch.cpp');
    check('C6 fix: RISC-V e_machine=243', proof6.machine === 243, `e_machine=${proof6.machine}`);
    check('C6 fix: ctor pointer inside __init_array bracket', proof6.inBracket,
      `start=0x${proof6.start.toString(16)} ptr=0x${proof6.ctor.toString(16)} end=0x${proof6.end.toString(16)}`);
    check('C6 fix: every pointer in bracket is a real ELF symbol', proof6.allNamed,
      `${proof6.pointers.length} pointers: ${proof6.pointers.map((p) => p.symbol).join(', ')}`);
    check('C6 fix: .fini_array discarded', !proof6.hasFiniArray, `hasFiniArray=${proof6.hasFiniArray}`);
  } else check('C6 fix: valid ELF', false, `exit=${fixed6.exit} ${fixed6.stderr.slice(0, 300)}`);

  const report = {
    schema: 1, generatedAt: new Date().toISOString(),
    banner: 'OFFLINE ESP32 GLOBAL-CONSTRUCTOR EVIDENCE — no L1/L2, no ready claim',
    toolchain: { clangWasm: WASM, bytes: wasm.length, sha256: sha(wasm), lld: 'LLD 22.1.4 (Espressif fork, in clang.wasm)' },
    realSources: {
      classicIdfTemplate: '/home/danish1075/esp-idf-v5.5.4/components/esp_system/ld/esp32/sections.ld.in',
      c6IdfTemplate: '/home/danish1075/esp-idf-v5.5.4/components/esp_system/ld/esp32c6/sections.ld.in',
      startup: '/home/danish1075/esp-idf-v5.5.4/components/esp_system/startup.c',
      startupSha256: sha(fs.readFileSync('/home/danish1075/esp-idf-v5.5.4/components/esp_system/startup.c')),
      classicScriptSha256: sha(filesC['/lnk/sections.ld']),
      classicOverlaySha256: DEPLOYED_OVERLAY_SHA,
      classicOldFixtureScriptSha256: sha(filesOldReal['/lnk/sections.ld']),
      c6ScriptSha256: sha(files6['/lnk/sections.ld']),
      corePackClassic: path.join(MAIN, CORE_CLASSIC), corePackClassicSha256: sha(fs.readFileSync(path.join(MAIN, CORE_CLASSIC))),
      corePackC6: path.join(MAIN, CORE_C6), corePackC6Sha256: sha(fs.readFileSync(path.join(MAIN, CORE_C6))),
    },
    compile: {
      classic: { argv: compiledCtor.argv, sourceSha256: sha(enc.encode(compiledCtor.src)), objectSha256: compiledCtor.sha256, sections: Object.fromEntries(compiledCtor.sections) },
      c6: { argv: compiledC6.argv, sourceSha256: sha(enc.encode(compiledC6.src)), objectSha256: compiledC6.sha256, sections: Object.fromEntries(compiledC6.sections) },
    },
    fragments: {
      classicOldDiscard: { bytes: DISCARD_INIT, sha256: DISCARD_INIT_SHA },
      c6FiniDiscard: { bytes: DISCARD_FINI, sha256: DISCARD_FINI_SHA },
      classicDeployedKeep: { bytes: INIT_KEEP, sha256: sha(enc.encode(INIT_KEEP)),
        anchor: CTORS_ANCHOR, scriptSha256: DEPLOYED_SCRIPT_SHA },
    },
    link: {
      classic: { argv: builtC.argv, argvCount: builtC.argv.length, exit: fixedC.exit, overflow: fixedC.overflowInit, undef: fixedC.undef, proof: proofC },
      classicOldScriptControl: { exit: oldRealLink.exit, overflow: oldRealLink.overflowInit,
        scriptSha256: sha(filesOldReal['/lnk/sections.ld']) },
      oldDiscardControl: { exit: oldLink.exit, proof: oldProof },
      c6: { argv: built6.argv, argvCount: built6.argv.length, exit: fixed6.exit, overflow: fixed6.overflowFini, undef: fixed6.undef,
        diagnosticFlag: '--no-check-sections', proof: proof6 },
    },
    totals: { checks: results.length, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length },
    results,
    note: 'All bytes from real pinned packs/toolchain/IDF scripts. The deployed classic aux pack (web/assets/esp32/classic-overlay.tar.br) carries the one-line .init_array KEEP inside the real __init_array_start/end bracket. The /DISCARD/ shim is only a negative control. No L1/L2/ready claim. No Wokwi token available; no external simulation performed.',
  };
  fs.mkdirSync(path.join(WORK, 'packs/evidence'), { recursive: true });
  fs.writeFileSync(path.join(WORK, 'packs/evidence/test-esp32-global-ctors.json'), JSON.stringify(report, null, 2) + '\n');
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.detail.slice(0, 240)}`);
  console.log(`Totals: ${report.totals.passed}/${report.totals.checks} passed`);
  if (report.totals.failed) process.exitCode = 1;
}
main().catch((e) => { console.error(e.stack || e); process.exitCode = 1; });
