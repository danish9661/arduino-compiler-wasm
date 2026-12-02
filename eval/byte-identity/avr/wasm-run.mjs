#!/usr/bin/env node
// Honest byte-identity experiment: run the HASH-VERIFIED reference clang.wasm
// through OUR WASI host (eval/wasi-host/wasi.mjs) on real AVR Uno inputs.
// This is NOT a claim of GCC/clang parity and NOT an L2 claim. It only produces
// real artifacts + sha256 so the byte-identity question can be answered with
// measurements, not adjectives.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { WASIHost, createWasiImports, WasiExitError } from '../../eval/wasi-host/wasi.mjs';

export const REF = '/tmp/opencode/reference-toolchain';
export const REF_SHA = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const GCCH = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7';
const CORE = '/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8';
const enc = new TextEncoder();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

export function verify() {
  for (const [f, want] of Object.entries(REF_SHA)) {
    const got = sha(fs.readFileSync(path.join(REF, f)));
    if (got !== want) throw new Error(`hash mismatch ${f}: ${got} != ${want}`);
  }
}

function mountDir(files, dir, prefix = dir) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    const key = prefix + p.slice(dir.length);
    if (e.isDirectory()) n += mountDir(files, p, prefix);
    else if (e.isFile()) { files[key] = new Uint8Array(fs.readFileSync(p)); n++; }
  }
  return n;
}

export function buildFiles(extra = {}) {
  const files = {};
  const tar = zlib.gunzipSync(fs.readFileSync(path.join(REF, 'include.tgz')));
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.subarray(0, 100).toString('latin1').replace(/\0.*$/, '').replace(/^\.\//, '');
    const prefix = h.subarray(345, 500).toString('latin1').replace(/\0.*$/, '');
    const full = (prefix ? `${prefix}/${name}` : name).replace(/^\/?/, '/');
    const size = parseInt(h.subarray(124, 136).toString('latin1').replace(/\0/g, '').trim(), 8) || 0;
    if (String.fromCharCode(h[156]) === '0' && size)
      files['/usr/include/' + full] = Uint8Array.from(tar.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  mountDir(files, GCCH + '/avr/include');
  mountDir(files, GCCH + '/lib/gcc/avr/7.3.0/include');
  mountDir(files, GCCH + '/lib/gcc/avr/7.3.0/include-fixed');
  mountDir(files, CORE + '/cores/arduino');
  mountDir(files, CORE + '/variants/standard');
  // clang builtin resource headers from the host install (same clang major
  // family as the reference is not required for AVR: avr-libc supplies stdint).
  mountDir(files, '/usr/lib/clang/21/include');
  for (const [p, bytes] of Object.entries(extra)) files[p] = bytes instanceof Uint8Array ? bytes : enc.encode(bytes);
  return files;
}

export function runTool(module, tool, argv, files) {
  const args = [tool, ...argv];
  const host = new WASIHost({ args, env: {}, files,
    preopens: ['/', '/usr', '/home', '/build', '/project', '/firmware'], errnoAddr: null });
  const imports = createWasiImports(host);
  const inst = new WebAssembly.Instance(module, imports); // throws LinkError on missing import
  host.attach(inst);
  let exit = 0;
  try { inst.exports._start(); }
  catch (e) { if (e instanceof WasiExitError) exit = e.code; else throw e; }
  return { exit, stdout: host.output.stdout, stderr: host.output.stderr, files: host.files };
}

export function writeOutputs(hostFiles, outDir, names) {
  fs.mkdirSync(outDir, { recursive: true });
  const written = {};
  for (const n of names) {
    const b = hostFiles.get(n);
    if (!b) continue;
    const dest = path.join(outDir, path.basename(n));
    fs.writeFileSync(dest, b);
    written[dest] = { bytes: b.length, sha256: sha(b) };
  }
  return written;
}

export { sha, GCCH, CORE };
