#!/usr/bin/env node
// Test the R8 INT32_TYPE__ hypothesis with values taken from the pinned GCC's
// `gcc -dM -E` output (never hand-invented), then rerun the exact reference-order
// C3 link with that object. No L1/L2 claim.
//
//   node packs/esp32-abi-test.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const home = process.env.HOME;
const gcc = `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601/bin/riscv32-esp-elf-gcc`;
const rv = `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601/riscv32-esp-elf`;
const cli = (p, args, opts = {}) => spawnSync(p, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });

// 1. Source the exact macro values from GCC's preprocessor output.
const macrosRaw = cli(gcc, ['-dM', '-E', '-x', 'c', '/dev/null']);
if (macrosRaw.status !== 0) throw new Error(`gcc -dM -E failed: ${macrosRaw.stderr}`);
const getMacro = (name) => {
  const m = macrosRaw.stdout.match(new RegExp(`^#define ${name} (.+)$`, 'm'));
  if (!m) throw new Error(`GCC did not define ${name}`);
  return m[1].trim();
};
const defs = {
  __INT32_TYPE__: getMacro('__INT32_TYPE__'),
  __UINT32_TYPE__: getMacro('__UINT32_TYPE__'),
};
console.log(`GCC macro values: __INT32_TYPE__=${defs.__INT32_TYPE__} | __UINT32_TYPE__=${defs.__UINT32_TYPE__}`);

// 2. Recompile the canary with those values overridden on clang.
const a = JSON.parse(readFileSync(join(evalDir, 'toolchain-probes/sketch-c3.argv.json'), 'utf8'));
const drop = new Set(['-fstrict-volatile-bitfields', '-fno-tree-switch-conversion']);
let argv = a.argv.slice(1)
  .filter((x) => x !== '-MMD' && x !== '-o' && x !== a.argv.at(-1) && !drop.has(x));
const extra = [
  '-target', 'riscv32-unknown-elf',
  `--sysroot=${rv}`,
  `-isystem`, `${rv}/include/c++/14.2.0`,
  `-isystem`, `${rv}/include/c++/14.2.0/riscv32-esp-elf`,
  `-D__INT32_TYPE__=${defs.__INT32_TYPE__}`,
  `-D__UINT32_TYPE__=${defs.__UINT32_TYPE__}`,
];
argv = [...extra, ...argv, '-o', 'toolchain-probes/sketch-c3-int32.o'];
const objPath = join(evalDir, 'toolchain-probes/sketch-c3-int32.o');
const compile = cli('/usr/bin/clang++', argv, { cwd: evalDir });
writeFileSync(join(evalDir, 'toolchain-probes/clang-c3-int32.log'),
  `$ clang++ ${argv.map((x) => JSON.stringify(x)).join(' ')}\n[exit ${compile.status}]\n${compile.stdout || ''}${compile.stderr || ''}`);
console.log(`clang compile exit=${compile.status}`);
if (compile.status !== 0) {
  console.log((compile.stderr || '').split('\n').filter((l) => l.includes('error:')).slice(0, 5).join('\n'));
  process.exit(1);
}

// 3. Compare the mangled HardwareSerial::begin symbol with the GCC core.
const nm = (f) => cli('/usr/bin/llvm-nm', [f], { cwd: evalDir }).stdout || '';
const symOld = nm('toolchain-probes/sketch-c3.o').split('\n').find((l) => l.includes('HardwareSerial') && l.includes('begin'))?.trim() ?? '(none)';
const symNew = nm('toolchain-probes/sketch-c3-int32.o').split('\n').find((l) => l.includes('HardwareSerial') && l.includes('begin'))?.trim() ?? '(none)';
const symCore = nm('build/c3/core/core.a').split('\n').find((l) => l.includes('HardwareSerial') && l.includes('begin'))?.trim() ?? '(none)';
console.log(`old sketch: ${symOld}`);
console.log(`new sketch: ${symNew}`);
console.log(`GCC core  : ${symCore}`);
const symbolMatches = symNew.includes(symCore.replace(/^[0-9a-f]+\s+\S\s+/, '').trim());

// 4. Rerun the exact reference-order link with the new object.
const env = { ...process.env, SKETCH_OBJ: 'toolchain-probes/sketch-c3-int32.o', LINK_LOG: 'c3-reference-order-int32.log' };
const link = cli(process.execPath, [join(root, 'packs/esp32-link-recipe.mjs')], { cwd: root, env });
console.log(link.stdout || '');
const log = readFileSync(join(evalDir, 'link-lld/c3-reference-order-int32.log'), 'utf8');
const errors = [...new Set(log.split('\n').filter((l) => l.startsWith('ld.lld: error:')))];
const beginUnresolved = errors.some((l) => l.includes('HardwareSerial::begin'));
console.log(`int32 hypothesis: symbol_matches=${symbolMatches} begin_unresolved=${beginUnresolved}`);
console.log(`remaining unique errors=${errors.length}`);
for (const e of errors) console.log(`  ${e}`);
