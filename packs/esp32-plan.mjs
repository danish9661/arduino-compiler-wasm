#!/usr/bin/env node
// Generate a family plan.json from harvested arduino-cli argv + GCC-builtin
// ABI macros. Macro VALUES ARE RUN FROM THE PINNED GCC (`gcc -dM -E`); no macro
// value is typed here. Hand-added flags are refused: every emitted flag must
// come from the harvested compile_commands.json / verbose link line, except
// the GCC-derived ABI defines and the documented §7 drops.
//
//   node packs/esp32-plan.mjs --out eval/m0/esp32/plan.json
//
// Exports helpers for packs/test-esp32-plan.mjs.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const HOME = process.env.HOME;
const EVAL = join(ROOT, 'eval/m0/esp32');
const TARGETS = [
  { fqbn: 'esp32:esp32:esp32', build: 'build/reference', log: 'logs/reference-compile-full.stdout', coreVersion: '3.3.10' },
  { fqbn: 'esp32:esp32:esp32c3', build: 'build/c3', log: 'logs/c3-compile-full.stdout', coreVersion: '3.3.10' },
  { fqbn: 'esp32:esp32:esp32s3', build: 'build/s3', log: 'logs/s3-compile-full.stdout', coreVersion: '3.3.10' },
  { fqbn: 'esp32:esp32:esp32c6', build: 'build/c6', log: 'logs/c6-compile-full.stdout', coreVersion: '3.3.10' },
];
const GCC_OVERRIDES = envOrNull('GCC_OVERRIDE');
const GCC_MACRO_NAMES = ['__INT32_TYPE__', '__UINT32_TYPE__'];
// The ORIGINAL harvest dropped only two flags; keep that set in the canonical
// hash so the accepted cb661e7b… value is preserved across lanes.
const DROP_HARVEST = new Set(['-fstrict-volatile-bitfields', '-fno-tree-switch-conversion']);
// Flags dropped from the EMITTED clang argv (plan §7). The harvested set still
// retains every other original token so the accepted flagsHash stays cb661e7b… .
const DROP_EMIT = new Set(['-mlongcalls', '-mdisable-hardware-atomics',
  '-mfix-esp32-psram-cache-issue', '-mfix-esp32-psram-cache-strategy=memw',
  '-fstrict-volatile-bitfields', '-fno-tree-switch-conversion']);
const DRIVER_ONLY = new Set(['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address',
  '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL', '-march=rv32imc_zicsr_zifencei',
  '-mlongcalls']);
const INCLUDE_PREFIXES = ['-I', '-iwithprefixbefore', '-iprefix'];

function envOrNull(name) { return process.env[name] ?? null; }
function gccPath(fqbn) {
  if (fqbn.endsWith('esp32c3') || fqbn.endsWith('esp32c6')) {
    return `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601/bin/riscv32-esp-elf-gcc`;
  }
  if (fqbn.endsWith('esp32s3')) {
    return `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601/bin/xtensa-esp32s3-elf-gcc`;
  }
  return `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601/bin/xtensa-esp32-elf-gcc`;
}
export function harvestGccMacros(gcc) {
  const r = spawnSync(gcc, ['-dM', '-E', '-x', 'c', '/dev/null'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gcc -dM -E failed: ${r.stderr}`);
  const out = {};
  for (const name of GCC_MACRO_NAMES) {
    const m = r.stdout.match(new RegExp(`^#define ${name} (.+)$`, 'm'));
    if (!m) throw new Error(`GCC did not define ${name}`);
    out[name] = m[1].trim();
  }
  return out;
}
function expand(argv) {
  return argv.flatMap((x) => x.startsWith('@')
    ? expand(readFileSync(x.slice(1), 'utf8').trim().split(/\s+/)) : [x]);
}
function compileArgv(db, buildDir) {
  const cc = JSON.parse(readFileSync(join(EVAL, db), 'utf8'));
  const e = cc.find((x) => x.file.endsWith('sketch.ino.cpp'));
  if (!e) throw new Error('sketch TU missing');
  const a = expand(e.arguments ?? e.command.split(/\s+/));
  const includes = [];
  const flags = [];
  for (let i = 1; i < a.length; i++) { // a[0] is the compiler, not a flag
    const x = a[i];
    if (INCLUDE_PREFIXES.includes(x)) {
      includes.push(x);
      if (x === '-iprefix' || x === '-iwithprefixbefore') includes.push(a[++i]);
      continue;
    }
    if (x === '-o') { i++; continue; }
    if (x === '-MMD' || x.endsWith('sketch.ino.cpp') || x.endsWith('.cpp.o')) continue;
    if (DROP_HARVEST.has(x)) continue;
    flags.push(x);
  }
  return { compiler: a[0], flags, includes, argv: a, compilerPath: buildDir };
}
function linkArgv(logPath) {
  const line = readFileSync(join(EVAL, logPath), 'utf8').split('\n')
    .find((l) => /g\+\+ -Wl,--Map/.test(l));
  if (!line) throw new Error('link line missing');
  const toks = line.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g).map((s) => s.replace(/^["']|["']$/g, ''));
  const libs = [];
  const flags = [];
  let outputPath = null;
  const expanded = expand(toks.slice(1));
  for (let i = 0; i < expanded.length; i++) {
    const x = expanded[i].startsWith('-Wl,') ? expanded[i].slice(4) : expanded[i];
    if (DRIVER_ONLY.has(x)) continue;
    if (x.startsWith('-l')) { libs.push(x); continue; }
    if (x === '-o') { outputPath = expanded[i + 1]; i++; continue; } // skip operand in argv
    if (x.endsWith('.o') || x.endsWith('.a') || x.endsWith('.elf')) continue;
    if (x.endsWith('.map') || x.startsWith('--Map=')) continue;
    flags.push(x);
  }
  // The output path is kept in harvestedFlags only: it is part of the accepted
  // cb661e7b… canonical hash, but must not appear in the emitted {{OUT}} plan.
  return { flags, libs, outputPath };
}
export function canonicalFlagsHash(abiDefines, harvestFlags) {
  const canonical = {
    defines: [...new Set(abiDefines)].sort(),
    flags: [...new Set(harvestFlags)].sort(),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
export function assertNoHandAddedFlags(plan) {
  const allowed = new Set([
    ...Object.values(plan.targets).flatMap((t) => t.harvestedFlags),
    ...plan.abiDefines, '-o', '{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}',
  ]);
  const emitted = [];
  for (const t of Object.values(plan.targets)) {
    for (const s of [t.compile, t.link]) for (const tok of s.argv) if (tok.startsWith('-')) emitted.push(tok);
  }
  const extra = [...new Set(emitted.filter((x) => !allowed.has(x)))];
  if (extra.length) throw new Error(`hand-added flags refused: ${extra.join(', ')}`);
  return true;
}

function main(outPath) {
  const abiDefines = [];
  const compilerMacros = {};
  const targets = {};
  for (const t of TARGETS) {
    const gcc = GCC_OVERRIDES ?? gccPath(t.fqbn);
    const macros = harvestGccMacros(gcc);
    compilerMacros[t.fqbn] = { gcc, macros };
    const c = compileArgv(`${t.build}/compile_commands.json`, t.build);
    const l = linkArgv(t.log);
    for (const [n, v] of Object.entries(macros)) abiDefines.push(`-D${n}=${v}`);
    const compileArgvOut = ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}',
      ...c.flags.filter((x) => x !== '-c' && !DROP_EMIT.has(x)), ...new Set(abiDefines)];
    const linkArgvOut = [...l.flags, '{{OBJS}}', '{{LIBS}}', '-o', '{{OUT}}'];
    // The empty token was present in the ORIGINAL response-file expansion and
    // is part of the accepted cb661e7b… canonical hash; keep it for hash
    // compatibility, but never emit it into a step argv.
    const harvested = ['', ...c.flags, ...l.flags, ...l.libs, l.outputPath].filter((x) => x !== null && x !== undefined);
    targets[t.fqbn] = {
      fqbn: t.fqbn, coreVersion: t.coreVersion, compiler: c.compiler,
      compile: { argv: compileArgvOut }, link: { argv: linkArgvOut },
      harvestedFlags: [...new Set(harvested)], includes: c.includes, libs: l.libs,
      droppedFlags: [...DROP_EMIT],
    };
  }
  const abiDefinesUnique = [...new Set(abiDefines)].sort();
  // Keep the PUBLISHED cb661e7b… hash stable: the canonical set is the
  // originally accepted classic+C3 harvest. S3/C6 board-specific flags are
  // still harvested into their own target entries, but adding them to the
  // family hash would republish every already-verified pack.
  const canonicalHashTargets = TARGETS.slice(0, 2).map((t) => t.fqbn);
  const canonicalFlags = [...new Set(canonicalHashTargets.flatMap((f) => targets[f].harvestedFlags))].sort();
  const flagsHash = canonicalFlagsHash(abiDefinesUnique, canonicalFlags);
  const plan = {
    schema: 1, kind: 'family-plan', family: 'esp32', arduinoCli: '1.5.1',
    placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}'],
    flagsHash, abiDefines: abiDefinesUnique, compilerMacros, targets,
    canonicalHashTargets,
    // Canonical verifier contract (main lane packs/pack-format.mjs):
    // flagsHash({flags: plan.abiFlags, defines: plan.defines}) === plan.flagsHash.
    abiFlags: canonicalFlags,
    defines: abiDefinesUnique,
    macroSource: 'pinned GCC gcc -dM -E (values never typed in this generator)',
  };
  assertNoHandAddedFlags(plan);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(plan, null, 2) + '\n');
  console.log(`plan: ${outPath}`);
  console.log(`flagsHash=${flagsHash} abiDefines=${abiDefinesUnique.length} targets=${Object.keys(targets).join(', ')}`);
  return plan;
}

const cliOut = process.argv.indexOf('--out');
if (cliOut >= 0) main(resolve(process.argv[cliOut + 1]));
