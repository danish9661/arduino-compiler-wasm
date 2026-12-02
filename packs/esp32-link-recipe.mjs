#!/usr/bin/env node
// Reproduce the C3 mixed-toolchain link with NDK lld 19 + the PACK-LOCAL
// transformed scripts + ALL IDF/GCC archives in the exact reference order.
// Measured recipe; NOT an L1/L2 claim.
//
//   node packs/esp32-link-recipe.mjs
//
// Writes eval/m0/esp32/link-lld/c3-reference-order.{argv.json,log}.

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const home = process.env.HOME;
const lld = process.env.LLD ?? `${home}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const rv = `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601`;
const scripts = process.env.SCRIPTS_DIR ? resolve(process.env.SCRIPTS_DIR) : join(evalDir, 'link-lld/c3');
// Optional object override (e.g. the INT32_TYPE__ experiment); default is the
// clang-built canary object used by the baseline recipe.
const sketchObj = process.env.SKETCH_OBJ ?? 'toolchain-probes/sketch-c3.o';
const logName = process.env.LINK_LOG ?? 'c3-reference-order.log';

const line = readFileSync(join(evalDir, 'logs/c3-compile-full.stdout'), 'utf8')
  .split('\n').find((l) => l.includes('riscv32-esp-elf-g++ -Wl,--Map'));
if (!line) throw new Error('C3 reference link line missing');
const tokens = line.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g).map((s) => s.replace(/^["']|["']$/g, ''));
const expand = (a) => a.flatMap((x) => x.startsWith('@') ? expand(readFileSync(x.slice(1), 'utf8').trim().split(/\s+/)) : [x]);

let argv = expand(tokens.slice(1))
  .map((x) => x.startsWith('-Wl,') ? x.slice(4) : x)
  // GCC-driver-only flags; the reference order of -L/-u/--wrap/-T/archives is kept verbatim.
  .filter((x) => !['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address',
    '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL',
    '-march=rv32imc_zicsr_zifencei'].includes(x))
  .map((x) => x.endsWith('/sketch/sketch.ino.cpp.o') ? sketchObj
    : x.startsWith('--Map=') ? `--Map=link-lld/${logName.replace(/\.log$/, '.map')}`
    : x.endsWith('build/c3/sketch.ino.elf') ? `link-lld/${logName.replace(/\.log$/, '.elf')}`
    : x);

// Replace upstream -T names with the pack-local transformed copies.
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '-T') argv[i + 1] = join(scripts, argv[i + 1]);
}
// GCC sysroot search paths that the driver would add implicitly (plan §5.2).
argv = [
  `-L${rv}/riscv32-esp-elf/lib`,
  `-L${rv}/riscv32-esp-elf/lib/rv32imc_zicsr_zifencei/ilp32`,
  `-L${rv}/lib/gcc/riscv32-esp-elf/14.2.0/rv32imc_zicsr_zifencei/ilp32`,
  `-L${rv}/lib/gcc/riscv32-esp-elf/14.2.0`,
  ...argv,
];
writeFileSync(join(evalDir, `link-lld/${logName.replace(/\.log$/, '.argv.json')}`), JSON.stringify(argv, null, 2) + '\n');

const libTokens = argv.filter((x) => x.startsWith('-l'));
console.log(`argv tokens=${argv.length} -l tokens=${libTokens.length} unique libs=${new Set(libTokens).size} -T scripts=${argv.filter((x) => x === '-T').length}`);

const r = spawnSync(lld, argv, { encoding: 'utf8', cwd: evalDir, maxBuffer: 128 * 1024 * 1024 });
const log = `$ ${lld} ${argv.join(' ')}\n[exit ${r.status}]\n${r.stdout || ''}${r.stderr || ''}`;
writeFileSync(join(evalDir, 'link-lld', logName), log);
const unique = [...new Set((r.stderr || '').split('\n').filter((l) => l.startsWith('ld.lld: error:')))];
console.log(`exit=${r.status} unique errors=${unique.length}`);
for (const e of unique) console.log(`  ${e}`);
