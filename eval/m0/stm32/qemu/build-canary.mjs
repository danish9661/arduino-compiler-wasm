#!/usr/bin/env node
// Rebuild the QEMU-only canary with OUR compiler path (harvested clang argv +
// harvested ld.lld argv, same core objects/syslibs/linker script as the F411
// candidate). NATIVE proof only; never writes a verdict and never claims L2.
//
//   node eval/m0/stm32/qemu/build-canary.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HARVEST = path.resolve(HERE, '../f411/build/harvest');
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const must = (c, m) => { if (!c) throw new Error(m); };

const src = path.join(HERE, 'canary.cpp');
const obj = path.join(HERE, 'canary.o');
const elf = path.join(HERE, 'qemu-canary.elf');
const clangArgv = JSON.parse(fs.readFileSync(path.join(HARVEST, 'clang-argv.json'), 'utf8')).argv;
const lldArgv = JSON.parse(fs.readFileSync(path.join(HARVEST, 'lld-argv.json'), 'utf8'));

function substitute(argv) {
  return argv.map(a => a
    .replaceAll('/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/f411/build/reference/sketch/sketch.ino.cpp', src)
    .replaceAll('/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/f411/build/candidate/sketch.o', obj)
    .replaceAll('/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/f411/build/candidate/app.map', path.join(HERE, 'qemu-canary.map'))
    .replaceAll('/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/f411/build/candidate/app.elf', elf));
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  must(r.status === 0, `${cmd} failed (${r.status}):\n${(r.stdout || '') + (r.stderr || '')}`);
  return (r.stdout || '') + (r.stderr || '');
}

const cArgv = substitute(clangArgv);
const cLog = run(cArgv[0], cArgv.slice(1));
must(fs.existsSync(obj), 'clang produced no object');
const lArgv = substitute(lldArgv);
const lLog = run(LLD, lArgv);
must(fs.existsSync(elf), 'ld.lld produced no ELF');

const evidence = {
  schema: 1,
  banner: 'QEMU-ONLY CANARY — NOT the unmodified F411RE firmware — NO L2 claim',
  source: sha(src),
  sourceBytes: fs.statSync(src).size,
  clang: cArgv[0],
  lld: LLD,
  clangLogBytes: Buffer.byteLength(cLog),
  lldLogBytes: Buffer.byteLength(lLog),
  harvestedPlan: path.relative(HERE, path.join(HARVEST, 'plan.json')),
  elf: 'qemu-canary.elf',
  elfBytes: fs.statSync(elf).size,
  elfSha256: sha(elf),
  objectSha256: sha(obj),
  note: 'SystemClock_Config is overridden by the sketch (WEAK in the real core) to match QEMU fixed 168 MHz SYSCLK; exact-FQBN firmware still fails — see blocker.json',
};
fs.writeFileSync(path.join(HERE, 'build.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(`canary: ${evidence.elf} sha256=${evidence.elfSha256} bytes=${evidence.elfBytes}`);
