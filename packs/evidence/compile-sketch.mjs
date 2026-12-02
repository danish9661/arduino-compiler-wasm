#!/usr/bin/env node
// Compile a deterministic Xtensa sketch object with the HASH-PINNED reference
// clang.wasm. The source exercises the exact failure mode: a global C++ object
// (like `Adafruit_SSD1306 display(...)`) makes clang emit a 4-byte .init_array.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/eval/wasi-host/wasi.mjs';

const WORK = path.resolve(new URL('../..', import.meta.url).pathname);
const WASM = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3/clang.wasm';
const SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const wasm = fs.readFileSync(WASM);
if (crypto.createHash('sha256').update(wasm).digest('hex') !== SHA) throw new Error('clang.wasm hash');
const module = await WebAssembly.compile(wasm);
const src = `volatile int sink;\nstruct A { A(); ~A(); };\nstatic A a;\nA::A() { sink = 1; }\nA::~A() { sink = 2; }\nvoid setup() { sink = 3; }\nvoid loop() {}\n`;
const files = { '/project/sketch.cpp': new TextEncoder().encode(src) };
const argv = ['clang', '-target', 'xtensa-esp32-elf', '-fintegrated-as',
  '-Os', '-ffunction-sections', '-fdata-sections', '-fno-exceptions', '-fno-rtti',
  '-c', '/project/sketch.cpp', '-o', '/project/sketch.o'];
const host = new WASIHost({ args: argv, env: {}, files, preopens: ['/', '/project'] });
const inst = new WebAssembly.Instance(module, createWasiImports(host));
host.attach(inst);
let exit = 0;
try { inst.exports._start(); } catch (e) { if (e instanceof WasiExitError) exit = e.code; else throw e; }
if (exit !== 0) throw new Error(`clang exit ${exit}: ${host.output.stderr}`);
const obj = host.files.get('/project/sketch.o');
fs.writeFileSync(path.join(WORK, 'packs/evidence/sketch.o'), obj);
fs.writeFileSync(path.join(WORK, 'packs/evidence/sketch.cpp'), src);
console.log('sketch.o', obj.length, crypto.createHash('sha256').update(obj).digest('hex'));
