#!/usr/bin/env node
// Tests for packs/esp32-plan.mjs:
//  1. macro values come from pinned GCC `gcc -dM -E`, never typed in the generator;
//  2. flagsHash changes when a harvested macro changes;
//  3. hand-added flags are refused;
//  4. the emitted plan defines reproduce the C3 HardwareSerial::begin symbol match.
//   node packs/test-esp32-plan.mjs

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { harvestGccMacros, canonicalFlagsHash, assertNoHandAddedFlags } from './esp32-plan.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const home = process.env.HOME;
const tmp = join(evalDir, 'plan-tests');
mkdirSync(tmp, { recursive: true });
const planPath = join(evalDir, 'plan.json');
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const c3 = plan.targets['esp32:esp32:esp32c3'];
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

// 1. Values must be harvested, not hand-typed in the generator.
const rv = `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601`;
const gccMacros = harvestGccMacros(`${rv}/bin/riscv32-esp-elf-gcc`);
const expected = Object.entries(gccMacros).map(([k, v]) => `-D${k}=${v}`).sort();
check(JSON.stringify(plan.abiDefines) === JSON.stringify(expected),
  'plan ABI defines equal pinned GCC -dM -E values', expected.join(' '));
const source = readFileSync(join(root, 'packs/esp32-plan.mjs'), 'utf8');
const typed = Object.values(gccMacros).filter((v) => source.includes(`'${v}'`) || source.includes(`"${v}"`));
check(typed.length === 0, 'generator source contains no hand-typed macro values', `found: ${typed.join(', ') || 'none'}`);

// 2. A changed harvested macro changes flagsHash.
const mutated = plan.abiDefines.map((d) => d.replace('=long int', '=short int'));
const mutatedHash = canonicalFlagsHash(mutated, c3.harvestedFlags);
check(mutatedHash !== plan.flagsHash && mutated.join(' ') !== plan.abiDefines.join(' '),
  'changing a harvested macro changes flagsHash', `${plan.flagsHash} -> ${mutatedHash}`);

// 3. Hand-added flags are refused.
const bad = JSON.parse(JSON.stringify(plan));
bad.targets['esp32:esp32:esp32c3'].compile.argv.push('-fno-exceptions-HAND_ADDED');
let refused = false;
try { assertNoHandAddedFlags(bad); } catch (e) { refused = /hand-added flags refused/.test(e.message); }
check(refused, 'hand-added flag refused');

// 4. Placeholders present in both steps.
for (const ph of plan.placeholders) {
  const inCompile = c3.compile.argv.includes(ph);
  const inLink = c3.link.argv.includes(ph);
  check(inCompile || inLink, `placeholder ${ph} used`, `compile=${inCompile} link=${inLink}`);
}

// 5. Compile with the plan's emitted defines and verify the C3 symbol match.
const sysroot = `${rv}/riscv32-esp-elf`;
const argv = ['-target', 'riscv32-unknown-elf', `--sysroot=${sysroot}`,
  '-isystem', `${sysroot}/include/c++/14.2.0`,
  '-isystem', `${sysroot}/include/c++/14.2.0/riscv32-esp-elf`];
const outObj = join(tmp, 'sketch-from-plan.o');
for (const tok of c3.compile.argv) {
  if (tok === '{{IN}}') argv.push(join(evalDir, 'build/c3/sketch/sketch.ino.cpp'));
  else if (tok === '{{OUT}}') argv.push(outObj);
  else if (tok === '{{INCLUDES}}') argv.push(...c3.includes);
  else argv.push(tok);
}
const comp = spawnSync('/usr/bin/clang++', argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
check(comp.status === 0, 'clang compile using plan argv',
  `exit=${comp.status}${(comp.stderr || '').split('\n').filter((l) => l.includes('error:')).slice(0, 3).join(' | ')}`);
if (comp.status === 0) {
  const nm = (args) => spawnSync('/usr/bin/llvm-nm', args, { encoding: 'utf8' }).stdout || '';
  const fromPlan = nm([outObj]).split('\n').find((l) => l.includes('HardwareSerial') && l.includes('begin'))?.trim() ?? '';
  const core = nm([join(evalDir, 'build/c3/core/core.a')]).split('\n').find((l) => l.includes('HardwareSerial') && l.includes('begin'))?.trim() ?? '';
  const name = (s) => s.split(/\s+/).at(-1);
  check(!!fromPlan && name(fromPlan) === name(core), 'plan defines reproduce GCC core symbol',
    `${name(fromPlan)} == ${name(core)}`);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} — plan: ${planPath}`);
process.exitCode = failures === 0 ? 0 : 1;
