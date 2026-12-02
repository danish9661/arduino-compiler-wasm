#!/usr/bin/env node
// Native RV32 C6 seam attempt with system clang 21 + NDK lld 19, using the
// harvested plan and the real GCC-built core pack. Evidence only; no L1/L2.
//   node packs/esp32-c6-seam.mjs
// Writes eval/m0/esp32/c6-seam/{compile.log,link.log,result.json}.

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { deserializePack } from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const work = join(evalDir, 'c6-seam');
mkdirSync(work, { recursive: true });
const HOME = process.env.HOME;
const CLANG = process.env.CLANG ?? '/usr/bin/clang++';
const LLD = process.env.LLD ?? `${HOME}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const RV = `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`;
const SYSROOT = `${RV}/riscv32-esp-elf`;
const FQBN = 'esp32:esp32:esp32c6';
const plan = JSON.parse(readFileSync(join(evalDir, 'plan.json'), 'utf8'));
const target = plan.targets[FQBN];
const packPath = join(root, 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c6/cb661e7bf54c/pack.tar.br');
const pack = deserializePack(readFileSync(packPath));
for (const [p, bytes] of Object.entries(pack.files)) {
  if (p === 'meta.json' || p === 'plan.json') continue;
  const dest = join(work, p);
  mkdirSync(resolve(dest, '..'), { recursive: true });
  writeFileSync(dest, bytes);
}

const compile = ['-target', 'riscv32-unknown-elf', `--sysroot=${SYSROOT}`,
  '-isystem', `${SYSROOT}/include/c++/14.2.0`,
  '-isystem', `${SYSROOT}/include/c++/14.2.0/riscv32-esp-elf`];
for (const tok of target.compile.argv) {
  if (tok === '{{IN}}') compile.push(join(evalDir, 'build/c6/sketch/sketch.ino.cpp'));
  else if (tok === '{{OUT}}') compile.push(join(work, 'sketch.o'));
  else if (tok === '{{INCLUDES}}') compile.push(...target.includes);
  else compile.push(tok);
}
const c = spawnSync(CLANG, compile, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
writeFileSync(join(work, 'compile.log'), `$ ${CLANG} ${compile.join(' ')}\n[exit ${c.status}]\n${c.stdout || ''}${c.stderr || ''}`);
console.log(`compile exit=${c.status}`);
if (c.status !== 0) console.log((c.stderr || '').split('\n').filter((x) => x.includes('error:')).slice(0, 8).join('\n'));

const libDirs = [
  ...target.link.argv.filter((x) => x.startsWith('-L')).map((x) => x.slice(2)),
  `${RV}/lib/gcc/riscv32-esp-elf/14.2.0`,
  `${SYSROOT}/lib`,
];
const resolveLib = (tok) => {
  const name = `lib${tok.slice(2)}.a`;
  for (const d of libDirs) if (existsSync(join(d, name))) return name;
  return null;
};
const libNames = target.libs.map(resolveLib).filter(Boolean);
const libs = libNames.map((n) => {
  const p = join(work, 'lnk', n);
  return existsSync(p) ? p : null;
}).filter(Boolean);
const DRIVER_ONLY = new Set(['-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address',
  '--cref', '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls', '-o']);
const link = [];
for (let i = 0; i < target.link.argv.length; i++) {
  const tok = target.link.argv[i];
  if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
    || tok.startsWith('-march=') || tok.startsWith('-mabi=') || tok.startsWith('-mcpu=')) continue;
  if (tok === '-T') { link.push('-T', join(work, 'lnk', target.link.argv[++i])); continue; }
  if (tok === '{{OBJS}}') { link.push(join(work, 'sketch.o'), join(work, 'obj/core.a')); continue; }
  if (tok === '{{LIBS}}') { link.push(...libs); continue; }
  if (tok === '{{OUT}}') { link.push('-o', join(work, 'app.elf')); continue; }
  link.push(tok);
}
const l = spawnSync(LLD, link, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
const errors = [...new Set((l.stderr || '').split('\n').filter((x) => x.startsWith('ld.lld: error:')))];
const unresolved = [...new Set((l.stderr || '').split('\n').filter((x) => x.includes('undefined symbol:')).map((x) => x.trim()))];
writeFileSync(join(work, 'link.log'), `$ ${LLD} ${link.join(' ')}\n[exit ${l.status}]\n${l.stdout || ''}${l.stderr || ''}`);
console.log(`link exit=${l.status} libTokens=${target.libs.length} resolved=${libs.length} errors=${errors.length} unresolved=${unresolved.length}`);
for (const e of errors.slice(0, 10)) console.log(`  ${e}`);

writeFileSync(join(work, 'result.json'), JSON.stringify({
  schema: 1, fqbn: FQBN, toolchain: { clang: CLANG, lld: LLD },
  compileExit: c.status, linkExit: l.status,
  libTokens: target.libs.length, resolvedArchives: libs.length,
  errors, unresolved,
  elfProduced: l.status === 0 && existsSync(join(work, 'app.elf')),
  levels: { L1: 'NOT CLAIMED', L2: 'NOT CLAIMED' },
}, null, 2) + '\n');
process.exitCode = 0; // evidence probe, not an acceptance gate
