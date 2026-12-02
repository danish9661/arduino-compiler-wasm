// Confirm the GCC-only flag set by feeding every unique harvested flag to clang.
// Usage: node tools/scan-gcc-flags.mjs > toolchain-probes/gcc-flag-scan.json
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const a = JSON.parse(readFileSync(resolve(root, 'toolchain-probes/sketch.argv.json'), 'utf8')).argv;
const flags = [...new Set(a.filter((x) => x.startsWith('-') && !['-I', '-D', '-U', '-L', '-o', '-iwithprefixbefore', '-iprefix'].includes(x)))].sort();
const empty = resolve(root, 'toolchain-probes/empty.c');
writeFileSync(empty, 'int m0_empty;\n');

const probe = (target, flag) => {
  const r = spawnSync('/usr/bin/clang++', ['-target', target, '-nostdinc', '-x', 'c', '-c', empty, '-o', '/tmp/m0-flag.o', flag], { encoding: 'utf8' });
  const err = (r.stderr || '').split('\n').filter((l) => l.startsWith('clang++: ') && !l.includes('unable to create target')).join(' | ');
  // Only clang++: error: lines are hard blockers; "argument unused" and
  // "optimization flag ... not supported" are warnings (-Os in the real
  // compile makes -freorder-blocks a no-op, not an error).
  const hard = err.includes('clang++: error:');
  const unused = /argument unused during compilation|not supported \[-Wignored-optimization-argument\]/.test(err);
  return hard ? { flag, error: err } : unused ? { flag, unused: err } : null;
};

const out = { clang: '21.1.8', totalFlags: flags.length, xtensa: [], riscv32: [], softWarnings: [] };
for (const flag of flags) {
  const x = probe('xtensa-esp32-elf', flag);
  if (x?.error) out.xtensa.push(x);
  else if (x?.unused) out.softWarnings.push({ target: 'xtensa-esp32-elf', ...x });
  const r = probe('riscv32-unknown-elf', flag);
  if (r?.error) out.riscv32.push(r);
  else if (r?.unused) out.softWarnings.push({ target: 'riscv32-unknown-elf', ...r });
}
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
