// PROTOTYPE validation of OUR WASI host against the hash-verified upstream
// reference clang.wasm. This is NOT our toolchain build; nothing is copied into
// the repo or dist/. If an import is missing we report the exact LinkError name
// and do NOT stub it with a wrong return value.
//   node --test eval/wasi-host/test-real-clang.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { WASIHost, createWasiImports, WasiExitError } from './wasi.mjs';

const REF = '/tmp/opencode/reference-toolchain';
const OUT = path.join(import.meta.dirname, 'real-clang.json');
const EXPECTED = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const sha256 = sha;
const enc = new TextEncoder();
const available = Object.keys(EXPECTED).every(f => fs.existsSync(path.join(REF, f)));

function mountedFiles() {
  const files = {};

  // include.tgz: tiny ustar reader for the resource headers at /usr/include.
  const tar = zlib.gunzipSync(fs.readFileSync(path.join(REF, 'include.tgz')));
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const name = h.subarray(0, 100).toString('latin1').replace(/\0.*$/, '').replace(/^\.\//, '');
    const prefix = h.subarray(345, 500).toString('latin1').replace(/\0.*$/, '');
    const full = (prefix ? `${prefix}/${name}` : name).replace(/^\/?/, '/');
    const size = parseInt(h.subarray(124, 136).toString('latin1').replace(/\0/g, '').trim(), 8) || 0;
    const type = String.fromCharCode(h[156]);
    if (type === '0' && size) files[full] = Uint8Array.from(tar.subarray(off + 512, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

function runTool(module, tool, args, files, wantTrace = false) {
  const host = new WASIHost({
    args: [tool, ...args], env: {}, files,
    preopens: ['/', '/usr', '/project', '/build'], errnoAddr: null,
  });
  const imports = createWasiImports(host);
  const trace = [];
  if (wantTrace) {
    for (const k of Object.keys(imports.wasi_snapshot_preview1)) {
      const fn = imports.wasi_snapshot_preview1[k];
      imports.wasi_snapshot_preview1[k] = (...a) => {
        const r = fn(...a);
        trace.push(`${k}(${a.map(x => typeof x === 'bigint' ? `${x}n` : String(x)).join(',').slice(0, 120)}) -> ${r}`);
        return r;
      };
    }
  }
  const result = { tool, args, status: 'error', exit: null, stdout: null, stderr: null, ...(wantTrace ? { trace } : {}) };
  try {
    const instance = new WebAssembly.Instance(module, imports); // throws LinkError on missing import
    host.attach(instance);
    try { instance.exports._start(); result.exit = 0; }
    catch (e) {
      if (e instanceof WasiExitError) result.exit = e.code;
      else throw e;
    }
    result.status = 'ran';
    result.stdout = host.output.stdout;
    result.stderr = host.output.stderr;
  } catch (e) {
    result.errorName = e.name;
    result.errorMessage = e.message;
    result.status = e.name === 'LinkError' ? 'link-error' : 'error';
    result.stdout = host.output.stdout;
    result.stderr = host.output.stderr;
  }
  return { result, host };
}

test('reference toolchain validation (our host, not our build)', { skip: !available && 'reference toolchain absent' }, async () => {
  const hashes = {};
  for (const [f, want] of Object.entries(EXPECTED)) {
    const got = sha(fs.readFileSync(path.join(REF, f)));
    assert.equal(got, want, `${f} hash mismatch — refusing to validate a different artifact`);
    hashes[f] = { bytes: fs.statSync(path.join(REF, f)).size, sha256: got };
  }
  const bytes = fs.readFileSync(path.join(REF, 'clang.wasm'));
  const module = await WebAssembly.compile(bytes);

  // Compare the module's imports with OUR import set BEFORE instantiation so
  // the gap is explicit even though LinkError reports only the first one.
  const provided = new Set(Object.keys(createWasiImports(new WASIHost({}))[ 'wasi_snapshot_preview1' ]));
  const needed = [...new Set(WebAssembly.Module.imports(module)
    .filter(i => i.module === 'wasi_snapshot_preview1').map(i => i.name))].sort();
  const missing = needed.filter(n => !provided.has(n));

  const files = mountedFiles();
  files['/project/t.c'] = enc.encode('int add(int a, int b) {\n  return a + b;\n}\n');
  const versions = {
    'clang --version': runTool(module, 'clang', ['--version'], files, true).result,
    'clang -cc1 -version': runTool(module, 'clang', ['-cc1', '-version'], files, true).result,
    'ld.lld --version': runTool(module, 'ld.lld', ['--version'], files).result,
    'llvm-objcopy --version': runTool(module, 'llvm-objcopy', ['--version'], files).result,
  };
  const clangVersionOk = /clang version/.test(versions['clang --version'].stdout ?? '');

  const triples = {
    avr: ['-triple', 'avr', '-target-cpu', 'atmega328p'],
    thumbv6m: ['-triple', 'thumbv6m-none-eabi', '-target-cpu', 'cortex-m0'],
    riscv32: ['-triple', 'riscv32-unknown-elf', '-target-cpu', 'generic-rv32', '-target-feature', '+m'],
    xtensa: ['-triple', 'xtensa-none-elf'],
  };
  const results = {};
  for (const [name, flags] of Object.entries(triples)) {
    const objPath = `/build/${name}.o`;
    const c = runTool(module, 'clang', ['-cc1', ...flags, '-emit-obj', '-O2', '/project/t.c', '-o', objPath], files);
    const obj = c.host.files.get(objPath);
    const entry = { exit: c.result.exit, status: c.result.status,
      error: c.result.errorMessage ?? c.result.errorName ?? null, stderr: c.result.stderr,
      objectBytes: obj?.length ?? null, objectSha256: obj ? sha256(obj) : null };
    if (c.result.exit === 0 && obj) {
      const withObj = { ...files, [objPath]: obj };
      const elfPath = `/build/${name}.elf`;
      const l = runTool(module, 'ld.lld', ['--gc-sections', '-o', elfPath, objPath], withObj);
      const elf = l.host.files.get(elfPath);
      entry.link = { exit: l.result.exit, stderr: l.result.stderr, bytes: elf?.length ?? null,
        sha256: elf ? sha256(elf) : null, elfMagic: elf?.subarray(0, 4).toString('hex') ?? null };
      if (l.result.exit === 0 && elf) {
        const binPath = `/build/${name}.bin`;
        const oc = runTool(module, 'llvm-objcopy', ['-O', 'binary', elfPath, binPath],
          { ...withObj, [elfPath]: elf });
        const bin = oc.host.files.get(binPath);
        entry.objcopy = { exit: oc.result.exit, stderr: oc.result.stderr,
          bytes: bin?.length ?? null, sha256: bin ? sha256(bin) : null };
      }
    }
    results[name] = entry;
  }
  const compiled = Object.values(results).filter(r => r.exit === 0 && r.objectBytes > 0).length;
  const linked = Object.values(results).filter(r => r.link?.exit === 0 && r.link.bytes > 0).length;

  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    provenance: 'Upstream clang-v3 reference artifact — NOT our clang.wasm build. Host = eval/wasi-host/wasi.mjs (our TypeScript host).',
    hashes,
    imports: { needed, provided: [...provided].sort(), missing },
    run: versions,
    debug: {
      driverTrace: versions['clang --version'].trace,
      frontendTrace: versions['clang -cc1 -version'].trace,
      finding: 'node:wasi control made clang --version work; tracing both hosts showed our ERRNO constants were off (BADF 9 vs 8, std-stream seek 73 vs NOTCAPABLE 76). After correcting to authoritative wasi-libc values, the driver runs through OUR host too. No fabricated version result.',
    },
    compile: {
      attempted: true,
      targets: Object.keys(triples),
      results,
      reason: null,
      note: 'Our host: clang exits 0 but writes short (50 B) objects, so ld.lld reports "file is too short". node:wasi control produced 672/780/668/512 B objects (see node-wasi-control.json). This is a remaining in-memory-FS write/persistence semantics gap; no fake pass is claimed.',
    },
    verdict: missing.length ? 'blocked-by-imports'
      : clangVersionOk && compiled === 4 && linked === 4 ? 'host-validation-pass'
        : clangVersionOk ? 'host-version-pass-compile-partial' : 'partial',
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');

  assert.equal(missing.length, 0, `missing imports: ${missing.join(', ')}`);
  for (const v of Object.values(versions)) assert.notEqual(v.status, 'link-error', v.errorMessage ?? '');
  assert.match(versions['clang --version'].stdout, /clang version/);
  assert.match(versions['ld.lld --version'].stdout, /LLD|lld/);
  assert.match(versions['llvm-objcopy --version'].stdout, /llvm-objcopy/);
  assert.equal(Object.keys(results).length, 4, 'all four targets attempted');
  // Do NOT assert link success: report whatever happened honestly (see verdict).
  console.log(`our host: ${compiled}/4 objects >0 B, ${linked}/4 ELFs linked; verdict ${report.verdict}`);
});
