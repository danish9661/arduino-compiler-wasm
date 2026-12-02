#!/usr/bin/env node
// L1 seam for nano/mega/leonardo: clang sketch compiled with the harvested plan
// from that board's PUBLISHED pack, linked with lld against the pack's stripped
// GCC objects, compared to the real no-LTO GCC build. L2 is NOT claimed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack } from '../../../packs/pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const EVAL = path.join(ROOT, 'eval/m0/avr');
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CLANGXX = '/usr/bin/clang++';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const AVR_NM = path.join(GCCH, 'bin/avr-nm');
const LLD23 = '/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld';
const SKETCH = path.join(EVAL, 'sketch');
const BUILD = path.join(EVAL, 'build/seam-other-boards');
const BOARDS = ['arduino:avr:nano:cpu=atmega328old', 'arduino:avr:mega:cpu=atmega2560', 'arduino:avr:leonardo'];
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });

const run = (cmd, args, cwd = ROOT) => spawnSync(cmd, args, { cwd, encoding: 'utf8' });
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function splitArgs(s) {
  const out = []; let cur = '', quote = null;
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = null; else cur += ch; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
function sizes(elf) {
  const r = spawnSync(AVR_SIZE, ['-A', elf], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`avr-size failed: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\.(\S+)\s+(\d+)\s+(\d+)/);
    if (m && ['text', 'data', 'bss'].includes(m[1])) out[m[1]] = { size: +m[2], addr: +m[3] };
  }
  out.ram = (out.data?.size || 0) + (out.bss?.size || 0);
  return out;
}
const pct = (a, b) => b ? +(((a - b) / b) * 100).toFixed(2) : null;

const report = {
  schema: 1, family: 'avr', fqbnSet: BOARDS,
  toolchain: { clang: '21.1.8', lld: LLD23, objcopy: OBJCOPY },
  note: 'L1 build evidence only. No engine, no serial/telemetry: L2 is NOT claimed.',
  boards: {},
};

for (const fqbn of BOARDS) {
  const slug = fqbn.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  const dir = path.join(BUILD, slug);
  fs.mkdirSync(dir, { recursive: true });

  // 1. Take the published pack for this board (canonical serializer output).
  const packRoot = path.join(ROOT, 'dist/packs/cores/avr/1.8.8', slug);
  const hashDirs = fs.existsSync(packRoot) ? fs.readdirSync(packRoot).filter((h) => fs.existsSync(path.join(packRoot, h, 'pack.tar.br'))) : [];
  if (!hashDirs.length) { report.boards[slug] = { fqbn, error: 'no published pack' }; continue; }
  const packPath = path.join(packRoot, hashDirs[0], 'pack.tar.br');
  const unpacked = deserializePack(fs.readFileSync(packPath));
  const { meta, plan } = unpacked;
  const packDir = path.join(dir, 'pack');
  for (const [name, buf] of Object.entries(unpacked.files)) {
    const p = path.join(packDir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buf);
  }

  // 2. Real no-LTO GCC reference, using the EXACT properties harvested in meta.cliArgs.
  const props = [];
  for (let i = 0; i < meta.cliArgs.length; i++) {
    if (meta.cliArgs[i] === '--build-property') props.push(['--build-property', meta.cliArgs[++i]]);
  }
  const gccArgs = ['compile', '-b', fqbn, SKETCH, '--build-path', path.join(dir, 'nolto'), ...props.flat()];
  const gcc = run(CLI, gccArgs);
  const noltoElf = path.join(dir, 'nolto/sketch.ino.elf');
  if (gcc.status !== 0 || !fs.existsSync(noltoElf)) {
    report.boards[slug] = { fqbn, error: 'no-LTO GCC build failed', stderr: (gcc.stderr || '').split('\n').slice(0, 6) };
    continue;
  }

  // 3. Expansion of the pack plan placeholders (the only CI -> browser contract).
  const includes = [];
  for (const d of plan.includeDirs) {
    includes.push(d === 'include/system' ? '-isystem' : '-I');
    includes.push(path.join(packDir, d));
  }
  const src = path.join(dir, 'nolto/sketch/sketch.ino.cpp');
  const sketchObj = path.join(dir, 'sketch.o');
  const clangArgv = [];
  for (const a of plan.steps[0].argv) {
    if (a === '{{IN}}') clangArgv.push(src);
    else if (a === '{{OUT}}') clangArgv.push(sketchObj);
    else if (a === '{{DEFINES}}') clangArgv.push(...splitArgs(plan.defines.join(' ')));
    else if (a === '{{INCLUDES}}') clangArgv.push(...includes);
    else clangArgv.push(a);
  }
  const clang = spawnSync(CLANGXX, clangArgv, { encoding: 'utf8' });
  if (clang.status !== 0 || !fs.existsSync(sketchObj)) {
    report.boards[slug] = { fqbn, error: 'clang compile failed', stderr: (clang.stderr || '').split('\n').slice(0, 8), clangArgv };
    continue;
  }

  // 4. lld link with the pack's transformed script + stripped objects/libs.
  const elf = path.join(dir, 'sketch.elf'), hex = path.join(dir, 'sketch.hex');
  const expand = (a) => {
    if (a === '{{LINK_SCRIPT}}') return path.join(packDir, plan.artifacts.script);
    if (a === '{{CRT}}') return path.join(packDir, plan.artifacts.crt);
    if (a === '{{OBJS}}') return sketchObj;
    if (a === '{{CORE}}') return path.join(packDir, plan.artifacts.core);
    if (a === '{{LIBS}}') return plan.artifacts.libs.map((l) => path.join(packDir, l)).join(' ');
    if (a === '{{OUT}}') return elf;
    return a;
  };
  // LIBS expands to several paths inside ONE placeholder; split it explicitly.
  const linkArgs = [];
  for (const a of plan.steps[1].argv) {
    if (a === '{{LIBS}}') linkArgs.push(...plan.artifacts.libs.map((l) => path.join(packDir, l)));
    else linkArgs.push(expand(a));
  }
  const link = spawnSync(LLD23, linkArgs, { encoding: 'utf8' });
  const nm = fs.existsSync(elf) ? spawnSync(AVR_NM, ['-u', elf], { encoding: 'utf8' }) : null;
  const undef = nm ? nm.stdout.split('\n').filter(Boolean) : [];
  const strong = undef.filter((l) => !/^\s*w\s/.test(l));
  const objcopy = link.status === 0 ? spawnSync(OBJCOPY, ['-O', 'ihex', elf, hex], { encoding: 'utf8' }) : null;

  const gccS = sizes(noltoElf);
  const candS = link.status === 0 ? sizes(elf) : null;
  const d = candS ? {
    textBytes: candS.text.size - gccS.text.size, textPct: pct(candS.text.size, gccS.text.size),
    dataBytes: candS.data.size - gccS.data.size, bssBytes: candS.bss.size - gccS.bss.size,
    ramBytes: candS.ram - gccS.ram, ramPct: pct(candS.ram, gccS.ram),
  } : null;
  // plan §9.1 L1 bands: .text within +25%/-10%, RAM within ±10%.
  const inBand = !!(d && d.textPct <= 25 && d.textPct >= -10 && Math.abs(d.ramPct) <= 10);
  const ok = link.status === 0 && strong.length === 0 && inBand && objcopy?.status === 0;

  report.boards[slug] = {
    fqbn, packPath: path.relative(ROOT, packPath), flagsHash: meta.flagsHash,
    mcu: plan.mcu, script: plan.artifacts.script,
    commands: {
      gcc: gccArgs.join(' '), clang: [CLANGXX, ...clangArgv].join(' '),
      lld: [LLD23, ...linkArgs].join(' '),
      objcopy: objcopy ? [OBJCOPY, '-O', 'ihex', elf, hex].join(' ') : null,
    },
    clangCompileExit: clang.status, linkExit: link.status, objcopyExit: objcopy?.status ?? null,
    linkStderr: (link.stderr || '').split('\n').filter(Boolean).slice(0, 8),
    unresolved: { total: undef.length, strong, weak: undef.filter((l) => /^\s*w\s/.test(l)) },
    gcc_noLTO: gccS, clang_candidate: candS, deltas: d,
    l1Band: inBand, l1Seam: ok,
    candidateHex: objcopy?.status === 0 ? path.relative(ROOT, hex) : null,
    candidateHexSha256: objcopy?.status === 0 ? sha(hex) : null,
  };
  console.log(`${slug.padEnd(38)} gcc=${gcc.status} clang=${clang.status} lld=${link.status} strong=${strong.length} text=${d?.textPct}% ram=${d?.ramPct}% L1=${ok}`);
}
report.verdict = Object.values(report.boards).every((b) => b.l1Seam === true)
  ? 'all three L1 seams pass' : 'one or more seams failed — see per-board errors';
report.l2 = 'not_claimed (no engine, no serial/telemetry)';
fs.writeFileSync(path.join(EVAL, 'seam-other-boards.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report.verdict);
console.log('wrote eval/m0/avr/seam-other-boards.json');
process.exit(Object.values(report.boards).every((b) => b.l1Seam === true) ? 0 : 1);
