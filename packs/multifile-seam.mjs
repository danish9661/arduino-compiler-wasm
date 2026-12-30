#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Multi-tab sketch L1 seam: our preprocessor vs arduino-cli (symbol level),
// then clang sketch+helper + ld.lld against the real pico GCC core pack.
// No L2 claim.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deserializePack, findPacks, sha256 } from './pack-format.mjs';
import { augmentSysroot, payloadFiles, compileArgv, provePack } from './prune-pack.mjs';
import { mergeSketch, definedSymbols } from './preprocess-rp2040.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLANG = '/usr/bin/clang++';
const LLD = `${HOME_DIR}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const READELF = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-readelf`;
const SIZE = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-size`;
const PICOTOOL = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-picotool/5.0.0-9576866/picotool`;
const EVIDENCE = path.join(ROOT, 'eval/m0/rp2040/multifile');
function sh(a) {
  const r = spawnSync(a[0], a.slice(1), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${path.basename(a[0])} failed: ${(r.stderr || '').slice(-2000)}`);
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
const sum = (s, keys) => keys.reduce((n, k) => n + (s[k] || 0), 0);
const FLASH = ['.boot2', '.text', '.rodata', '.ARM.extab', '.ARM.exidx'];
const RAM = ['.data', '.bss', '.ram_vector_table', '.uninitialized_ram', '.uninitialized_data'];
const pct = (a, b) => (b ? +(((a - b) / b) * 100).toFixed(4) : null);

const sketchDir = path.join(EVIDENCE, 'multifile');
const refBuild = path.join(EVIDENCE, 'build/reference');
const refElf = path.join(refBuild, 'multifile.ino.elf');
const refCpp = path.join(refBuild, 'sketch/multifile.ino.cpp');
if (!fs.existsSync(refElf) || !fs.existsSync(refCpp)) {
  console.error('reference build missing; run arduino-cli compile first');
  process.exit(2);
}
const ours = mergeSketch(sketchDir);
const ourCpp = path.join(EVIDENCE, 'candidate/multifile.ino.cpp');
fs.mkdirSync(path.dirname(ourCpp), { recursive: true });
fs.writeFileSync(ourCpp, ours);
const refSyms = definedSymbols(fs.readFileSync(refCpp, 'utf8'));
const ourSyms = definedSymbols(ours);
const symbolMatch = JSON.stringify(refSyms) === JSON.stringify(ourSyms);
console.log(`symbol check: reference=${refSyms.join(',')} ours=${ourSyms.join(',')} match=${symbolMatch}`);

const pack = findPacks(path.join(ROOT, 'dist/packs')).find(p =>
  p.includes('/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/') && !p.includes('/supplement/'));
const unpacked = deserializePack(fs.readFileSync(pack));
const plan = unpacked.plan;
const files = augmentSysroot(payloadFiles(unpacked), null).files;
const work = fs.mkdtempSync(path.join('/tmp/opencode', 'multifile-'));
for (const inc of plan.includes) {
  const rel = inc.startsWith('-I/') ? inc.slice(3) : inc.startsWith('/') ? inc : null;
  if (rel) fs.mkdirSync(path.join(work, rel), { recursive: true });
}
// Materialize pack files manually (provePack does its own materialize; we need
// two extra TUs, so write the same files here).
for (const [p, bytes] of Object.entries(files)) {
  const dest = path.join(work, p);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, bytes);
}
const compileOne = (src, out) => {
  const argv = compileArgv(plan, work, src, out, null);
  sh([CLANG, ...argv, '-I' + sketchDir]);
};
const sketchO = path.join(work, 'sketch.o'), helperO = path.join(work, 'helper.o');
compileOne(ourCpp, sketchO);
compileOne(path.join(sketchDir, 'helper.cpp'), helperO);

const link = plan.steps.find(s => s.id === 'link').argv;
const objs = [sketchO, helperO,
  ...(plan.directObjects || []).filter(p => p !== '{{SKETCH_OBJ}}').map(p => path.join(work, p.replace(/^\//, '')))];
const libs = (plan.libraries || []).map(p => path.join(work, p.replace(/^\//, '')));
const elf = path.join(EVIDENCE, 'candidate/app.elf');
const mapOut = path.join(EVIDENCE, 'candidate/app.map');
const argv = [];
for (let i = 0; i < link.length; i++) {
  const t = link[i];
  if (t === '{{OBJS}}') { argv.push(...objs); continue; }
  if (t === '{{LIBS}}') { argv.push(...libs); continue; }
  if (t === '-o') { argv.push('-o', elf); i++; continue; }
  if (t.startsWith('--script=')) { argv.push('--script=' + path.join(work, 'link/memmap_default.ld')); continue; }
  if (t.startsWith('-Map')) continue;
  argv.push(t);
}
sh([LLD, ...argv, '-Map', mapOut]);
const hdr = sh([READELF, '-h', elf]);
const und = strongUnd(elf);
const uf2 = path.join(EVIDENCE, 'candidate/app.uf2');
const refUf2 = path.join(EVIDENCE, 'build/reference/multifile.ino.uf2');
if (fs.existsSync(refUf2)) sh([PICOTOOL, 'uf2', 'convert', elf, uf2, '--family', 'rp2040']);

const ref = sections(refElf), cand = sections(elf);
const result = {
  schema: 1, board: 'pico', family: 'rp2040', level: 'L1', l2Claimed: false,
  preprocessor: 'packs/preprocess-rp2040.mjs (tab merge + #line + prototypes)',
  symbolValidation: {
    method: 'function-name sets from generated sketch TU; not byte equality',
    reference: refSyms, candidate: ourSyms, match: symbolMatch,
    byteEqual: fs.readFileSync(refCpp, 'utf8').trim() === ours.trim(),
  },
  reference: { elf: refElf, sha256: sha256(fs.readFileSync(refElf)), bytes: fs.statSync(refElf).size,
    text: ref['.text'] || 0, data: ref['.data'] || 0, bss: ref['.bss'] || 0,
    flash: sum(ref, FLASH), ram: sum(ref, RAM),
    uf2: fs.existsSync(refUf2) ? { bytes: fs.statSync(refUf2).size, sha256: sha256(fs.readFileSync(refUf2)) } : null },
  candidate: { elf, sha256: sha256(fs.readFileSync(elf)), bytes: fs.statSync(elf).size,
    text: cand['.text'] || 0, data: cand['.data'] || 0, bss: cand['.bss'] || 0,
    flash: sum(cand, FLASH), ram: sum(cand, RAM),
    uf2: fs.existsSync(uf2) ? { bytes: fs.statSync(uf2).size, sha256: sha256(fs.readFileSync(uf2)) } : null,
    arm: /Machine:\s+ARM/.test(hdr), softFloat: /0x5000200/.test(hdr) },
  unresolved: { strongGlobal: und.length, names: und },
  deltasPct: {
    text: pct(cand['.text'] || 0, ref['.text'] || 0), data: pct(cand['.data'] || 0, ref['.data'] || 0),
    bss: pct(cand['.bss'] || 0, ref['.bss'] || 0), flash: pct(sum(cand, FLASH), sum(ref, FLASH)),
    ram: pct(sum(cand, RAM), sum(ref, RAM)),
  },
};
result.l1VerifiedLocally = symbolMatch && und.length === 0 && result.candidate.arm &&
  result.candidate.softFloat && result.deltasPct.text >= -10 && result.deltasPct.text <= 25 &&
  Math.abs(result.deltasPct.ram) <= 10;
fs.writeFileSync(path.join(EVIDENCE, 'result.json'), JSON.stringify(result, null, 2) + '\n');
fs.rmSync(work, { recursive: true, force: true });
console.log(`multifile: symbols=${symbolMatch} text=${result.deltasPct.text}% ram=${result.deltasPct.ram}% undefined=${und.length} L1=${result.l1VerifiedLocally}`);
if (!result.l1VerifiedLocally) process.exit(1);
