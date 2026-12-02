#!/usr/bin/env node
// ROUTE 2 (bounded): compile the REAL AVR Uno sketch TU with the hash-verified
// reference clang.wasm through OUR WASI host, using the harvested cc1 argv.
// Honest: this is a measurement, not a parity claim and not L2.
import fs from 'node:fs';
import path from 'node:path';
import { verify, buildFiles, runTool, writeOutputs, sha, REF, GCCH, CORE } from './wasm-run.mjs';

verify();
const module = new WebAssembly.Module(fs.readFileSync(path.join(REF, 'clang.wasm')));

const SRC = '/home/danish1075/Pictures/wasm-worktrees/avr/dist/byte-identity/gcc-ref1/sketch/sketch.ino.cpp';
const OUT = '/build/sketch.o';
const argv = [
  '-cc1', '-triple', 'avr', '-Os', '-emit-obj', '-disable-free',
  '-clear-ast-before-backend', '-disable-llvm-verifier', '-discard-value-names',
  '-main-file-name', 'sketch.ino.cpp', '-mrelocation-model', 'static',
  '-mframe-pointer=all', '-fmath-errno', '-ffp-contract=on', '-fno-rounding-math',
  '-mconstructor-aliases', '-fno-use-init-array', '-fno-use-cxa-atexit',
  '-target-cpu', 'atmega328p', '-debugger-tuning=gdb',
  '-ffunction-sections', '-fdata-sections',
  '-resource-dir', '/usr/lib/clang/21',
  '-I', '/inc', '-isystem', '/inc',
  '-D', 'F_CPU=16000000L', '-D', 'ARDUINO=10607', '-D', 'ARDUINO_AVR_UNO',
  '-D', 'ARDUINO_ARCH_AVR',
  '-Wno-narrowing', '-w', '-std=gnu++11', '-fdeprecated-macro', '-ferror-limit', '19',
  '-fgnuc-version=4.2.1', '-fno-threadsafe-statics', '-fskip-odr-check-in-gmf',
  '-vectorize-loops', '-vectorize-slp', '-faddrsig',
  '-o', OUT, '-x', 'c++', SRC,
];
const files = buildFiles({ [SRC]: new Uint8Array(fs.readFileSync(SRC)) });
// Merge every include tree under /inc, preserving subpaths (so avr/pgmspace.h works).
function merge(dir, prefix = '/inc') {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const key = prefix + '/' + e.name;
    if (e.isDirectory()) merge(p, key);
    else if (e.isFile() && !files[key]) files[key] = new Uint8Array(fs.readFileSync(p));
  }
}
merge(GCCH + '/avr/include');
merge(GCCH + '/lib/gcc/avr/7.3.0/include');
merge(GCCH + '/lib/gcc/avr/7.3.0/include-fixed');
merge(CORE + '/cores/arduino');
merge(CORE + '/variants/standard');
if (process.env.DBG) { const a=files['/inc/Arduino.h']; console.log('DBG /inc/Arduino.h',a?.length, a&&Buffer.from(a).toString().slice(0,200)); }
const r = runTool(module, 'clang', argv, files);
const outDir = path.dirname(new URL(import.meta.url).pathname);
const written = writeOutputs(r.files, outDir, [OUT]);
const nativeObj = '/home/danish1075/Pictures/wasm-compiler/eval/m0/avr/build/sketch/candidate/sketch.ino.cpp.o';
const gccObj = path.join(outDir, 'gcc-ref1/sketch/sketch.ino.cpp.o');
const report = {
  schema: 1,
  provenance: 'HASH-VERIFIED reference clang.wasm (upstream clang-v3) through OUR WASI host; real AVR Uno sketch TU; NO L2, NO parity claim',
  argv: ['clang', ...argv],
  exit: r.exit,
  stdout: String(r.stdout).slice(0, 2000),
  stderr: String(r.stderr).slice(0, 4000),
  stderrFull: String(r.stderr).slice(-6000),
  wasmObject: written[OUT] ?? null,
  nativeClang21Object: fs.existsSync(nativeObj) ? { bytes: fs.statSync(nativeObj).size, sha256: sha(fs.readFileSync(nativeObj)) } : null,
  gccObject: fs.existsSync(gccObj) ? { bytes: fs.statSync(gccObj).size, sha256: sha(fs.readFileSync(gccObj)) } : null,
};
fs.writeFileSync(path.join(outDir, 'route2-wasm-compile.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ exit: r.exit, stderr: String(r.stderr).slice(0, 2000), wasmObject: written[OUT], gccObject: report.gccObject, nativeClang21Object: report.nativeClang21Object }, null, 2));
