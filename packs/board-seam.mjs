#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Per-board L1 seam evidence: native clang sketch + ld.lld against that
// board's REAL GCC core pack (pruned), compared to its arduino-cli reference.
//   node packs/board-seam.mjs --slug rp2040-rp2040-rpipicow
// No browser, no engine, no L2 claim.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deserializePack, loadLayeredPackFile, findPacks, sha256 } from './pack-format.mjs';
import { augmentSysroot, payloadFiles, provePack } from './prune-pack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIZE = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-size`;
const READELF = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-readelf`;
const LLD_DEFAULT = `${HOME_DIR}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const SHORT = {
  'rp2040-rp2040-rpipico': 'pico',
  'rp2040-rp2040-rpipicow': 'pico-w',
  'rp2040-rp2040-rpipico2': 'pico2',
};
function sh(argv) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${path.basename(argv[0])} failed: ${(r.stderr || '').slice(-2000)}`);
  return r.stdout;
}
function sections(elf) {
  const out = {};
  for (const l of sh([SIZE, '-A', elf]).split(/\r?\n/)) {
    const m = l.match(/^\s*(\S+)\s+(\d+)\s+(\d+)/);
    if (m && !['section', 'size'].includes(m[1])) out[m[1]] = Number(m[2]);
  }
  return out;
}
function strongUndefined(elf) {
  return sh([READELF, '--wide', '--syms', elf]).split(/\r?\n/).filter(l => {
    const f = l.trim().split(/\s+/);
    return f.length >= 8 && /^\d+:$/.test(f[0]) && f[0] !== '0:' && f[6] === 'UND' && f[4] === 'GLOBAL';
  }).map(l => l.trim().split(/\s+/)[7]);
}
function tokenize(line) {
  const out = []; let cur = '', quote = false, esc = false;
  for (const ch of line) {
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') { quote = !quote; continue; }
    if (/\s/.test(ch) && !quote) { if (cur) out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
function expandArgs(args) {
  const out = [];
  for (const a of args) {
    if (a.startsWith('@')) out.push(...expandArgs(fs.readFileSync(a.slice(1), 'utf8').split(/\r?\n/).filter(Boolean)));
    else out.push(a);
  }
  return out;
}
function referenceRoots(logFile) {
  const line = fs.readFileSync(logFile, 'utf8').split(/\r?\n/)
    .filter(l => /--script=/.test(l) && / -o .*\.elf/.test(l)).pop();
  if (!line) throw new Error(`no link line in ${logFile}`);
  const t = expandArgs(tokenize(line));
  const r = { u: [], wrap: [], directObjects: [], archives: [] };
  for (let i = 0; i < t.length; i++) {
    const x = t[i];
    if (x === '-u') r.u.push(t[++i]);
    else if (x.startsWith('-Wl,--undefined=')) r.u.push(x.slice(16));
    else if (x.startsWith('--undefined=')) r.u.push(x.slice(12));
    else if (x.startsWith('-Wl,--wrap=')) r.wrap.push(x.slice(11));
    else if (x.startsWith('--wrap=')) r.wrap.push(x.slice(7));
    else if (x.endsWith('.o') && !/\.ino\.cpp\.o$/.test(x)) r.directObjects.push(path.basename(x));
    else if (x.endsWith('.a')) r.archives.push(path.basename(x));
    else if (x === '-lm' || x === '-lc' || x === '-lstdc++') r.archives.push(
      ({ '-lm': 'libm.a', '-lc': 'libc.a', '-lstdc++': 'libstdc++.a' })[x]);
  }
  for (const k of Object.keys(r)) r[k] = [...new Set(r[k])].sort();
  return r;
}
function candidateRoots(unpacked) {
  const plan = unpacked.plan;
  const r = { u: [], wrap: [], directObjects: [], archives: [] };
  for (const a of plan.steps.find(s => s.id === 'link').argv) {
    if (a.startsWith('-u') && a.length > 2) r.u.push(a.slice(2));
    else if (a.startsWith('--wrap=')) r.wrap.push(a.slice(7));
  }
  for (const p of plan.directObjects || []) {
    if (p !== '{{SKETCH_OBJ}}') r.directObjects.push(path.basename(p));
  }
  for (const p of plan.libraries || []) r.archives.push(
    p === '/link/gcc/libstdcxx.a' ? 'libstdc++.a' : path.basename(p));
  for (const k of Object.keys(r)) r[k] = [...new Set(r[k])].sort();
  return r;
}
function symbolSections(elf) {
  const hdr = sh([READELF, '-S', '--wide', elf]);
  const names = {};
  for (const l of hdr.split(/\r?\n/)) {
    const m = l.match(/^\s*\[\s*(\d+)\]\s+(\S+)/);
    if (m) names[m[1]] = m[2];
  }
  const out = new Map();
  for (const l of sh([READELF, '--syms', '--wide', elf]).split(/\r?\n/)) {
    const f = l.trim().split(/\s+/);
    if (f.length >= 8 && /^\d+:$/.test(f[0]) && f[6] !== 'UND' && f[7]) out.set(f[7], names[f[6]] || f[6]);
  }
  return out;
}
const pct = (a, b) => (b ? +(((a - b) / b) * 100).toFixed(4) : null);
const sum = (sec, keys) => keys.reduce((n, k) => n + (sec[k] || 0), 0);
const FLASH = ['.boot2', '.text', '.rodata', '.ARM.extab', '.ARM.exidx'];
const RAM = ['.data', '.bss', '.ram_vector_table', '.uninitialized_ram', '.uninitialized_data'];

function usage() {
  console.error('usage: node packs/board-seam.mjs --slug <fqbn-slug>');
  process.exit(2);
}
const argvOpts = {};
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--slug') argvOpts.slug = process.argv[++i];
  else if (process.argv[i] === '--lld') argvOpts.lld = process.argv[++i];
  else if (process.argv[i] === '--label') argvOpts.label = process.argv[++i];
  else usage();
}
const slug = argvOpts.slug;
if (!slug || !SHORT[slug]) usage();
const board = SHORT[slug];
const packs = findPacks(path.join(ROOT, 'dist/packs'));
const fullPath = packs.find(p => p.includes(`/cores/rp2040/6.0.0/${slug}/`));
const prunedPath = packs.find(p => p.includes(`/pruned/rp2040/6.0.0/${slug}/`) && !p.includes('/supplement/'));
const workBuild = path.join(ROOT, 'dist/packs/.work', slug, 'build');
if (!fullPath || !prunedPath || !fs.existsSync(workBuild)) {
  console.error(`seam(${board}): missing full pack / pruned pack / reference build dir`);
  process.exit(2);
}
const refElf = path.join(workBuild, fs.readdirSync(workBuild).find(f => f.endsWith('.elf')));
const sketchCpp = path.join(workBuild, 'sketch/canary.ino.cpp');
if (!fs.existsSync(refElf) || !fs.existsSync(sketchCpp)) {
  console.error(`seam(${board}): reference ELF or generated sketch TU missing`);
  process.exit(2);
}
const fullBuf = fs.readFileSync(fullPath), prunedBuf = fs.readFileSync(prunedPath);
const unpacked = loadLayeredPackFile(prunedPath);
const files = augmentSysroot(payloadFiles(unpacked), null).files; // no full-pack archive fallback
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', `seam-${board}-`));
const label = argvOpts.label || 'lld19';
const evidenceDir = path.join(ROOT, 'eval/m0/rp2040/boards', board);
const candidateDir = path.join(evidenceDir, label === 'lld19' ? 'candidate' : `candidate-${label}`);
fs.mkdirSync(candidateDir, { recursive: true });
const mapOut = path.join(candidateDir, 'app.map');
const proof = provePack({
  packBuf: prunedBuf, filesOverride: files, workDir: tmp, sketch: sketchCpp, mapOut,
  lld: argvOpts.lld || undefined,
});
const candElf = path.join(candidateDir, 'app.elf');
fs.copyFileSync(proof.elf, candElf);
fs.rmSync(tmp, { recursive: true, force: true });

const refSec = sections(refElf), candSec = sections(candElf);
const refFlash = sum(refSec, FLASH), candFlash = sum(candSec, FLASH);
const refRam = sum(refSec, RAM), candRam = sum(candSec, RAM);
const und = strongUndefined(candElf);
const seam = {
  schema: 1,
  board, fqbn: `rp2040:rp2040:${slug.split('-').slice(2).join('-')}`,
  family: 'rp2040', level: 'L1', l2Claimed: false,
  lldVersion: sh([argvOpts.lld || LLD_DEFAULT, '--version']).split(/\r?\n/)[0],
  linkerScriptTransform: unpacked.meta.linkerScriptTransform || 'none',
  target: unpacked.meta.target,
  abiFlags: unpacked.plan.abiFlags,
  source: {
    corePack: fullPath, corePackBytes: fullBuf.length, corePackSha256: sha256(fullBuf),
    flagsHash: deserializePack(fullBuf).meta.flagsHash,
    prunedPack: prunedPath, prunedPackBytes: prunedBuf.length, prunedPackSha256: sha256(prunedBuf),
    referenceElf: refElf, referenceMap: path.join(workBuild, fs.readdirSync(workBuild).find(f => f.endsWith('.map'))),
    referenceSketch: sketchCpp,
  },
  candidate: {
    elf: candElf, sha256: sha256(fs.readFileSync(candElf)),
    map: mapOut, arm: proof.arm, softFloat: proof.softFloat,
  },
  sections: {
    reference: { text: refSec['.text'] || 0, data: refSec['.data'] || 0, bss: refSec['.bss'] || 0,
      rodata: refSec['.rodata'] || 0, flash: refFlash, ram: refRam },
    candidate: { text: candSec['.text'] || 0, data: candSec['.data'] || 0, bss: candSec['.bss'] || 0,
      rodata: candSec['.rodata'] || 0, flash: candFlash, ram: candRam },
    deltasPct: { text: pct(candSec['.text'] || 0, refSec['.text'] || 0),
      data: pct(candSec['.data'] || 0, refSec['.data'] || 0),
      bss: pct(candSec['.bss'] || 0, refSec['.bss'] || 0),
      flash: pct(candFlash, refFlash), ram: pct(candRam, refRam) },
  },
  unresolved: { strongGlobal: und.length, names: und },
  gate: {
    unresolvedZero: und.length === 0,
    textWithinMinus10Plus25: pct(candSec['.text'] || 0, refSec['.text'] || 0) >= -10 &&
      pct(candSec['.text'] || 0, refSec['.text'] || 0) <= 25,
    ramWithinPlusMinus10: Math.abs(pct(candRam, refRam)) <= 10,
    elfValid: proof.arm && proof.softFloat,
  },
  notes: ['L1 build seam only; no serial/telemetry was captured, so L2 is UNVERIFIED.'],
};
seam.l1VerifiedLocally = Object.values(seam.gate).every(Boolean);
// Root-diff evidence: which directives/objects/sections differ between the
// real GNU ld link and our direct ld.lld link. Measured, never assumed.
const refLog = path.join(workBuild, '..', 'arduino-cli.log');
if (!fs.existsSync(refLog)) throw new Error(`missing reference link log: ${refLog}`);
const refRoots = referenceRoots(refLog);
const candRoots = candidateRoots(unpacked);
const missing = {};
for (const k of ['u', 'wrap', 'directObjects', 'archives']) {
  missing[k] = refRoots[k].filter(x => !candRoots[k].includes(x));
}
const refSym = symbolSections(refElf), candSym = symbolSections(candElf);
const onlyRef = [...refSym.keys()].filter(n => !candSym.has(n)).sort();
const onlyCand = [...candSym.keys()].filter(n => !refSym.has(n)).sort();
const relocated = [...refSym.keys()].filter(n =>
  candSym.has(n) && refSym.get(n) !== candSym.get(n))
  .map(n => ({ symbol: n, referenceSection: refSym.get(n), candidateSection: candSym.get(n) })).sort((a, b) => a.symbol.localeCompare(b.symbol));
const roots = {
  schema: 1, board, measured: true, level: 'L1', l2Claimed: false,
  referenceLog: refLog,
  referenceRoots: refRoots,
  candidateRoots: candRoots,
  missing,
  pulledSectionDiff: {
    onlyInReference: { count: onlyRef.length, names: onlyRef.slice(0, 25) },
    onlyInCandidate: { count: onlyCand.length, names: onlyCand.slice(0, 25) },
    relocated: { count: relocated.length, entries: relocated.slice(0, 25) },
  },
  note: 'Roots/wraps/direct objects must match; a difference is named here, never silently ignored.',
};
const suffix = label === 'lld19' ? '' : `-${label}`;
fs.writeFileSync(path.join(evidenceDir, `roots${suffix}.json`), JSON.stringify(roots, null, 2) + '\n');
console.log(`${board}: root diff u=${missing.u.length} wrap=${missing.wrap.length} directObjects=${missing.directObjects.length} archives=${missing.archives.length}; relocated sections=${relocated.length}`);
fs.writeFileSync(path.join(evidenceDir, `seam${suffix}.json`), JSON.stringify(seam, null, 2) + '\n');
console.log(`${board}: pruned ${prunedBuf.length} B (from ${fullBuf.length} B), text ${seam.sections.deltasPct.text} %, ram ${seam.sections.deltasPct.ram} %, unresolved ${und.length}, target ${seam.target}`);
if (!seam.l1VerifiedLocally) {
  console.error(`seam(${board}): L1 gate failed: ${Object.entries(seam.gate).filter(([, v]) => !v).map(([k]) => k).join(', ')}`);
  process.exit(1);
}
