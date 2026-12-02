#!/usr/bin/env node
// Native L1 seam proof for the two board-extra STM32 boards:
//   node eval/m0/board-extra/stm32-seam.mjs --board f401
//   node eval/m0/board-extra/stm32-seam.mjs --board f429
//
// Exactly the f1-seam recipe (arduino-cli reference -> clang sketch -> ld.lld
// against unmodified GCC objects), but every MCU/FPU/float-abi property is read
// from the pinned STMicroelectronics:stm32@2.12.0 boards.txt and compared to the
// harvested compile_commands.json. F411 flags are never reused. L1 only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));                 // eval/m0/board-extra
const ROOT = path.resolve(HERE, '../../..');                               // worktree root
const MAIN = process.env.WASM_MAIN_ROOT || '/home/danish1075/Pictures/wasm-compiler';
const CANON = path.join(ROOT, 'packs/pack-format.mjs');                     // verbatim main copy
const { abiFlagsFrom, flagsHash } = await import(CANON);

const CLI = '/home/danish1075/bin/arduino-cli';
const CLI_CFG = path.join(ROOT, 'toolchain/arduino-cli-board-extra.yaml');
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const CORES = '/home/danish1075/.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0';
const BOARDS_TXT = path.join(CORES, 'boards.txt');

const BOARDS = {
  f401: { fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE', board: 'NUCLEO_F401RE',
    boardId: 'Nucleo_64', pnum: 'NUCLEO_F401RE', target: 'cortex-m4', floatAbi: 'hard' },
  f429: { fqbn: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI', board: 'NUCLEO_F429ZI',
    boardId: 'Nucleo_144', pnum: 'NUCLEO_F429ZI', target: 'cortex-m4', floatAbi: 'hard' },
};
const key = (process.argv.find(a => a.startsWith('--board=')) || '').slice(8)
  || process.argv[process.argv.indexOf('--board') + 1];
const B = BOARDS[key];
if (!B) { console.error('usage: stm32-seam.mjs --board f401|f429'); process.exit(2); }

const BUILD = path.join(HERE, key, 'build');
const REF = path.join(BUILD, 'reference');
const CAND = path.join(BUILD, 'candidate');
const HAR = path.join(BUILD, 'harvest');
const SEAM = path.join(HERE, `${key}-seam.json`);

const commandLog = [];
function run(cmd, args, logFile) {
  commandLog.push([cmd, ...args]);
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH ?? '0' } });
  const out = (r.stdout || '') + (r.stderr || '');
  if (logFile) fs.writeFileSync(logFile, out);
  return { status: r.status, out, error: r.error ? String(r.error) : '' };
}
const must = (c, m) => { if (!c) throw new Error(m); };
const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const size = (p) => fs.statSync(p).size;
const pct = (c, r) => r === 0 ? null : Math.round(((c - r) / r) * 1e6) / 1e4;
const band = (p, lo, hi) => p !== null && p >= lo && p <= hi;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function boardsTxtProperties() {
  const text = fs.readFileSync(BOARDS_TXT, 'utf8');
  const prefix = `${B.boardId}.menu.pnum.${B.pnum}.`;
  const lines = text.split('\n').filter(l => l.startsWith(prefix));
  must(lines.length > 0, `no boards.txt lines for ${prefix}`);
  const props = {};
  for (const l of lines) {
    const i = l.indexOf('=');
    props[l.slice(prefix.length, i)] = l.slice(i + 1);
  }
  must(props['build.mcu'] === B.target, `boards.txt mcu ${props['build.mcu']} != ${B.target}`);
  must(props['build.fpu'] === '-mfpu=fpv4-sp-d16', `boards.txt fpu ${props['build.fpu']} unexpected`);
  must(props['build.float-abi'] === '-mfloat-abi=hard', `boards.txt float-abi ${props['build.float-abi']} unexpected`);
  return { path: BOARDS_TXT, sha256: sha256(BOARDS_TXT), prefix,
    lines: lines.slice(0, 30), properties: props };
}

function sections(elf, readelf) {
  const r = spawnSync(readelf, ['-W', '-S', elf], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  must(r.status === 0, `readelf failed on ${elf}: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/);
    if (m) out[m[1]] = parseInt(m[5], 16);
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
    schema: 1, family: 'stm32', fqbn: B.fqbn, board: B.board, level: 'L1',
    verdict: 'blocked/fail', l1: false, l2Claim: false, ready: false,
    error: String(err && err.stack || err),
    notes: ['No engine in this worktree; L2 cannot be claimed.', 'No flags were hand-written: failure recorded, not guessed.'],
  };
  fs.mkdirSync(HERE, { recursive: true });
  fs.writeFileSync(SEAM, JSON.stringify(report, null, 2) + '\n');
  console.error('FAIL:', report.error);
  process.exitCode = 1;
}

function main() {
  const boardsTxt = boardsTxtProperties();
  fs.rmSync(BUILD, { recursive: true, force: true });
  for (const d of [REF, CAND, HAR, path.join(CAND, 'link')]) fs.mkdirSync(d, { recursive: true });

  const refLog = path.join(HAR, 'reference-compile.log');
  const ref = run(CLI, ['--config-file', CLI_CFG, 'compile', '--fqbn', B.fqbn, '--verbose',
    '--build-path', REF, path.join(HERE, key, 'sketch')], refLog);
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

  // Never reuse F411 flags: the harvested target flags must match boards.txt exactly.
  const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb|arch)/.test(a));
  const expectedTarget = ['-mcpu=cortex-m4', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard', '-mthumb'];
  for (const f of expectedTarget) must(targetFlags.includes(f), `harvested ${key} flags missing ${f}: ${JSON.stringify(targetFlags)}`);
  must(targetFlags.includes(boardsTxt.properties['build.fpu']) &&
       targetFlags.includes(boardsTxt.properties['build.float-abi']),
    `harvested float ABI differs from boards.txt: ${JSON.stringify(targetFlags)}`);

  const gccRoot = path.resolve(path.dirname(compiler), '..');
  const gccExe = path.join(gccRoot, 'bin', 'arm-none-eabi-gcc');
  const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  must(gccVer, `cannot derive GCC version from ${gccRoot}`);
  const readelf = path.join(gccRoot, 'bin', 'arm-none-eabi-readelf');
  const nm = path.join(gccRoot, 'bin', 'arm-none-eabi-nm');

  const probe = run(gccExe, [...targetFlags, '-print-libgcc-file-name']);
  must(probe.status === 0, `gcc multilib probe failed: ${probe.out}`);
  const libgccFile = path.resolve(probe.out.trim());
  must(fs.existsSync(libgccFile), `libgcc.a not found at ${libgccFile}`);
  const crtDir = path.dirname(libgccFile);
  const gccCoreDir = path.join(gccRoot, 'lib', 'gcc', 'arm-none-eabi', gccVer);
  const multilibRel = path.relative(gccCoreDir, crtDir);
  const sysLibDir = path.join(gccRoot, 'arm-none-eabi', 'lib', multilibRel);
  const cppIncBase = path.join(gccRoot, 'arm-none-eabi', 'include', 'c++', gccVer);
  // Hard-float multilib for fpv4-sp-d16, never the F1 nofp or a double-FPU fpv8 multilib.
  must(multilibRel.includes('v7e-m') && multilibRel.endsWith('/hard'),
    `unexpected ${key} multilib ${multilibRel}; expected a hard-float v7e-m multilib`);
  must(!multilibRel.includes('nofp'), `${key} multilib must not be nofp: ${multilibRel}`);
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

  const cleanLog = ref.out.replace(/\x1b\[[0-9;]*m/g, '');
  const linkLine = cleanLog.split('\n').find(l => l.includes('--unresolved-symbols=report-all'));
  must(linkLine, 'reference link line not found in verbose output');
  fs.writeFileSync(path.join(HAR, 'link-line.txt'), linkLine + '\n');
  const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
  const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
  const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
  must(defaultScript && extraScript, 'both linker scripts must be present in the reference link');
  const objRe = new RegExp(esc(REF) + '\\/[^\\s]+\\.o', 'g');
  const gccObjs = [...new Set(linkLine.match(objRe) || [])]
    .filter(p => !p.endsWith('/sketch/sketch.ino.cpp.o'));
  must(gccObjs.length > 0, 'no GCC-built objects harvested from link line');
  const coreA = path.join(REF, 'core', 'core.a');
  must(fs.existsSync(coreA), 'reference core/core.a missing');
  for (const o of gccObjs) must(fs.existsSync(o), `direct object missing: ${o}`);

  const defines = argv.filter(a => a.startsWith('-D'));
  const includes = argv.filter(a => a.startsWith('-I'));
  const abiFlags = abiFlagsFrom(argv);
  const plan = {
    schema: 1, kind: 'family-plan', family: 'stm32', board: B.board, fqbn: B.fqbn,
    arduinoCli: '1.5.1', coreVersion: '2.12.0', target: B.target, floatAbi: B.floatAbi,
    abiFlags, defines, compiler: 'arm-none-eabi-g++',
    // -I directories live in compile_commands.json (host evidence), not in a plan:
    // plans contain only pack-relative paths and must never carry host paths.
    includeDirs: [],
    artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
    placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}'],
    harvestedNotes: [
      `${key}: -mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard read from boards.txt (sha ${boardsTxt.sha256.slice(0, 12)}); F411 flags not reused`,
      'all flags/defines/includes harvested verbatim from compile_commands.json',
    ],
  };
  plan.flagsHash = flagsHash({ flags: abiFlags, defines });
  fs.writeFileSync(path.join(HAR, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

  // ld.lld has no --default-script: merge the two GNU scripts with the two R1 fixes.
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
  scriptTransforms.push('Merged variant --default-script + system --script (ld.lld has no --default-script).');
  const combinedScript = path.join(CAND, 'link', 'combined.ld');
  fs.writeFileSync(combinedScript, variant + '\n/* appended from platform system/ldscript.ld */\n' + insert + '\n');

  // clang compiles ONLY the preprocessed sketch; every other object is GCC-built.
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
  const shims = ['--target=arm-none-eabi', `--gcc-toolchain=${gccRoot}`, `-fgnuc-version=${gccVer}`,
    `-isystem${cppIncBase}`, `-isystem${cppIncMulti}`];
  const sketchOut = path.join(CAND, 'sketch.o');
  const clangArgs = [...shims, ...translated, '-c', sketchEntry.file, '-o', sketchOut];
  fs.writeFileSync(path.join(HAR, 'clang-argv.json'), JSON.stringify({ argv: clangArgs, dropped, shims }, null, 2) + '\n');
  const clang = run(CLANGXX, clangArgs, path.join(HAR, 'clang-compile.log'));
  must(clang.status === 0, `clang compile failed (${clang.status}):\n${clang.out.slice(-4000)}`);
  must(fs.existsSync(sketchOut), 'clang object missing');

  const mapFile = path.join(CAND, 'app.map');
  const elfOut = path.join(CAND, 'app.elf');
  const linkArgs = [
    '-m', 'armelf', '--gc-sections', '--entry=Reset_Handler', '--unresolved-symbols=report-all',
    '--warn-common', '--cref', '--check-sections', ...defsyms,
    '-T', combinedScript, `-Map=${mapFile}`, '-o', elfOut,
    libs.crt0, libs.crti, libs.crtbegin, ...gccObjs, sketchOut, coreA,
    libs.libstdcxxNano, libs.libcNano, libs.libmNano, libs.libgcc, libs.crtend, libs.crtn,
  ];
  fs.writeFileSync(path.join(HAR, 'lld-argv.json'), JSON.stringify(linkArgs, null, 2) + '\n');
  const lld = run(LLD, linkArgs, path.join(HAR, 'lld-link.log'));
  must(lld.status === 0, `ld.lld link failed (${lld.status}):\n${lld.out.slice(-8000)}`);
  must(fs.existsSync(elfOut), 'candidate ELF missing');

  const earlySec = sections(elfOut, readelf);
  const binSections = ['.isr_vector', '.text', '.rodata', '.ARM', '.preinit_array', '.init_array', '.fini_array', '.data'].filter(k => (earlySec[k] ?? 0) > 0);
  const objc = run(OBJCOPY, ['-O', 'binary', ...binSections.flatMap(s => ['-j', s]), elfOut, path.join(CAND, 'app.bin')]);
  must(objc.status === 0, `llvm-objcopy -O binary failed: ${objc.out}`);
  const objh = run(OBJCOPY, ['-O', 'ihex', elfOut, path.join(CAND, 'app.hex')]);
  must(objh.status === 0, `llvm-objcopy -O ihex failed: ${objh.out}`);
  fs.writeFileSync(path.join(HAR, 'commands.log'), commandLog.map(c => JSON.stringify(c)).join('\n') + '\n');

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
    ramPct: pct(ramCand, ramRef), ramBytes: { reference: ramRef, candidate: ramCand },
    flashPct: pct(flashCand, flashRef), flashBytes: { reference: flashRef, candidate: flashCand },
  };
  const bands = { text: band(deltas.textPct, -10, 25), ram: band(deltas.ramPct, -10, 10),
    source: 'plan.md §9.3: text -10%..+25%, RAM ±10%, 0 unresolved' };
  const gates = {
    clangCompiled: true, lldLinked: true,
    zeroHardUnresolved: candUndef.hard.length === 0,
    elfValid: magicOk && elfEvidence.machineARM && elfEvidence.executable && elfEvidence.hardFloatABI,
    boardsTxtFloatAbiMatch: true,
    textWithinMinus10Plus25: bands.text, ramWithinPlusMinus10: bands.ram,
  };
  const l1 = Object.values(gates).every(Boolean);
  const report = {
    schema: 1, family: 'stm32', fqbn: B.fqbn, board: B.board, generatedBy: 'eval/m0/board-extra/stm32-seam.mjs',
    coreVersion: '2.12.0', arduinoCliVersion: '1.5.1', clangVersion: '21.1.8', lldVersion: '19.0.1',
    target: B.target, floatAbi: B.floatAbi, sourceDateEpoch: process.env.SOURCE_DATE_EPOCH ?? '0',
    verdict: l1 ? 'L1-build pass' : 'blocked/fail', level: 'L1', l1, l1Succeeded: l1,
    l2Claim: false, l2Note: 'No frontend repo/engine in this worktree; L2 execution cannot be claimed.',
    ready: false,
    boardsTxt: boardsTxt,
    reference: { elf: refElf, sha256: sha256(refElf), bytes: size(refElf), sections: refSec, undefined: refUndef, buildLog: refLog },
    candidate: { elf: elfOut, sha256: sha256(elfOut), bytes: size(elfOut), sections: candSec, undefined: candUndef,
      bin: path.join(CAND, 'app.bin'), hex: path.join(CAND, 'app.hex') },
    sections: secCompare, deltas, bands, gates,
    unresolved: { hard: candUndef.hard, weak: candUndef.weak, count: candUndef.hard.length },
    elfValidity: elfEvidence,
    flags: { compilerFromCompileCommands: compiler, targetFlags, abiFlags, defines, includes,
      flagsHash: plan.flagsHash, compilerFromMultilibDir: multilibRel, shims, dropped,
      note: `FPU/float-abi for ${B.board} are read from boards.txt (${boardsTxt.sha256.slice(0, 12)}), never from F411 memory.` },
    link: { tool: LLD, invocation: linkArgs, gccBuiltObjects: gccObjs.length, clangBuiltObjects: 1,
      directObjects: gccObjs.map(p => path.relative(REF, p)),
      linkerScripts: { defaultScript, extraScript, combined: combinedScript, transforms: scriptTransforms },
      droppedLinkFlags: [
        '--specs=nano.specs -> explicit libc_nano.a/libm_nano.a/libstdc++_nano.a',
        '--default-script=<variant> (ld.lld has no such option; scripts merged)',
        '--no-warn-rwx-segments (not supported by ld.lld; not required)',
        '-Wl,--start-group/--end-group (explicit ordered object/archive list used)',
        '-L<build> (all libraries named by absolute path)',
        '-l{c,m,gcc,stdc++} (expanded to pinned-toolchain archive paths)',
      ] },
    libs: libsEvidence,
    artifacts: { compileCommands: ccPath, buildOptions: boPath, coreA, map: mapFile, logsDir: HAR,
      harvestedPlan: path.join(HAR, 'plan.json') },
    notes: [
      `Reference ELF by arduino-cli 1.5.1 + pinned xpack-arm-none-eabi-gcc ${gccVer}.`,
      `${B.board} is hard-float Cortex-M4 (-mfpu=fpv4-sp-d16 -mfloat-abi=hard); GCC selected ${multilibRel}.`,
      'Only the arduino-cli-preprocessed sketch was compiled by clang; every other object is unmodified GCC output.',
      'ld.lld invoked directly, never through the clang driver.',
      'No L2 claim: no frontend repo, runner or engine in this worktree; ready stays false.',
    ],
  };
  fs.writeFileSync(SEAM, JSON.stringify(report, null, 2) + '\n');
  console.log(`${key}: VERDICT ${report.verdict} (L1=${l1})`);
  console.log(`  .text ${refSec['.text']} -> ${candSec['.text']} (${deltas.textPct}%)`);
  console.log(`  RAM ${ramRef} -> ${ramCand} (${deltas.ramPct}%)  hard unresolved ${candUndef.hard.length}`);
  console.log(`  flagsHash ${plan.flagsHash}  multilib ${multilibRel}`);
  console.log(`  wrote ${SEAM}`);
}
try { main(); } catch (e) { failReport(e); }
