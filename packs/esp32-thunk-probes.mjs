#!/usr/bin/env node
// Systematic thunk-insertion probe with the REAL Espressif clang/lld release.
// Every (compile option, link option) combination is run and logged. A "PASS"
// requires a successful link AND a thunk/trampoline symbol in llvm-nm output.
//   node packs/esp32-thunk-probes.mjs
// Writes eval/m0/esp32/native-seam/thunk-probes/{*.log,results.json}.

import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const work = join(root, 'eval/m0/esp32/native-seam/thunk-probes');
mkdirSync(work, { recursive: true });
const CLANG = process.env.CLANG ?? '/tmp/opencode/xtensa-toolchain/esp-clang/bin/clang';
const LLD = process.env.LLD ?? '/tmp/opencode/xtensa-toolchain/esp-clang/bin/ld.lld';
const NM = process.env.NM ?? '/usr/bin/llvm-nm';

writeFileSync(join(work, 'caller.S'), `    .section .text.caller,"ax",@progbits
    .globl caller
    .type caller,@function
caller:
    call8 far_target
    ret
    .size caller, .-caller
`);
writeFileSync(join(work, 'far.S'), `    .section .text.far,"ax",@progbits
    .globl far_target
    .type far_target,@function
far_target:
    ret
    .size far_target, .-far_target
`);
writeFileSync(join(work, 'far.ld'), `SECTIONS
{
  . = 0x40000000;
  .text.caller : { *(.text.caller) }
  . = 0x40100000;
  .text.far : { *(.text.far) }
  /DISCARD/ : { *(.comment) *(.xtensa.info) }
}
`);
const run = (p, a) => spawnSync(p, a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const compileOpts = [
  ['baseline', []],
  ['text-section-literals', ['-mtext-section-literals']],
  ['call8-feature', ['-Xclang', '-target-feature', '-Xclang', '+call8']],
  ['density-feature', ['-Xclang', '-target-feature', '-Xclang', '+density']],
  ['longcalls', ['-mlongcalls']],
];
const linkOpts = [
  ['script', ['-T', join(work, 'far.ld')]],
  ['script-pic-veneer', ['-T', join(work, 'far.ld'), '--pic-veneer']],
  ['script-emit-relocs', ['-T', join(work, 'far.ld'), '--emit-relocs']],
  ['section-start', ['--section-start=.text.caller=0x40000000', '--section-start=.text.far=0x40100000']],
];
const results = [];
for (const [cname, copts] of compileOpts) {
  const c = run(CLANG, ['-target', 'xtensa-esp-elf', '-mcpu=esp32', '-fintegrated-as',
    ...copts, '-c', join(work, 'caller.S'), '-o', join(work, `${cname}-caller.o`)]);
  const f = run(CLANG, ['-target', 'xtensa-esp-elf', '-mcpu=esp32', '-fintegrated-as',
    ...copts, '-c', join(work, 'far.S'), '-o', join(work, `${cname}-far.o`)]);
  writeFileSync(join(work, `compile-${cname}.log`),
    `$ clang ${copts.join(' ')}\n[caller ${c.status}] ${c.stderr || ''}\n[far ${f.status}] ${f.stderr || ''}`);
  for (const [lname, lopts] of linkOpts) {
    const elf = join(work, `${cname}-${lname}.elf`);
    const l = run(LLD, [...lopts, join(work, `${cname}-caller.o`), join(work, `${cname}-far.o`), '-o', elf]);
    let thunkSymbols = [];
    if (l.status === 0) {
      const n = run(NM, [elf]);
      thunkSymbols = (n.stdout || '').split('\n').filter((x) => /thunk|veneer|trampoline/i.test(x));
    }
    const errors = (l.stderr || '').split('\n').filter((x) => x.includes('error:') || x.includes('warning:'));
    writeFileSync(join(work, `link-${cname}-${lname}.log`),
      `$ ld.lld ${lopts.join(' ')}\n[exit ${l.status}]\n${l.stdout || ''}${l.stderr || ''}`);
    const row = {
      compile: cname, link: lname,
      compileExit: c.status, farCompileExit: f.status, linkExit: l.status,
      thunk: thunkSymbols.length > 0, thunkSymbols,
      errors: [...new Set(errors)].slice(0, 5),
    };
    results.push(row);
    console.log(`${cname}/${lname}: compile=${c.status}/${f.status} link=${l.status} thunk=${row.thunk} ${row.errors[0] ?? ''}`);
  }
}
writeFileSync(join(work, 'results.json'), JSON.stringify({
  clang: run(CLANG, ['--version']).stdout.split('\n')[0],
  lld: run(LLD, ['--version']).stdout.split('\n')[0],
  results,
}, null, 2) + '\n');
const any = results.some((r) => r.thunk);
console.log(`\n${any ? 'THUNK FOUND' : 'R1 CONFIRMED: no thunk in any probed combination'}`);
process.exitCode = 0; // probe records evidence; it is not an acceptance gate
