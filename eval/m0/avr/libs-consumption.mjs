#!/usr/bin/env node
// Consume each LIBRARY PACK with the UNO CORE PACK: compile the canary sketch
// against pack headers + GCC-built library objects, link with lld, compare to the
// real no-LTO GCC reference. L1 build evidence only; no L2, no ready flag.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack, verifyPackFile } from '../../../packs/pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const EVAL = path.join(ROOT, 'eval/m0/avr');
const CLI = '/home/danish1075/bin/arduino-cli';
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CLANGXX = '/usr/bin/clang++';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const AVR_NM = path.join(GCCH, 'bin/avr-nm');
const LLD23 = '/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld';
const BUILD = path.join(EVAL, 'build/libs-consumption');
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

// Published core pack is the authority for flags and the link plan.
const coreRoot = path.join(ROOT, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHash = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
const coreBuf = fs.readFileSync(path.join(coreRoot, coreHash, 'pack.tar.br'));
const core = deserializePack(coreBuf);
const coreDir = path.join(BUILD, 'core-pack');
unpack(coreBuf, coreDir);
const coreProps = [];
for (let i = 0; i < core.meta.cliArgs.length; i++)
  if (core.meta.cliArgs[i] === '--build-property') coreProps.push(['--build-property', core.meta.cliArgs[++i]]);

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/packs/lib.manifest.json'), 'utf8'));
const report = {
  schema: 1, family: 'avr', fqbn: 'arduino:avr:uno', coreFlagsHash: core.meta.flagsHash,
  toolchain: { clang: CLANGXX, lld: LLD23, objcopy: OBJCOPY },
  note: 'L1 build evidence only. No engine, no serial/telemetry: L2 NOT claimed; no ready flag.',
  libraries: {},
};

for (const lib of manifest.libraries) {
  const name = lib.library;
  const libPackPath = path.join(ROOT, lib.packPath);
  const verified = verifyPackFile(libPackPath);
  if (!verified.ok) { report.libraries[name] = { error: 'pack verification failed', errors: verified.errors }; continue; }
  const libPackBuf = fs.readFileSync(libPackPath);
  const lp = deserializePack(libPackBuf);
  const libDir = path.join(BUILD, name, 'lib-pack');
  unpack(libPackBuf, libDir);

  // 1. Real no-LTO GCC reference from the same canary sketch.
  const sketch = path.join(ROOT, `eval/m0/avr/probe-libs/${name}/${name}.ino`);
  const buildDir = path.join(BUILD, name, 'gcc');
  fs.mkdirSync(buildDir, { recursive: true });
  const gccArgs = ['compile', '-b', 'arduino:avr:uno', sketch, '--build-path', buildDir, ...coreProps.flat()];
  const gcc = spawnSync(CLI, gccArgs, { encoding: 'utf8' });
  const inoBase = path.basename(sketch, '.ino');
  const gccElf = path.join(buildDir, `${inoBase}.ino.elf`);
  if (gcc.status !== 0 || !fs.existsSync(gccElf)) {
    report.libraries[name] = { error: 'GCC reference build failed', stderr: (gcc.stderr || '').split('\n').slice(0, 6) };
    continue;
  }

  // 2. clang sketch: core includes first, then library headers (pack contract).
  const d = path.join(BUILD, name);
  const includes = [];
  for (const inc of core.plan.includeDirs) {
    includes.push(inc === 'include/system' ? '-isystem' : '-I');
    includes.push(path.join(coreDir, inc));
  }
  includes.push('-I', path.join(libDir, lp.plan.artifacts.headers));
  const src = path.join(buildDir, 'sketch', `${inoBase}.ino.cpp`);
  const obj = path.join(d, 'sketch.o');
  const clangArgv = [];
  for (const a of core.plan.steps[0].argv) {
    if (a === '{{IN}}') clangArgv.push(src);
    else if (a === '{{OUT}}') clangArgv.push(obj);
    else if (a === '{{DEFINES}}') clangArgv.push(...splitArgs(core.plan.defines.join(' ')));
    else if (a === '{{INCLUDES}}') clangArgv.push(...includes);
    else clangArgv.push(a);
  }
  const clang = spawnSync(CLANGXX, clangArgv, { encoding: 'utf8' });
  if (clang.status !== 0 || !fs.existsSync(obj)) {
    report.libraries[name] = { error: 'clang compile failed', stderr: (clang.stderr || '').split('\n').slice(0, 8) };
    continue;
  }

  // 3. lld link: sketch + pack objects + core pack core.a/libs.
  const elf = path.join(d, 'sketch.elf'), hex = path.join(d, 'sketch.hex');
  const linkArgs = [], objs = [obj, ...lp.plan.artifacts.objects.map((o) => path.join(libDir, o))];
  for (const a of core.plan.steps[1].argv) {
    if (a === '{{LINK_SCRIPT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.script));
    else if (a === '{{CRT}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.crt));
    else if (a === '{{OBJS}}') linkArgs.push(...objs);
    else if (a === '{{CORE}}') linkArgs.push(path.join(coreDir, core.plan.artifacts.core));
    else if (a === '{{LIBS}}') linkArgs.push(...core.plan.artifacts.libs.map((l) => path.join(coreDir, l)));
    else if (a === '{{OUT}}') linkArgs.push(elf);
    else linkArgs.push(a);
  }
  const link = spawnSync(LLD23, linkArgs, { encoding: 'utf8' });
  const nm = fs.existsSync(elf) ? spawnSync(AVR_NM, ['-u', elf], { encoding: 'utf8' }) : null;
  const undef = nm ? nm.stdout.split('\n').filter(Boolean) : [];
  const strong = undef.filter((l) => !/^\s*w\s/.test(l));
  const objcopy = link.status === 0 ? spawnSync(OBJCOPY, ['-O', 'ihex', elf, hex], { encoding: 'utf8' }) : null;
  const g = sizes(gccElf), c = link.status === 0 ? sizes(elf) : null;
  const deltas = c ? {
    textBytes: c.text.size - g.text.size, textPct: pct(c.text.size, g.text.size),
    dataBytes: c.data.size - g.data.size, bssBytes: c.bss.size - g.bss.size,
    ramBytes: c.ram - g.ram, ramPct: pct(c.ram, g.ram),
  } : null;
  const inBand = !!(deltas && deltas.textPct <= 25 && deltas.textPct >= -10 && Math.abs(deltas.ramPct) <= 10);
  const ok = link.status === 0 && strong.length === 0 && objcopy?.status === 0 && inBand;
  report.libraries[name] = {
    library: name, version: lib.version, packPath: lib.packPath, packSha256: sha(libPackPath),
    packVerified: verified.ok, flagsHash: lib.flagsHash, headerOnly: lib.headerOnly,
    objects: lib.objects,
    commands: {
      gcc: gccArgs.join(' '), clang: [CLANGXX, ...clangArgv].join(' '),
      lld: [LLD23, ...linkArgs].join(' '),
      objcopy: objcopy ? [OBJCOPY, '-O', 'ihex', elf, hex].join(' ') : null,
    },
    gccReference: g, clangCandidate: c, deltas,
    unresolved: { total: undef.length, strong, weak: undef.filter((l) => /^\s*w\s/.test(l)) },
    linkExit: link.status, objcopyExit: objcopy?.status ?? null,
    linkStderr: (link.stderr || '').split('\n').filter(Boolean).slice(0, 6),
    l1Band: inBand, l1Seam: ok,
    candidateHex: objcopy?.status === 0 ? path.relative(ROOT, hex) : null,
    candidateHexSha256: objcopy?.status === 0 ? sha(hex) : null,
  };
  console.log(`${name.padEnd(15)} gcc=${gcc.status} clang=${clang.status} lld=${link.status} strong=${strong.length} text=${deltas?.textPct}% ram=${deltas?.ramPct}% L1=${ok}`);
}
report.verdict = Object.values(report.libraries).every((v) => v.l1Seam === true)
  ? 'all five library packs consumed at L1' : 'one or more library seams failed — see entries';
fs.writeFileSync(path.join(EVAL, 'libs.json'), JSON.stringify(report, null, 2) + '\n');
console.log(report.verdict);
console.log('wrote eval/m0/avr/libs.json');
process.exit(Object.values(report.libraries).every((v) => v.l1Seam === true) ? 0 : 1);
