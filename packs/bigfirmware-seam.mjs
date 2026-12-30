#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Big-firmware L1 seam: 372-line sketch with 40 functions, 256-byte const
// table, Wire + SPI + String + float. arduino-cli reference vs native
// clang/ld.lld against the real pico GCC core pack. No L2 claim.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deserializePack, findPacks, sha256 } from './pack-format.mjs';
import { augmentSysroot, payloadFiles, compileArgv } from './prune-pack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE = `${HOME_DIR}/.arduino15/packages/rp2040/hardware/rp2040/6.0.0`;
const CLANG = '/usr/bin/clang++';
const LLD = `${HOME_DIR}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const READELF = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-readelf`;
const SIZE = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-size`;
const PICOTOOL = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-picotool/5.0.0-9576866/picotool`;
const EV = path.join(ROOT, 'eval/m0/rp2040/bigfirmware');
function sh(a) {
  const r = spawnSync(a[0], a.slice(1), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${path.basename(a[0])} failed: ${(r.stderr || '').slice(-2500)}`);
  return r.stdout;
}
function sections(elf) {
  const o = {};
  for (const l of sh([SIZE, '-A', elf]).split(/\r?\n/)) {
    const m = l.match(/^\s*(\S+)\s+(\d+)\s+(\d+)/);
    if (m && !['section', 'size'].includes(m[1])) o[m[1]] = Number(m[2]);
  }
  return o;
}
function strongUnd(elf) {
  return sh([READELF, '--wide', '--syms', elf]).split(/\r?\n/).filter(l => {
    const f = l.trim().split(/\s+/);
    return f.length >= 8 && /^\d+:$/.test(f[0]) && f[0] !== '0:' && f[6] === 'UND' && f[4] === 'GLOBAL';
  }).map(l => l.trim().split(/\s+/)[7]);
}
const sum = (s, k) => k.reduce((n, x) => n + (s[x] || 0), 0);
const FLASH = ['.boot2', '.text', '.rodata', '.ARM.extab', '.ARM.exidx'];
const RAM = ['.data', '.bss', '.ram_vector_table', '.uninitialized_ram', '.uninitialized_data'];
const pct = (a, b) => (b ? +(((a - b) / b) * 100).toFixed(4) : null);

const refDir = path.join(EV, 'build/reference');
const refElf = path.join(refDir, 'bigfirmware.ino.elf');
const refUf2 = path.join(refDir, 'bigfirmware.ino.uf2');
const refCpp = path.join(refDir, 'sketch/bigfirmware.ino.cpp');
for (const f of [refElf, refUf2, refCpp]) if (!fs.existsSync(f)) throw new Error(`missing reference artifact: ${f}`);

const allPacks = findPacks(path.join(ROOT, 'dist/packs'));
const pack = allPacks.find(p => p.includes('/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/') && !p.includes('/supplement/'));
const fullPack = allPacks.find(p => p.includes('/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/'));
const unpacked = deserializePack(fs.readFileSync(pack));
const plan = unpacked.plan;
const work = fs.mkdtempSync(path.join('/tmp/opencode', 'bigfw-'));
// Source missing headers from the full pack (read-only); only the plan's
// thin libraries are used at link time.
for (const [p, bytes] of Object.entries(augmentSysroot(payloadFiles(unpacked), fullPack).files)) {
  const dest = path.join(work, p);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
}
for (const inc of plan.includes) {
  const rel = inc.startsWith('-I/') ? inc.slice(3) : inc.startsWith('/') ? inc : null;
  if (rel) fs.mkdirSync(path.join(work, rel), { recursive: true });
}
const compileOne = (src, out, extra = []) => {
  sh([CLANG, ...compileArgv(plan, work, src, out, null), ...extra]);
};
const objs = [];
const tus = [
  [refCpp, 'sketch.o', [
    '-I' + path.join(CORE, 'libraries/Wire/src'),
    '-I' + path.join(CORE, 'libraries/SPI/src'),
  ]],
  [path.join(CORE, 'libraries/Wire/src/Wire.cpp'), 'Wire.o', ['-I' + path.join(CORE, 'libraries/Wire/src')]],
  [path.join(CORE, 'libraries/SPI/src/SPI.cpp'), 'SPI.o', ['-I' + path.join(CORE, 'libraries/SPI/src')]],
];
for (const [src, name, extra] of tus) {
  const out = path.join(work, name);
  compileOne(src, out, extra);
  objs.push(out);
}
objs.push(...(plan.directObjects || []).filter(p => p !== '{{SKETCH_OBJ}}').map(p => path.join(work, p.replace(/^\//, ''))));
const libs = (plan.libraries || []).map(p => path.join(work, p.replace(/^\//, '')));

const elf = path.join(EV, 'candidate/app.elf');
fs.mkdirSync(path.dirname(elf), { recursive: true });
const link = plan.steps.find(s => s.id === 'link').argv;
const argv = [];
for (let i = 0; i < link.length; i++) {
  const t = link[i];
  if (t === '{{OBJS}}') { argv.push(...objs); continue; }
  if (t === '{{LIBS}}') { argv.push(...libs); continue; }
  if (t === '-o') { argv.push('-o', elf); i++; continue; }
  if (t === '{{OUT}}') continue;
  if (t.startsWith('--script=')) { argv.push('--script=' + path.join(work, 'link/memmap_default.ld')); continue; }
  if (t.startsWith('-Map')) continue;
  argv.push(t);
}
sh([LLD, ...argv]);
const uf2 = path.join(EV, 'candidate/app.uf2');
sh([PICOTOOL, 'uf2', 'convert', elf, uf2, '--family', 'rp2040']);

const ref = sections(refElf), cand = sections(elf);
const und = strongUnd(elf);
const hdr = sh([READELF, '-h', elf]);
const result = {
  schema: 1, board: 'pico', family: 'rp2040', level: 'L1', l2Claimed: false,
  sketch: 'bigfirmware.ino (40 functions, 256-byte table, Wire, SPI, String, float)',
  sourceLines: fs.readFileSync(path.join(EV, 'bigfirmware/bigfirmware.ino'), 'utf8').split('\n').length,
  reference: { elf: refElf, bytes: fs.statSync(refElf).size, sha256: sha256(fs.readFileSync(refElf)),
    text: ref['.text'] || 0, data: ref['.data'] || 0, bss: ref['.bss'] || 0,
    ram: sum(ref, RAM), flash: sum(ref, FLASH),
    uf2: { bytes: fs.statSync(refUf2).size, sha256: sha256(fs.readFileSync(refUf2)) } },
  candidate: { elf, bytes: fs.statSync(elf).size, sha256: sha256(fs.readFileSync(elf)),
    text: cand['.text'] || 0, data: cand['.data'] || 0, bss: cand['.bss'] || 0,
    ram: sum(cand, RAM), flash: sum(cand, FLASH),
    uf2: { bytes: fs.statSync(uf2).size, sha256: sha256(fs.readFileSync(uf2)) },
    arm: /Machine:\s+ARM/.test(hdr), softFloat: /0x5000200/.test(hdr) },
  unresolved: { strongGlobal: und.length, names: und },
  deltasPct: {
    text: pct(cand['.text'] || 0, ref['.text'] || 0), data: pct(cand['.data'] || 0, ref['.data'] || 0),
    bss: pct(cand['.bss'] || 0, ref['.bss'] || 0), ram: pct(sum(cand, RAM), sum(ref, RAM)),
    flash: pct(sum(cand, FLASH), sum(ref, FLASH)),
    elfBytes: pct(fs.statSync(elf).size, fs.statSync(refElf).size),
    uf2Bytes: pct(fs.statSync(uf2).size, fs.statSync(refUf2).size),
  },
};
result.l1VerifiedLocally = und.length === 0 && result.candidate.arm && result.candidate.softFloat &&
  result.deltasPct.text >= -10 && result.deltasPct.text <= 25 && Math.abs(result.deltasPct.ram) <= 10;
fs.writeFileSync(path.join(EV, 'bigfirmware.json'), JSON.stringify(result, null, 2) + '\n');
fs.rmSync(work, { recursive: true, force: true });
console.log(`bigfirmware: text=${result.deltasPct.text}% ram=${result.deltasPct.ram}% undefined=${und.length} L1=${result.l1VerifiedLocally}`);
if (!result.l1VerifiedLocally) process.exit(1);
