#!/usr/bin/env node
// Large AVR firmware: real arduino-cli reference vs clang/ld.lld against the
// real Uno core pack. L1 build evidence only; no L2.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack, verifyPackBuffer } from '../../../packs/pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const EVAL = path.join(ROOT, 'eval/m0/avr');
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CLANGXX = '/usr/bin/clang++';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const AVR_NM = path.join(GCCH, 'bin/avr-nm');
const LLD23 = '/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld';
const SKETCH = path.join(EVAL, 'bigfirmware');
const BUILD = path.join(EVAL, 'build/bigfirmware');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });

function sizes(elf) {
  const r = spawnSync(AVR_SIZE, ['-A', elf], { encoding: 'utf8' });
  if (r.status) throw new Error('avr-size: ' + r.stderr);
  const o = {};
  for (const l of r.stdout.split('\n')) {
    const m = l.match(/^\.(\S+)\s+(\d+)\s+(\d+)/);
    if (m && ['text', 'data', 'bss'].includes(m[1])) o[m[1]] = { size: +m[2], addr: +m[3] };
  }
  o.ram = (o.data?.size || 0) + (o.bss?.size || 0);
  return o;
}
const pct = (a, b) => b ? +(((a - b) / b) * 100).toFixed(2) : null;

// Reference builds.
spawnSync(CLI, ['compile', '-b', 'arduino:avr:uno', SKETCH, '--build-path', path.join(BUILD, 'reference')], { encoding: 'utf8' });
const coreRoot = path.join(ROOT, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHash = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
const coreBuf = fs.readFileSync(path.join(coreRoot, coreHash, 'pack.tar.br'));
if (!verifyPackBuffer(coreBuf).ok) throw new Error('core pack verification failed');
const core = deserializePack(coreBuf);
const coreDir = path.join(BUILD, 'core-pack');
for (const [n, b] of Object.entries(core.files)) {
  const p = path.join(coreDir, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, b);
}
const props = [];
for (let i = 0; i < core.meta.cliArgs.length; i++)
  if (core.meta.cliArgs[i] === '--build-property') props.push(['--build-property', core.meta.cliArgs[++i]]);
const gcc = spawnSync(CLI, ['compile', '-b', 'arduino:avr:uno', SKETCH, '--build-path', path.join(BUILD, 'nolto'), ...props.flat()], { encoding: 'utf8' });
if (gcc.status) throw new Error('no-LTO reference failed: ' + gcc.stderr);

// clang sketch with the pack's plan.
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
const includes = [];
for (const d of core.plan.includeDirs)
  includes.push(d === 'include/system' ? '-isystem' : '-I', path.join(coreDir, d));
const src = path.join(BUILD, 'nolto/sketch/bigfirmware.ino.cpp');
const obj = path.join(BUILD, 'candidate/sketch.o');
fs.mkdirSync(path.dirname(obj), { recursive: true });
const clangArgv = [];
for (const x of core.plan.steps[0].argv) {
  if (x === '{{IN}}') clangArgv.push(src);
  else if (x === '{{OUT}}') clangArgv.push(obj);
  else if (x === '{{DEFINES}}') clangArgv.push(...splitArgs(core.plan.defines.join(' ')));
  else if (x === '{{INCLUDES}}') clangArgv.push(...includes);
  else clangArgv.push(x);
}
const clang = spawnSync(CLANGXX, clangArgv, { encoding: 'utf8' });
if (clang.status) throw new Error('clang failed: ' + clang.stderr);

const elf = path.join(BUILD, 'candidate/app.elf'), hex = path.join(BUILD, 'candidate/app.hex');
const linkArgs = [];
for (const x of core.plan.steps[1].argv) {
  if (x === '{{LINK_SCRIPT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.script));
  else if (x === '{{CRT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.crt));
  else if (x === '{{OBJS}}') linkArgs.push(obj);
  else if (x === '{{CORE}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.core));
  else if (x === '{{LIBS}}') linkArgs.push(...core.plan.artifacts.libs.map((l) => path.join(coreDir, l)));
  else if (x === '{{OUT}}') linkArgs.push(elf);
  else linkArgs.push(x);
}
const link = spawnSync(LLD23, linkArgs, { encoding: 'utf8' });
const nm = fs.existsSync(elf) ? spawnSync(AVR_NM, ['-u', elf], { encoding: 'utf8' }) : null;
const undef = nm ? nm.stdout.split('\n').filter(Boolean) : [];
const strong = undef.filter((l) => !/^\s*w\s/.test(l));
const objcopy = link.status === 0 ? spawnSync(OBJCOPY, ['-O', 'ihex', elf, hex], { encoding: 'utf8' }) : null;
const gElf = path.join(BUILD, 'nolto/bigfirmware.ino.elf'), gHex = path.join(BUILD, 'nolto/bigfirmware.ino.hex');
const g = sizes(gElf), c = link.status === 0 ? sizes(elf) : null;
const d = c ? {
  textBytes: c.text.size - g.text.size, textPct: pct(c.text.size, g.text.size),
  dataBytes: c.data.size - g.data.size, bssBytes: c.bss.size - g.bss.size,
  ramBytes: c.ram - g.ram, ramPct: pct(c.ram, g.ram),
  hexBytes: { gcc: fs.statSync(gHex).size, clang: fs.statSync(hex).size },
  hexSha256: { gcc: sha(gHex), clang: sha(hex) },
} : null;
const withinFlash = !!(c && c.text.size + c.data.size <= 32256);
const l1 = !!(d && link.status === 0 && strong.length === 0 && withinFlash &&
  d.textPct <= 25 && d.textPct >= -10 && Math.abs(d.ramPct) <= 10);
const report = {
  schema: 1, fqbn: 'arduino:avr:uno', flagsHash: core.meta.flagsHash,
  sketch: { path: path.relative(ROOT, SKETCH), lines: fs.readFileSync(path.join(SKETCH, 'bigfirmware.ino'), 'utf8').split('\n').length,
    shape: '64 dispatched functions + 128-byte PROGMEM table + sprintf_P + String + float + Serial' },
  commands: { clang: [CLANGXX, ...clangArgv].join(' '), lld: [LLD23, ...linkArgs].join(' ') },
  compile: { gccExit: gcc.status, clangExit: clang.status },
  link: { exit: link.status, strongUnresolved: strong, weak: undef.filter((l) => /^\s*w\s/.test(l)), objcopyExit: objcopy?.status ?? null },
  gcc_reference: g, clang_candidate: c, deltas: d,
  unoFlash: { used: c ? c.text.size + c.data.size : null, limit: 32256, within: withinFlash },
  l1: { verdict: l1 ? 'pass' : 'fail', band: '.text +25%/-10%, RAM ±10%, <= Uno flash' },
  l2: 'not_claimed (no engine)',
};
fs.writeFileSync(path.join(EVAL, 'bigfirmware.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`text ${g.text.size} -> ${c?.text.size} (${d?.textPct}%), RAM ${g.ram} -> ${c?.ram} (${d?.ramPct}%), flash ${c ? c.text.size + c.data.size : '?'}/32256`);
console.log(`L1=${l1} strong=${strong.length}; wrote eval/m0/avr/bigfirmware.json`);
process.exit(l1 ? 0 : 1);
