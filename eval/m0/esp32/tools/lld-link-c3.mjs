// Control experiment: link the clang-built C3 sketch object with the harvested
// GCC core.a + IDF archives via ld.lld. Records exact errors. Not an L1 result.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const p = (...x) => resolve(root, ...x);
const home = process.env.HOME;
const lld = `${home}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const rv = `${home}/.arduino15/packages/esp32/tools/esp-rv32/2601`;

const log = readFileSync(p('logs/c3-compile-full.stdout'), 'utf8');
const line = log.split('\n').find((l) => l.includes('riscv32-esp-elf-g++ -Wl,--Map'));
if (!line) throw new Error('no C3 link line in logs/c3-compile-full.stdout');
const tokens = line.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g).map((s) => s.replace(/^["']|["']$/g, ''));
const expand = (a) => a.flatMap((x) => x.startsWith('@') ? expand(readFileSync(x.slice(1), 'utf8').trim().split(/\s+/)) : [x]);
let argv = expand(tokens.slice(1))
  .map((x) => x.startsWith('-Wl,') ? x.slice(4) : x)
  .filter((x) => !['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL', '-march=rv32imc_zicsr_zifencei'].includes(x))
  .map((x) => x.endsWith('/sketch/sketch.ino.cpp.o') ? 'toolchain-probes/sketch-c3.o'
    : x.startsWith('--Map=') ? '--Map=toolchain-probes/c3-lld.map'
    : x.endsWith('build/c3/sketch.ino.elf') ? 'toolchain-probes/c3-candidate.elf' : x);
writeFileSync(p('toolchain-probes/c3-lld.argv.json'), JSON.stringify(argv, null, 2));

const run = (a, name) => {
  const r = spawnSync(lld, a, { encoding: 'utf8', cwd: root, maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(p(`toolchain-probes/${name}`), `$ ${lld} ${a.join(' ')}\n[exit ${r.status}]\n${r.stdout || ''}${r.stderr || ''}`);
  console.log(`${name}: exit=${r.status}`);
};
run(argv, 'lld-c3-link.log');
const withSysroot = [
  `-L${rv}/riscv32-esp-elf/lib`,
  `-L${rv}/riscv32-esp-elf/lib/rv32imc_zicsr_zifencei/ilp32`,
  `-L${rv}/lib/gcc/riscv32-esp-elf/14.2.0/rv32imc_zicsr_zifencei/ilp32`,
  `-L${rv}/lib/gcc/riscv32-esp-elf/14.2.0`,
  ...argv,
];
writeFileSync(p('toolchain-probes/c3-lld-sysroot.argv.json'), JSON.stringify(withSysroot, null, 2));
run(withSysroot, 'lld-c3-link-sysroot.log');
