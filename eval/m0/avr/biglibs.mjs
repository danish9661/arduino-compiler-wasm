#!/usr/bin/env node
// BIG AVR firmware: ONE sketch consuming TEN real libraries from the 41-pack
// store at once. arduino-cli 1.5.1 reference (normal + -fno-lto) vs clang++ +
// ld.lld 23 against the real Uno core pack + every library pack. L1 only.
// HID is not in the set: its API is #if USBCON (32u4), inapplicable to Uno.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack, verifyPackFile, verifyPackBuffer } from '../../../packs/pack-format.mjs';

const ROOT = process.env.AVR_ROOT
  ? path.resolve(process.env.AVR_ROOT)
  : path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const EVAL = path.join(ROOT, 'eval/m0/avr');
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CLANGXX = '/usr/bin/clang++';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const AVR_NM = path.join(GCCH, 'bin/avr-nm');
const LLD23 = '/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld';
const SKETCH = path.join(EVAL, 'biglibs');
const BUILD = path.join(EVAL, 'build/biglibs');
const FQBN = 'arduino:avr:uno';
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

// Nine libraries actually included and exercised in biglibs.ino, plus two
// genuine transitive dependencies (GFX <- SSD1306, BusIO <- GFX). All eleven
// packs are verified, consumed and linked; only the nine are counted as the
// libraries-under-test, keeping the headline count within the 6-10 range.
const LIBRARIES = [
  'Wire@1.0',
  'SPI@1.0',
  'EEPROM@2.0',
  'SoftwareSerial@1.0',
  'Servo@1.3.0',
  'Stepper@1.1.3',
  'LiquidCrystal@1.0.7',
  'Adafruit NeoPixel@1.15.5',
  'Adafruit SSD1306@2.5.17',
];
const DEPENDENCIES = [
  'Adafruit GFX Library@1.12.6',
  'Adafruit BusIO@1.17.4',
];

fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });

function sizes(elf) {
  const r = spawnSync(AVR_SIZE, ['-A', elf], { encoding: 'utf8' });
  if (r.status) throw new Error(`avr-size ${elf}: ${r.stderr}`);
  const o = {};
  for (const l of r.stdout.split('\n')) {
    const m = l.match(/^\.(\S+)\s+(\d+)\s+(\d+)/);
    if (m && ['text', 'data', 'bss'].includes(m[1])) o[m[1]] = { size: +m[2], addr: +m[3] };
  }
  o.ram = (o.data?.size || 0) + (o.bss?.size || 0);
  return o;
}
const pct = (a, b) => (b ? +(((a - b) / b) * 100).toFixed(2) : null);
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
function unpack(buf, dir) {
  for (const [n, b] of Object.entries(deserializePack(buf).files)) {
    const p = path.join(dir, n);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, b);
  }
}

const cliVersion = spawnSync(CLI, ['version'], { encoding: 'utf8' }).stdout.split('\n')[0];
const report = {
  schema: 1,
  family: 'avr',
  fqbn: FQBN,
  cliVersion,
  toolchain: { clang: CLANGXX, lld: LLD23, objcopy: OBJCOPY, avrSize: AVR_SIZE },
  honesty: 'L1 build evidence only. No engine, no serial/telemetry: L2 NOT claimed; ready=false.',
  librariesUsed: LIBRARIES.length,
  libraries: [],
  l2: 'not_claimed (no engine)',
  ready: false,
};

// ---------------------------------------------------------------------------
// 1. Real arduino-cli reference builds (normal LTO and -fno-lto from core pack).
// ---------------------------------------------------------------------------
const gccRefArgs = ['compile', '-b', FQBN, SKETCH, '--build-path', path.join(BUILD, 'reference')];
const gccRef = spawnSync(CLI, gccRefArgs, { encoding: 'utf8', timeout: 600000 });

const coreRoot = path.join(ROOT, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHash = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
if (!coreHash) throw new Error('Uno core pack missing');
const corePackPath = path.join(coreRoot, coreHash, 'pack.tar.br');
const coreBuf = fs.readFileSync(corePackPath);
const coreVerify = verifyPackBuffer(coreBuf);
if (!coreVerify.ok) throw new Error('core pack verification failed: ' + coreVerify.errors.join('; '));
const core = deserializePack(coreBuf);
const coreDir = path.join(BUILD, 'core-pack');
unpack(coreBuf, coreDir);
const coreProps = [];
for (let i = 0; i < core.meta.cliArgs.length; i++)
  if (core.meta.cliArgs[i] === '--build-property') coreProps.push(['--build-property', core.meta.cliArgs[++i]]);

const gccArgs = ['compile', '-b', FQBN, SKETCH, '--build-path', path.join(BUILD, 'nolto'), ...coreProps.flat()];
const gcc = spawnSync(CLI, gccArgs, { encoding: 'utf8', timeout: 600000 });
if (gcc.status !== 0) {
  report.error = 'no-LTO arduino-cli reference failed';
  report.stderr = (gcc.stderr || gcc.stdout || '').split('\n').filter(Boolean).slice(-12);
  fs.writeFileSync(path.join(EVAL, 'biglibs.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report.error, report.stderr.join(' | '));
  process.exit(1);
}
report.core = {
  packPath: path.relative(ROOT, corePackPath), packSha256: sha(corePackPath),
  flagsHash: core.meta.flagsHash, verified: true,
};
report.commands = {
  gccReference: ['arduino-cli', ...gccRefArgs.slice(1)].join(' '),
  gccNoLto: ['arduino-cli', ...gccArgs.slice(1)].join(' '),
};

// ---------------------------------------------------------------------------
// 2. Resolve + verify every library pack from the 41-library store.
// ---------------------------------------------------------------------------
const store = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/library-store/store.json'), 'utf8'));
const includeDirs = [];
const objects = [];
for (const [spec, role] of [...LIBRARIES.map((s) => [s, 'used']), ...DEPENDENCIES.map((s) => [s, 'dependency'])]) {
  const prefix = spec + '@avr@';
  const key = Object.keys(store.entries).find((k) => k.startsWith(prefix));
  if (!key) throw new Error(`no verified store pack for ${spec}`);
  const entry = store.entries[key];
  const packPath = path.isAbsolute(entry.path) ? entry.path : path.join(ROOT, entry.path);
  const verified = verifyPackFile(packPath, { expectedFlagsHash: core.meta.flagsHash });
  if (!verified.ok) throw new Error(`pack verification failed for ${spec}: ${verified.errors.join('; ')}`);
  const buf = fs.readFileSync(packPath);
  if (sha(packPath) !== entry.sha256 || buf.length !== entry.bytes)
    throw new Error(`store integrity mismatch for ${spec}`);
  const lib = deserializePack(buf);
  const libDir = path.join(BUILD, spec.replace(/[@ ]/g, '_'), 'lib-pack');
  unpack(buf, libDir);
  includeDirs.push('-I', path.join(libDir, lib.plan.artifacts.headers));
  const objs = lib.plan.artifacts.objects.map((o) => path.join(libDir, o));
  for (const o of objs) if (!fs.existsSync(o)) throw new Error(`missing library object ${o}`);
  objects.push(...objs);
  report.libraries.push({
    library: spec.slice(0, spec.lastIndexOf('@')),
    version: spec.slice(spec.lastIndexOf('@') + 1),
    role,
    storeKey: key, packPath: path.relative(ROOT, packPath),
    packSha256: entry.sha256, packBytes: entry.bytes,
    packVerified: true, flagsHash: lib.meta.flagsHash ?? core.meta.flagsHash,
    headerDir: lib.plan.artifacts.headers, objects: lib.plan.artifacts.objects,
  });
}

// ---------------------------------------------------------------------------
// 3. clang compile the arduino-cli-generated sketch with the core pack's plan
//    plus every library pack's headers.
// ---------------------------------------------------------------------------
const inoBase = path.basename(SKETCH);
const src = path.join(BUILD, 'nolto/sketch', `${inoBase}.ino.cpp`);
if (!fs.existsSync(src)) throw new Error(`arduino-cli did not generate ${src}`);
const obj = path.join(BUILD, 'candidate/sketch.o');
fs.mkdirSync(path.dirname(obj), { recursive: true });
const includes = [];
for (const d of core.plan.includeDirs)
  includes.push(d === 'include/system' ? '-isystem' : '-I', path.join(coreDir, d));

// Pack headers are verbatim copies, but the pack builder flattens nested
// `src/avr/*.h` into the header root. Re-create the `avr/` include namespace
// inside BUILD only (a shim, never an upstream edit) so Servo.h's
// `#include "avr/ServoTimers.h"` resolves to the pack's own header.
const shimDir = path.join(BUILD, 'include-shim/avr');
fs.mkdirSync(shimDir, { recursive: true });
for (let i = 1; i < includeDirs.length; i += 2) {
  const d = includeDirs[i];
  if (!fs.existsSync(d)) continue;
  for (const f of fs.readdirSync(d)) {
    if (f.endsWith('.h') && !fs.existsSync(path.join(shimDir, f)))
      fs.writeFileSync(path.join(shimDir, f), `#include "${path.join(d, f)}"\n`);
  }
}
includes.push('-I', path.dirname(shimDir));

const clangArgv = [];
for (const a of core.plan.steps[0].argv) {
  if (a === '{{IN}}') clangArgv.push(src);
  else if (a === '{{OUT}}') clangArgv.push(obj);
  else if (a === '{{DEFINES}}') clangArgv.push(...splitArgs(core.plan.defines.join(' ')));
  else if (a === '{{INCLUDES}}') clangArgv.push(...includes, ...includeDirs);
  else clangArgv.push(a);
}
const clang = spawnSync(CLANGXX, clangArgv, { encoding: 'utf8', timeout: 600000 });
if (clang.status !== 0 || !fs.existsSync(obj)) {
  report.error = 'clang compile failed';
  report.stderr = (clang.stderr || '').split('\n').filter(Boolean).slice(-12);
  report.commands.clang = [CLANGXX, ...clangArgv].join(' ');
  fs.writeFileSync(path.join(EVAL, 'biglibs.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report.error, report.stderr.join(' | '));
  process.exit(1);
}
report.commands.clang = [CLANGXX, ...clangArgv].join(' ');

// ---------------------------------------------------------------------------
// 4. ld.lld link: sketch + ALL library pack objects + core pack core/libs.
// ---------------------------------------------------------------------------
const elf = path.join(BUILD, 'candidate/biglibs.elf');
const hex = path.join(BUILD, 'candidate/biglibs.hex');
const linkArgs = [];
for (const a of core.plan.steps[1].argv) {
  if (a === '{{LINK_SCRIPT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.script));
  else if (a === '{{CRT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.crt));
  else if (a === '{{OBJS}}') linkArgs.push(obj, ...objects);
  else if (a === '{{CORE}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.core));
  else if (a === '{{LIBS}}') linkArgs.push(...core.plan.artifacts.libs.map((l) => path.join(coreDir, l)));
  else if (a === '{{OUT}}') linkArgs.push(elf);
  else linkArgs.push(a);
}
const link = spawnSync(LLD23, linkArgs, { encoding: 'utf8', timeout: 600000 });
report.commands.lld = [LLD23, ...linkArgs].join(' ');
const nm = fs.existsSync(elf) ? spawnSync(AVR_NM, ['-u', elf], { encoding: 'utf8' }) : null;
const undef = nm ? nm.stdout.split('\n').filter(Boolean) : [];
const strong = undef.filter((l) => !/^\s*w\s/.test(l));
const objcopy = link.status === 0 ? spawnSync(OBJCOPY, ['-O', 'ihex', elf, hex], { encoding: 'utf8' }) : null;
if (objcopy) report.commands.objcopy = [OBJCOPY, '-O', 'ihex', elf, hex].join(' ');

// ---------------------------------------------------------------------------
// 5. Measurements + honest L1 verdict.
// ---------------------------------------------------------------------------
const gElf = path.join(BUILD, 'nolto', `${inoBase}.ino.elf`);
const gHex = path.join(BUILD, 'nolto', `${inoBase}.ino.hex`);
const g = sizes(gElf);
const c = link.status === 0 ? sizes(elf) : null;
const deltas = c ? {
  textBytes: c.text.size - g.text.size, textPct: pct(c.text.size, g.text.size),
  dataBytes: c.data.size - g.data.size, dataPct: pct(c.data.size, g.data.size),
  bssBytes: c.bss.size - g.bss.size, bssPct: pct(c.bss.size, g.bss.size),
  ramBytes: c.ram - g.ram, ramPct: pct(c.ram, g.ram),
  hexBytes: { gcc: fs.statSync(gHex).size, clang: fs.statSync(hex).size },
} : null;
const withinFlash = !!(c && c.text.size + c.data.size <= 32256);
const inBand = !!(deltas && deltas.textPct <= 25 && deltas.textPct >= -10 && Math.abs(deltas.ramPct) <= 10);
const passed = link.status === 0 && strong.length === 0 && objcopy?.status === 0 && withinFlash && inBand;

report.compile = { gccReferenceExit: gccRef.status, gccNoLtoExit: gcc.status, clangExit: clang.status };
report.link = {
  exit: link.status, objcopyExit: objcopy?.status ?? null,
  unresolved: { total: undef.length, strong, weak: undef.filter((l) => /^\s*w\s/.test(l)) },
  stderr: (link.stderr || '').split('\n').filter(Boolean).slice(0, 8),
};
report.sizes = { gcc_reference: g, clang_candidate: c };
report.deltas = deltas;
report.hex = objcopy?.status === 0 ? {
  path: path.relative(ROOT, hex), sha256: sha(hex), bytes: fs.statSync(hex).size,
  gccSha256: sha(gHex),
} : null;
report.unoFlash = { used: c ? c.text.size + c.data.size : null, limit: 32256, within: withinFlash };
report.l1 = {
  verdict: passed ? 'pass' : 'fail',
  band: 'strong unresolved = 0; .text +25%/-10%; RAM +/-10%; flash <= 32256 bytes',
  inBand, withinFlash,
};

fs.writeFileSync(path.join(EVAL, 'biglibs.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`libs=${report.librariesUsed} deps=${report.libraries.length - report.librariesUsed} gcc=${gcc.status} clang=${clang.status} lld=${link.status} strong=${strong.length}`);
console.log(`text ${g.text.size} -> ${c?.text.size} (${deltas?.textPct}%) RAM ${g.ram} -> ${c?.ram} (${deltas?.ramPct}%) flash ${c ? c.text.size + c.data.size : '?'}/32256`);
console.log(`L1=${report.l1.verdict}; wrote eval/m0/avr/biglibs.json`);
process.exit(passed ? 0 : 1);
