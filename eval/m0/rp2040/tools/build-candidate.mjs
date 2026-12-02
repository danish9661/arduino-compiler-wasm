#!/usr/bin/env node
// M0 rp2040 seam proof: compile the sketch with native clang using flags
// harvested verbatim from arduino-cli's compile_commands.json, translate only
// per plan.md §7, then link DIRECTLY with ld.lld (no driver) against the real
// GCC-built core.a plus the pinned GCC toolchain's sysroot libs.
//
// Usage: node tools/build-candidate.mjs <evalRoot> <refBuild> <candBuild>

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const [evalRoot, refBuildArg, candBuildArg] = process.argv.slice(2);
if (!evalRoot) {
  console.error('usage: build-candidate.mjs <evalRoot> <refBuild> <candBuild>');
  process.exit(2);
}
const refBuild = refBuildArg || path.join(evalRoot, 'build/reference');
const candBuild = candBuildArg || path.join(evalRoot, 'build/candidate');

const CORE = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0';
const GCC = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866';
const CLANGXX = '/usr/bin/clang++';
const LD_LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const LLVM_OBJCOPY = '/usr/bin/llvm-objcopy';
const PICOTOOL = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-picotool/5.0.0-9576866/picotool';
const TARGET = 'thumbv6m-none-eabi';

const log = [];
function note(s) { log.push(s); console.log(s); }
function run(argv, { cwd, label }) {
  note(`\n$ ${label}\n  ${argv.map(a => JSON.stringify(a)).join(' ')}`);
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.stdout) note(r.stdout.trimEnd());
  if (r.stderr) note(r.stderr.trimEnd());
  note(`[exit ${r.status}]`);
  if (r.status !== 0) {
    fs.writeFileSync(path.join(candBuild, 'build.log'), log.join('\n') + '\n');
    process.exit(r.status || 1);
  }
  return r;
}

fs.mkdirSync(candBuild, { recursive: true });

// ---- 1. Harvest the sketch TU's exact argv from compile_commands.json -------
const cc = JSON.parse(fs.readFileSync(path.join(refBuild, 'compile_commands.json'), 'utf8'));
const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
if (!sketchEntry) throw new Error('sketch TU not found in compile_commands.json');
const rawArgs = sketchEntry.arguments.slice(1); // drop GCC driver argv[0]

// §7 translation. Everything not listed here is passed through verbatim.
const droppedGCCWarningFlags = [];
const translated = [];
const outArgs = [];
for (const a of rawArgs) {
  if (a.startsWith('@')) { outArgs.push(a); continue; }             // response files: clang expands them
  if (a === '-Wno-psabi' || a === '-Wno-volatile') {                // GCC-only warning knobs
    droppedGCCWarningFlags.push(a); continue;
  }
  if (a === '-pipe') {                                             // driver-only; harmless but spawns pipes
    droppedGCCWarningFlags.push(a); continue;
  }
  if (a === '-MMD') { droppedGCCWarningFlags.push(a); continue; }  // dep-file generation, not ABI
  outArgs.push(a);
}
// Target selection is mandatory: the harvested triplet lacks --target because
// GCC is a cross driver. Native clang needs the triple. Soft float matches the
// GCC default for armv6-m (no FPU) and is pinned explicitly per §7.
outArgs.unshift('--target=' + TARGET, '-mfloat-abi=soft');
// plan §5.2: harvest the pinned GCC sysroot headers (libc/libstdc++/libgcc).
// The GCC driver adds these implicitly; ld.lld/clang called directly do not.
const sysrootIncludes = [
  path.join(GCC, 'arm-none-eabi/include/c++/16.1.0'),
  path.join(GCC, 'arm-none-eabi/include/c++/16.1.0/arm-none-eabi/thumb'),
  path.join(GCC, 'arm-none-eabi/include/c++/16.1.0/backward'),
  path.join(GCC, 'lib/gcc/arm-none-eabi/16.1.0/include'),
  path.join(GCC, 'lib/gcc/arm-none-eabi/16.1.0/include-fixed'),
  path.join(GCC, 'arm-none-eabi/include'),
];
for (const d of sysrootIncludes) {
  if (!fs.existsSync(d)) throw new Error(`missing sysroot include: ${d}`);
  outArgs.push('-isystem', d);
}
// Redirect input/output into the candidate dir (source is a harvested,
// arduino-cli-generated .cpp, not core/library source).
const candSrc = path.join(candBuild, 'sketch.ino.cpp');
fs.copyFileSync(path.join(refBuild, 'sketch/sketch.ino.cpp'), candSrc);
const inIdx = outArgs.findIndex(a => a.endsWith('/sketch/sketch.ino.cpp'));
if (inIdx < 0) throw new Error('sketch source arg not found');
outArgs[inIdx] = candSrc;
const oIdx = outArgs.indexOf('-o');
if (oIdx < 0) throw new Error('-o not found');
const candObj = path.join(candBuild, 'sketch.ino.cpp.o');
outArgs[oIdx + 1] = candObj;

fs.writeFileSync(path.join(candBuild, 'clang.argv.json'), JSON.stringify([CLANGXX, ...outArgs], null, 2));
note(`§7 drops (GCC-only, non-ABI): ${droppedGCCWarningFlags.join(' ') || '(none)'}`);
note(`§7 adds: --target=${TARGET} -mfloat-abi=soft (matches GCC default for armv6-m)`);
translated.push(...rawArgs.filter(a => !droppedGCCWarningFlags.includes(a)));

run([CLANGXX, ...outArgs], { cwd: candBuild, label: 'clang++ -c sketch' });

// ---- 2. Link DIRECTLY with ld.lld (no driver): core.a + GCC sysroot libs ----
// The reference link line is in the verbose log; reproduce it with -Wl, stripped.
const wrapFiles = [
  path.join(CORE, 'lib/rp2040/platform_wrap.txt'),
  path.join(CORE, 'lib/core_wrap.txt'),
];
const wrapArgs = [];
for (const f of wrapFiles) {
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('-Wl,')) wrapArgs.push(t.slice(4));
  }
}
const undefs = [
  // From compiler.c.elf.flags in platform.txt (GCC driver adds these at link).
  '_printf_float', '_scanf_float',
  // From compiler.ldflags (--undefined=...).
  'runtime_init_install_ram_vector_table', '__pre_init_runtime_init_clocks',
  '__pre_init_runtime_init_bootrom_reset', '__pre_init_runtime_init_early_resets',
  '__pre_init_runtime_init_usb_power_down', '__pre_init_runtime_init_clocks',
  '__pre_init_runtime_init_post_clock_resets', '__pre_init_runtime_init_spin_locks_reset',
  '__pre_init_runtime_init_boot_locks_reset', '__pre_init_runtime_init_bootrom_locking_enable',
  '__pre_init_runtime_init_mutex', '__pre_init_runtime_init_default_alarm_pool',
  '__pre_init_first_per_core_initializer', '__pre_init_runtime_init_per_core_bootrom_reset',
  '__pre_init_runtime_init_per_core_h3_irq_registers',
  '__pre_init_runtime_init_per_core_irq_priorities',
];
const libs = {
  libm: path.join(GCC, 'arm-none-eabi/lib/thumb/libm.a'),
  libc: path.join(GCC, 'arm-none-eabi/lib/thumb/libc.a'),
  libstdcxx: path.join(GCC, 'arm-none-eabi/lib/thumb/libstdc++.a'),
  libgcc: path.join(GCC, 'lib/gcc/arm-none-eabi/16.1.0/thumb/libgcc.a'),
};
for (const [k, v] of Object.entries(libs)) {
  if (!fs.existsSync(v)) throw new Error(`missing ${k}: ${v}`);
}
const elf = path.join(candBuild, 'app.elf');
const linkArgs = [
  '--gc-sections',
  '--unresolved-symbols=report-all',
  ...wrapArgs,
  ...undefs.map(s => '-u' + s),
  '--script=' + path.join(refBuild, 'memmap_default.ld'),
  '-Map', path.join(candBuild, 'app.map'),
  '-o', elf,
  '--start-group',
  candObj,
  path.join(refBuild, 'core/core.a'),
  path.join(refBuild, 'boot2.o'),
  path.join(CORE, 'lib/rp2040/ota.o'),
  path.join(CORE, 'lib/rp2040/libpico.a'),
  path.join(CORE, 'lib/rp2040/liblwip.a'),
  path.join(CORE, 'lib/rp2040/libbearssl.a'),
  libs.libm, libs.libc, libs.libstdcxx, libs.libc, libs.libgcc,
  '--end-group',
];
fs.writeFileSync(path.join(candBuild, 'lld.argv.json'), JSON.stringify([LD_LLD, ...linkArgs], null, 2));
note(`§7 drops from GCC link line: --cref --check-sections --warn-common --no-warn-rwx-segments (GCC-ld-only diagnostics); -Wl, prefixes stripped`);
run([LD_LLD, ...linkArgs], { cwd: candBuild, label: 'ld.lld link' });

// ---- 3. objcopy bin + UF2 (native packaging only; in-page UF2 is M1/M2) -----
const bin = path.join(candBuild, 'app.bin');
run([LLVM_OBJCOPY, '-O', 'binary', elf, bin], { cwd: candBuild, label: 'llvm-objcopy -O binary' });
const uf2 = path.join(candBuild, 'app.uf2');
run([PICOTOOL, 'uf2', 'convert', elf, uf2, '--family', 'rp2040'], { cwd: candBuild, label: 'picotool uf2 convert' });
// Extract the real 256-byte stage2 blob from the GCC reference ELF for evidence.
run([LLVM_OBJCOPY, '-O', 'binary', '--only-section=.boot2',
  path.join(refBuild, 'sketch.ino.elf'), path.join(refBuild, 'boot2.bin')],
  { cwd: candBuild, label: 'llvm-objcopy --only-section=.boot2 (reference)' });

const summary = {
  target: TARGET,
  compiler: CLANGXX,
  linker: LD_LLD,
  droppedGCCFlags: droppedGCCWarningFlags,
  addedFlags: ['--target=' + TARGET, '-mfloat-abi=soft', ...sysrootIncludes.flatMap(d => ['-isystem', d])],
  gccLibs: libs,
  elf, bin, uf2,
  sha256: {
    elf: createHash('sha256').update(fs.readFileSync(elf)).digest('hex'),
    bin: createHash('sha256').update(fs.readFileSync(bin)).digest('hex'),
    uf2: createHash('sha256').update(fs.readFileSync(uf2)).digest('hex'),
  },
};
fs.writeFileSync(path.join(candBuild, 'candidate-summary.json'), JSON.stringify(summary, null, 2));
note('\nCandidate build complete.');
