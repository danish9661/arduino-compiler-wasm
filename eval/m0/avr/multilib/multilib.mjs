#!/usr/bin/env node
// Multi-library sketch seam: four REAL libraries (Wire + SPI + EEPROM + SoftwareSerial)
// consumed together with the corresponding Uno core pack. Reference = no-LTO GCC via
// arduino-cli; candidate = clang sketch compile + lld link against four verified library
// packs. Reports .text/.data/.bss/RAM and unresolved-symbol counts. L1 build evidence only:
// no engine, no serial/telemetry, no L2 verdict, no ready flag.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack, verifyPackFile } from '../../../../packs/pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const EVAL = path.join(ROOT, 'eval/m0/avr/multilib');
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CLANGXX = '/usr/bin/clang++';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const AVR_NM = path.join(GCCH, 'bin/avr-nm');
const LLD = '/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld';
const NAMES = ['Wire', 'SPI', 'EEPROM', 'SoftwareSerial'];
const BUILD = path.join(EVAL, 'build');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });

function splitArgs(s) {
  const out = []; let cur = '', q = null;
  for (const ch of s) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
function sizes(elf) {
  const r = spawnSync(AVR_SIZE, ['-A', elf], { encoding: 'utf8' });
  if (r.status) throw new Error(`avr-size: ${r.stderr}`);
  const o = {};
  for (const l of r.stdout.split('\n')) {
    const m = l.match(/^\.(\S+)\s+(\d+)\s+(\d+)/);
    if (m && ['text', 'data', 'bss'].includes(m[1])) o[m[1]] = { size: +m[2], addr: +m[3] };
  }
  o.ram = (o.data?.size || 0) + (o.bss?.size || 0);
  return o;
}
const pct = (a, b) => b ? +(((a - b) / b) * 100).toFixed(2) : null;
function unpack(buf, dir) {
  for (const [n, data] of Object.entries(deserializePack(buf).files)) {
    const p = path.join(dir, n);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  }
}

// Authority for flags, includes and link recipe: the Uno CORE pack (never invented flags).
const coreRoot = path.join(MAIN, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHash = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
const corePackPath = path.join(coreRoot, coreHash, 'pack.tar.br');
const coreBuf = fs.readFileSync(corePackPath);
const core = deserializePack(coreBuf);
const coreDir = path.join(BUILD, 'core-pack');
unpack(coreBuf, coreDir);
const coreProps = [];
for (let i = 0; i < core.meta.cliArgs.length; i++)
  if (core.meta.cliArgs[i] === '--build-property') coreProps.push(['--build-property', core.meta.cliArgs[++i]]);

const report = {
  schema: 1, family: 'avr', fqbn: 'arduino:avr:uno', coreFlagsHash: core.meta.flagsHash,
  toolchain: { clang: CLANGXX, lld: LLD, objcopy: OBJCOPY, cli: CLI },
  sketch: 'eval/m0/avr/multilib/multilib.ino',
  libraries: NAMES,
  note: 'L1 build evidence only. No engine/serial telemetry: L2 NOT claimed; no ready flag.',
};

// 1. GCC reference: one real arduino-cli build, all four libraries included at once.
const sketch = path.join(EVAL, 'multilib.ino');
const gccDir = path.join(BUILD, 'gcc');
fs.mkdirSync(gccDir, { recursive: true });
const gccArgs = ['compile', '-b', 'arduino:avr:uno', sketch, '--build-path', gccDir, ...coreProps.flat()];
const gcc = spawnSync(CLI, gccArgs, { encoding: 'utf8' });
const gccElf = path.join(gccDir, 'multilib.ino.elf');
report.reference = {
  command: gccArgs.join(' '), exit: gcc.status,
  stderr: (gcc.stderr || '').split('\n').filter(Boolean).slice(0, 8),
  elf: fs.existsSync(gccElf) ? path.relative(ROOT, gccElf) : null,
  sizes: fs.existsSync(gccElf) ? sizes(gccElf) : null,
};
if (gcc.status !== 0 || !fs.existsSync(gccElf)) {
  report.verdict = 'FAIL: gcc reference build failed';
  fs.writeFileSync(path.join(EVAL, 'multilib.json'), JSON.stringify(report, null, 2) + '\n');
  console.error(report.verdict);
  process.exit(1);
}

// 2. Library packs: verify and unpack all four; collect their real GCC-built objects.
const packInfo = {};
const objs = [];
const includes = [];
for (const inc of core.plan.includeDirs) {
  includes.push(inc === 'include/system' ? '-isystem' : '-I');
  includes.push(path.join(coreDir, inc));
}
for (const name of NAMES) {
  const p = path.join(MAIN, `dist/packs/libs/${name.toLowerCase()}/${
    name === 'EEPROM' ? '2.0' : '1.0'}/avr/${core.meta.flagsHash}/pack.tar.br`);
  const verified = verifyPackFile(p, { expectedFlagsHash: core.meta.flagsHash });
  if (!verified.ok) throw new Error(`[${name}] pack verification failed: ${verified.errors.join('; ')}`);
  const buf = fs.readFileSync(p);
  const lp = deserializePack(buf);
  unpack(buf, path.join(BUILD, name, 'lib-pack'));
  includes.push('-I', path.join(BUILD, name, 'lib-pack', lp.plan.artifacts.headers));
  for (const o of lp.plan.artifacts.objects) objs.push(path.join(BUILD, name, 'lib-pack', o));
  packInfo[name] = { path: path.relative(MAIN, p), bytes: buf.length, sha256: sha(p),
    version: lp.meta.version, objects: lp.plan.artifacts.objects, verified: verified.ok };
}
report.packs = packInfo;

// 3. clang compiles the exact sketch translation unit arduino-cli generated.
const src = path.join(gccDir, 'sketch', 'multilib.ino.cpp');
const obj = path.join(BUILD, 'sketch.o');
const clangArgv = [];
for (const a of core.plan.steps[0].argv) {
  if (a === '{{IN}}') clangArgv.push(src);
  else if (a === '{{OUT}}') clangArgv.push(obj);
  else if (a === '{{DEFINES}}') clangArgv.push(...splitArgs(core.plan.defines.join(' ')));
  else if (a === '{{INCLUDES}}') clangArgv.push(...includes);
  else clangArgv.push(a);
}
const clang = spawnSync(CLANGXX, clangArgv, { encoding: 'utf8' });
report.compile = {
  command: [CLANGXX, ...clangArgv].join(' '), exit: clang.status,
  stderr: (clang.stderr || '').split('\n').filter(Boolean).slice(0, 8),
};

// 4. lld links sketch + all four library packs' objects + core pack archives.
const elf = path.join(BUILD, 'sketch.elf'), hex = path.join(BUILD, 'sketch.hex');
const linkArgs = [];
for (const a of core.plan.steps[1].argv) {
  if (a === '{{LINK_SCRIPT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.script));
  else if (a === '{{CRT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.crt));
  else if (a === '{{OBJS}}') linkArgs.push(obj, ...objs);
  else if (a === '{{CORE}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.core));
  else if (a === '{{LIBS}}') linkArgs.push(...core.plan.artifacts.libs.map((l) => path.join(coreDir, l)));
  else if (a === '{{OUT}}') linkArgs.push(elf);
  else linkArgs.push(a);
}
const link = spawnSync(LLD, linkArgs, { encoding: 'utf8' });
const nm = fs.existsSync(elf) ? spawnSync(AVR_NM, ['-u', elf], { encoding: 'utf8' }) : null;
const undef = nm ? nm.stdout.split('\n').filter(Boolean) : [];
const strong = undef.filter((l) => !/^\s*w\s/.test(l));
const objcopy = link.status === 0 ? spawnSync(OBJCOPY, ['-O', 'ihex', elf, hex], { encoding: 'utf8' }) : null;
report.link = {
  command: [LLD, ...linkArgs].join(' '), exit: link.status,
  stderr: (link.stderr || '').split('\n').filter(Boolean).slice(0, 8),
  unresolved: { total: undef.length, strong, weak: undef.filter((l) => /^\s*w\s/.test(l)) },
  objcopyExit: objcopy?.status ?? null,
  candidateHex: objcopy?.status === 0 ? path.relative(ROOT, hex) : null,
  candidateHexSha256: objcopy?.status === 0 ? sha(hex) : null,
};

const g = report.reference.sizes;
const c = link.status === 0 ? sizes(elf) : null;
report.candidate = { sizes: c };
report.deltas = c ? {
  textBytes: c.text.size - g.text.size, textPct: pct(c.text.size, g.text.size),
  dataBytes: (c.data?.size || 0) - (g.data?.size || 0),
  bssBytes: (c.bss?.size || 0) - (g.bss?.size || 0),
  ramBytes: c.ram - g.ram, ramPct: pct(c.ram, g.ram),
} : null;
const inBand = !!(report.deltas && report.deltas.textPct <= 25 && report.deltas.textPct >= -10
  && Math.abs(report.deltas.ramPct) <= 10);
const l1 = clang.status === 0 && link.status === 0 && strong.length === 0
  && objcopy?.status === 0 && inBand;
report.verdict = l1 ? 'L1 pass: 4-library sketch compiled and linked; no L2 claim'
  : 'L1 fail: see compile/link/unresolved/delta fields; no L2 claim';
report.l1Seam = l1;
fs.writeFileSync(path.join(EVAL, 'multilib.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`gcc=${gcc.status} clang=${clang.status} lld=${link.status} unresolved=${undef.length} strong=${strong.length} text=${report.deltas?.textPct}% ram=${report.deltas?.ramPct}% L1=${l1}`);
console.log(report.verdict);
process.exit(l1 ? 0 : 1);
