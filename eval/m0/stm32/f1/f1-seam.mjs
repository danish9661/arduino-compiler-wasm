#!/usr/bin/env node
// M0 native L1 seam proof — STM32F1 BLUEPILL_F103C8 (Cortex-M3, SOFT float).
//
//   SOURCE_DATE_EPOCH=0 node eval/m0/stm32/f1/f1-seam.mjs
//
// Steps 1-3 of the M0 mission, from a clean build dir:
//   1. arduino-cli reference build (verbose) -> compile_commands.json / build.options.json /
//      core.a / the EXACT direct object list / linker scripts / GCC syslibs (all harvested).
//   2. compile ONLY the sketch with native clang 21 using the harvested plan verbatim;
//      target is cortex-m3 / thumb / **no** -mfpu/-mfloat-abi (soft float).
//      The F411 hard-float flags are NOT reused — the multilib is discovered with the
//      pinned GCC's own -print-libgcc-file-name probe.
//   3. link with ld.lld 19 DIRECTLY against the real, unmodified GCC-built objects,
//      then compare .text/.data/.bss/RAM/unresolved to the reference under plan §9.3.
//
// L1 only. No L2 claim (no engine/runner in this worktree); no ready flag is flipped.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CANON = '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';
const { abiFlagsFrom, flagsHash } = await import(CANON);

const HERE = path.dirname(fileURLToPath(import.meta.url));           // .../eval/m0/stm32/f1
const EVAL = path.resolve(HERE, '..');                                // .../eval/m0/stm32
const ROOT = path.resolve(EVAL, '../../..');                          // worktree root
const BUILD = path.join(HERE, 'build');
const REF = path.join(BUILD, 'reference');
const CAND = path.join(BUILD, 'candidate');
const HAR = path.join(BUILD, 'harvest');

const FQBN = 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8';
const BOARD = 'BLUEPILL_F103C8';
const SKETCH = path.join(HERE, 'sketch');
const ARDUINO_CLI = '/home/danish1075/bin/arduino-cli';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const LLVM_OBJCOPY = '/usr/bin/llvm-objcopy';
const SEAM_JSON = path.join(EVAL, 'f1-seam.json');

const commandLog = [];
function run(cmd, args, logFile, env = process.env) {
  commandLog.push([cmd, ...args]);
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env });
  const out = (r.stdout || '') + (r.stderr || '');
  if (logFile) fs.writeFileSync(logFile, out);
  return { status: r.status, out, error: r.error ? String(r.error) : '' };
}
function must(cond, msg) { if (!cond) throw new Error(msg); }
function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function size(file) { return fs.statSync(file).size; }
function stripAnsi(s) { return s.replace(/\x1b\[[0-9;]*m/g, ''); }
function pct(c, r) { return r === 0 ? null : Math.round(((c - r) / r) * 1e6) / 1e4; }
function band(p, lo, hi) { return p !== null && p >= lo && p <= hi; }
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function sections(elf, readelf) {
  const r = spawnSync(readelf, ['-W', '-S', elf], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  must(r.status === 0, `readelf failed on ${elf}: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/);
    if (m) out[m[1]] = parseInt(m[5], 16); // name, type, addr, offset, SIZE
  }
  return out;
}
function undefinedSymbols(elf, nm) {
  const r = spawnSync(nm, ['-u', elf], { encoding: 'utf8' });
  must(r.status === 0, `nm failed on ${elf}: ${r.stderr}`);
  const lines = r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
  return {
    hard: lines.filter(l => /^U\s/.test(l)).map(l => l.slice(2).trim()),
    weak: lines.filter(l => /^w\s/.test(l)).map(l => l.slice(2).trim()),
  };
}
function failReport(err) {
  const report = {
    schema: 1, family: 'stm32', fqbn: FQBN, board: BOARD,
    verdict: 'blocked/fail', level: 'L1', l1: false, l2Claim: false,
    error: String(err && err.stack || err),
    artifacts: { referenceElf: path.join(REF, 'sketch.ino.elf'), candidateElf: path.join(CAND, 'app.elf') },
    notes: ['No frontend repo/engine in this worktree: L2 execution cannot be claimed.',
      'ready remains false; no other F1 pnum is inferred.'],
  };
  fs.mkdirSync(EVAL, { recursive: true });
  fs.writeFileSync(SEAM_JSON, JSON.stringify(report, null, 2) + '\n');
  console.error('FAIL:', report.error);
  process.exitCode = 1;
}

function main() {
  // ---- clean build dir -----------------------------------------------------
  fs.rmSync(BUILD, { recursive: true, force: true });
  for (const d of [REF, CAND, HAR, path.join(CAND, 'link')]) fs.mkdirSync(d, { recursive: true });
  const stamp = process.env.SOURCE_DATE_EPOCH ?? '0';
  const cliEnv = { ...process.env, SOURCE_DATE_EPOCH: stamp };

  // ---- step 1: arduino-cli reference build (fully harvested) ---------------
  const refLog = path.join(HAR, 'reference-compile.log');
  const ref = run(ARDUINO_CLI, ['compile', '--fqbn', FQBN, '--verbose', '--build-path', REF, SKETCH], refLog, cliEnv);
  must(ref.status === 0, `arduino-cli compile failed (${ref.status}):\n${ref.out.slice(-4000)}`);
  const refElf = path.join(REF, 'sketch.ino.elf');
  must(fs.existsSync(refElf), 'reference ELF missing');

  const ccPath = path.join(REF, 'compile_commands.json');
  const boPath = path.join(REF, 'build.options.json');
  fs.copyFileSync(ccPath, path.join(HAR, 'compile_commands.json'));
  fs.copyFileSync(boPath, path.join(HAR, 'build.options.json'));
  const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
  const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
  must(sketchEntry, 'sketch entry not found in compile_commands.json');
  const argv = sketchEntry.arguments;
  const compiler = argv[0];
  must(compiler.includes('arm-none-eabi-g++'), `unexpected compiler: ${compiler}`);

  // Refuse to guess: the harvested target must be Cortex-M3 / Thumb / soft float.
  const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb|arch)/.test(a));
  must(targetFlags.includes('-mcpu=cortex-m3'), `expected -mcpu=cortex-m3, got ${JSON.stringify(targetFlags)}`);
  must(targetFlags.includes('-mthumb'), `expected -mthumb, got ${JSON.stringify(targetFlags)}`);
  must(!targetFlags.some(a => /^-mfpu=/.test(a)), 'F1 must NOT carry an -mfpu flag (no guessing hard-float flags)');
  must(!targetFlags.some(a => /^-mfloat-abi=hard/.test(a)), 'F1 must NOT be hard-float; do not reuse F411 flags');

  const gccRoot = path.resolve(path.dirname(compiler), '..');
  const gccExe = path.join(gccRoot, 'bin', 'arm-none-eabi-gcc');
  const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  must(gccVer, `cannot derive GCC version from ${gccRoot}`);
  const readelf = path.join(gccRoot, 'bin', 'arm-none-eabi-readelf');
  const nm = path.join(gccRoot, 'bin', 'arm-none-eabi-nm');

  // Let the pinned GCC select its OWN multilib from the harvested flags (soft-fp thumb/v7-m/nofp).
  const probe = run(gccExe, [...targetFlags, '-print-libgcc-file-name']);
  must(probe.status === 0, `gcc multilib probe failed: ${probe.out}`);
  const libgccFile = path.resolve(probe.out.trim());
  must(fs.existsSync(libgccFile), `libgcc.a not found at ${libgccFile}`);
  const crtDir = path.dirname(libgccFile);
  const gccCoreDir = path.join(gccRoot, 'lib', 'gcc', 'arm-none-eabi', gccVer);
  const multilibRel = path.relative(gccCoreDir, crtDir);
  const sysLibDir = path.join(gccRoot, 'arm-none-eabi', 'lib', multilibRel);
  const cppIncBase = path.join(gccRoot, 'arm-none-eabi', 'include', 'c++', gccVer);
  // Prove this is the soft-float multilib, never the F411 hard-float one.
  must(multilibRel.endsWith('/nofp') || multilibRel === 'nofp',
    `unexpected F1 multilib ${multilibRel}; expected a nofp (soft-float) multilib`);
  const cppIncMulti = path.join(cppIncBase, 'arm-none-eabi', multilibRel);
  must(fs.existsSync(cppIncMulti), `C++ multilib headers missing: ${cppIncMulti}`);

  const libs = {
    libgcc: libgccFile,
    libc: path.join(sysLibDir, 'libc.a'),
    libm: path.join(sysLibDir, 'libm.a'),
    libcNano: path.join(sysLibDir, 'libc_nano.a'),
    libmNano: path.join(sysLibDir, 'libm_nano.a'),
    libstdcxxNano: path.join(sysLibDir, 'libstdc++_nano.a'),
    crt0: path.join(sysLibDir, 'crt0.o'),
    crti: path.join(crtDir, 'crti.o'),
    crtbegin: path.join(crtDir, 'crtbegin.o'),
    crtend: path.join(crtDir, 'crtend.o'),
    crtn: path.join(crtDir, 'crtn.o'),
  };
  for (const [k, v] of Object.entries(libs)) must(fs.existsSync(v), `${k} missing: ${v}`);
  const libsEvidence = Object.fromEntries(Object.entries(libs).map(([k, v]) => [k, { path: v, bytes: size(v), sha256: sha256(v) }]));

  // Parse the reference link line (GNU gcc driver) from the verbose log.
  const cleanLog = stripAnsi(ref.out);
  const linkLine = cleanLog.split('\n').find(l => l.includes('--unresolved-symbols=report-all'));
  must(linkLine, 'reference link line not found in verbose output');
  fs.writeFileSync(path.join(HAR, 'link-line.txt'), linkLine + '\n');
  const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
  const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
  const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
  must(defaultScript && extraScript, 'both linker scripts must be present in the reference link');
  // EXACT direct object list from the link line, excluding clang's own sketch source object.
  const objRe = new RegExp(esc(REF) + '\\/[^\\s]+\\.o', 'g');
  const gccObjs = [...new Set(linkLine.match(objRe) || [])]
    .filter(p => !p.endsWith('/sketch/sketch.ino.cpp.o'));
  must(gccObjs.length > 0, 'no GCC-built objects harvested from link line');
  const coreA = path.join(REF, 'core', 'core.a');
  must(fs.existsSync(coreA), 'reference core/core.a missing');
  for (const o of gccObjs) must(fs.existsSync(o), `direct object missing: ${o}`);

  // Harvest the ABI plan from the compile command with the CANONICAL flag extractor.
  const defines = argv.filter(a => a.startsWith('-D'));
  const includes = argv.filter(a => a.startsWith('-I'));
  const abiFlags = abiFlagsFrom(argv);
  const plan = {
    schema: 1, kind: 'family-plan', family: 'stm32', board: BOARD, fqbn: FQBN,
    arduinoCli: '1.5.1', coreVersion: '2.12.0', target: 'cortex-m3', floatAbi: 'soft',
    abiFlags, defines, includes,
    compiler: compiler,
    artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
    placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}'],
    harvestedNotes: [
      'soft-float: -mcpu=cortex-m3 -mthumb and NO -mfpu / -mfloat-abi=hard; F411 flags not reused',
      'all flags/defines/includes harvested verbatim from compile_commands.json',
    ],
  };
  plan.flagsHash = flagsHash({ flags: abiFlags, defines });
  fs.writeFileSync(path.join(HAR, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

  // ld.lld has no --default-script; merge the two GNU scripts with the two R1 fixes.
  const scriptTransforms = [];
  let variant = fs.readFileSync(defaultScript, 'utf8');
  const system = fs.readFileSync(extraScript, 'utf8');
  const insert = system.slice(system.indexOf('SECTIONS'));
  const memStart = variant.indexOf('/* Memories definition */');
  const memEnd = variant.indexOf('/* Sections */');
  must(memStart >= 0 && memEnd > memStart, 'MEMORY/Sections markers not found in variant script');
  const memBlock = variant.slice(memStart, memEnd);
  const entryEnd = variant.indexOf('\n', variant.indexOf('ENTRY(Reset_Handler)')) + 1;
  variant = variant.slice(0, entryEnd) + memBlock + variant.slice(entryEnd, memStart) + variant.slice(memEnd);
  scriptTransforms.push('Moved MEMORY block above _estack (ld.lld rejects forward ORIGIN(RAM)).');
  if (variant.includes('(READONLY)')) {
    variant = variant.replace(/\s*\(READONLY\)/g, '');
    scriptTransforms.push('Stripped (READONLY) output-section attributes (ld.lld: "symbol not found: READONLY").');
  }
  scriptTransforms.push('Merged variant --default-script + system --script (ld.lld has no --default-script); kept INSERT AFTER .bss.');
  const combinedScript = path.join(CAND, 'link', 'combined.ld');
  fs.writeFileSync(combinedScript, variant + '\n/* appended from platform system/ldscript.ld */\n' + insert + '\n');

  // ---- step 2: compile ONLY the sketch with clang --------------------------
  const dropped = [];
  const translated = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-c') continue;
    if (a === '-MMD') { dropped.push(a); continue; }
    if (a === '--param') { dropped.push(`${a} ${argv[++i]}`); continue; }
    if (a === '-o') { i++; continue; }
    if (a === sketchEntry.file) { dropped.push(`${a} (source re-added explicitly)`); continue; }
    if (a.startsWith('@')) {
      for (const line of fs.readFileSync(a.slice(1), 'utf8').split('\n')) {
        const t = line.trim(); if (t) translated.push(t);
      }
      dropped.push(`${a} (response file expanded; flags kept verbatim)`);
      continue;
    }
    translated.push(a);
  }
  // No --target hard-float flags: clang derives soft-float from --target + the harvested -mcpu/-mthumb.
  const shims = [
    '--target=arm-none-eabi',
    `--gcc-toolchain=${gccRoot}`,
    `-fgnuc-version=${gccVer}`,
    `-isystem${cppIncBase}`,
    `-isystem${cppIncMulti}`,
  ];
  const sketchOut = path.join(CAND, 'sketch.o');
  const clangArgs = [...shims, ...translated, '-c', sketchEntry.file, '-o', sketchOut];
  fs.writeFileSync(path.join(HAR, 'clang-argv.json'), JSON.stringify({ argv: clangArgs, dropped, shims }, null, 2) + '\n');
  const clang = run(CLANGXX, clangArgs, path.join(HAR, 'clang-compile.log'));
  must(clang.status === 0, `clang compile failed (${clang.status}):\n${clang.out.slice(-4000)}`);
  must(fs.existsSync(sketchOut), 'clang object missing');

  // ---- step 3: link with ld.lld directly ----------------------------------
  const mapFile = path.join(CAND, 'app.map');
  const elfOut = path.join(CAND, 'app.elf');
  const linkArgs = [
    '-m', 'armelf',
    '--gc-sections', '--entry=Reset_Handler', '--unresolved-symbols=report-all',
    '--warn-common', '--cref', '--check-sections',
    ...defsyms,
    '-T', combinedScript,
    `-Map=${mapFile}`,
    '-o', elfOut,
    libs.crt0, libs.crti, libs.crtbegin,
    ...gccObjs,
    sketchOut,
    coreA,
    libs.libstdcxxNano, libs.libcNano, libs.libmNano, libs.libgcc,
    libs.crtend, libs.crtn,
  ];
  fs.writeFileSync(path.join(HAR, 'lld-argv.json'), JSON.stringify(linkArgs, null, 2) + '\n');
  const lld = run(LLD, linkArgs, path.join(HAR, 'lld-link.log'));
  must(lld.status === 0, `ld.lld link failed (${lld.status}):\n${lld.out.slice(-8000)}`);
  must(fs.existsSync(elfOut), 'candidate ELF missing');

  const earlySec = sections(elfOut, readelf);
  const binSections = ['.isr_vector', '.text', '.rodata', '.ARM', '.preinit_array',
    '.init_array', '.fini_array', '.data'].filter(k => (earlySec[k] ?? 0) > 0);
  const objc = run(LLVM_OBJCOPY, ['-O', 'binary', ...binSections.flatMap(s => ['-j', s]), elfOut, path.join(CAND, 'app.bin')]);
  must(objc.status === 0, `llvm-objcopy -O binary failed: ${objc.out}`);
  const objh = run(LLVM_OBJCOPY, ['-O', 'ihex', elfOut, path.join(CAND, 'app.hex')]);
  must(objh.status === 0, `llvm-objcopy -O ihex failed: ${objh.out}`);
  fs.writeFileSync(path.join(HAR, 'commands.log'), commandLog.map(c => JSON.stringify(c)).join('\n') + '\n');

  // ---- compare under plan §9.3 --------------------------------------------
  const refSec = sections(refElf, readelf);
  const candSec = sections(elfOut, readelf);
  const keys = ['.text', '.data', '.bss', '.rodata', '.init_array', '.isr_vector'];
  const secCompare = Object.fromEntries(keys.map(k => [k, {
    reference: refSec[k] ?? null, candidate: candSec[k] ?? null,
    deltaPct: (refSec[k] != null && candSec[k] != null) ? pct(candSec[k], refSec[k]) : null,
  }]));
  const refUndef = undefinedSymbols(refElf, nm);
  const candUndef = undefinedSymbols(elfOut, nm);
  const hdr = spawnSync(readelf, ['-h', elfOut], { encoding: 'utf8' }).stdout;
  const flagsLine = (hdr.match(/^\s*Flags:\s*(.+)$/m) || [])[1]?.trim() ?? '';
  const magicOk = fs.readFileSync(elfOut).subarray(0, 4).toString('hex') === '7f454c46';
  const elfEvidence = {
    magicOk, machineARM: /Machine:\s+ARM/.test(hdr), executable: /Type:\s+EXEC/.test(hdr),
    flags: flagsLine, hardFloatABI: /hard-float ABI/.test(flagsLine),
    softFloatABI: !/hard-float ABI/.test(flagsLine),
    llvmObjcopyBinaryBytes: size(path.join(CAND, 'app.bin')),
  };
  const ramRef = (refSec['.data'] || 0) + (refSec['.bss'] || 0);
  const ramCand = (candSec['.data'] || 0) + (candSec['.bss'] || 0);
  const flashRef = (refSec['.text'] || 0) + (refSec['.data'] || 0) + (refSec['.rodata'] || 0);
  const flashCand = (candSec['.text'] || 0) + (candSec['.data'] || 0) + (candSec['.rodata'] || 0);
  const deltas = {
    textPct: secCompare['.text'].deltaPct, dataPct: secCompare['.data'].deltaPct,
    bssPct: secCompare['.bss'].deltaPct, rodataPct: secCompare['.rodata'].deltaPct,
    ramPct: pct(ramCand, ramRef),
    ramBytes: { reference: ramRef, candidate: ramCand },
    flashPct: pct(flashCand, flashRef), flashBytes: { reference: flashRef, candidate: flashCand },
  };
  const bands = {
    text: band(deltas.textPct, -10, 25),
    ram: band(deltas.ramPct, -10, 10),
    source: 'plan.md §9.3: text -10%..+25%, RAM ±10%, 0 unresolved',
  };
  const gates = {
    clangCompiled: true,
    lldLinked: true,
    zeroHardUnresolved: candUndef.hard.length === 0,
    elfValid: magicOk && elfEvidence.machineARM && elfEvidence.executable && elfEvidence.softFloatABI,
    textWithinMinus10Plus25: bands.text,
    ramWithinPlusMinus10: bands.ram,
  };
  const l1 = Object.values(gates).every(Boolean);
  const report = {
    schema: 1, family: 'stm32', fqbn: FQBN, board: BOARD,
    coreVersion: '2.12.0', arduinoCliVersion: '1.5.1', clangVersion: '21.1.8', lldVersion: '19.0.1',
    target: 'cortex-m3', floatAbi: 'soft', sourceDateEpoch: stamp,
    generatedTimestamp: new Date().toISOString(),
    verdict: l1 ? 'L1-build pass' : 'blocked/fail', level: 'L1', l1, l1Succeeded: l1,
    l2Claim: false,
    l2Note: 'No frontend repo/engine exists in this worktree; L2 execution cannot be claimed.',
    ready: false,
    reference: { elf: refElf, sha256: sha256(refElf), bytes: size(refElf), sections: refSec, undefined: refUndef, buildLog: refLog },
    candidate: { elf: elfOut, sha256: sha256(elfOut), bytes: size(elfOut), sections: candSec, undefined: candUndef,
      bin: path.join(CAND, 'app.bin'), hex: path.join(CAND, 'app.hex') },
    sections: secCompare, deltas, bands, gates,
    unresolved: { hard: candUndef.hard, weak: candUndef.weak, count: candUndef.hard.length,
      note: 'Weak undefined symbols resolve to 0 and are guarded; GNU reference behaves the same way.' },
    elfValidity: elfEvidence,
    flags: {
      compilerFromCompileCommands: compiler, targetFlags, abiFlags, defines, includes, flagsHash: plan.flagsHash,
      compilerFromMultilibDir: multilibRel, shims, dropped,
      note: 'Only the sketch is compiled by clang; core.a and all GCC-built direct objects are unmodified upstream artifacts. F411 hard-float flags were NOT reused.',
    },
    link: {
      tool: LLD, invocation: linkArgs, gccBuiltObjects: gccObjs.length, clangBuiltObjects: 1,
      directObjects: gccObjs.map(p => path.relative(REF, p)),
      linkerScripts: { defaultScript, extraScript, combined: combinedScript, transforms: scriptTransforms },
      droppedLinkFlags: [
        '--specs=nano.specs -> explicit libc_nano.a/libm_nano.a/libstdc++_nano.a',
        '--default-script=<variant> (ld.lld has no such option; scripts merged)',
        '--no-warn-rwx-segments (not supported by ld.lld; not required)',
        '-Wl,--start-group/--end-group (explicit ordered object/archive list used)',
        '-L<build> (all libraries named by absolute path)',
        '-l{c,m,gcc,stdc++} (expanded to pinned-toolchain archive paths)',
      ],
    },
    libs: libsEvidence,
    artifacts: {
      compileCommands: ccPath, buildOptions: boPath, coreA, map: mapFile, logsDir: HAR,
      harvestedPlan: path.join(HAR, 'plan.json'),
    },
    notes: [
      'Reference ELF is produced by arduino-cli + pinned xpack-arm-none-eabi-gcc 14.2.1.',
      'F1 ABI is soft-float (-mcpu=cortex-m3 -mthumb, no -mfpu/-mfloat-abi=hard); GCC selected thumb/v7-m/nofp multilib.',
      'clang compiled the arduino-cli-preprocessed sketch/sketch.ino.cpp; every other object is unmodified GCC-built upstream output.',
      'ld.lld was invoked directly, never through the clang driver.',
      'No L2 claim: no frontend repo, runner or engine exists in this worktree; ready stays false.',
      'Other F1 pnums are named skips, never inferred from this F103C8 harvest.',
    ],
  };
  fs.writeFileSync(SEAM_JSON, JSON.stringify(report, null, 2) + '\n');
  console.log(`VERDICT: ${report.verdict}  (L1=${l1})`);
  console.log(`  .text ${refSec['.text']} -> ${candSec['.text']} (${deltas.textPct}%)`);
  console.log(`  .data ${refSec['.data']} -> ${candSec['.data']} (${deltas.dataPct}%)`);
  console.log(`  .bss  ${refSec['.bss']} -> ${candSec['.bss']} (${deltas.bssPct}%)`);
  console.log(`  RAM   ${ramRef} -> ${ramCand} (${deltas.ramPct}%)`);
  console.log(`  hard unresolved: ${candUndef.hard.length}; flags: ${flagsLine || '(none)'}`);
  console.log(`  flagsHash: ${plan.flagsHash}`);
  console.log(`  wrote ${SEAM_JSON}`);
}
try { main(); } catch (e) { failReport(e); }
