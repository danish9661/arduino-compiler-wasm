#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Deterministic C6 `.fini_array` / `lp_reserved_seg` evidence and regression
// test. Everything linked here is REAL: the pinned esp32@3.3.10 core pack, the
// five C6 library packs, real installed archives, a clang-compiled sketch
// object, and real lld 22.1.2 / GNU ld 14.2.0 binaries. The linker argv is a
// byte-for-byte reconstruction of read-only main's `web/full-worker.js`
// `espBuild()` after the harvested `-march=` driver token is stripped.
//
// This test proves three things for C6:
//   1. EXACT reproduction: vanilla lld 22 reports
//      `section '.fini_array' will not fit in region 'lp_reserved_seg':
//       overflowed by 16 bytes` (the browser failure).
//   2. ROOT CAUSE: the real GNU ld map DISCARDS the same .fini_array inputs
//      (address 0x0) under --gc-sections, while lld keeps them as GC roots.
//   3. FIX: a /DISCARD/ fragment (proposed web-side change; NOT harvested from
//      pinned IDF) removes 0 overflow and 0 strong undefined symbols and
//      yields a valid RISC-V ELF. `--no-check-sections` is a DIAGNOSTIC flag
//      used only to get past a separate vanilla-lld-vs-Espressif-fork script
//      difference (NOLOAD .flash_rodata_dummy overlap); it is not part of the
//      proposed fix and is labelled as such in the evidence.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ROOT, MAIN_ROOT, FLAGS_HASH, corePackPath, sha256, run, deserializePack,
} from './pack100-esp-deps-lib.mjs';

const SLUG = 'esp32-esp32-esp32c6';
const FQBN = 'esp32:esp32:esp32c6';
const LLD22 = `${HOME_DIR}/.rustup/toolchains/1.96.0-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld`;
const CLANGXX = '/usr/bin/clang++';
const READELF = '/usr/bin/llvm-readelf';
const EVIDENCE = path.join(ROOT, 'eval/pack100/esp-fini.json');
const WRITE = process.argv.includes('--write');

const LIBS = [
  ['Wire', '3.3.10'],
  ['SPI', '3.3.10'],
  ['Adafruit_BusIO', '1.17.4'],
  ['Adafruit_GFX_Library', '2.0.0'],
  ['Adafruit_SSD1306', '2.5.18'],
];
const libPackPath = (name, ver) => path.join(ROOT, 'dist/packs/libs/esp32', SLUG, name, ver, FLAGS_HASH.slice(0, 12), 'pack.tar.br');

// Identical to `DRIVER_ONLY` in main's `espBuild()` (read-only contract).
const DRIVER_ONLY = new Set([
  '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
  '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw',
]);

/** Mount the six real packs; return files map + the harvested target. */
function mount() {
  const vfs = path.join(ROOT, 'scratch/deps/vfs-c6-fini');
  fs.rmSync(vfs, { recursive: true, force: true });
  const files = {};
  const packs = [['core', corePackPath(SLUG)], ...LIBS.map(([n, v]) => [n, libPackPath(n, v)])];
  for (const [tag, p] of packs) {
    const buf = fs.readFileSync(p);
    const d = deserializePack(buf);
    assert.equal(d.meta.flagsHash, FLAGS_HASH, `${tag}: flagsHash`);
    for (const [name, bytes] of Object.entries(d.files)) {
      files[name] = Buffer.from(bytes);
      const dst = path.join(vfs, name);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, bytes);
    }
  }
  const { plan } = deserializePack(fs.readFileSync(corePackPath(SLUG)));
  return { vfs, files, target: plan.targets[FQBN] };
}

/** Compile the deterministic sketch object (clang 21.1.8, real binary). */
function sketchObject(srcPath) {
  const obj = path.join(ROOT, 'scratch/deps/vfs-c6-fini', 'sketch.o');
  const src = fs.readFileSync(srcPath);
  const r = run(CLANGXX, ['-target', 'riscv32-esp-elf', '-march=rv32imac_zicsr_zifencei',
    '-Os', '-ffunction-sections', '-fdata-sections', '-fno-exceptions', '-fno-rtti',
    '-c', srcPath, '-o', obj]);
  assert.equal(r.status, 0, `clang sketch: ${r.stderr}`);
  return { obj, sha256: sha256(src), objSha256: sha256(fs.readFileSync(obj)) };
}

/** Rebuild `espBuild()`'s lld link argv exactly (post -march strip). */
function browserArgv({ vfs, files, target }, sketchObj, elfPath, { discard = false, diagnostic = false } = {}) {
  const libObjects = Object.keys(files)
    .filter((n) => n.startsWith('obj/') && n.endsWith('.o') && n !== 'obj/core.a')
    .map((n) => path.join(vfs, n)).sort();
  const libs = (target.libs || []).map((t) => `/lnk/lib${t.slice(2)}.a`)
    .filter((p) => fs.existsSync(path.join(vfs, p))).map((p) => path.join(vfs, p));
  const la = target.link.argv;
  const argv = [];
  for (let i = 0; i < la.length; i++) {
    const tok = la[i];
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
      || tok === '-o' || tok.startsWith('-march=')) continue;
    if (tok === '-T') { argv.push('-T', path.join(vfs, 'lnk', la[++i])); continue; }
    if (tok === '{{OBJS}}') { argv.push(sketchObj, path.join(vfs, 'obj/core.a'), ...libObjects); continue; }
    if (tok === '{{LIBS}}') { argv.push(...libs); continue; }
    if (tok === '{{OUT}}') { argv.push('-o', elfPath); continue; }
    argv.push(tok);
  }
  let discardSha = null;
  if (discard) {
    const fragment = 'SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n';
    const p = path.join(vfs, 'lnk/fini-discard.ld');
    fs.writeFileSync(p, fragment);
    discardSha = sha256(fs.readFileSync(p));
    argv.push('-T', p);
  }
  if (diagnostic) argv.push('--no-check-sections');
  return { argv, libObjects: libObjects.length, libs: libs.length, discardSha };
}

function link(built, elfPath) {
  const r = run(LLD22, built.argv, { timeout: 600000 });
  const stderr = `${r.stderr || ''}${r.stdout || ''}`;
  let elf = null;
  if (fs.existsSync(elfPath)) {
    const h = run(READELF, ['-h', elfPath]);
    elf = {
      bytes: fs.statSync(elfPath).size,
      sha256: sha256(fs.readFileSync(elfPath)),
      machine: (h.stdout.match(/Machine:\s+([^\n]+)/) || [])[1]?.trim() ?? null,
      type: (h.stdout.match(/Type:\s+([^\n]+)/) || [])[1]?.trim() ?? null,
      elfMagic: fs.readFileSync(elfPath).subarray(0, 4).toString('latin1') === '\x7fELF',
    };
  }
  return {
    exit: r.status, stderr, stderrSha256: sha256(Buffer.from(stderr)), elf,
    overflow: /section '\.fini_array' will not fit in region 'lp_reserved_seg': overflowed by (\d+) bytes/.exec(stderr)?.[1] ?? null,
    undef: [...new Set([...stderr.matchAll(/undefined (?:reference to `|symbol: )([^'`\s]+)/g)].map((m) => m[1]))],
    ...built,
  };
}

const srcPath = path.join(ROOT, 'scratch/deps/fini-src/sketch.cpp');
fs.mkdirSync(path.dirname(srcPath), { recursive: true });
fs.writeFileSync(srcPath, `void setup() {}\nvoid loop() {}\n`);

const evidence = {
  schema: 1,
  slug: SLUG, fqbn: FQBN, flagsHash: FLAGS_HASH,
  note: 'C6 .fini_array/lp_reserved_seg. /DISCARD/ is a PROPOSED web-side change, not harvested from pinned IDF. --no-check-sections is DIAGNOSTIC only (vanilla lld vs Espressif fork NOLOAD overlap). No L1/L2/ready claim.',
  tools: {
    lld22: { path: LLD22, version: 'LLD 22.1.2', sha256: sha256(fs.readFileSync(LLD22)) },
    clangxx: { path: CLANGXX, version: 'clang 21.1.8', sha256: sha256(fs.readFileSync(CLANGXX)) },
  },
  packs: {
    core: { path: path.relative(MAIN_ROOT, corePackPath(SLUG)), sha256: sha256(fs.readFileSync(corePackPath(SLUG))) },
    libs: LIBS.map(([n, v]) => ({ name: n, version: v, sha256: sha256(fs.readFileSync(libPackPath(n, v))) })),
  },
  linkerScriptSha256: null, sketch: null, reproduction: null, gnuMap: null, fix: null,
};

const m = mount();
evidence.linkerScriptSha256 = sha256(Buffer.from(m.files['lnk/sections.ld']));
evidence.linkerScriptMemorySha256 = sha256(Buffer.from(m.files['lnk/memory.ld']));
evidence.libstdcxxSha256 = sha256(Buffer.from(m.files['lnk/libstdc++.a']));
evidence.sketch = sketchObject(srcPath);

// 1. exact reproduction (no fix).
const beforeElf = path.join(ROOT, 'scratch/deps/vfs-c6-fini/app-before.elf');
fs.rmSync(beforeElf, { force: true });
const before = link(browserArgv(m, evidence.sketch.obj, beforeElf), beforeElf);
evidence.reproduction = {
  exit: before.exit, overflowBytes: before.overflow, stderrSha256: before.stderrSha256,
  argvCount: before.argv.length, libObjects: before.libObjects, libs: before.libs,
  stderrTail: before.stderr.split('\n').filter((l) => /fini_array|overflowed by/.test(l)),
};

// 2. real GNU ld map evidence (captured from a real arduino-cli C6 SSD1306 build).
const mapPath = path.join(ROOT, 'scratch/deps/build-ssd/ssd1306.ino.map');
if (fs.existsSync(mapPath)) {
  const map = fs.readFileSync(mapPath, 'utf8');
  const fini = map.split('\n').filter((l) => /\.fini_array\s+0x00000000/.test(l));
  const reserved = map.split('\n').filter((l) => /lp_reserved_seg|\_rtc_reserved_length =/.test(l));
  evidence.gnuMap = {
    mapSha256: sha256(fs.readFileSync(mapPath)),
    finiLines: fini, finiLinesSha256: sha256(Buffer.from(fini.join('\n') + '\n')),
    reservedLines: reserved.slice(0, 4),
  };
}

// 3. proposed web-side fix + diagnostic flag.
const afterElf = path.join(ROOT, 'scratch/deps/vfs-c6-fini/app-after.elf');
fs.rmSync(afterElf, { force: true });
const after = link(browserArgv(m, evidence.sketch.obj, afterElf, { discard: true, diagnostic: true }), afterElf);
evidence.fix = {
  exit: after.exit, overflowBytes: after.overflow, undef: after.undef,
  discardFragmentSha256: after.discardSha,
  elf: after.elf, stderrTail: after.stderr.split('\n').filter((l) => /fini_array|overflowed by|undefined/.test(l)),
};

if (WRITE) {
  fs.mkdirSync(path.dirname(EVIDENCE), { recursive: true });
  fs.writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 2) + '\n');
  console.log(`WROTE ${path.relative(ROOT, EVIDENCE)}`);
} else {
  const e = JSON.parse(fs.readFileSync(EVIDENCE, 'utf8'));
  // Evidence is collected from a worktree, so scratch paths legitimately
  // differ between lanes. Normalise them; hashes and measured values must
  // still match exactly.
  const norm = (v) => JSON.parse(JSON.stringify(v).replace(
    /\/home\/danish1075\/Pictures\/wasm-(?:worktrees|compiler)[^"\\]*/g, '<ROOT>'));
  assert.deepEqual(norm(evidence.sketch), norm(e.sketch), 'sketch object hash');
  assert.deepEqual(norm(evidence.fix), norm(e.fix), 'fixed link evidence');
  assert.deepEqual(evidence.tools, e.tools, 'tool hashes');
  assert.deepEqual(evidence.packs, e.packs, 'pack hashes');
  assert.equal(evidence.linkerScriptSha256, e.linkerScriptSha256, 'sections.ld hash');
  assert.equal(evidence.linkerScriptMemorySha256, e.linkerScriptMemorySha256, 'memory.ld hash');
  assert.equal(evidence.libstdcxxSha256, e.libstdcxxSha256, 'libstdc++.a hash');
  assert.deepEqual(evidence.sketch, e.sketch, 'sketch object hash');
  assert.deepEqual(evidence.reproduction, e.reproduction, 'exact reproduction');
  assert.equal(evidence.reproduction.overflowBytes, '16', 'C6 overflow must be 16 bytes');
  assert.deepEqual(evidence.gnuMap, e.gnuMap, 'GNU ld map evidence');
  assert.ok(evidence.gnuMap.finiLines.length >= 2, 'GNU map discards .fini_array inputs');
  assert.deepEqual(evidence.fix, e.fix, 'fixed link evidence');
  assert.equal(evidence.fix.overflowBytes, null, '0 overflow after fix');
  assert.deepEqual(evidence.fix.undef, [], '0 strong undefined after fix');
  assert.equal(evidence.fix.elf?.elfMagic, true, 'valid ELF magic');
  assert.equal(evidence.fix.elf?.machine, 'RISC-V', 'RISC-V ELF');
  console.log('PASS pack100-esp-fini: exact 16 B lp_reserved_seg overflow reproduced; GNU map discards .fini_array; discard fix -> 0 overflow, 0 undefined, valid RISC-V ELF');
}
