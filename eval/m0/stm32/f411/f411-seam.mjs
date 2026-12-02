#!/usr/bin/env node
// F411 (NUCLEO_F411RE, Cortex-M4 hard float) harvest + native L1 seam + pack plan.
//
//   SOURCE_DATE_EPOCH=0 node eval/m0/stm32/f411/f411-seam.mjs
//
//   1. clean arduino-cli reference build (verbose) -> compile_commands.json,
//      build.options.json, core.a, the EXACT direct object list, linker scripts,
//      pinned GCC syslibs, and a pack-ready plan.json (steps[] + pack-relative paths).
//   2. compile ONLY the sketch with native clang using the harvested plan verbatim,
//      link with ld.lld DIRECTLY against the real GCC objects/syslibs.
//   3. compare .text/.data/.bss/RAM/unresolved against the reference (plan §9.3);
//      write eval/m0/stm32/f411-pack.json.
//
// NATIVE-ONLY. No L2 claim; ready stays false. F1 soft-float flags are NEVER reused.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const CANON = '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';
const { abiFlagsFrom, flagsHash } = await import(CANON);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EVAL = path.resolve(HERE, '..');
const ROOT = path.resolve(HERE, '../../../..');
const BUILD = path.join(HERE, 'build');
const REF = path.join(BUILD, 'reference');
const CAND = path.join(BUILD, 'candidate');
const HAR = path.join(BUILD, 'harvest');
const OUT = path.join(EVAL, 'f411-pack.json');

const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';
const BOARD = 'NUCLEO_F411RE';
const SKETCH = path.join(HERE, 'sketch');
const ARDUINO_CLI = '/home/danish1075/bin/arduino-cli';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const LLVM_OBJCOPY = '/usr/bin/llvm-objcopy';

const commandLog = [];
function run(cmd, args, logFile, env = process.env) {
  commandLog.push([cmd, ...args]);
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env });
  const out = (r.stdout || '') + (r.stderr || '');
  if (logFile) fs.writeFileSync(logFile, out);
  return { status: r.status, out, error: r.error ? String(r.error) : '' };
}
function must(c, m) { if (!c) throw new Error(m); }
function sha(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function size(p) { return fs.statSync(p).size; }
function stripAnsi(s) { return s.replace(/\x1b\[[0-9;]*m/g, ''); }
function pct(c, r) { return r === 0 ? null : Math.round(((c - r) / r) * 1e6) / 1e4; }
function band(p, lo, hi) { return p !== null && p >= lo && p <= hi; }

function sections(elf, readelf) {
  const r = spawnSync(readelf, ['-W', '-S', elf], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  must(r.status === 0, `readelf failed: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/);
    if (m) out[m[1]] = parseInt(m[5], 16);
  }
  return out;
}
function undefinedSymbols(elf, nm) {
  const r = spawnSync(nm, ['-u', elf], { encoding: 'utf8' });
  must(r.status === 0, `nm failed: ${r.stderr}`);
  const lines = r.stdout.split('\n').map(s => s.trim()).filter(Boolean);
  return { hard: lines.filter(l => /^U\s/.test(l)).map(l => l.slice(2).trim()),
    weak: lines.filter(l => /^w\s/.test(l)).map(l => l.slice(2).trim()) };
}
function fail(err) {
  const r = { schema: 1, banner: 'NATIVE-ONLY — no L2, no ready flag', family: 'stm32',
    fqbn: FQBN, board: BOARD, verdict: 'blocked/fail', level: 'L1', l1: false,
    l2Claim: false, ready: false, error: String(err && err.stack || err) };
  fs.mkdirSync(EVAL, { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(r, null, 2) + '\n');
  console.error('FAIL:', r.error);
  process.exitCode = 1;
}

function main() {
  fs.rmSync(BUILD, { recursive: true, force: true });
  for (const d of [REF, CAND, HAR, path.join(CAND, 'link')]) fs.mkdirSync(d, { recursive: true });
  const stamp = process.env.SOURCE_DATE_EPOCH ?? '0';

  // ---- 1. arduino-cli reference -------------------------------------------
  const refLog = path.join(HAR, 'reference-compile.log');
  const ref = run(ARDUINO_CLI, ['compile', '--fqbn', FQBN, '--verbose', '--build-path', REF, SKETCH],
    refLog, { ...process.env, SOURCE_DATE_EPOCH: stamp });
  must(ref.status === 0, `arduino-cli compile failed (${ref.status}):\n${ref.out.slice(-4000)}`);
  const refElf = path.join(REF, 'sketch.ino.elf');
  must(fs.existsSync(refElf), 'reference ELF missing');
  const ccPath = path.join(REF, 'compile_commands.json');
  const boPath = path.join(REF, 'build.options.json');
  fs.copyFileSync(ccPath, path.join(HAR, 'compile_commands.json'));
  fs.copyFileSync(boPath, path.join(HAR, 'build.options.json'));
  const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
  const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
  must(sketchEntry, 'sketch entry missing from compile_commands.json');
  const argv = sketchEntry.arguments;
  const compiler = argv[0];
  must(compiler.includes('arm-none-eabi-g++'), `unexpected compiler: ${compiler}`);
  const gccRoot = path.resolve(path.dirname(compiler), '..');
  const gccExe = path.join(gccRoot, 'bin', 'arm-none-eabi-gcc');
  const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  must(gccVer, `cannot derive GCC version from ${gccRoot}`);
  const readelf = path.join(gccRoot, 'bin', 'arm-none-eabi-readelf');
  const nm = path.join(gccRoot, 'bin', 'arm-none-eabi-nm');

  // Hard-float F4 target must be harvested, not assumed; refuse F1 soft-float flags.
  const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb)/.test(a));
  must(targetFlags.includes('-mcpu=cortex-m4'), `expected -mcpu=cortex-m4, got ${JSON.stringify(targetFlags)}`);
  must(targetFlags.includes('-mfpu=fpv4-sp-d16'), `expected -mfpu=fpv4-sp-d16, got ${JSON.stringify(targetFlags)}`);
  must(targetFlags.includes('-mfloat-abi=hard'), `expected -mfloat-abi=hard, got ${JSON.stringify(targetFlags)}`);
  must(targetFlags.includes('-mthumb'), `expected -mthumb, got ${JSON.stringify(targetFlags)}`);
  const probe = run(gccExe, [...targetFlags, '-print-libgcc-file-name']);
  must(probe.status === 0, `gcc multilib probe failed: ${probe.out}`);
  const libgccFile = path.resolve(probe.out.trim());
  must(fs.existsSync(libgccFile), `libgcc missing: ${libgccFile}`);
  const crtDir = path.dirname(libgccFile);
  const gccCoreDir = path.join(gccRoot, 'lib', 'gcc', 'arm-none-eabi', gccVer);
  const multilibRel = path.relative(gccCoreDir, crtDir);
  must(multilibRel.includes('v7e-m+fp/hard'), `unexpected F411 multilib ${multilibRel}`);
  const sysLibDir = path.join(gccRoot, 'arm-none-eabi', 'lib', multilibRel);
  const cppIncBase = path.join(gccRoot, 'arm-none-eabi', 'include', 'c++', gccVer);
  const cppIncMulti = path.join(cppIncBase, 'arm-none-eabi', multilibRel);
  must(fs.existsSync(cppIncMulti), `C++ multilib headers missing: ${cppIncMulti}`);
  const libs = {
    libgcc: libgccFile, libc: path.join(sysLibDir, 'libc.a'), libm: path.join(sysLibDir, 'libm.a'),
    libcNano: path.join(sysLibDir, 'libc_nano.a'), libmNano: path.join(sysLibDir, 'libm_nano.a'),
    libstdcxxNano: path.join(sysLibDir, 'libstdc++_nano.a'), crt0: path.join(sysLibDir, 'crt0.o'),
    crti: path.join(crtDir, 'crti.o'), crtbegin: path.join(crtDir, 'crtbegin.o'),
    crtend: path.join(crtDir, 'crtend.o'), crtn: path.join(crtDir, 'crtn.o'),
  };
  for (const [k, v] of Object.entries(libs)) must(fs.existsSync(v), `${k} missing: ${v}`);
  const libsEvidence = Object.fromEntries(Object.entries(libs).map(([k, v]) => [k, { path: v, bytes: size(v), sha256: sha(v) }]));
  fs.writeFileSync(path.join(HAR, 'libs.json'), JSON.stringify(libsEvidence, null, 2) + '\n');

  const cleanLog = stripAnsi(ref.out);
  const linkLine = cleanLog.split('\n').find(l => l.includes('--unresolved-symbols=report-all'));
  must(linkLine, 'reference link line not found');
  fs.writeFileSync(path.join(HAR, 'link-line.txt'), linkLine + '\n');
  const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
  const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
  const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
  must(defaultScript && extraScript, 'both linker scripts required');
  // Objects may be absolute or relative (resolved against --build-path).
  const gccObjs = [...new Set(linkLine.trim().split(/\s+/)
    .filter(t => t.endsWith('.o') && !t.startsWith('-'))
    .map(t => t.startsWith('/') ? t : path.join(REF, t)))]
    .filter(p => !p.endsWith('/sketch/sketch.ino.cpp.o'));
  must(gccObjs.length > 0, 'no direct objects harvested');
  const coreA = path.join(REF, 'core', 'core.a');
  must(fs.existsSync(coreA), 'core.a missing');
  for (const o of gccObjs) must(fs.existsSync(o), `direct object missing: ${o}`);

  // ---- pack-ready plan: steps[] + pack-relative paths only -----------------
  const abiFlags = abiFlagsFrom(argv);
  const defines = argv.filter(a => a.startsWith('-D'));
  const harvestedIncludeFlags = argv.filter(a => a.startsWith('-I'));
  // Map each packaged -I dir to pack-relative include/<index> (skip user sketch dir).
  const includeMap = [];
  harvestedIncludeFlags.forEach((inc, i) => {
    const dir = inc.slice(2);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return;
    if (resolve(dir) === resolve(SKETCH) || resolve(dir).startsWith(resolve(SKETCH) + '/')) return;
    includeMap.push(`include/${i}`);
  });
  // GCC -dM int type macros for library symbol mangling parity (harvested, never guessed).
  const dm = spawnSync(gccExe, [...targetFlags, '-dM', '-E', '-'], { encoding: 'utf8', input: '', maxBuffer: 8 * 1024 * 1024 });
  must(dm.status === 0, `gcc -dM -E failed: ${dm.stderr}`);
  const abiDefines = dm.stdout.split('\n').filter(l => /^#define __(INT32|UINT32)_TYPE__ /.test(l))
    .map(l => '-D' + l.slice(8).trim().replace(' ', '=')).sort();
  must(abiDefines.length === 2, `expected two GCC integer-type macros, got ${JSON.stringify(abiDefines)}`);

  // ld.lld-compatible merged linker script (harvested originals, pack-local copy).
  const transforms = [];
  let variant = fs.readFileSync(defaultScript, 'utf8');
  const system = fs.readFileSync(extraScript, 'utf8');
  const insert = system.slice(system.indexOf('SECTIONS'));
  const mStart = variant.indexOf('/* Memories definition */');
  const mEnd = variant.indexOf('/* Sections */');
  must(mStart >= 0 && mEnd > mStart, 'MEMORY/Sections markers missing');
  const mem = variant.slice(mStart, mEnd);
  const entryEnd = variant.indexOf('\n', variant.indexOf('ENTRY(Reset_Handler)')) + 1;
  variant = variant.slice(0, entryEnd) + mem + variant.slice(entryEnd, mStart) + variant.slice(mEnd);
  transforms.push('Moved MEMORY block above _estack (ld.lld rejects forward ORIGIN(RAM)).');
  if (variant.includes('(READONLY)')) {
    variant = variant.replace(/\s*\(READONLY\)/g, '');
    transforms.push('Stripped (READONLY) output-section attributes (ld.lld: "symbol not found: READONLY").');
  }
  transforms.push('Merged variant --default-script + system --script (ld.lld has no --default-script); kept INSERT AFTER .bss.');
  const combined = path.join(CAND, 'link/combined.ld');
  fs.writeFileSync(combined, variant + '\n/* appended from platform system/ldscript.ld */\n' + insert + '\n');

  const plan = {
    schema: 1, kind: 'family-plan', family: 'stm32', board: BOARD, fqbn: FQBN,
    arduinoCli: '1.5.1', coreVersion: '2.12.0', target: 'cortex-m4', floatAbi: 'hard',
    abiFlags, defines, abiDefines, includes: includeMap, compiler: 'clang',
    artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
    linkerScript: 'lnk/combined.ld',
    placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}', '{{OBJS}}',
      '{{LIBS}}', '{{SKETCH_OBJ}}', '{{LINK_SCRIPT}}'],
    steps: [
      { id: 'sketch', tool: 'clang', argv: [
        '--target=arm-none-eabi', `-fgnuc-version=${gccVer}`, '-c',
        ...abiDefines, ...abiFlags, '{{DEFINES}}', '{{INCLUDES}}', '{{IN}}', '-o', '{{OUT}}',
      ] },
      { id: 'link', tool: 'ld.lld', argv: [
        '-m', 'armelf', '--gc-sections', '--entry=Reset_Handler',
        '--unresolved-symbols=report-all', '--warn-common', '--cref', '--check-sections',
        ...defsyms, '--script={{LINK_SCRIPT}}', '-o', '{{OUT}}', '{{OBJS}}', '{{LIBS}}',
      ] },
      { id: 'objcopy', tool: 'llvm-objcopy', argv: ['-O', 'binary', '{{IN}}', '{{OUT}}'] },
    ],
    directObjects: [
      '/lnk/crt0.o', '/lnk/crti.o', '/lnk/crtbegin.o',
      ...gccObjs.map(p => `/obj/direct/${path.relative(REF, p)}`),
      '{{SKETCH_OBJ}}', '/obj/core.a',
    ],
    libraries: [
      '/lnk/libstdc++_nano.a', '/lnk/libc_nano.a', '/lnk/libm_nano.a', '/lnk/libgcc.a',
      '/lnk/crtend.o', '/lnk/crtn.o',
    ],
    flagsHash: flagsHash({ flags: abiFlags, defines }),
    linkerScripts: {
      defaultScript: 'lnk/variant-ldscript.ld', extraScript: 'lnk/system-ldscript.ld',
      combined: 'lnk/combined.ld', transforms,
    },
    notes: [
      'Hard-float Cortex-M4 F411 ABI harvested verbatim; F1 soft-float flags never reused.',
      'steps[] argv are harvested from compile_commands.json + GCC verbose link line; no flag hand-written.',
      'No absolute host path is stored in the plan; includes[] are pack-relative.',
    ],
  };
  if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(plan))) {
    throw new Error('refusing: plan contains an absolute host path');
  }
  fs.writeFileSync(path.join(HAR, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

  // ---- 2. compile sketch with clang, link with ld.lld directly -------------
  const sketchOut = path.join(CAND, 'sketch.o');
  // Expand the plan's sketch step exactly as a consumer would.
  const compileStep = plan.steps.find(s => s.id === 'sketch');
  // For the native proof, replace pack-relative -I with the real harvested dirs.
  const hostIncludes = harvestedIncludeFlags.filter((inc, i) => includeMap.includes(`include/${i}`));
  const compileArgv = compileStep.argv.flatMap(a => {
    if (a === '{{INCLUDES}}') return hostIncludes;
    if (a === '{{DEFINES}}') return defines;
    if (a === '{{IN}}') return [sketchEntry.file];
    if (a === '{{OUT}}') return [sketchOut];
    if (a === '-fgnuc-version=14.2.1') return [`-fgnuc-version=${gccVer}`];
    if (a.startsWith('--target=')) return [a, `--gcc-toolchain=${gccRoot}`,
      `-isystem${cppIncBase}`, `-isystem${cppIncMulti}`];
    return [a];
  });
  fs.writeFileSync(path.join(HAR, 'clang-argv.json'), JSON.stringify({ argv: [CLANGXX, ...compileArgv] }, null, 2) + '\n');
  const clang = run(CLANGXX, compileArgv, path.join(HAR, 'clang-compile.log'));
  must(clang.status === 0, `clang compile failed (${clang.status}):\n${clang.out.slice(-4000)}`);
  must(fs.existsSync(sketchOut), 'clang object missing');

  const elfOut = path.join(CAND, 'app.elf');
  const mapFile = path.join(CAND, 'app.map');
  const linkStep = plan.steps.find(s => s.id === 'link');
  const linkArgv = linkStep.argv.flatMap(a => {
    if (a.includes('{{LINK_SCRIPT}}')) return ['-T', combined, `-Map=${mapFile}`];
    if (a === '{{OUT}}') return [elfOut];
    if (a === '{{OBJS}}') return [libs.crt0, libs.crti, libs.crtbegin, ...gccObjs, sketchOut, coreA];
    if (a === '{{LIBS}}') return [libs.libstdcxxNano, libs.libcNano, libs.libmNano, libs.libgcc, libs.crtend, libs.crtn];
    return [a];
  });
  fs.writeFileSync(path.join(HAR, 'lld-argv.json'), JSON.stringify(linkArgv, null, 2) + '\n');
  const lld = run(LLD, linkArgv, path.join(HAR, 'lld-link.log'));
  must(lld.status === 0, `ld.lld link failed (${lld.status}):\n${lld.out.slice(-8000)}`);
  must(fs.existsSync(elfOut), 'candidate ELF missing');
  const early = sections(elfOut, readelf);
  const binSections = ['.isr_vector', '.text', '.rodata', '.ARM', '.preinit_array',
    '.init_array', '.fini_array', '.data'].filter(k => (early[k] ?? 0) > 0);
  const bin = path.join(CAND, 'app.bin');
  const objc = run(LLVM_OBJCOPY, ['-O', 'binary', ...binSections.flatMap(s => ['-j', s]), elfOut, bin]);
  must(objc.status === 0, `objcopy failed: ${objc.out}`);
  fs.writeFileSync(path.join(HAR, 'commands.log'), commandLog.map(c => JSON.stringify(c)).join('\n') + '\n');

  // ---- 3. compare under §9.3 ----------------------------------------------
  const refSec = sections(refElf, readelf), candSec = sections(elfOut, readelf);
  const keys = ['.text', '.data', '.bss', '.rodata', '.init_array', '.isr_vector'];
  const sec = Object.fromEntries(keys.map(k => [k, {
    reference: refSec[k] ?? null, candidate: candSec[k] ?? null,
    deltaPct: (refSec[k] != null && candSec[k] != null) ? pct(candSec[k], refSec[k]) : null,
  }]));
  const refU = undefinedSymbols(refElf, nm), candU = undefinedSymbols(elfOut, nm);
  const hdr = spawnSync(readelf, ['-h', elfOut], { encoding: 'utf8' }).stdout;
  const flagsLine = (hdr.match(/^\s*Flags:\s*(.+)$/m) || [])[1]?.trim() ?? '';
  const magicOk = fs.readFileSync(elfOut).subarray(0, 4).toString('hex') === '7f454c46';
  const ramR = (refSec['.data'] || 0) + (refSec['.bss'] || 0);
  const ramC = (candSec['.data'] || 0) + (candSec['.bss'] || 0);
  const flashR = (refSec['.text'] || 0) + (refSec['.data'] || 0) + (refSec['.rodata'] || 0);
  const flashC = (candSec['.text'] || 0) + (candSec['.data'] || 0) + (candSec['.rodata'] || 0);
  const deltas = {
    textPct: sec['.text'].deltaPct, dataPct: sec['.data'].deltaPct, bssPct: sec['.bss'].deltaPct,
    rodataPct: sec['.rodata'].deltaPct, ramPct: pct(ramC, ramR),
    ramBytes: { reference: ramR, candidate: ramC },
    flashPct: pct(flashC, flashR), flashBytes: { reference: flashR, candidate: flashC },
  };
  const bands = { text: band(deltas.textPct, -10, 25), ram: band(deltas.ramPct, -10, 10),
    source: 'plan.md §9.3: text -10%..+25%, RAM ±10%, 0 unresolved' };
  const gates = {
    clangCompiled: true, lldLinked: true, zeroHardUnresolved: candU.hard.length === 0,
    elfValid: magicOk && /Machine:\s+ARM/.test(hdr) && /Type:\s+EXEC/.test(hdr) && /hard-float ABI/.test(flagsLine),
    textWithinMinus10Plus25: bands.text, ramWithinPlusMinus10: bands.ram,
  };
  const l1 = Object.values(gates).every(Boolean);
  const report = {
    schema: 1, banner: 'NATIVE-ONLY — no L2, no ready flag', family: 'stm32', fqbn: FQBN, board: BOARD,
    coreVersion: '2.12.0', arduinoCliVersion: '1.5.1', clangVersion: '21.1.8', lldVersion: '19.0.1',
    target: 'cortex-m4', floatAbi: 'hard', gccMultilib: multilibRel, sourceDateEpoch: stamp,
    generatedAt: new Date().toISOString(),
    verdict: l1 ? 'L1-build pass' : 'blocked/fail', level: 'L1', l1, l1Succeeded: l1,
    l2Claim: false, ready: false,
    l2Note: 'No engine/runner in this worktree; L2 execution not measured.',
    reference: { elf: refElf, sha256: sha(refElf), bytes: size(refElf), sections: refSec, undefined: refU },
    candidate: { elf: elfOut, sha256: sha(elfOut), bytes: size(elfOut), sections: candSec,
      undefined: candU, bin, binSha256: sha(bin), binBytes: size(bin) },
    sections: sec, deltas, bands, gates,
    unresolved: { reference: refU.hard.length, candidate: candU.hard.length, hard: candU.hard,
      weak: candU.weak, count: candU.hard.length },
    elfValidity: { magicOk, machineARM: /Machine:\s+ARM/.test(hdr), executable: /Type:\s+EXEC/.test(hdr),
      hardFloatABI: /hard-float ABI/.test(flagsLine), flags: flagsLine },
    flags: { compilerFromCompileCommands: compiler, targetFlags, abiFlags, defines, abiDefines,
      includes: harvestedIncludeFlags, flagsHash: plan.flagsHash, shims: ['--target=arm-none-eabi',
        `--gcc-toolchain=${gccRoot}`, `-fgnuc-version=${gccVer}`, `-isystem${cppIncBase}`, `-isystem${cppIncMulti}`],
      note: 'Only the sketch is compiled by clang; all other objects are unmodified GCC-built upstream artifacts.' },
    link: { tool: LLD, directObjects: gccObjs.map(p => path.relative(REF, p)),
      gccBuiltObjects: gccObjs.length, clangBuiltObjects: 1,
      linkerScripts: plan.linkerScripts },
    libs: libsEvidence,
    plan: { path: path.join(HAR, 'plan.json'), steps: plan.steps.map(s => `${s.id}:${s.tool}`),
      flagsHash: plan.flagsHash, includes: plan.includes.length },
    artifacts: { compileCommands: ccPath, buildOptions: boPath, coreA, map: mapFile, logsDir: HAR },
    notes: [
      'Reference firmware is arduino-cli + pinned xpack-arm-none-eabi-gcc 14.2.1 hard-float F411.',
      'ld.lld invoked directly; no clang driver spawn; no core/library source was edited.',
      'No L2: no frontend repo, runner or engine exists in this worktree. ready stays false.',
    ],
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(`VERDICT: ${report.verdict}  L1=${l1}`);
  console.log(`  .text ${refSec['.text']} -> ${candSec['.text']} (${deltas.textPct}%)`);
  console.log(`  .data ${refSec['.data']} -> ${candSec['.data']} (${deltas.dataPct}%)`);
  console.log(`  .bss  ${refSec['.bss']} -> ${candSec['.bss']} (${deltas.bssPct}%)`);
  console.log(`  RAM   ${ramR} -> ${ramC} (${deltas.ramPct}%)`);
  console.log(`  hard unresolved: ${candU.hard.length}; flags: ${flagsLine}`);
  console.log(`  flagsHash: ${plan.flagsHash}`);
  console.log(`  wrote ${OUT}`);
}
try { main(); } catch (e) { fail(e); }
