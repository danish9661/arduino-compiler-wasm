#!/usr/bin/env node
// OFFLINE reproduction of the browser ESP32 classic link failure:
//   ld.lld: error: section '.init_array' will not fit in region
//   'rtc_slow_reserved_seg': overflowed by 4 bytes
//
// Everything here is a real, hash-pinned input:
//   * clang.wasm / ld.lld 22.1.4 (Espressif fork) from the reference cache
//   * the harvested plan.json link argv from the real cb661e... core pack
//   * the real IDF linker scripts (pack-local lld-friendly overlay)
//   * a real Xtensa object with a 4-byte .init_array, compiled by that clang.wasm
// No linker script, flag, object or result is fabricated.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/eval/wasi-host/wasi.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const WORK = path.resolve(new URL('../..', import.meta.url).pathname);
const WASM = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3/clang.wasm';
const WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();

function readTar(brPath) {
  const out = new Map();
  const bytes = zlib.brotliDecompressSync(fs.readFileSync(brPath));
  let off = 0;
  const dec = new TextDecoder('latin1');
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (h[156] === 0x30 && size) out.set(full, bytes.slice(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

async function main() {
  const wasmBytes = fs.readFileSync(WASM);
  if (sha(wasmBytes) !== WASM_SHA) throw new Error('clang.wasm hash mismatch');
  const module = await WebAssembly.compile(wasmBytes);

  // Exact harvested link argv from the real cb661e... core pack plan.json.
  const packBytes = zlib.brotliDecompressSync(fs.readFileSync(
    path.join(MAIN, 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br')));
  let plan = null;
  {
    let off = 0; const dec = new TextDecoder('latin1');
    while (off + 512 <= packBytes.length) {
      const h = packBytes.subarray(off, off + 512);
      if (h.every((b) => b === 0)) break;
      const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
      const name = str(0, 100), prefix = str(345, 500);
      const full = prefix ? `${prefix}/${name}` : name;
      const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
      if (full === 'plan.json') plan = JSON.parse(dec.decode(packBytes.subarray(off + 512, off + 512 + size)));
      off += 512 + Math.ceil(size / 512) * 512;
    }
  }
  if (!plan) throw new Error('plan.json not in pack');
  const la = plan.targets['esp32:esp32:esp32'].link.argv;

  // Mount real linker scripts + every real archive from the immutable core pack.
  const files = {};
  const overlay = path.join(MAIN, 'eval/m0/esp32/link-lld/esp32-l1');
  const scripts = ['esp32.rom.redefined.ld', 'esp32.peripherals.ld', 'esp32.rom.ld',
    'esp32.rom.api.ld', 'esp32.rom.libgcc.ld', 'esp32.rom.newlib-data.ld',
    'esp32.rom.syscalls.ld', 'memory.ld', 'sections.ld'];
  for (const n of scripts) files[`/lnk/${n}`] = fs.readFileSync(path.join(overlay, n));

  // Extract the real pack contents (lib*.a, obj/core.a) with the same USTAR reader.
  let off = 0; const dec = new TextDecoder('latin1');
  while (off + 512 <= packBytes.length) {
    const h = packBytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (full.startsWith('lnk/') && full.endsWith('.a') && !files[`/${full}`])
      files[`/${full}`] = packBytes.slice(off + 512, off + 512 + size);
    if (full === 'obj/core.a') files['/obj/core.a'] = packBytes.slice(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  // Overlay the lld-friendly normalized libnet80211.a (same as the browser).
  for (const [p, b] of readTar(path.join(MAIN, 'web/assets/esp32/classic-overlay.tar.br')))
    files[`/${p}`] = b;
  console.log('archives mounted', Object.keys(files).filter((p) => p.endsWith('.a')).length);

  // Real 4-byte .init_array object compiled by the same pinned clang.wasm.
  const sketch = fs.readFileSync(path.join(WORK, 'packs/evidence/initarray.o'));
  files['/build/sketch.o'] = sketch;
  // Real library objects from the pinned packs, with their .ctors sections.
  const libDir = path.join(WORK, 'packs/evidence/libobjs');
  if (fs.existsSync(libDir)) for (const f of fs.readdirSync(libDir)) {
    if (f.endsWith('.o')) files[`/lib/${f}`] = fs.readFileSync(path.join(libDir, f));
  }

  // Apply the exact worker filter, then expand plan placeholders.
  const DRIVER_ONLY = new Set([
    '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
    '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
    '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
    '-mfix-esp32-psram-cache-strategy=memw',
  ]);
  const argv = [];
  for (let i = 0; i < la.length; i++) {
    const tok = la[i];
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
      || tok === '-o' || tok.startsWith('-march=')) continue;
    if (tok === '-T') { argv.push('-T', '/lnk/' + la[++i]); continue; }
    if (tok === '{{OBJS}}') {
      argv.push('/build/sketch.o', '/obj/core.a');
      const libDir = path.join(WORK, 'packs/evidence/libobjs');
      if (fs.existsSync(libDir)) for (const f of fs.readdirSync(libDir).sort())
        if (f.endsWith('.o')) argv.push(`/lib/${f}`);
      continue;
    }
    if (tok === '{{LIBS}}') {
      const libs = plan.targets['esp32:esp32:esp32'].libs
        .map((t) => `/lnk/lib${t.slice(2)}.a`)
        .filter((p, i, a) => files[p] && a.indexOf(p) === i);
      argv.push(...libs);
      continue;
    }
    if (tok === '{{OUT}}') { argv.push('-o', '/build/app.elf'); continue; }
    argv.push(tok);
  }
  argv.unshift('ld.lld');
  if (process.env.MAP) argv.push('-Map', '/build/app.map');
  console.log('argv tokens', argv.length, 'scripts', scripts.length);

  const host = new WASIHost({ args: argv, env: {}, files,
    preopens: ['/', '/lnk', '/build'] });
  const inst = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(inst);
  let exit = 0;
  try { inst.exports._start(); } catch (e) {
    if (e instanceof WasiExitError) exit = e.code; else throw e;
  }
  if (process.env.MAP && host.files.get('/build/app.map'))
    fs.writeFileSync(path.join(WORK, 'packs/evidence/repro-init-array.map'), host.files.get('/build/app.map'));
  const out = host.output;
  console.log('exit', exit);
  console.log('stderr:\n' + out.stderr.slice(0, 6000));
  console.log('has exact error:', out.stderr.includes("section '.init_array' will not fit in region 'rtc_slow_reserved_seg'"));
  fs.writeFileSync(path.join(WORK, 'packs/evidence/repro-init-array.log'),
    `exit=${exit}\nargv=${JSON.stringify(argv)}\n---stderr---\n${out.stderr}`);
}
main().catch((e) => { console.error(e.stack || e); process.exitCode = 1; });
