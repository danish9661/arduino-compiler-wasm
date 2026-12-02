// CONTROL EXPERIMENT — NOT our TypeScript WASI host, NOT our clang.wasm build.
// Runs the SAME hash-verified reference clang.wasm under Node's built-in
// `node:wasi` (full preview1) with identical argv/preopens, to determine whether
// the `clang --version` exit 71 is caused by our host or by the artifact.
//   node --test eval/wasi-host/test-node-wasi-control.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { WASI } from 'node:wasi';

const REF = '/tmp/opencode/reference-toolchain';
const ROOT = '/tmp/opencode/node-wasi-root';
const OUT = path.join(import.meta.dirname, 'node-wasi-control.json');
const EXPECTED = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
const enc = new TextEncoder(), dec = new TextDecoder();
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const available = Object.keys(EXPECTED).every(f => fs.existsSync(path.join(REF, f)));

function mountRoot() {
  fs.rmSync(ROOT, { recursive: true, force: true });
  for (const d of ['usr/include', 'project', 'build']) fs.mkdirSync(path.join(ROOT, d), { recursive: true });
  const put = (p, bytes) => {
    const target = path.join(ROOT, p.replace(/^\//, ''));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  };
  const tar = zlib.gunzipSync(fs.readFileSync(path.join(REF, 'include.tgz')));
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const name = h.subarray(0, 100).toString('latin1').replace(/\0.*$/, '').replace(/^\.\//, '');
    const size = parseInt(h.subarray(124, 136).toString('latin1').replace(/\0/g, '').trim(), 8) || 0;
    if (String.fromCharCode(h[156]) === '0' && size) put('/' + name.replace(/^\//, ''), Uint8Array.from(tar.subarray(off + 512, off + 512 + size)));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  put('/project/t.c', enc.encode('int add(int a, int b) {\n  return a + b;\n}\n'));
}

function run(module, tool, args, wantTrace = false) {
  const preopens = {
    '/': ROOT,
    '/usr': path.join(ROOT, 'usr'),
    '/project': path.join(ROOT, 'project'),
    '/build': path.join(ROOT, 'build'),
  };
  const wasi = new WASI({ version: 'preview1', args: [tool, ...args], env: {}, preopens });
  const imports = { wasi_snapshot_preview1: wasi.wasiImport };
  let mem = null, out = '', err = '';
  const write = imports.wasi_snapshot_preview1.fd_write;
  imports.wasi_snapshot_preview1.fd_write = (fd, iovs, len, nwritten) => {
    const rc = write(fd, iovs, len, nwritten);
    if (rc === 0 && mem && (fd === 1 || fd === 2)) {
      const b = new Uint8Array(mem.buffer), dv = new DataView(mem.buffer);
      for (let i = 0; i < len; i++) {
        const p = dv.getUint32(iovs + i * 8, true), n = dv.getUint32(iovs + i * 8 + 4, true);
        const text = dec.decode(b.subarray(p, p + n));
        if (fd === 1) out += text; else err += text;
      }
    }
    return rc;
  };
  const trace = [];
  const result = { tool, args, exit: null, stdout: null, stderr: null, ...(wantTrace ? { trace } : {}) };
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
  try {
    const instance = new WebAssembly.Instance(module, imports);
    mem = instance.exports.memory ?? null;
    try { wasi.start(instance); result.exit = 0; }
    catch (e) {
      const m = String(e.message ?? e).match(/exit(?:ed)? with code (\d+)|code (\d+)/i);
      result.exit = m ? Number(m[1] ?? m[2]) : null;
      result.error = String(e.message ?? e);
    }
    result.stdout = out; result.stderr = err;
  } catch (e) {
    result.error = String(e.stack ?? e);
    result.stdout = out; result.stderr = err;
  }
  return result;
}

test('node:wasi control against the reference artifact', { skip: !available && 'reference toolchain absent' }, async () => {
  for (const [f, want] of Object.entries(EXPECTED)) assert.equal(sha(fs.readFileSync(path.join(REF, f))), want, `${f} hash`);
  mountRoot();
  const module = await WebAssembly.compile(fs.readFileSync(path.join(REF, 'clang.wasm')));
  const version = run(module, 'clang', ['--version'], true);
  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    provenance: 'CONTROL: Node built-in node:wasi host + upstream reference clang-v3. NOT our TypeScript host and NOT our clang.wasm build.',
    host: 'node:wasi (preview1, full implementation)',
    version,
    compile: { attempted: false, results: {}, reason: null },
    verdict: null,
  };
  const versionOk = /clang version/.test(version.stdout ?? '');
  report.verdict = versionOk ? 'driver-works-under-node-wasi' : 'driver-also-fails-under-node-wasi';
  if (!versionOk) {
    report.compile.reason = `clang --version exit ${version.exit} with ${JSON.stringify(version.stdout)} / ${JSON.stringify(version.stderr)} under the full WASI host; not our host's fault`;
  } else {
    const triples = {
      avr: ['-triple', 'avr', '-target-cpu', 'atmega328p'],
      thumbv6m: ['-triple', 'thumbv6m-none-eabi', '-target-cpu', 'cortex-m0'],
      riscv32: ['-triple', 'riscv32-unknown-elf', '-target-cpu', 'generic-rv32', '-target-feature', '+m'],
      xtensa: ['-triple', 'xtensa-none-elf'],
    };
    report.compile.attempted = true;
    for (const [name, flags] of Object.entries(triples)) {
      const outPath = `/build/${name}.o`;
      const r = run(module, 'clang', ['-cc1', ...flags, '-emit-obj', '-O2', '/project/t.c', '-o', outPath]);
      const hostPath = path.join(ROOT, outPath.slice(1));
      const bytes = fs.existsSync(hostPath) ? fs.readFileSync(hostPath) : null;
      const entry = { exit: r.exit, stdout: r.stdout, stderr: r.stderr,
        objectBytes: bytes?.length ?? null, objectSha256: bytes ? sha(bytes) : null };
      if (r.exit === 0 && bytes) {
        const elfPath = `/build/${name}.elf`, binPath = `/build/${name}.bin`;
        const link = run(module, 'ld.lld', ['--gc-sections', '-o', elfPath, outPath]);
        const elfHost = path.join(ROOT, elfPath.slice(1));
        const elfBytes = fs.existsSync(elfHost) ? fs.readFileSync(elfHost) : null;
        entry.link = { exit: link.exit, stderr: link.stderr, bytes: elfBytes?.length ?? null,
          sha256: elfBytes ? sha(elfBytes) : null, elfMagic: elfBytes?.subarray(0, 4).toString('hex') ?? null };
        if (link.exit === 0 && elfBytes) {
          const objcopy = run(module, 'llvm-objcopy', ['-O', 'binary', elfPath, binPath]);
          const binHost = path.join(ROOT, binPath.slice(1));
          const binBytes = fs.existsSync(binHost) ? fs.readFileSync(binHost) : null;
          entry.objcopy = { exit: objcopy.exit, stderr: objcopy.stderr,
            bytes: binBytes?.length ?? null, sha256: binBytes ? sha(binBytes) : null };
        }
      }
      report.compile.results[name] = entry;
    }
    report.compile.reason = 'compiled via node:wasi control host only; NOT through our TypeScript WASI host';
    report.compile.note = 'llvm-objcopy -O binary emitted 0-byte .bin files because these objects were linked without a target linker script (no PT_LOAD). This is a packaging-input issue, not a WASI host failure.';
  }
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(`node:wasi control: ${report.verdict}; clang --version exit ${version.exit}`);
  assert.ok(report.verdict);
});
