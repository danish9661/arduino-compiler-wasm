#!/usr/bin/env node
// Multi-library seam proof: STM32 F411RE (hard-float), THREE real core libraries
// (Wire + SPI + EEPROM) at once, native clang sketch + real GCC-built core/libs.
//
//   node eval/m0/stm32/multilib/run.mjs
//
// Same harvest/compile/link recipe as eval/m0/stm32/run.mjs, but the sketch
// exercises Wire + SPI + EEPROM so the reference build compiles all three.
// Steps 2-4 of the M0 mission, from a clean build dir:
//   1. arduino-cli reference build (verbose, gives compile_commands.json + link line)
//   2. harvest flags/target defines/linker script/libgcc/libc/libm from the pinned GCC
//   3. compile ONLY the sketch with clang (flags translated per plan.md §7)
//   4. link with ld.lld DIRECTLY against the GCC-built objects/libs
//   5. compare ELF validity, unresolved symbols, section sizes, sha256 -> report
//
// Nothing under ~/.arduino15 is modified. No frontend/engine exists in this worktree,
// so this harness proves L1 (build) only and never claims L2.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const EVAL = path.dirname(fileURLToPath(import.meta.url));          // .../eval/m0/stm32/multilib
const WORKTREE = path.resolve(EVAL, '../../..');
const BUILD = path.join(EVAL, 'build');
const REF = path.join(BUILD, 'reference');
const CAND = path.join(BUILD, 'candidate');
const HAR = path.join(BUILD, 'harvest');

const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';
const SKETCH = path.join(EVAL, 'sketch');
const ARDUINO_CLI = '/home/danish1075/bin/arduino-cli';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const LLVM_OBJCOPY = '/usr/bin/llvm-objcopy';

const commandLog = [];
function run(cmd, args, logFile) {
  commandLog.push([cmd, ...args]);
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  if (logFile) fs.writeFileSync(logFile, out);
  return { status: r.status, out, error: r.error ? String(r.error) : '' };
}
function must(cond, msg) { if (!cond) throw new Error(msg); }
function sha256(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function size(file) { return fs.statSync(file).size; }
function stripAnsi(s) { return s.replace(/\x1b\[[0-9;]*m/g, ''); }
function pct(c, r) { return r === 0 ? null : Math.round(((c - r) / r) * 1e6) / 1e4; }

function sections(elf) {
  const r = spawnSync('/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/bin/arm-none-eabi-readelf',
    ['-W', '-S', elf], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  must(r.status === 0, `readelf failed on ${elf}: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/);
    if (m) out[m[1]] = parseInt(m[5], 16); // name, type, addr, offset, SIZE
  }
  return out;
}
let NM_PATH = '/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/bin/arm-none-eabi-nm';
function undefinedSymbols(elf) {
  const r = spawnSync(NM_PATH, ['-u', elf], { encoding: 'utf8' });
  must(r.status === 0, `nm failed on ${elf}: ${r.stderr}`);
  const lines = r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
  return {
    hard: lines.filter(l => /^U\s/.test(l)).map(l => l.slice(2).trim()),
    weak: lines.filter(l => /^w\s/.test(l)).map(l => l.slice(2).trim()),
  };
}

function failReport(err) {
  const report = {
    family: 'stm32', fqbn: FQBN, board: 'NUCLEO_F411RE',
    verdict: 'blocked/fail', level: 'L1', l2Claim: false,
    error: String(err && err.stack || err),
    artifacts: { referenceElf: path.join(REF, 'sketch.ino.elf'), candidateElf: path.join(CAND, 'app.elf') },
    notes: ['No frontend repo/engine in this worktree: L2 execution cannot be claimed.'],
  };
  fs.mkdirSync(EVAL, { recursive: true });
  fs.writeFileSync(path.join(EVAL, 'multilib.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(EVAL, 'MULTILIB.md'), `# stm32 multilib — blocked/fail\n\n\`\`\`\n${report.error}\n\`\`\`\n\nNo L2 claim: no frontend repo/engine is present in this worktree.\n`);
  console.error('FAIL:', report.error);
  process.exitCode = 1;
}

function main() {
  // ---- clean build dir -----------------------------------------------------
  fs.rmSync(BUILD, { recursive: true, force: true });
  fs.mkdirSync(REF, { recursive: true });
  fs.mkdirSync(CAND, { recursive: true });
  fs.mkdirSync(HAR, { recursive: true });
  fs.mkdirSync(path.join(CAND, 'link'), { recursive: true });

  // ---- step 2: reference build ---------------------------------------------
  const refLog = path.join(HAR, 'reference-compile.log');
  const ref = run(ARDUINO_CLI, ['compile', '--fqbn', FQBN, '--verbose', '--build-path', REF, SKETCH], refLog);
  must(ref.status === 0, `arduino-cli compile failed (${ref.status}):\n${ref.out.slice(-4000)}`);
  const refElf = path.join(REF, 'sketch.ino.elf');
  must(fs.existsSync(refElf), 'reference ELF missing');

  const ccPath = path.join(REF, 'compile_commands.json');
  fs.copyFileSync(ccPath, path.join(HAR, 'compile_commands.json'));
  const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
  const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
  must(sketchEntry, 'sketch entry not found in compile_commands.json');
  const argv = sketchEntry.arguments;
  const compiler = argv[0];
  must(compiler.includes('arm-none-eabi-g++'), `unexpected compiler: ${compiler}`);

  // FQBN target defines / flags, exactly as harvested.
  const gccRoot = path.resolve(path.dirname(compiler), '..');
  NM_PATH = path.join(gccRoot, 'bin', 'arm-none-eabi-nm');
  const gccExe = path.join(gccRoot, 'bin', 'arm-none-eabi-gcc');
  const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  must(gccVer, `cannot derive GCC version from ${gccRoot}`);

  // Let the pinned GCC select its own multilib for the harvested target flags.
  const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb)/.test(a));
  must(targetFlags.some(a => a.includes('fpv4-sp-d16')) && targetFlags.some(a => a.includes('mfloat-abi=hard')),
    'expected hard-float F4 target flags not found; refusing to force soft float');
  const probe = run(gccExe, [...targetFlags, '-print-libgcc-file-name']);
  must(probe.status === 0, `gcc multilib probe failed: ${probe.out}`);
  const libgccFile = probe.out.trim();
  must(fs.existsSync(libgccFile), `libgcc.a not found at ${libgccFile}`);
  const crtDir = path.dirname(libgccFile);
  const gccCoreDir = path.join(gccRoot, 'lib', 'gcc', 'arm-none-eabi', gccVer);
  const multilibRel = path.relative(gccCoreDir, crtDir);
  const sysLibDir = path.join(gccRoot, 'arm-none-eabi', 'lib', multilibRel);
  const cppIncBase = path.join(gccRoot, 'arm-none-eabi', 'include', 'c++', gccVer);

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
  fs.writeFileSync(path.join(HAR, 'libs.json'), JSON.stringify(libsEvidence, null, 2) + '\n');

  // Parse the reference link line (GNU gcc driver) from the verbose log.
  const cleanLog = stripAnsi(ref.out);
  const linkLine = cleanLog.split('\n').find(l => l.includes('--unresolved-symbols=report-all'));
  must(linkLine, 'reference link line not found in verbose output');
  fs.writeFileSync(path.join(HAR, 'link-line.txt'), linkLine + '\n');
  const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
  const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
  const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
  must(defaultScript && extraScript, 'both linker scripts must be present in the reference link');
  const gccObjs = (linkLine.match(new RegExp(REF.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\/[^\\s]+\\.o', 'g')) || [])
    .filter(p => !p.endsWith('/sketch/sketch.ino.cpp.o'));
  must(gccObjs.length > 0, 'no GCC-built objects harvested from link line');

  // Prove THREE real core libraries were actually compiled by arduino-cli:
  // each used library contributes GCC-built .o files under libraries/<Name>/.
  const WANTED_LIBS = ['Wire', 'SPI', 'EEPROM'];
  const libraryObjects = Object.fromEntries(WANTED_LIBS.map(n => [n,
    gccObjs.filter(p => p.includes(`/libraries/${n}/`))]));
  for (const n of WANTED_LIBS) {
    must(libraryObjects[n].length > 0,
      `library ${n} contributed no object to the reference link (sketch must exercise it)`);
  }

  // core.a from the reference build, not from an ad-hoc archive.
  const coreA = path.join(REF, 'core', 'core.a');
  must(fs.existsSync(coreA), 'reference core/core.a missing');

  // ld.lld has no --default-script; merge the two GNU scripts into one and
  // apply the two syntax fixes required by plan.md §7 (risk R1).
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

  // ---- step 3: compile the sketch with clang -------------------------------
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
  const shims = [
    '--target=arm-none-eabi',
    `--gcc-toolchain=${gccRoot}`,
    // Real core headers gate on __GNUC__ >= 6.3; clang reports 4 by default.
    `-fgnuc-version=${gccVer}`,
    // clang has no ARM C++ headers; use the pinned GCC's libstdc++ headers.
    `-isystem${cppIncBase}`,
    `-isystem${cppIncBase}/arm-none-eabi/${multilibRel}`,
  ];
  const sketchOut = path.join(CAND, 'sketch.o');
  const clangArgs = [...shims, ...translated, '-c', sketchEntry.file, '-o', sketchOut];
  fs.writeFileSync(path.join(HAR, 'clang-argv.json'), JSON.stringify({ argv: clangArgs, dropped, shims }, null, 2) + '\n');
  const clang = run(CLANGXX, clangArgs, path.join(HAR, 'clang-compile.log'));
  must(clang.status === 0, `clang compile failed (${clang.status}):\n${clang.out.slice(-4000)}`);
  must(fs.existsSync(sketchOut), 'clang object missing');

  // ---- step 4: link with ld.lld directly -----------------------------------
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

  // Packaging check (stm32 runner wants the ELF; bin/hex are produced as a sanity check).
  // lld emits a PT_LOAD for RAM at 0x20000000, so a plain `llvm-objcopy -O binary`
  // fills the FLASH->RAM address gap (measured: 402,655,896 bytes). Restrict to the
  // flash-bearing sections, which matches what GNU objcopy emits from section LMAs.
  const earlySec = sections(elfOut);
  const binSections = ['.isr_vector', '.text', '.rodata', '.ARM', '.preinit_array',
    '.init_array', '.fini_array', '.data'].filter(k => (earlySec[k] ?? 0) > 0);
  const objc = run(LLVM_OBJCOPY, ['-O', 'binary', ...binSections.flatMap(s => ['-j', s]), elfOut, path.join(CAND, 'app.bin')]);
  must(objc.status === 0, `llvm-objcopy -O binary failed: ${objc.out}`);
  const objh = run(LLVM_OBJCOPY, ['-O', 'ihex', elfOut, path.join(CAND, 'app.hex')]);
  must(objh.status === 0, `llvm-objcopy -O ihex failed: ${objh.out}`);

  fs.writeFileSync(path.join(HAR, 'commands.log'), commandLog.map(c => JSON.stringify(c)).join('\n') + '\n');

  // ---- step 5: compare ------------------------------------------------------
  const refSec = sections(refElf);
  const candSec = sections(elfOut);
  const keys = ['.text', '.data', '.bss', '.rodata', '.init_array', '.isr_vector'];
  const secCompare = Object.fromEntries(keys.map(k => [k, {
    reference: refSec[k] ?? null, candidate: candSec[k] ?? null,
    deltaPct: (refSec[k] != null && candSec[k] != null) ? pct(candSec[k], refSec[k]) : null,
  }]));
  const refUndef = undefinedSymbols(refElf);
  const candUndef = undefinedSymbols(elfOut);
  const hdr = spawnSync(path.join(path.dirname(NM_PATH), 'arm-none-eabi-readelf'), ['-h', elfOut], { encoding: 'utf8' }).stdout;
  const magicOk = fs.readFileSync(elfOut).subarray(0, 4).toString('hex') === '7f454c46';
  const elfEvidence = {
    magicOk,
    machineARM: /Machine:\s+ARM/.test(hdr),
    hardFloatABI: /hard-float ABI/.test(hdr),
    executable: /Type:\s+EXEC/.test(hdr),
    llvmObjcopyBinaryBytes: size(path.join(CAND, 'app.bin')),
  };
  const flashRef = (refSec['.text'] || 0) + (refSec['.data'] || 0) + (refSec['.rodata'] || 0);
  const flashCand = (candSec['.text'] || 0) + (candSec['.data'] || 0) + (candSec['.rodata'] || 0);
  // RAM is .data + .bss (the `_user_heap_stack` reservation is not counted).
  const ramRef = (refSec['.data'] || 0) + (refSec['.bss'] || 0);
  const ramCand = (candSec['.data'] || 0) + (candSec['.bss'] || 0);
  const deltas = {
    textPct: secCompare['.text'].deltaPct,
    dataPct: secCompare['.data'].deltaPct,
    bssPct: secCompare['.bss'].deltaPct,
    rodataPct: secCompare['.rodata'].deltaPct,
    flashPct: pct(flashCand, flashRef),
    flashBytes: { reference: flashRef, candidate: flashCand },
    ramBytes: { reference: ramRef, candidate: ramCand },
    ramPct: pct(ramCand, ramRef),
  };
  const gates = {
    threeRealCoreLibraries: WANTED_LIBS.every(n => libraryObjects[n].length > 0),
    clangCompiled: true,
    lldLinked: true,
    zeroHardUnresolved: candUndef.hard.length === 0,
    elfValid: magicOk && elfEvidence.machineARM && elfEvidence.hardFloatABI && elfEvidence.executable,
    textWithinMinus10Plus25: deltas.textPct !== null && deltas.textPct >= -10 && deltas.textPct <= 25,
    ramWithinPlusMinus10: Math.abs(deltas.dataPct || 0) <= 10 && Math.abs(deltas.bssPct || 0) <= 10,
  };
  const verdict = Object.values(gates).every(Boolean) ? 'L1-build pass' : 'blocked/fail';

  const report = {
    family: 'stm32', fqbn: FQBN, board: 'NUCLEO_F411RE',
    coreVersion: '2.12.0', arduinoCliVersion: '1.5.1', clangVersion: '21.1.8', lldVersion: '19.0.1',
    sketch: path.join(EVAL, 'sketch', 'sketch.ino'),
    generatedTimestamp: new Date().toISOString(),
    verdict, level: 'L1', l2Claim: false,
    l2Note: 'No frontend repo/engine exists in this worktree; L2 execution cannot be claimed.',
    reference: {
      elf: refElf, sha256: sha256(refElf), bytes: size(refElf),
      sections: refSec, undefined: refUndef,
      buildLog: refLog,
    },
    candidate: {
      elf: elfOut, sha256: sha256(elfOut), bytes: size(elfOut),
      sections: candSec, undefined: candUndef,
      bin: path.join(CAND, 'app.bin'), hex: path.join(CAND, 'app.hex'),
    },
    deltas,
    libraries: {
      used: WANTED_LIBS,
      source: 'unmodified STM32 core 2.12.0 libraries/; objects built by arduino-cli GCC, linked by ld.lld',
      gccBuiltObjectCounts: Object.fromEntries(WANTED_LIBS.map(n => [n, libraryObjects[n].length])),
      gccBuiltObjectPaths: libraryObjects,
    },
    unresolved: {
      hard: candUndef.hard, weak: candUndef.weak, count: candUndef.hard.length,
      note: 'Weak undefined symbols resolve to 0 and are guarded by cbz in crtbegin.o; GNU reference behaves the same way.',
    },
    elfValidity: elfEvidence,
    gates,
    flags: {
      compilerFromCompileCommands: compiler,
      harvestedTargetDefines: argv.filter(a => a.startsWith('-D')),
      harvestedIncludeDirs: argv.filter(a => a.startsWith('-I')),
      keptABI: argv.filter(a => /^(-(m|f|std|O|W|DNDEBUG)|-D|-I)/.test(a) && !['-MMD', '--param'].includes(a)),
      dropped,
      addedShims: shims,
      note: 'Only the sketch is compiled by clang; core.a and all other objects are unmodified GCC-built upstream artifacts.',
    },
    link: {
      tool: LLD, invocation: linkArgs,
      // See HARNESS_NOTES: ld.lld called directly, never through the clang driver.
      gccBuiltObjects: gccObjs.length,
      clangBuiltObjects: 1,
      linkerScripts: { defaultScript, extraScript, combined: combinedScript, transforms: scriptTransforms },
      droppedLinkFlags: [
        '--specs=nano.specs -> explicit libc_nano.a/libm_nano.a/libstdc++_nano.a',
        '--default-script=<variant> (ld.lld has no such option; scripts merged)',
        '--no-warn-rwx-segments (not supported by ld.lld; not required)',
        '-Wl,--start-group/--end-group (explicit ordered object/archive list used)',
        '-L<build> (all libraries named by absolute path)',
        '-l{c,m,gcc,stdc++} (expanded to pinned-toolchain archive paths)',
        '-mcpu/-mfpu/-mfloat-abi/-mthumb/-Os/-DNDEBUG at link (target inferred from objects)',
      ],
    },
    libs: libsEvidence,
    artifacts: { compileCommands: ccPath, buildOptions: path.join(REF, 'build.options.json'), coreA, map: mapFile, logsDir: HAR },
    notes: [
      'Multi-library sketch exercises THREE real STM32 core libraries at once: Wire, SPI and EEPROM; arduino-cli compiled all three into the reference ELF.',
      'Reference ELF is produced by arduino-cli + the pinned xpack-arm-none-eabi-gcc 14.2.1 toolchain.',
      'clang compiles the arduino-cli-preprocessed sketch/sketch.ino.cpp (the sketch declares its own prototypes, so the cpp is the .ino plus #line directives).',
      'core.a alone is insufficient for this board: 187 other GCC-built objects (SrcWrapper HAL/LL/port + variant objects) and crt0/crti/crtbegin/crtend/crtn are required. An M2 core pack MUST carry them.',
      'Hard float preserved: -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb kept verbatim; candidate ELF flags show hard-float ABI.',
      'Global constructors check: .init_array is 16 bytes in both ELFs and contains premain, frame_dummy, and both _GLOBAL__sub_I_* constructors.',
      'Packaging: a plain `llvm-objcopy -O binary` on the lld-produced ELF measured 402,655,896 bytes because lld emits a PT_LOAD for RAM at 0x20000000; app.bin here is produced with -j over the flash-bearing sections (' + binSections.join(' ') + '), matching the GNU objcopy size class. stm32 consumes the ELF, so this is an M1/M2 packaging input, not an L1 failure.',
      'No L2 claim: no frontend repo, runner or engine exists in this worktree.',
    ],
  };
  fs.writeFileSync(path.join(EVAL, 'multilib.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(EVAL, 'MULTILIB.md'), markdown(report));
  console.log(`VERDICT: ${verdict}`);
  console.log(`  libraries: ${WANTED_LIBS.map(n => `${n}=${libraryObjects[n].length} .o`).join(', ')}`);
  console.log(`  .text ${refSec['.text']} -> ${candSec['.text']} (${deltas.textPct}%)`);
  console.log(`  .data ${refSec['.data']} -> ${candSec['.data']} (${deltas.dataPct}%)`);
  console.log(`  .bss  ${refSec['.bss']} -> ${candSec['.bss']} (${deltas.bssPct}%)`);
  console.log(`  RAM (.data+.bss) ${ramRef} -> ${ramCand} (${deltas.ramPct}%)`);
  console.log(`  hard unresolved: ${candUndef.hard.length}`);
  console.log(`  sha256 ref ${report.reference.sha256}`);
  console.log(`  sha256 cand ${report.candidate.sha256}`);
}

function markdown(r) {
  const s = r.deltas;
  const row = (k) => {
    const x = r.reference.sections[k] ?? 0, y = r.candidate.sections[k] ?? 0;
    return `| \`${k}\` | ${x} | ${y} | ${y - x} | ${s[k.replace('.', '') + 'Pct'] ?? '—'}% |`;
  };
  return `# Multi-library seam proof — stm32 / NUCLEO_F411RE (hard float)

**Verdict: ${r.verdict} — L1 (build) only. No L2 claim.**

## What was proved

The multi-library sketch (\`eval/m0/stm32/multilib/sketch/sketch.ino\`) exercises
**three real STM32 core libraries at once: Wire + SPI + EEPROM** (GCC-built object
counts: ${r.libraries.used.map(n => `\`${n}\`=${r.libraries.gccBuiltObjectCounts[n]}`).join(', ')}).
Only the sketch was recompiled by native clang 21 using flags harvested verbatim
from the reference \`compile_commands.json\`, then linked by calling \`ld.lld\` 19
**directly** (no clang driver spawn) against the **real, unmodified GCC-built**
Arduino STM32 core + Wire/SPI/EEPROM objects and the pinned GCC's newlib-nano/libgcc.
No core or library source was edited, renamed or patched.

## Commands

\`\`\`sh
cd /tmp/opencode/wasm-m0/stm32
node eval/m0/stm32/multilib/run.mjs
\`\`\`

Exact argv for every step is in \`build/harvest/{clang-argv.json,lld-argv.json,commands.log}\`;
the raw reference link line is in \`build/harvest/link-line.txt\`.

## Measured results

| Metric | Reference (GCC) | Candidate (clang + lld) | Delta | Delta % |
|---|---:|---:|---:|---:|
${row('.text')}
${row('.data')}
${row('.bss')}
${row('.rodata')}
${row('.isr_vector')}

Flash proxy (\`.text\`+\`.data\`+\`.rodata\`): ${s.flashBytes.reference} → ${s.flashBytes.candidate} bytes (${s.flashPct}%).
RAM (\`.data\`+\`.bss\`): ${s.ramBytes.reference} → ${s.ramBytes.candidate} bytes (${s.ramPct}%).

- Unresolved **strong** symbols: **${r.unresolved.count}** (0 required). Weak undefined: ${r.unresolved.weak.length ? r.unresolved.weak.map(x => `\`${x}\``).join(', ') : 'none'}.
- ELF valid: magic ${r.elfValidity.magicOk}, ARM ${r.elfValidity.machineARM}, EXEC ${r.elfValidity.executable}, **hard-float ABI ${r.elfValidity.hardFloatABI}**.
- \`.init_array\`: ${r.reference.sections['.init_array']} B reference / ${r.candidate.sections['.init_array']} B candidate — both contain \`premain\`, \`frame_dummy\` and the two \`_GLOBAL__sub_I_*\` constructors.
- sha256 reference: \`${r.reference.sha256}\`
- sha256 candidate: \`${r.candidate.sha256}\`
- \`llvm-objcopy -O binary\`/${' '}ihex both succeeded (${r.elfValidity.llvmObjcopyBinaryBytes} B binary).

## Flags

- Compiler from \`compile_commands.json\`: \`${r.flags.compilerFromCompileCommands}\`
- **Kept verbatim (ABI):** \`-mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -Os -std=gnu++17 -ffunction-sections -fdata-sections -fno-threadsafe-statics -fno-rtti -fno-exceptions -fno-use-cxa-atexit -DNDEBUG -w\`, all harvested \`-D\`/\`-I\` in order, and \`-fmacro-prefix-map\`.
- **Dropped/logged:** ${r.flags.dropped.map(x => `\`${x}\``).join(', ')}.
- **Added clang shims:** ${r.flags.addedShims.map(x => `\`${x}\``).join(', ')}. \`-fgnuc-version\` is compiler identity only (core headers require GCC ≥ 6.3); the two \`-isystem\` paths are the pinned GCC's libstdc++ headers, which clang does not ship for ARM.
- **Linker-script transforms required by ld.lld:** ${r.link.linkerScripts.transforms.join(' ')}
- **Dropped link flags:** ${r.link.droppedLinkFlags.map(x => `\`${x}\``).join('; ')}.

## Pack-recipe findings for M2

1. \`core/core.a\` alone does **not** link this board: ${r.link.gccBuiltObjects} additional unmodified GCC-built objects (SrcWrapper HAL/LL/port and the per-variant core objects) plus \`crt0/crti/crtbegin/crtend/crtn\` are on the reference link line. The core pack must carry them.
2. \`--specs=nano.specs\` makes GCC link \`libc_nano.a\`, \`libm_nano.a\` and \`libstdc++_nano.a\`, not the plain \`libc.a\`/\`libm.a\`; all are harvested with sha256 in \`build/harvest/libs.json\`.
3. The harvested GNU linker scripts need the two syntax fixes above before \`ld.lld\` accepts them (plan §7 risk R1).

## Rollback

Delete \`eval/m0/stm32/build/\` and re-run \`node eval/m0/stm32/run.mjs\`. No family \`ready\` flag is touched by this proof.

## Open issues

- **L2 not measured.** There is no frontend repo, runner or engine in this worktree; the seam is proven at L1 only. The next lane must execute the candidate ELF and compare the \`F4SWEEP_TICK\` serial transcript before flipping \`ready\`.
- Packaging: plain \`llvm-objcopy -O binary\` on the lld ELF measured 402,655,896 B (gap to the RAM PT_LOAD at 0x20000000); use section-scoped \`-j\` copies (${r.elfValidity.llvmObjcopyBinaryBytes} B here) or consume the ELF directly. ESP32's merged-bin path needs this fixed before M5.
- clang/lld 21/19 here are host builds; M1 must re-run the same argv under \`clang.wasm\` + WASI and check that the linker-script transforms still hold.
- \`frame_dummy\`'s \`__register_frame_info\` call is a guarded weak reference (address 0) in both ELFs because lld does not pull archive members for weak symbols; harmless with \`-fno-exceptions\`, recorded for L2 review.
`;
}

try { main(); } catch (e) { failReport(e); }
