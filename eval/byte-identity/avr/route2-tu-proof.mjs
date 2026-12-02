#!/usr/bin/env node
// TU-level byte-identity proof: same source, same -Os, two toolchains.
// (a) arduino-cli's real avr-gcc 7.3.0 -> object
// (b) HASH-VERIFIED reference clang.wasm 22.1.4 via OUR WASI host -> object
// Honest: measures codegen difference; NO L2, NO parity claim, NO relabeling.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { verify, buildFiles, runTool, writeOutputs, sha, REF } from './wasm-run.mjs';

verify();
const module = new WebAssembly.Module(fs.readFileSync(path.join(REF, 'clang.wasm')));
const outDir = path.dirname(new URL(import.meta.url).pathname);
const SRC = '/home/danish1075/Pictures/wasm-worktrees/avr/dist/byte-identity/tu.c';
const SRC_TEXT = 'int add(int a, int b) { return a + b + 7; }\n';
fs.writeFileSync(SRC, SRC_TEXT);

const AVRGCC = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7/bin/avr-gcc';
const g = spawnSync(AVRGCC, ['-c', '-Os', '-mmcu=atmega328p', SRC, '-o', path.join(outDir, 'tu-gcc.o')], { encoding: 'utf8' });

const argv = ['-cc1', '-triple', 'avr', '-target-cpu', 'atmega328p', '-Os', '-emit-obj',
  '-mrelocation-model', 'static', '-fno-use-init-array', '-o', '/build/tu.o', '-x', 'c', SRC];
const files = buildFiles({ [SRC]: new Uint8Array(fs.readFileSync(SRC)) });
const r = runTool(module, 'clang', argv, files);
const written = writeOutputs(r.files, outDir, ['/build/tu.o']);

const result = {
  schema: 1,
  provenance: 'Real avr-gcc 7.3.0 vs hash-verified clang.wasm 22.1.4 through OUR WASI host; NO L2 / NO parity claim',
  source: SRC_TEXT,
  sourceSha256: sha(Buffer.from(SRC_TEXT)),
  toolchain: { avrGcc: spawnSync(AVRGCC, ['--version'], { encoding: 'utf8' }).stdout.split('\n')[0], wasmClangSha256: Object.values((await import('./wasm-run.mjs')).REF_SHA)[0] },
  gcc: { exit: g.status, stderr: g.stderr?.slice(0, 500), object: fs.existsSync(path.join(outDir, 'tu-gcc.o')) ? { bytes: fs.statSync(path.join(outDir, 'tu-gcc.o')).size, sha256: sha(fs.readFileSync(path.join(outDir, 'tu-gcc.o'))) } : null },
  wasm: { exit: r.exit, stderr: String(r.stderr).slice(0, 1000), object: fs.existsSync(path.join(outDir, 'tu.o')) ? { bytes: fs.statSync(path.join(outDir, 'tu.o')).size, sha256: sha(fs.readFileSync(path.join(outDir, 'tu.o'))) } : null },
  byteIdentical: !!(fs.existsSync(path.join(outDir,'tu.o')) && fs.existsSync(path.join(outDir, 'tu-gcc.o')) && sha(fs.readFileSync(path.join(outDir, 'tu-gcc.o'))) === sha(fs.readFileSync(path.join(outDir, 'tu.o')))),
};
fs.writeFileSync(path.join(outDir, 'route2-tu-proof.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
