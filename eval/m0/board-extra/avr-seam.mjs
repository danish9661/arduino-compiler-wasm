#!/usr/bin/env node
// Native L1 seam proof for ATTinyCore:avr@1.5.2 / ATtiny85 (AVR, avr25).
//   SOURCE_DATE_EPOCH=0 node eval/m0/board-extra/avr-seam.mjs
//
// Recipe follows eval/m0/avr/run.sh in read-only main, with no source edits:
//  1. arduino-cli reference build with LTO disabled (FQBN menu LTO=disable)
//  2. harvest flags/defines/includes from compile_commands.json
//  3. compile ONLY the sketch with native clang 21 (plan §7 translations)
//  4. link with lld >= 22 against the real, no-LTO GCC core.a and GCC syslibs
//  5. compare sections/RAM/unresolved to the GCC reference under plan §9.3
// The upstream GNU avr25.xn is never edited; the lld copy is a pack-local COPY.
// No browser/engine/L2 claim, ready stays false.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CANON = '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs'; // canonical serializer
const { abiFlagsFrom, flagsHash } = await import(CANON);
const { transformLinkerScript } = await import(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../packs/avr-linker-script.mjs'));

const HERE = path.dirname(fileURLToPath(import.meta.url));                  // eval/m0/board-extra
const ROOT = path.resolve(HERE, '../../..');
const CLI = '/home/danish1075/bin/arduino-cli';
const CLI_CFG = path.join(ROOT, 'toolchain/arduino-cli-board-extra.yaml');
const CLANGXX = '/usr/bin/clang++';
const OBJCOPY = '/usr/bin/llvm-objcopy';
const READELF = '/usr/bin/llvm-readelf';
const LLD = '/home/danish1075/.rustup/toolchains/1.96.0-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld'; // LLD 22.1.2 (main's minimum for AVR)
const LLD19 = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const CORES = '/home/danish1075/.arduino15/packages/ATTinyCore/hardware/avr/1.5.2';
const BOARDS_TXT = path.join(CORES, 'boards.txt');

const FQBN = 'ATTinyCore:avr:attinyx5:chip=85,clock=8internal,LTO=disable';
const BOARD = 'ATTINYX5_CHIP85';
const BUILD = path.join(HERE, 'attiny85', 'build');
const REF = path.join(BUILD, 'reference');
const CAND = path.join(BUILD, 'candidate');
const HAR = path.join(BUILD, 'harvest');
const STRIP = path.join(BUILD, 'strip');
const SEAM = path.join(HERE, 'attiny85-seam.json');

const commandLog = [];
function run(cmd, args, logFile) {
  commandLog.push([cmd, ...args]);
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH ?? '0' } });
  const out = (r.stdout || '') + (r.stderr || '');
  if (logFile) fs.writeFileSync(logFile, out);
  return { status: r.status, out, error: r.error ? String(r.error) : '' };
}
const must = (c, m) => { if (!c) throw new Error(m); };
const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const size = (p) => fs.statSync(p).size;
const pct = (c, r) => r === 0 ? null : Math.round(((c - r) / r) * 1e6) / 1e4;
const band = (p, lo, hi) => p !== null && p >= lo && p <= hi;

function boardsTxtEvidence() {
  const text = fs.readFileSync(BOARDS_TXT, 'utf8');
  const wanted = ['attinyx5.menu.chip.85=', 'attinyx5.menu.chip.85.build.mcu=attiny85',
    'attinyx5.menu.LTO.disable=', 'attinyx5.menu.clock.8internal.build.f_cpu=8000000L'];
  const lines = text.split('\n').filter(l => wanted.some(w => l.startsWith(w)));
  must(lines.length >= 3, `boards.txt evidence missing for ${FQBN}`);
  must(lines.some(l => l === 'attinyx5.menu.chip.85.build.mcu=attiny85'), 'ATtiny85 mcu not proven from boards.txt');
  return { path: BOARDS_TXT, sha256: sha256(BOARDS_TXT), lines };
}

function avrSizes(elf, avrSize) {
  const out = run(avrSize, ['-A', elf]).out;
  const r = {};
  for (const line of out.split('\n')) {
    const m = line.match(/^\.(\S+)\s+(\d+)\s+(\d+)/);
    if (m && ['text', 'data', 'bss', 'rodata', 'progmem.data', 'ctors'].includes(m[1]))
      r[m[1]] = { size: +m[2], addr: +m[3] };
  }
  r.ram = (r.data?.size || 0) + (r.bss?.size || 0);
  return r;
}
function undefinedSymbols(elf, avrNm) {
  const lines = run(avrNm, ['-u', elf]).out.split('\n').map(s => s.trim()).filter(Boolean);
  return { hard: lines.filter(l => !/^\s*w\s/.test(l)),
    weak: lines.filter(l => /^\s*w\s/.test(l)) };
}
function failReport(err) {
  const report = { schema: 1, family: 'avr', fqbn: FQBN, board: BOARD, level: 'L1',
    verdict: 'blocked/fail', l1: false, l2Claim: false, ready: false,
    error: String(err && err.stack || err),
    notes: ['No engine in this worktree: L2 cannot be claimed.', 'No ABI flag was hand-written; failure recorded, not guessed.'] };
  fs.mkdirSync(HERE, { recursive: true });
  fs.writeFileSync(SEAM, JSON.stringify(report, null, 2) + '\n');
  console.error('FAIL:', report.error);
  process.exitCode = 1;
}

function main() {
  const bt = boardsTxtEvidence();
  fs.rmSync(BUILD, { recursive: true, force: true });
  for (const d of [REF, CAND, HAR, STRIP, path.join(STRIP, 'coreobj')]) fs.mkdirSync(d, { recursive: true });

  const refLog = path.join(HAR, 'reference-compile.log');
  const ref = run(CLI, ['--config-file', CLI_CFG, 'compile', '-b', FQBN, '--verbose',
    '--build-path', REF, path.join(HERE, 'attiny85', 'sketch')], refLog);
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
  must(compiler.includes('avr-g++'), `unexpected compiler: ${compiler}`);
  must(!argv.some(a => /-flto|fat-lto/.test(a)), 'LTO still enabled in harvested AVR argv; refusing to link GCC LTO IR');

  const gccRoot = path.resolve(path.dirname(compiler), '..');     // .../avr-gcc/7.3.0-...
  const gccExe = path.join(gccRoot, 'bin', 'avr-gcc');
  const avrSize = path.join(gccRoot, 'bin', 'avr-size');
  const avrNm = path.join(gccRoot, 'bin', 'avr-nm');
  const gccVer = (path.basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
  must(gccVer, `cannot derive GCC version from ${gccRoot}`);
  const coreA = path.join(REF, 'core', 'core.a');
  must(fs.existsSync(coreA), 'reference core/core.a missing');
  // D4 proof: no .gnu.lto_* sections in the no-LTO core archive.
  const ltoProbe = run(avrNm, ['-A', coreA]).out;
  must(!/\.gnu\.lto/.test(ltoProbe), 'core.a contains GCC LTO IR; refusing to link');

  // Pinned GCC selects its own avr25 multilib for -mmcu=attiny85 (never hard-coded).
  const mcuFlag = argv.find(a => a.startsWith('-mmcu='));
  must(mcuFlag === '-mmcu=attiny85', `unexpected mcu flag ${mcuFlag}`);
  const probe = run(gccExe, [mcuFlag, '-print-libgcc-file-name']);
  must(probe.status === 0, `avr-gcc multilib probe failed: ${probe.out}`);
  const libgccFile = path.resolve(probe.out.trim());
  must(fs.existsSync(libgccFile), `libgcc.a not found: ${libgccFile}`);
  const crtFile = path.resolve(run(gccExe, [mcuFlag, '-print-file-name=crtattiny85.o']).out.trim());
  must(fs.existsSync(crtFile), `crtattiny85.o not found: ${crtFile}`);
  const avrLibDir = path.dirname(crtFile);                       // .../avr/lib/avr25
  const avrRootLib = path.resolve(avrLibDir, '..');              // .../avr/lib
  const multilibRel = path.relative(gccRoot, path.dirname(libgccFile));
  must(multilibRel === 'lib/gcc/avr/' + gccVer + '/avr25', `unexpected AVR multilib ${multilibRel}`);
  const libs = {
    crt: crtFile, libgcc: libgccFile,
    libm: path.join(avrLibDir, 'libm.a'),
    libc: path.join(avrLibDir, 'libc.a'),
    libattiny85: path.join(avrLibDir, 'libattiny85.a'),
  };
  for (const [k, v] of Object.entries(libs)) must(fs.existsSync(v), `${k} missing: ${v}`);
  const libsEvidence = Object.fromEntries(Object.entries(libs).map(([k, v]) => [k, { path: v, bytes: size(v), sha256: sha256(v) }]));

  // lld-compatible copy of avr25.xn (upstream file is untouched).
  const scriptSrc = path.join(avrRootLib, 'ldscripts');
  const scriptManifest = transformLinkerScript({ srcDir: scriptSrc, outDir: path.join(HAR, 'pack-script'),
    rel: 'avr25.xn', expectSha256: sha256(path.join(scriptSrc, 'avr25.xn')) });
  const script = path.join(HAR, 'pack-script', 'avr25.xn');
  fs.writeFileSync(path.join(HAR, 'linker-script-transform.json'), JSON.stringify(scriptManifest, null, 2) + '\n');
  must(scriptManifest.changes.length === 2 || scriptManifest.alreadyApplied.length === 2, 'unexpected linker script transform');

  // Strip debug from PACK copies: GCC objects carry R_AVR_DIFF16/32 in .debug_*.
  for (const [k, src] of Object.entries(libs)) {
    const dst = path.join(STRIP, path.basename(src));
    const r = run(OBJCOPY, ['--strip-debug', src, dst]);
    must(r.status === 0, `strip-debug failed for ${k}: ${r.out}`);
  }
  // Extract with explicit cwd so the worktree root is never polluted.
  const ar = spawnSync(path.join(gccRoot, 'bin', 'avr-ar'), ['x', coreA],
    { cwd: path.join(STRIP, 'coreobj'), encoding: 'utf8' });
  must(ar.status === 0, `ar x core.a failed: ${ar.stderr}`);
  const objNames = fs.readdirSync(path.join(STRIP, 'coreobj')).filter(n => n.endsWith('.o')).sort();
  must(objNames.length > 0, 'no core objects extracted');
  for (const n of objNames) {
    const p = path.join(STRIP, 'coreobj', n);
    const r = run(OBJCOPY, ['--strip-debug', p]);
    must(r.status === 0, `strip-debug failed for ${n}: ${r.out}`);
  }
  const strippedCore = path.join(STRIP, 'core-stripped.a');
  // D = deterministic archive mode (zero timestamps/uid/gid), required for pack reproducibility.
  const arrc = spawnSync(path.join(gccRoot, 'bin', 'avr-ar'), ['rcsD', strippedCore, ...objNames],
    { cwd: path.join(STRIP, 'coreobj'), encoding: 'utf8' });
  must(arrc.status === 0, `ar rcs failed: ${arrc.stderr}`);

  // clang translation of the harvested sketch flags (plan §7; no hand-written ABI flags).
  const drop = new Set(['-flto', '-fno-fat-lto-objects', '-fuse-linker-plugin', '-fpermissive',
    '-mrelax', '-mcall-prologues', '-fintegrated-as']);
  const translated = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-c') continue;
    if (a === '-MMD') continue;
    if (a.startsWith('--param=')) continue;
    if (a === '-o') { i++; continue; }
    if (a === sketchEntry.file) continue;              // re-added explicitly at the end
    if (drop.has(a)) continue;
    if (a === '-g') continue;                         // no debug in candidate; pack is stripped
    translated.push(a === '-Wno-error=narrowing' ? '-Wno-narrowing' : a);
  }
  // clang has no AVR sysroot here: use the pinned GCC's own builtin include list.
  // -v prints the builtin search list to stderr; probe explicitly.
  const vr = spawnSync(gccExe, ['-E', '-v', '-x', 'c++', '-'], { input: '', encoding: 'utf8' });
  const sysinc = [];
  let grab = false;
  for (const line of (vr.stderr || '').split('\n')) {
    if (line.includes('search starts here:')) { grab = true; continue; }
    if (line.includes('End of search list.')) { grab = false; continue; }
    if (grab && line.startsWith(' ')) sysinc.push('-isystem', path.normalize(line.trim()));
  }
  must(sysinc.length > 0, 'could not harvest avr-gcc system include list');
  const shims = ['-target', 'avr', mcuFlag, `-fgnuc-version=${gccVer}`];
  const sketchOut = path.join(CAND, 'sketch.ino.cpp.o');
  const clangArgs = [...shims, ...translated, ...sysinc, '-c', sketchEntry.file, '-o', sketchOut];
  fs.writeFileSync(path.join(HAR, 'clang-argv.json'), JSON.stringify({ argv: clangArgs, shims, dropped: [...drop], sysinc }, null, 2) + '\n');
  const clang = run(CLANGXX, clangArgs, path.join(HAR, 'clang-compile.log'));
  must(clang.status === 0, `clang compile failed (${clang.status}):\n${clang.out.slice(-4000)}`);
  must(fs.existsSync(sketchOut), 'clang object missing');

  // Direct ld.lld link against unmodified GCC-built objects and syslibs.
  const elfOut = path.join(CAND, 'app.elf');
  const linkArgs = ['-T', script, '--gc-sections',
    path.join(STRIP, path.basename(libs.crt)), sketchOut, strippedCore,
    '-L', STRIP, '--start-group', '-lgcc', '-lm', '-lc', '-lattiny85', '--end-group',
    '-o', elfOut];
  fs.writeFileSync(path.join(HAR, 'lld-argv.json'), JSON.stringify(linkArgs, null, 2) + '\n');
  const lld = run(LLD, linkArgs, path.join(HAR, 'lld-link.log'));
  must(lld.status === 0, `ld.lld ${LLD} link failed (${lld.status}):\n${lld.out.slice(-8000)}`);
  must(fs.existsSync(elfOut), 'candidate ELF missing');
  // lld19 negative control: the known AVR relocation range bug must still reproduce.
  // Use a SEPARATE output path: a failed lld19 must never remove the passing ELF.
  const lld19Args = linkArgs.map(a => a === elfOut ? path.join(CAND, 'lld19-negative.elf') : a);
  const lld19 = run(LLD19, lld19Args, path.join(HAR, 'lld19-link.log'));
  const lld19Failure = lld19.status !== 0;
  const objc = run(OBJCOPY, ['-O', 'ihex', elfOut, path.join(CAND, 'app.hex')]);
  must(objc.status === 0, `llvm-objcopy -O ihex failed: ${objc.out}`);
  fs.writeFileSync(path.join(HAR, 'commands.log'), commandLog.map(c => JSON.stringify(c)).join('\n') + '\n');

  const refSz = avrSizes(refElf, avrSize);
  const candSz = avrSizes(elfOut, avrSize);
  const refUndef = undefinedSymbols(refElf, avrNm);
  const candUndef = undefinedSymbols(elfOut, avrNm);
  const hdr = run(READELF, ['-h', elfOut]).out;
  const elfEvidence = {
    magicOk: fs.readFileSync(elfOut).subarray(0, 4).toString('hex') === '7f454c46',
    machineAVR: /Machine:\s+(?:AVR|Atmel AVR)/.test(hdr), executable: /Type:\s+EXEC/.test(hdr),
    flags: ((hdr.match(/^\s*Flags:\s*(.+)$/m) || [])[1] || '').trim(),
    llvmObjcopyHexBytes: size(path.join(CAND, 'app.hex')),
  };
  const secCompare = Object.fromEntries(['text', 'data', 'bss', 'rodata', 'progmem.data'].map(k => [k, {
    reference: refSz[k]?.size ?? null, candidate: candSz[k]?.size ?? null,
    deltaPct: (refSz[k]?.size != null && candSz[k]?.size != null) ? pct(candSz[k].size, refSz[k].size) : null,
  }]));
  const deltas = { textPct: secCompare.text.deltaPct, dataPct: secCompare.data.deltaPct,
    bssPct: secCompare.bss.deltaPct, ramPct: pct(candSz.ram, refSz.ram),
    ramBytes: { reference: refSz.ram, candidate: candSz.ram },
    flashPct: pct((candSz.text?.size || 0) + (candSz.data?.size || 0), (refSz.text?.size || 0) + (refSz.data?.size || 0)),
  };
  const bands = { text: band(deltas.textPct, -10, 25), ram: band(deltas.ramPct, -10, 10),
    source: 'plan.md §9.3: text -10%..+25%, RAM ±10%, 0 unresolved' };
  const gates = { clangCompiled: true, lldLinked: true, noLtoCore: true,
    zeroHardUnresolved: candUndef.hard.length === 0,
    elfValid: elfEvidence.magicOk && elfEvidence.machineAVR && elfEvidence.executable,
    lld19FailsAsDocumented: lld19Failure,
    textWithinMinus10Plus25: bands.text, ramWithinPlusMinus10: bands.ram };
  const l1 = Object.values(gates).every(Boolean);
  const abiFlags = abiFlagsFrom(argv);
  const defines = argv.filter(a => a.startsWith('-D'));
  // Harvested plan: ABI-affecting values only, no host paths are stored here.
  const harvestedPlan = { schema: 1, kind: 'harvested-plan', family: 'avr', fqbn: FQBN,
    board: BOARD, mcu: 'attiny85', abiFlags, defines, flagsHash: flagsHash({ flags: abiFlags, defines }),
    note: 'Compiler/system include paths are host-only; the immutable pack carries pack-relative include/<index> entries.' };
  fs.writeFileSync(path.join(HAR, 'plan.json'), JSON.stringify(harvestedPlan, null, 2) + '\n');
  const report = {
    schema: 1, family: 'avr', fqbn: FQBN, board: BOARD, generatedBy: 'eval/m0/board-extra/avr-seam.mjs',
    core: 'ATTinyCore:avr@1.5.2', coreVersion: '1.5.2', arduinoCliVersion: '1.5.1',
    clangVersion: '21.1.8', lldVersion: '22.1.2', mcu: 'attiny85', multilib: multilibRel,
    verdict: l1 ? 'L1-build pass' : 'blocked/fail', level: 'L1', l1, l1Succeeded: l1,
    l2Claim: false, l2Note: 'No frontend repo/engine in this worktree; L2 execution cannot be claimed.', ready: false,
    boardsTxt: bt,
    reference: { elf: refElf, sha256: sha256(refElf), bytes: size(refElf), sections: refSz, undefined: refUndef, buildLog: refLog },
    candidate: { elf: elfOut, sha256: sha256(elfOut), bytes: size(elfOut), sections: candSz, undefined: candUndef, hex: path.join(CAND, 'app.hex') },
    sections: secCompare, deltas, bands, gates,
    unresolved: { hard: candUndef.hard, weak: candUndef.weak, count: candUndef.hard.length },
    elfValidity: elfEvidence,
    flags: { compilerFromCompileCommands: compiler, targetFlags: [mcuFlag], abiFlags, defines,
      includes: argv.filter(a => a.startsWith('-I')), flagsHash: flagsHash({ flags: abiFlags, defines }),
      shims, dropped: [...drop, '-g', '-MMD'], systemIncludes: sysinc,
      note: 'FQBN menu LTO=disable is the harvested no-LTO build; no ABI flag was hand-written.' },
    link: { tool: LLD, invocation: linkArgs, gccBuiltObjects: objNames.length, clangBuiltObjects: 1,
      directObjects: objNames, coreArchive: strippedCore,
      linkerScripts: { harvested: path.join(scriptSrc, 'avr25.xn'), upstreamSha256: scriptManifest.sha256.before,
        lldCopy: script, lldCopySha256: scriptManifest.sha256.after, transforms: scriptManifest },
      droppedLinkFlags: ['-Wl,--gc-sections -> --gc-sections',
        '--pmem-wrap-around=8k (avr-gcc specs default; ld.lld has no equivalent; record only)',
        '-mmcu=attiny85 -> crt/lib device archive chosen explicitly; clang sketch still uses -mmcu=attiny85'] },
    lld19NegativeControl: { tool: LLD19, failed: lld19Failure, log: path.join(HAR, 'lld19-link.log'),
      note: 'LLD 19 has the broken AVR R_AVR_7_PCREL range check; LLD 22.1.2 is the measured minimum.' },
    libs: libsEvidence,
    artifacts: { compileCommands: ccPath, buildOptions: boPath, coreA, harvestedPlan: path.join(HAR, 'plan.json'), logsDir: HAR },
    notes: [
      'ATTinyCore 1.5.2 was installed from the pinned drazzy package index into ~/.arduino15 (no main source edits).',
      'Reference uses LTO=disable from the FQBN menu; GCC LTO IR is unreadable by ld.lld (plan D4).',
      'Only the sketch is compiled by clang; all other objects are unmodified GCC-built upstream output.',
      'No F()/PROGMEM in this canary (ATtiny85 has no Serial); the clang PROGMEM path is a separate known item in docs.',
      'No L2 claim, ready stays false.',
    ],
  };
  fs.writeFileSync(SEAM, JSON.stringify(report, null, 2) + '\n');
  console.log(`attiny85: VERDICT ${report.verdict} (L1=${l1})`);
  console.log(`  .text ${refSz.text?.size} -> ${candSz.text?.size} (${deltas.textPct}%)`);
  console.log(`  RAM ${refSz.ram} -> ${candSz.ram} (${deltas.ramPct}%)  hard unresolved ${candUndef.hard.length}`);
  console.log(`  flagsHash ${report.flags.flagsHash}  lld19Failed=${lld19Failure}`);
  console.log(`  wrote ${SEAM}`);
}
try { main(); } catch (e) { failReport(e); }
