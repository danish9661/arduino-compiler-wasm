#!/usr/bin/env node
// M0 "big firmware" seam: STM32F411RE with NINE real libraries at once from the
// 18 packed STM32 rows, plus the Adafruit BusIO dependency (10 libraries total).
//
//   SOURCE_DATE_EPOCH=0 node eval/m0/stm32/biglibs/run.mjs
//
//   1. arduino-cli reference build (verbose) -> compile_commands.json / build.options.json /
//      core.a / the EXACT direct object list (core + library objects) / linker scripts / syslibs.
//   2. compile ONLY the sketch with native clang using the harvested plan verbatim.
//   3. link with ld.lld 19 DIRECTLY against the real, unmodified GCC-built core and
//      library objects; compare sections / RAM / unresolved to reference under §9.3.
//
// NATIVE-ONLY: L1 (build) evidence. No L2 claim, no engine/runner, ready stays false.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const HERE = path.join(ROOT, 'eval/m0/stm32/biglibs');
const { abiFlagsFrom, flagsHash, deserializePack } =
  await import(path.join(ROOT, 'packs/pack-format.mjs'));

const BUILD = path.join(HERE, 'build');
const REF = path.join(BUILD, 'reference');
const CAND = path.join(BUILD, 'candidate');
const HAR = path.join(BUILD, 'harvest');
const OUT = path.join(HERE, 'biglibs.json');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const { list } = await import(path.join(MAIN, 'packs/stm32-library-store.mjs'));

const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';
const BOARD = 'NUCLEO_F411RE';
const SKETCH = path.join(HERE, 'sketch');
const ARDUINO_CLI = '/home/danish1075/bin/arduino-cli';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const LLVM_OBJCOPY = '/usr/bin/llvm-objcopy';

// The nine sketch libraries come from the 18 packed STM32 rows. BusIO is the
// SSD1306 dependency. Map store name -> build directory -> packed row name.
const LIBRARIES = [
  { row: 'Wire', dir: 'Wire' },
  { row: 'SPI', dir: 'SPI' },
  { row: 'EEPROM', dir: 'EEPROM' },
  { row: 'Servo', dir: 'Servo' },
  { row: 'SoftwareSerial', dir: 'SoftwareSerial' },
  { row: 'Adafruit NeoPixel', dir: 'Adafruit_NeoPixel' },
  { row: 'Adafruit GFX Library', dir: 'Adafruit_GFX_Library' },
  { row: 'Adafruit SSD1306', dir: 'Adafruit_SSD1306' },
  { row: 'RTClib', dir: 'RTClib' },
  { row: 'Adafruit BusIO', dir: 'Adafruit_BusIO' }, // dependency
];

const commandLog = [];
function run(cmd, args, logFile, env = process.env) {
  commandLog.push([cmd, ...args]);
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env });
  const out = (r.stdout || '') + (r.stderr || '');
  if (logFile) fs.writeFileSync(logFile, out);
  return { status: r.status, out, error: r.error ? String(r.error) : '' };
}
function must(c, m) { if (!c) throw new Error(m); }
function shaF(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function size(p) { return fs.statSync(p).size; }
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
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}
function fail(err) {
  const r = {
    schema: 1, banner: 'NATIVE-ONLY — no L2, no ready flag', family: 'stm32', fqbn: FQBN, board: BOARD,
    verdict: 'blocked/fail', level: 'L1', l1: false, l2Claim: false, ready: false,
    error: String(err && err.stack || err),
  };
  fs.mkdirSync(HERE, { recursive: true });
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
  const ref = run(ARDUINO_CLI,
    ['compile', '--fqbn', FQBN, '--verbose', '--build-path', REF, SKETCH], refLog,
    { ...process.env, SOURCE_DATE_EPOCH: stamp });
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
  const gccRoot = path.resolve(path.dirname(compiler), '..');
  const gccExe = path.join(gccRoot, 'bin', 'arm-none-eabi-gcc');
  const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  must(gccVer, `cannot derive GCC version from ${gccRoot}`);
  const readelf = path.join(gccRoot, 'bin', 'arm-none-eabi-readelf');
  const nm = path.join(gccRoot, 'bin', 'arm-none-eabi-nm');

  const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb)/.test(a));
  must(targetFlags.includes('-mcpu=cortex-m4') && targetFlags.includes('-mfloat-abi=hard'),
    'expected F411 hard-float target flags; refusing to guess');
  const probe = run(gccExe, [...targetFlags, '-print-libgcc-file-name']);
  must(probe.status === 0, `gcc multilib probe failed: ${probe.out}`);
  const libgccFile = path.resolve(probe.out.trim());
  must(fs.existsSync(libgccFile), `libgcc missing: ${libgccFile}`);
  const crtDir = path.dirname(libgccFile);
  const gccCoreDir = path.join(gccRoot, 'lib', 'gcc', 'arm-none-eabi', gccVer);
  const multilibRel = path.relative(gccCoreDir, crtDir);
  const sysLibDir = path.join(gccRoot, 'arm-none-eabi', 'lib', multilibRel);
  const cppIncBase = path.join(gccRoot, 'arm-none-eabi', 'include', 'c++', gccVer);
  const cppIncMulti = path.join(cppIncBase, 'arm-none-eabi', multilibRel);
  must(fs.existsSync(cppIncMulti), `C++ multilib headers missing: ${cppIncMulti}`);

  // Harvest GCC's builtin integer type macros. clang's arm-none-eabi target uses
  // `unsigned int` for uint32_t while this GCC uses `long unsigned int`; without
  // these harvested macros library symbols mangle differently (plan R8 / esp32-abi).
  const dm = spawnSync(gccExe, [...targetFlags, '-dM', '-E', '-'],
    { encoding: 'utf8', input: '', maxBuffer: 8 * 1024 * 1024 });
  must(dm.status === 0, `gcc -dM -E failed: ${dm.stderr}`);
  const abiDefines = dm.stdout.split('\n')
    .filter(l => /^#define __(INT32|UINT32)_TYPE__ /.test(l))
    // clang's -D needs the NAME=VALUE spelling for multi-token values.
    .map(l => '-D' + l.slice(8).trim().replace(' ', '=')).sort();
  must(abiDefines.length === 2, `expected two GCC integer-type macros, got ${JSON.stringify(abiDefines)}`);
  const libs = {
    libgcc: libgccFile, libc: path.join(sysLibDir, 'libc.a'), libm: path.join(sysLibDir, 'libm.a'),
    libcNano: path.join(sysLibDir, 'libc_nano.a'), libmNano: path.join(sysLibDir, 'libm_nano.a'),
    libstdcxxNano: path.join(sysLibDir, 'libstdc++_nano.a'), crt0: path.join(sysLibDir, 'crt0.o'),
    crti: path.join(crtDir, 'crti.o'), crtbegin: path.join(crtDir, 'crtbegin.o'),
    crtend: path.join(crtDir, 'crtend.o'), crtn: path.join(crtDir, 'crtn.o'),
  };
  for (const [k, v] of Object.entries(libs)) must(fs.existsSync(v), `${k} missing: ${v}`);
  const libsEvidence = Object.fromEntries(Object.entries(libs).map(([k, v]) => [k, { path: v, bytes: size(v), sha256: shaF(v) }]));

  const cleanLog = stripAnsi(ref.out);
  const linkLine = cleanLog.split('\n').find(l => l.includes('--unresolved-symbols=report-all'));
  must(linkLine, 'reference link line not found');
  fs.writeFileSync(path.join(HAR, 'link-line.txt'), linkLine + '\n');
  const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
  const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
  const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
  must(defaultScript && extraScript, 'both linker scripts required');
  // arduino-cli may emit RELATIVE object paths (resolved against --build-path)
  // or absolute ones; harvest both forms verbatim from the link line.
  const gccObjs = [...new Set(linkLine.trim().split(/\s+/)
    .filter(t => t.endsWith('.o') && !t.startsWith('-'))
    .map(t => t.startsWith('/') ? t : path.join(REF, t)))]
    .filter(p => !p.endsWith('/sketch/sketch.ino.cpp.o'));
  must(gccObjs.length > 0, 'no GCC-built objects harvested');
  const coreA = path.join(REF, 'core', 'core.a');
  must(fs.existsSync(coreA), 'core.a missing');
  for (const o of gccObjs) must(fs.existsSync(o), `direct object missing: ${o}`);

  // Prove each library contributed a real GCC-built object and that it is the
  // SAME object carried by the corresponding packed STM32 library row.
  const packedRows = Object.fromEntries(list().filter(r => r.status === 'packed').map(r => [r.name, r]));
  const libraryEvidence = {};
  for (const { row, dir } of LIBRARIES) {
    const pr = packedRows[row];
    must(pr && pr.pack, `no packed row for ${row}`);
    const onDisk = walk(path.join(REF, 'libraries', dir)).filter(f => f.endsWith('.o'));
    must(onDisk.length > 0, `library ${row} contributed no object to the link`);
    const pk = deserializePack(fs.readFileSync(path.resolve(MAIN, pr.pack.path)));
    const packObjs = Object.keys(pk.files).filter(k => k.startsWith('obj/')).sort();
    const byBase = new Map(onDisk.map(p => [path.basename(p), p]));
    const matched = [];
    for (const po of packObjs) {
      const local = byBase.get(path.basename(po));
      if (local && shaF(local) === pk.meta.files[po]) matched.push(path.basename(po));
    }
    must(matched.length === packObjs.length && matched.length > 0,
      `library ${row}: only ${matched.length}/${packObjs.length} objects match the packed row`);
    libraryEvidence[row] = {
      row, packedPack: pr.pack.path, packedFlagsHash: pr.pack.flagsHash,
      packedBytes: pr.pack.bytes, packedSha256: pr.pack.sha256,
      buildDir: path.relative(ROOT, path.join(REF, 'libraries', dir)),
      objects: packObjs.length, matchedObjects: matched.length, matched,
      bytes: onDisk.reduce((s, f) => s + size(f), 0),
    };
  }
  fs.writeFileSync(path.join(HAR, 'library-evidence.json'), JSON.stringify(libraryEvidence, null, 2) + '\n');

  // Canonical ABI plan from the harvested compile command.
  const abiFlags = abiFlagsFrom(argv);
  const defines = argv.filter(a => a.startsWith('-D'));
  const includes = argv.filter(a => a.startsWith('-I'));
  const plan = {
    schema: 1, kind: 'family-plan', family: 'stm32', board: BOARD, fqbn: FQBN,
    arduinoCli: '1.5.1', coreVersion: '2.12.0', target: 'cortex-m4', floatAbi: 'hard',
    abiFlags, defines, includes, compiler, artifacts: { elf: '/build/app.elf' },
    placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}'],
    flagsHash: flagsHash({ flags: abiFlags, defines }),
  };
  fs.writeFileSync(path.join(HAR, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

  // ld.lld script transforms (plan §7 R1).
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

  // ---- 2. clang compiles ONLY the sketch ----------------------------------
  const dropped = [], translated = [];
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
    ...abiDefines, `-isystem${cppIncBase}`, `-isystem${cppIncMulti}`];
  const sketchOut = path.join(CAND, 'sketch.o');
  const clangArgs = [...shims, ...translated, '-c', sketchEntry.file, '-o', sketchOut];
  fs.writeFileSync(path.join(HAR, 'clang-argv.json'), JSON.stringify({ argv: clangArgs, dropped, shims }, null, 2) + '\n');
  const clang = run(CLANGXX, clangArgs, path.join(HAR, 'clang-compile.log'));
  must(clang.status === 0, `clang compile failed (${clang.status}):\n${clang.out.slice(-4000)}`);
  must(fs.existsSync(sketchOut), 'clang object missing');

  // ---- 3. ld.lld direct link ----------------------------------------------
  const mapFile = path.join(CAND, 'app.map'), elfOut = path.join(CAND, 'app.elf');
  const linkArgs = [
    '-m', 'armelf', '--gc-sections', '--entry=Reset_Handler', '--unresolved-symbols=report-all',
    '--warn-common', '--cref', '--check-sections', ...defsyms,
    '-T', combined, `-Map=${mapFile}`, '-o', elfOut,
    libs.crt0, libs.crti, libs.crtbegin,
    ...gccObjs, sketchOut, coreA,
    libs.libstdcxxNano, libs.libcNano, libs.libmNano, libs.libgcc, libs.crtend, libs.crtn,
  ];
  fs.writeFileSync(path.join(HAR, 'lld-argv.json'), JSON.stringify(linkArgs, null, 2) + '\n');
  const lld = run(LLD, linkArgs, path.join(HAR, 'lld-link.log'));
  must(lld.status === 0, `ld.lld link failed (${lld.status}):\n${lld.out.slice(-8000)}`);
  must(fs.existsSync(elfOut), 'candidate ELF missing');
  const early = sections(elfOut, readelf);
  const binSections = ['.isr_vector', '.text', '.rodata', '.ARM', '.preinit_array',
    '.init_array', '.fini_array', '.data'].filter(k => (early[k] ?? 0) > 0);
  const bin = path.join(CAND, 'app.bin');
  const objc = run(LLVM_OBJCOPY, ['-O', 'binary', ...binSections.flatMap(s => ['-j', s]), elfOut, bin]);
  must(objc.status === 0, `objcopy binary failed: ${objc.out}`);
  const hex = path.join(CAND, 'app.hex');
  const objh = run(LLVM_OBJCOPY, ['-O', 'ihex', elfOut, hex]);
  must(objh.status === 0, `objcopy ihex failed: ${objh.out}`);
  fs.writeFileSync(path.join(HAR, 'commands.log'), commandLog.map(c => JSON.stringify(c)).join('\n') + '\n');

  // ---- compare under §9.3 --------------------------------------------------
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
    librariesFromPackedRows: Object.values(libraryEvidence).every(x => x.matchedObjects === x.objects),
    textWithinMinus10Plus25: bands.text, ramWithinPlusMinus10: bands.ram,
  };
  const l1 = Object.values(gates).every(Boolean);
  const report = {
    schema: 1, banner: 'NATIVE-ONLY — no L2, no ready flag',
    family: 'stm32', fqbn: FQBN, board: BOARD, coreVersion: '2.12.0',
    arduinoCliVersion: '1.5.1', clangVersion: '21.1.8', lldVersion: '19.0.1',
    target: 'cortex-m4', floatAbi: 'hard', sourceDateEpoch: stamp,
    generatedAt: new Date().toISOString(),
    verdict: l1 ? 'L1-build pass' : 'blocked/fail', level: 'L1', l1, l1Succeeded: l1,
    l2Claim: false, l2Note: 'No engine/runner in this worktree; L2 execution not measured.', ready: false,
    libraries: libraryEvidence,
    libraryNames: LIBRARIES.map(x => x.row),
    libraryCount: LIBRARIES.length,
    sketchLibraries: LIBRARIES.filter(x => x.row !== 'Adafruit BusIO').map(x => x.row),
    reference: { elf: refElf, sha256: shaF(refElf), bytes: size(refElf), sections: refSec, undefined: refU },
    candidate: { elf: elfOut, sha256: shaF(elfOut), bytes: size(elfOut), sections: candSec,
      undefined: candU, bin, hex, binSha256: shaF(bin), binBytes: size(bin) },
    sections: sec, deltas, bands, gates,
    unresolved: { reference: refU.hard.length, candidate: candU.hard.length,
      hard: candU.hard, weak: candU.weak, count: candU.hard.length },
    elfValidity: { magicOk, machineARM: /Machine:\s+ARM/.test(hdr), executable: /Type:\s+EXEC/.test(hdr),
      hardFloatABI: /hard-float ABI/.test(flagsLine), flags: flagsLine },
    flags: { compilerFromCompileCommands: compiler, targetFlags, abiFlags, defines, includes,
      flagsHash: plan.flagsHash, abiDefines, shims, dropped,
      note: 'Only the sketch is compiled by clang; all core and library objects are unmodified GCC-built upstream artifacts. abiDefines are harvested from the pinned GCC -dM -E (uint32_t is long unsigned int), never guessed.' },
    link: { tool: LLD, invocation: linkArgs, gccBuiltObjects: gccObjs.length, clangBuiltObjects: 1,
      linkerScripts: { defaultScript, extraScript, combined, transforms },
      directObjects: gccObjs.map(p => path.relative(REF, p)) },
    libs: libsEvidence,
    artifacts: { compileCommands: ccPath, buildOptions: boPath, coreA, map: mapFile, logsDir: HAR,
      harvestedPlan: path.join(HAR, 'plan.json'), libraryEvidence: path.join(HAR, 'library-evidence.json') },
    notes: [
      'Reference firmware is produced by arduino-cli + pinned xpack-arm-none-eabi-gcc 14.2.1 for the F411 hard-float ABI.',
      'Every library object in the link matches its packed STM32 library row byte-for-byte (sha256 in libraries[]).',
      'ld.lld is invoked directly; no clang driver spawn. No core/library source was edited.',
      'No L2: no frontend repo, runner or engine in this worktree. ready stays false.',
    ],
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(`VERDICT: ${report.verdict}  L1=${l1}  libraries=${report.libraryCount}`);
  console.log(`  .text ${refSec['.text']} -> ${candSec['.text']} (${deltas.textPct}%)`);
  console.log(`  .data ${refSec['.data']} -> ${candSec['.data']} (${deltas.dataPct}%)`);
  console.log(`  .bss  ${refSec['.bss']} -> ${candSec['.bss']} (${deltas.bssPct}%)`);
  console.log(`  RAM   ${ramR} -> ${ramC} (${deltas.ramPct}%)`);
  console.log(`  hard unresolved: ${candU.hard.length}; ref sha ${report.reference.sha256}; cand sha ${report.candidate.sha256}`);
  console.log(`  wrote ${OUT}`);
}
try { main(); } catch (e) { fail(e); }
