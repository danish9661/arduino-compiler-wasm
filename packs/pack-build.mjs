#!/usr/bin/env node
// Generic offline build harness for AVR / RP2040 / STM32 core packs.
//
// Mirrors web/full-worker.js planBuild() and stmBuild() with the SAME
// hash-pinned clang.wasm/lld guest, the SAME WASI host and the SAME expanded
// plan argv, so a pruned core pack can be compared byte-for-byte with the full
// pack it was derived from. No engine/L1/L2 claim: this only proves that the
// compiler emits the same bytes from the pruned pack.
//
//   node packs/pack-build.mjs --family avr --core <pack> --demo avr-big \
//     --lib-pack <p> [--lib-pack <p>] [--out <dir>]
//
// Everything consumed here is read-only.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WASIHost, createWasiImports, WasiExitError } from '../web/wasi.js';
import { preprocess } from '../web/preprocess.js';
import { packageELF } from '../web/elf-package.js';
import { DEMOS } from '../web/demos.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLCHAIN = {
  wasm: path.join(ROOT, 'toolchain/clang-v3/clang.wasm'),
  wasmSha256: '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  include: path.join(ROOT, 'toolchain/clang-v3/include.tgz'),
  includeSha256: '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
export const STM32_SYSROOT = Object.freeze({
  file: path.join(ROOT, 'web/stm32-sysroot.tar.br'),
  sha256: '2208b80d1f8f1c1218ea4dd1c6f7bea0308f3c29cc27a1bc5b026346c7484aca',
});
const PREOPENS = ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'];
const enc = new TextEncoder();
const dec = new TextDecoder('latin1');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

function readVerified(file, want) {
  const bytes = fs.readFileSync(file);
  if (want && sha256(bytes) !== want) throw new Error(`${file}: sha256 mismatch`);
  return bytes;
}

/** Same tar parser as web/toolchain.js (paths without leading '/'). */
export function parseTar(bytes) {
  const files = new Map();
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100);
    const prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') {
      files.set(prefix ? `${prefix}/${name}` : name, bytes.subarray(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

export function readPack(file) {
  return parseTar(zlib.brotliDecompressSync(fs.readFileSync(file)));
}
function readGzip(file) {
  return parseTar(zlib.gunzipSync(fs.readFileSync(file)));
}

function runTool(module, files, tool, args, out) {
  const host = new WASIHost({ args: [tool, ...args], env: {}, files, preopens: PREOPENS });
  const inst = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(inst);
  let exit = 0;
  let trapped = false;
  try { inst.exports._start(); } catch (e) {
    if (e instanceof WasiExitError) exit = e.code;
    else { trapped = true; }
  }
  return {
    exit, trapped, stdout: host.output.stdout, stderr: host.output.stderr,
    bytes: out ? files.get(out)?.slice() ?? null : null,
  };
}

function expand(argv, values) {
  const out = [];
  for (const tok of argv) {
    if (Object.prototype.hasOwnProperty.call(values, tok)) { out.push(...values[tok]); continue; }
    let replaced = false;
    for (const [k, v] of Object.entries(values)) {
      if (tok.includes(k)) { out.push(tok.replace(k, v[0])); replaced = true; break; }
    }
    if (!replaced) out.push(tok);
  }
  return out;
}

/** Include dirs derived from real library pack header paths (browser parity). */
function libIncludeDirs(packs) {
  const dirs = [];
  for (const pack of packs) {
    if (Array.isArray(pack.plan?.includeDirs) && pack.plan.includeDirs.length) continue;
    for (const p of pack.files.keys()) {
      if (p.startsWith('include/') && /\.(h|hpp|hh|hxx)$/i.test(p)) {
        const d = p.slice(0, p.lastIndexOf('/'));
        if (!dirs.includes(d)) dirs.push(d);
      }
    }
  }
  return dirs;
}

function baseVfs() {
  const files = new Map();
  for (const [p, b] of readGzip(TOOLCHAIN.include)) files.set('/' + p.replace(/^\/+/, ''), b);
  return files;
}

/**
 * Build one board from a core pack.
 *
 * @param {object} opts
 * @param {'avr'|'rp2040'|'stm32'} opts.family
 * @param {string} opts.corePack      core pack.tar.br (full or pruned)
 * @param {string} [opts.demo]        key in web/demos.js
 * @param {string} [opts.source]      explicit sketch source (overrides demo)
 * @param {string[]} [opts.libPacks]  library pack.tar.br paths
 * @param {boolean} [opts.sysroot]    mount the pinned STM32 sysroot
 * @param {string} [opts.outDir]      write elf/hex/map artifacts here
 */
export async function buildWithPack({
  family, corePack, demo, source, libPacks = [], sysroot = family === 'stm32', outDir = null,
} = {}) {
  if (!['avr', 'rp2040', 'stm32'].includes(family)) throw new Error(`unsupported family: ${family}`);
  const module = await WebAssembly.compile(readVerified(TOOLCHAIN.wasm, TOOLCHAIN.wasmSha256));
  const files = baseVfs();
  const builtins = sysroot
    ? new Map([...files].filter(([p]) => p.startsWith('/usr/include/__')
      || /^\/usr\/include\/arm_(acle|neon)/.test(p)))
    : new Map();
  if (sysroot) {
    const sysBytes = zlib.brotliDecompressSync(readVerified(STM32_SYSROOT.file, STM32_SYSROOT.sha256));
    for (const [p, b] of parseTar(sysBytes)) {
      files.set('/' + p.replace(/^\/+/, ''), b);
    }
    for (const [p, b] of builtins) files.set(p, b);
  }

  const core = readPack(corePack);
  const plan = JSON.parse(dec.decode(core.get('plan.json')));
  for (const [p, b] of core) files.set('/' + p.replace(/^\/+/, ''), b);

  const libs = [];
  for (const file of libPacks) {
    const tar = readPack(file);
    const libPlan = JSON.parse(dec.decode(tar.get('plan.json')));
    for (const [p, b] of tar) files.set('/' + p.replace(/^\/+/, ''), b);
    libs.push({ file, plan: libPlan, files: tar });
  }

  // The browser aliases Servo's flat pack header to its upstream avr/ path.
  if (family === 'avr' && files.has('/include/Servo/ServoTimers.h')) {
    files.set('/include/Servo/avr/ServoTimers.h', files.get('/include/Servo/ServoTimers.h'));
  }

  const src = source ?? DEMOS[demo]?.source;
  if (!src) throw new Error(`no source: demo '${demo}' missing and no source given`);
  const SRC = '/build/sketch.cpp';
  const OBJ = '/build/sketch.o';
  const ELF = '/build/app.elf';
  files.set(SRC, enc.encode(preprocess([{ name: 'main.ino', source: src }]).source));

  const includeTokens = [...new Set([
    ...(plan.includeDirs ?? []),
    ...(plan.includes ?? []).map((d) => String(d).replace(/^-I/, '')),
    ...libs.flatMap((l) => l.plan.includeDirs ?? []),
    ...libIncludeDirs(libs),
  ])].map((d) => '-I/' + String(d).replace(/^\/+/, ''));
  const libObjects = libs.flatMap((l) => l.plan.artifacts?.objects ?? l.plan.objects ?? [])
    .map((p) => '/' + String(p).replace(/^\/+/, ''));
  const direct = (plan.directObjects ?? []).map((p) => p === '{{SKETCH_OBJ}}' ? OBJ : p);

  let values;
  if (family === 'avr') {
    values = {
      '{{INCLUDES}}': includeTokens,
      '{{DEFINES}}': plan.defines ?? [],
      '{{IN}}': [SRC], '{{OUT}}': [OBJ],
      '{{LINK_SCRIPT}}': ['/' + String(plan.artifacts?.script ?? '').replace(/^\/+/, '')],
      '{{CRT}}': ['/' + String(plan.artifacts?.crt ?? '').replace(/^\/+/, '')],
      '{{OBJS}}': [OBJ, ...libObjects],
      '{{CORE}}': ['/' + String(plan.artifacts?.core ?? '').replace(/^\/+/, '')],
      '{{LIBS}}': (plan.artifacts?.libs ?? []).map((p) => '/' + String(p).replace(/^\/+/, '')),
    };
  } else if (family === 'rp2040') {
    values = {
      '{{INCLUDES}}': includeTokens,
      '{{DEFINES}}': plan.defines ?? [],
      '{{IN}}': [SRC], '{{OUT}}': [OBJ],
      '{{LINKER_SCRIPT}}': ['/link/memmap_default.ld'],
      '{{OBJS}}': [...direct, ...libObjects],
      '{{LIBS}}': (plan.libraries ?? []).map((p) => '/' + String(p).replace(/^\/+/, '')),
    };
  } else {
    values = {
      '{{INCLUDES}}': includeTokens,
      '{{DEFINES}}': plan.defines ?? [],
      '{{IN}}': [SRC], '{{OUT}}': [OBJ],
      '{{LINK_SCRIPT}}': ['/' + String(plan.linkerScript ?? '').replace(/^\/+/, '')],
      '{{OBJS}}': [...direct, ...libObjects],
      '{{LIBS}}': (plan.libraries ?? []).map((p) => '/' + String(p).replace(/^\/+/, '')),
    };
  }

  const steps = [];
  const compileValues = { ...values, '{{IN}}': [SRC], '{{OUT}}': [OBJ] };
  const linkValues = { ...values, '{{IN}}': [ELF], '{{OUT}}': [ELF] };
  const obj = runTool(module, files, 'clang', expand(
    (plan.steps.find((s) => s.id === 'sketch') ?? plan.steps[0]).argv, compileValues), OBJ);
  steps.push({ id: 'sketch', exit: obj.exit, trapped: obj.trapped, stderr: obj.stderr });
  if (obj.exit !== 0 || obj.trapped || !obj.bytes) {
    throw new Error(`sketch compile failed exit=${obj.exit} trapped=${obj.trapped}\n${obj.stderr.slice(-4000)}`);
  }
  const linkStep = plan.steps.find((s) => s.id === 'link');
  const link = runTool(module, files, 'ld.lld', expand(linkStep.argv, linkValues), ELF);
  steps.push({ id: 'link', exit: link.exit, trapped: link.trapped, stderr: link.stderr });
  if (link.exit !== 0 || link.trapped || !link.bytes) {
    throw new Error(`link failed exit=${link.exit} trapped=${link.trapped}\n${link.stderr.slice(-4000)}`);
  }

  const elf = link.bytes;
  const packaged = packageELF(elf, family, {
    boot2: files.get('/boot2.bin') ?? files.get('/lnk/boot2.bin') ?? null,
  });
  const result = {
    family,
    corePack,
    plan,
    object: { bytes: obj.bytes.length, sha256: sha256(obj.bytes) },
    elf: { bytes: elf.length, sha256: sha256(elf) },
    packaged: { kind: packaged.kind, bytes: packaged.bytes.length, sha256: sha256(packaged.bytes) },
    steps,
    elfBytes: elf,
    packagedBytes: packaged.bytes,
  };
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'app.elf'), elf);
    fs.writeFileSync(path.join(outDir, `app.${packaged.kind === 'hex' ? 'hex' : 'bin'}`), packaged.bytes);
    fs.writeFileSync(path.join(outDir, 'sketch.o'), obj.bytes);
  }
  return result;
}

// ---- CLI -------------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
  const multi = (n) => { const o = []; for (let i = 0; i < args.length; i++) if (args[i] === n) o.push(args[i + 1]); return o; };
  const family = opt('--family');
  const core = opt('--core');
  if (!family || !core) {
    console.error('usage: node packs/pack-build.mjs --family <avr|rp2040|stm32> --core <pack> (--demo <key> | --sketch <file>) [--lib-pack <p>]... [--out <dir>]');
    process.exit(2);
  }
  const sketch = opt('--sketch');
  const r = await buildWithPack({
    family, corePack: core, demo: opt('--demo'),
    source: sketch ? fs.readFileSync(sketch, 'utf8') : undefined,
    libPacks: multi('--lib-pack'), sysroot: family === 'stm32',
    outDir: opt('--out') ?? null,
  });
  console.log(JSON.stringify({
    family, core, object: r.object, elf: r.elf, packaged: r.packaged,
  }, null, 2));
}
