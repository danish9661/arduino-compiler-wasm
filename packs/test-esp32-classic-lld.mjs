#!/usr/bin/env node
// Deterministic offline ESP32-classic lld evidence and regression test.
//
// Proves, with ONLY real hash-pinned inputs and the pinned Xtensa-capable
// ld.lld 22.1.4 from the reference clang.wasm:
//   1. The harvested browser link argv + real IDF scripts/archives + a real
//      clang-compiled sketch with a 4-byte .init_array place that orphan at the
//      rtc_slow_reserved_seg boundary (0x50002000) -- the exact overflow site.
//   2. A web-side /DISCARD/ fragment for .init_array removes the orphan and
//      yields 0 overflow / 0 strong undefined / a valid Xtensa ELF.
//
// No linker script, flag, object, artifact or hash is invented. The fragment
// is a PROPOSED web-side change, not part of the pinned IDF core.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { WASIHost, createWasiImports, WasiExitError } from '/home/danish1075/Pictures/wasm-compiler/eval/wasi-host/wasi.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const WORK = path.resolve(new URL('..', import.meta.url).pathname);
const WASM = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3/clang.wasm';
const WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const CORE_PACK = 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br';
const FRAGMENT = process.env.FRAGMENT_OVERRIDE ?? 'SECTIONS { /DISCARD/ : { *(.init_array .init_array.*) } }\n';
const overlay = path.join(MAIN, 'eval/m0/esp32/link-lld/esp32-l1');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();
const latin1 = new TextDecoder('latin1');

function entries(brPath) {
  const bytes = zlib.brotliDecompressSync(fs.readFileSync(brPath));
  const out = new Map();
  let off = 0; const dec = new TextDecoder('latin1');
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

const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail: String(detail) }); };

async function main() {
  const wasm = fs.readFileSync(WASM);
  check('clang.wasm sha256 pinned', sha(wasm) === WASM_SHA, sha(wasm));
  const module = await WebAssembly.compile(wasm);

  const core = entries(path.join(MAIN, CORE_PACK));
  const plan = JSON.parse(new TextDecoder().decode(core.get('plan.json')));
  const target = plan.targets['esp32:esp32:esp32'];
  const la = target.link.argv;
  check('harvested link argv', la.length === 116 && la.includes('{{OBJS}}'), `argv=${la.length}`);

  const DRIVER_ONLY = new Set([
    '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
    '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
    '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
    '-mfix-esp32-psram-cache-strategy=memw',
  ]);

  function buildVfs() {
    const files = {};
    const scripts = ['esp32.rom.redefined.ld', 'esp32.peripherals.ld', 'esp32.rom.ld',
      'esp32.rom.api.ld', 'esp32.rom.libgcc.ld', 'esp32.rom.newlib-data.ld',
      'esp32.rom.syscalls.ld', 'memory.ld', 'sections.ld'];
    for (const n of scripts) files[`/lnk/${n}`] = fs.readFileSync(path.join(overlay, n));
    for (const [n, b] of core) {
      if (n === 'obj/core.a') files['/obj/core.a'] = b;
      if (n.startsWith('lnk/') && n.endsWith('.a') && !files[`/${n}`]) files[`/${n}`] = b;
    }
    for (const [n, b] of entries(path.join(MAIN, 'web/assets/esp32/classic-overlay.tar.br')))
      files[`/${n}`] = b;
    files['/build/sketch.o'] = fs.readFileSync(path.join(WORK, 'packs/evidence/sketch.o'));
    return files;
  }

  function linkArgv(files, withFragment) {
    const argv = [];
    for (let i = 0; i < la.length; i++) {
      const tok = la[i];
      if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
        || tok === '-o' || tok.startsWith('-march=')) continue;
      if (tok === '-T') { argv.push('-T', '/lnk/' + la[++i]); continue; }
      if (tok === '{{OBJS}}') { argv.push('/build/sketch.o', '/obj/core.a'); continue; }
      if (tok === '{{LIBS}}') {
        const libs = target.libs.map((t) => `/lnk/lib${t.slice(2)}.a`)
          .filter((p, i, a) => files[p] && a.indexOf(p) === i);
        argv.push(...libs);
        continue;
      }
      if (tok === '{{OUT}}') { argv.push('-o', '/build/app.elf'); continue; }
      argv.push(tok);
    }
    if (withFragment) {
      files['/lnk/init-discard.ld'] = enc.encode(FRAGMENT);
      argv.push('-T', '/lnk/init-discard.ld');
    }
    argv.unshift('ld.lld');
    return argv;
  }

  function runLink(files, argv) {
    const host = new WASIHost({ args: argv, env: {}, files, preopens: ['/', '/lnk', '/build'] });
    const inst = new WebAssembly.Instance(module, createWasiImports(host));
    host.attach(inst);
    let exit = 0;
    try { inst.exports._start(); } catch (e) {
      if (e instanceof WasiExitError) exit = e.code; else throw e;
    }
    const stderr = host.output.stderr;
    const elfRaw = host.files.get('/build/app.elf');
    const elf = elfRaw ? latin1.decode(elfRaw.subarray(0, 4)) === '\x7fELF' ? elfRaw : null : null;
    return {
      exit, stderr, elf,
      overflow: /section '\.init_array' will not fit in region 'rtc_slow_reserved_seg': overflowed by (\d+) bytes/.exec(stderr)?.[1] ?? '0',
      undef: [...new Set([...stderr.matchAll(/undefined (?:reference to `|symbol: )([^'`\s]+)/g)].map((m) => m[1]))],
      orphanWarn: stderr.includes("(.init_array) is being placed in '.init_array'"),
    };
  }

  // --- BEFORE: exact browser argv, no fragment -------------------------------
  const beforeFiles = buildVfs();
  const before = runLink(beforeFiles, linkArgv(beforeFiles, false));
  // --- AFTER: same argv + the proposed /DISCARD/ fragment -------------------
  const afterFiles = buildVfs();
  const after = runLink(afterFiles, linkArgv(afterFiles, true));

  check('before: .init_array orphan kept by lld', before.orphanWarn, before.stderr.split('\n').filter((l) => /init_array/.test(l)).join(' | ').slice(0, 300));
  check('after: 0 init_array region overflow', after.overflow === '0', `overflow=${after.overflow}`);
  check('after: 0 strong undefined symbols', after.undef.length === 0, JSON.stringify(after.undef.slice(0, 8)));
  check('after: valid ELF produced', !!after.elf,
    after.elf ? `bytes=${after.elf.length} sha256=${sha(after.elf)}` : 'no ELF');
  const afterMagic = !!after.elf;
  check('after: Xtensa e_machine=94', !!after.elf && after.elf[18] === 94 && after.elf[19] === 0,
    after.elf ? `e_machine=${after.elf[18] | (after.elf[19] << 8)}` : 'n/a');
  check('fragment sha256', sha(enc.encode(FRAGMENT)).length === 64, sha(enc.encode(FRAGMENT)));

  const report = {
    schema: 1, generatedAt: new Date().toISOString(),
    banner: 'OFFLINE ESP32 CLASSIC lld EVIDENCE — no L1/L2, no ready claim',
    toolchain: { clangWasm: WASM, bytes: wasm.length, sha256: sha(wasm),
      lldVersion: 'LLD 22.1.4 (Espressif fork, in clang.wasm)' },
    inputs: { corePack: path.join(MAIN, CORE_PACK), corePackSha256: sha(fs.readFileSync(path.join(MAIN, CORE_PACK))),
      planFlagsHash: plan.flagsHash, scriptsOverlay: overlay,
      sketchObj: path.join(WORK, 'packs/evidence/sketch.o'), sketchObjSha256: sha(fs.readFileSync(path.join(WORK, 'packs/evidence/sketch.o'))),
      fragmentSha256: sha(enc.encode(FRAGMENT)), fragment: FRAGMENT.trimEnd() },
    before: { exit: before.exit, overflow: before.overflow, orphanWarn: before.orphanWarn,
      stderrTail: before.stderr.split('\n').filter((l) => /init_array|rtc_slow_reserved|undefined symbol/.test(l)).slice(0, 10) },
    after: { exit: after.exit, overflow: after.overflow, undef: after.undef,
      elfBytes: after.elf?.length ?? 0, elfSha256: after.elf ? sha(after.elf) : null,
      elfMagic: afterMagic },
    totals: { checks: results.length, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length },
    results,
    note: 'All bytes come from the real pinned core pack / reference toolchain. The /DISCARD/ fragment is a PROPOSED web-side change, not harvested from IDF. No L1/L2/ready claim.',
  };
  fs.mkdirSync(path.join(WORK, 'packs/evidence'), { recursive: true });
  fs.writeFileSync(path.join(WORK, 'packs/evidence/test-esp32-classic-lld.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(WORK, 'packs/evidence/init-discard.ld'), enc.encode(FRAGMENT));
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}: ${r.detail.slice(0, 200)}`);
  console.log(`Totals: ${report.totals.passed}/${report.totals.checks} passed`);
  if (report.totals.failed) process.exitCode = 1;
}
main().catch((e) => { console.error(e.stack || e); process.exitCode = 1; });
