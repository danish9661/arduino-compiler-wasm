#!/usr/bin/env node
// Multi-file sketch: pack-local tab merge/prototypes vs arduino-cli's generated
// sketch, then clang/ld.lld L1 against the real Uno core pack. No L2.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack, verifyPackBuffer } from '../../../packs/pack-format.mjs';
import { preprocessSketch } from '../../../packs/preprocess-avr.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const EVAL = path.join(ROOT, 'eval/m0/avr');
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CLANGXX = '/usr/bin/clang++';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const AVR_NM = path.join(GCCH, 'bin/avr-nm');
const LLD23 = '/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld';
const SKETCH = path.join(EVAL, 'multifile');
const BUILD = path.join(EVAL, 'build/multifile');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });

function sizes(elf) {
  const r = spawnSync(AVR_SIZE, ['-A', elf], { encoding: 'utf8' });
  if (r.status) throw new Error('avr-size failed: ' + r.stderr);
  const o = {};
  for (const l of r.stdout.split('\n')) {
    const m = l.match(/^\.(\S+)\s+(\d+)\s+(\d+)/);
    if (m && ['text', 'data', 'bss'].includes(m[1])) o[m[1]] = { size: +m[2], addr: +m[3] };
  }
  o.ram = (o.data?.size || 0) + (o.bss?.size || 0);
  return o;
}
function syms(obj) {
  const r = spawnSync(AVR_NM, ['-g', '--defined-only', obj], { encoding: 'utf8' });
  return new Set(r.stdout.split('\n').filter(Boolean).map((l) => l.trim().split(/\s+/).at(-1)));
}
const pct = (a, b) => b ? +(((a - b) / b) * 100).toFixed(2) : null;

// 1. Real reference builds (production LTO + no-LTO GCC baseline).
for (const mode of ['reference', 'nolto']) fs.mkdirSync(path.join(BUILD, mode), { recursive: true });
const r1 = spawnSync(CLI, ['compile', '-b', 'arduino:avr:uno', SKETCH, '--build-path', path.join(BUILD, 'reference')], { encoding: 'utf8' });
if (r1.status) throw new Error('reference compile failed: ' + r1.stderr);

const coreRoot = path.join(ROOT, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHash = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
const coreBuf = fs.readFileSync(path.join(coreRoot, coreHash, 'pack.tar.br'));
const core = deserializePack(coreBuf);
const v = verifyPackBuffer(coreBuf);
if (!v.ok) throw new Error('core pack verify failed: ' + v.errors.join('; '));
const coreDir = path.join(BUILD, 'core-pack');
for (const [n, b] of Object.entries(core.files)) {
  const p = path.join(coreDir, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, b);
}
const props = [];
for (let i = 0; i < core.meta.cliArgs.length; i++)
  if (core.meta.cliArgs[i] === '--build-property') props.push(['--build-property', core.meta.cliArgs[++i]]);
const r2 = spawnSync(CLI, ['compile', '-b', 'arduino:avr:uno', SKETCH, '--build-path', path.join(BUILD, 'nolto'), ...props.flat()], { encoding: 'utf8' });
if (r2.status) throw new Error('no-LTO compile failed: ' + r2.stderr);

// 2. Our preprocessor vs arduino-cli's wrapped sketch.
const proc = preprocessSketch({ sketchDir: SKETCH });
const ourCpp = path.join(BUILD, 'candidate/merged.cpp');
fs.mkdirSync(path.dirname(ourCpp), { recursive: true });
fs.writeFileSync(ourCpp, proc.cpp);
const cliCpp = path.join(BUILD, 'nolto/sketch/multifile.ino.cpp');
if (!fs.existsSync(cliCpp)) throw new Error('arduino-cli generated sketch cpp missing');
const norm = (t) => t.split('\n').filter((l) => !/^\s*#line\b/.test(l)).map((l) => l.trim()).filter(Boolean);
const a = norm(fs.readFileSync(cliCpp, 'utf8')), b = norm(proc.cpp);
const common = a.filter((l) => b.includes(l)).length;

// 3. Compile both wrapped sources with clang; compare symbols and .text sizes.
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
const includes = ['-I', SKETCH];
for (const d of core.plan.includeDirs) {
  includes.push(d === 'include/system' ? '-isystem' : '-I', path.join(coreDir, d));
}
function clangCompile(src, out) {
  const argv = [];
  for (const x of core.plan.steps[0].argv) {
    if (x === '{{IN}}') argv.push(src);
    else if (x === '{{OUT}}') argv.push(out);
    else if (x === '{{DEFINES}}') argv.push(...splitArgs(core.plan.defines.join(' ')));
    else if (x === '{{INCLUDES}}') argv.push(...includes);
    else argv.push(x);
  }
  const r = spawnSync(CLANGXX, argv, { encoding: 'utf8' });
  return { status: r.status, stderr: (r.stderr || '').split('\n').filter(Boolean).slice(0, 8), argv };
}
const ourObj = path.join(BUILD, 'candidate/merged.o');
const oracleObj = path.join(BUILD, 'candidate/cli-generated.o');
const co = clangCompile(ourCpp, ourObj), cc = clangCompile(cliCpp, oracleObj);
const symOur = fs.existsSync(ourObj) ? syms(ourObj) : new Set();
const symCli = fs.existsSync(oracleObj) ? syms(oracleObj) : new Set();
const missing = [...symCli].filter((s) => !symOur.has(s));
const extra = [...symOur].filter((s) => !symCli.has(s));

// 4. Compile helper .cpp and link the candidate.
const utilObj = path.join(BUILD, 'candidate/util.o');
const util = clangCompile(path.join(SKETCH, 'util.cpp'), utilObj);
const elf = path.join(BUILD, 'candidate/app.elf'), hex = path.join(BUILD, 'candidate/app.hex');
const linkArgs = [];
for (const x of core.plan.steps[1].argv) {
  if (x === '{{LINK_SCRIPT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.script));
  else if (x === '{{CRT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.crt));
  else if (x === '{{OBJS}}') linkArgs.push(ourObj, utilObj);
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
const gccElf = path.join(BUILD, 'nolto/multifile.ino.elf');
const gccHex = path.join(BUILD, 'nolto/multifile.ino.hex');
const g = sizes(gccElf), c = link.status === 0 ? sizes(elf) : null;
const d = c ? {
  textBytes: c.text.size - g.text.size, textPct: pct(c.text.size, g.text.size),
  dataBytes: c.data.size - g.data.size, bssBytes: c.bss.size - g.bss.size,
  ramBytes: c.ram - g.ram, ramPct: pct(c.ram, g.ram),
  hexBytes: { gcc: fs.statSync(gccHex).size, clang: fs.statSync(hex).size },
  hexSha256: { gcc: sha(gccHex), clang: sha(hex) },
} : null;
const shapeMatch = co.status === 0 && cc.status === 0 && missing.length === 0 && extra.length === 0;
const l1 = !!(d && link.status === 0 && strong.length === 0 && d.textPct <= 25 && d.textPct >= -10 && Math.abs(d.ramPct) <= 10);

const report = {
  schema: 1, fqbn: 'arduino:avr:uno', flagsHash: core.meta.flagsHash,
  preprocessor: {
    tabs: proc.tabs, prototypes: proc.prototypes.map((p) => `${p.tab}:${p.line}: ${p.prototype}`),
    skippedAlreadyDeclared: proc.skippedAlreadyDeclared,
    limits: proc.note,
    cliGeneratedLines: a.length, ourLines: b.length, sharedNormalizedLines: common,
    honestDiff: { note: 'Normalized line overlap, NOT byte equality; #line directives and prototype placement differ by design.', shared: common, cliOnly: a.length - common, oursOnly: b.length - common },
  },
  oracle: {
    ourCompileExit: co.status, cliCompileExit: cc.status,
    ourSymbols: symOur.size, cliSymbols: symCli.size,
    missingSymbols: missing, extraSymbols: extra, shapeMatch,
    ourTextBytes: fs.existsSync(ourObj) ? sizes(ourObj).text.size : null,
    cliTextBytes: fs.existsSync(oracleObj) ? sizes(oracleObj).text.size : null,
  },
  helper: { compileExit: util.status, symbols: fs.existsSync(utilObj) ? [...syms(utilObj)] : [] },
  link: { exit: link.status, strongUnresolved: strong, weak: undef.filter((l) => /^\s*w\s/.test(l)), objcopyExit: objcopy?.status ?? null },
  gcc_noLTO: g, clang_candidate: c, deltas: d,
  l1: { verdict: l1 ? 'pass' : 'fail', band: '.text +25%/-10%, RAM ±10%' },
  commands: { clang: [CLANGXX, ...co.argv].join(' '), lld: [LLD23, ...linkArgs].join(' ') },
  l2: 'not_claimed (no engine)',
};
fs.writeFileSync(path.join(EVAL, 'multifile.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`tabs=${proc.tabs.join(',')} prototypes=${proc.prototypes.map((p) => p.name).join(',')}`);
console.log(`oracle shapeMatch=${shapeMatch} missing=${missing.length} extra=${extra.length}`);
console.log(`L1=${l1} text ${d?.textPct}% ram ${d?.ramPct}% strong=${strong.length}`);
console.log('wrote eval/m0/avr/multifile.json');
process.exit(l1 && shapeMatch ? 0 : 1);
