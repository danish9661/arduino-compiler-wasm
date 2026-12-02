#!/usr/bin/env node
// plan.md §5.1 acceptance checks for dist/toolchain/clang-v1.
// Called by build-wasm-clang.sh --check. Never fabricates a pass: every named
// check fails loudly when its artifact is absent or its command misbehaves.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WASI } from 'node:wasi';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SCRIPT_DIR, '..');
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const OUT = path.resolve(arg('--out', path.join(REPO, 'dist/toolchain/clang-v1')));
const WORK = path.resolve(arg('--work', path.join(REPO, '.build/clang-v1-check')));
const CHECK_DIR = path.join(WORK, 'check');

const results = [];
const record = (name, ok, detail) => results.push({ name, ok: !!ok, detail: String(detail) });

function wasiRun(toolWasm, toolName, toolArgs, preopens) {
  const bytes = fs.readFileSync(toolWasm);
  const wasi = new WASI({
    version: 'preview1',
    args: [toolName, ...toolArgs],
    env: {},
    preopens,
  });
  const importObj = { wasi_snapshot_preview1: wasi.wasiImport };
  let mem = null;
  let captured = '';
  const origWrite = wasi.wasiImport.fd_write;
  wasi.wasiImport.fd_write = function (fd, iovs, iovsLen, nwritten) {
    const rc = origWrite.call(wasi, fd, iovs, iovsLen, nwritten);
    if (rc === 0 && mem && (fd === 1 || fd === 2)) {
      const b = new Uint8Array(mem.buffer), dv = new DataView(mem.buffer);
      for (let i = 0; i < iovsLen; i++) {
        const p = dv.getUint32(iovs + i * 8, true), n = dv.getUint32(iovs + i * 8 + 4, true);
        captured += new TextDecoder().decode(b.subarray(p, p + n));
      }
    }
    return rc;
  };
  return WebAssembly.instantiate(bytes, importObj).then(({ instance }) => {
    mem = instance.exports.memory ?? null;
    let code;
    try { code = wasi.start(instance); }
    catch (e) {
      if (e instanceof WebAssembly.RuntimeError && String(e).includes('unreachable')) code = -1;
      else throw e;
    }
    return { code, stdout: captured };
  });
}

async function main() {
  fs.mkdirSync(CHECK_DIR, { recursive: true });
  const p = (f) => path.join(OUT, f);
  const q = (f) => path.join(CHECK_DIR, f);
  const required = ['clang.wasm', 'ld.lld.wasm', 'llvm-objcopy.wasm',
    'clang.wasm.br', 'ld.lld.wasm.br', 'llvm-objcopy.wasm.br',
    'bundle.json', 'include.tgz', 'sha256'];
  const missing = required.filter(f => !fs.existsSync(p(f)));
  record('artifacts-present', missing.length === 0,
    missing.length ? `missing: ${missing.join(', ')} (build first, or see toolchain/README.md)` : 'all 6 artifacts present');

  // 5. published sha256 matches
  if (fs.existsSync(p('sha256'))) {
    const r = spawnSync('sha256sum', ['-c', 'sha256'], { cwd: OUT, encoding: 'utf8' });
    record('published-sha256', r.status === 0, (r.stdout + r.stderr).trim());
  } else record('published-sha256', false, 'sha256 file missing');

  const cFile = q('t.c');
  fs.writeFileSync(cFile, 'int add(int a, int b) {\n  return a + b;\n}\n');
  const preopens = { '/check': CHECK_DIR };

  // 1. clang.wasm --version under the WASI host
  if (fs.existsSync(p('clang.wasm'))) {
    try {
      const r = await wasiRun(p('clang.wasm'), 'clang', ['--version'], preopens);
      record('clang-wasi-version', r.code === 0 && /clang version/.test(r.stdout),
        `exit=${r.code}; stdout=${r.stdout.trim().slice(0, 160) || '(empty)'}`);
    } catch (e) { record('clang-wasi-version', false, `WASI instantiation/start failed: ${e.message}`); }
  } else record('clang-wasi-version', false, 'clang.wasm missing');

  // 2. 3-line C source compiled for all four required backends
  const targets = [
    ['avr', ['--target=avr', '-mmcu=avr5']],
    ['thumbv6m', ['--target=thumbv6m-none-eabi', '-mcpu=cortex-m0']],
    ['riscv32', ['--target=riscv32-unknown-elf', '-march=rv32imc']],
    ['xtensa', ['--target=xtensa-none-elf']],
  ];
  const okObj = {};
  for (const [name, flags] of targets) {
    const obj = q(`${name}.o`);
    if (!fs.existsSync(p('clang.wasm'))) { record(`compile-${name}`, false, 'clang.wasm missing'); continue; }
    try {
      const r = await wasiRun(p('clang.wasm'), 'clang',
        ['-nostdinc', '-Os', '-c', ...flags, '/check/t.c', '-o', `/check/${name}.o`], preopens);
      const good = r.code === 0 && fs.existsSync(obj) && fs.statSync(obj).size > 0;
      okObj[name] = good;
      record(`compile-${name}`, good, `exit=${r.code}; obj=${fs.existsSync(obj) ? fs.statSync(obj).size : 'absent'} B; ${r.stdout.trim().slice(0, 120)}`);
    } catch (e) { record(`compile-${name}`, false, e.message); }
  }

  // 3. llvm-objcopy -O binary produces non-empty output
  if (fs.existsSync(p('llvm-objcopy.wasm')) && Object.values(okObj).some(Boolean)) {
    for (const name of targets.map(t => t[0])) {
      if (!okObj[name]) { record(`objcopy-${name}`, false, `compile-${name} failed; no object to copy`); continue; }
      try {
        const r = await wasiRun(p('llvm-objcopy.wasm'), 'llvm-objcopy',
          ['-O', 'binary', `/check/${name}.o`, `/check/${name}.bin`], preopens);
        const bin = q(`${name}.bin`);
        const good = r.code === 0 && fs.existsSync(bin) && fs.statSync(bin).size > 0;
        record(`objcopy-${name}`, good, `exit=${r.code}; bin=${fs.existsSync(bin) ? fs.statSync(bin).size : 'absent'} B`);
      } catch (e) { record(`objcopy-${name}`, false, e.message); }
    }
  } else {
    record('objcopy-binary', false,
      fs.existsSync(p('llvm-objcopy.wasm')) ? 'no compiled objects (compile checks failed)' : 'llvm-objcopy.wasm missing');
  }

  // 4. ld.lld links the produced objects directly (no clang driver)
  if (fs.existsSync(p('ld.lld.wasm')) && Object.values(okObj).some(Boolean)) {
    for (const name of targets.map(t => t[0])) {
      if (!okObj[name]) { record(`link-${name}`, false, `compile-${name} failed; no object to link`); continue; }
      try {
        const r = await wasiRun(p('ld.lld.wasm'), 'ld.lld',
          ['--gc-sections', '-o', `/check/${name}.elf`, `/check/${name}.o`], preopens);
        const elf = q(`${name}.elf`);
        const good = r.code === 0 && fs.existsSync(elf) && fs.statSync(elf).size > 4
          && fs.readFileSync(elf).subarray(0, 4).toString('hex') === '7f454c46';
        record(`link-${name}`, good, `exit=${r.code}; elf=${fs.existsSync(elf) ? fs.statSync(elf).size : 'absent'} B; ${r.stdout.trim().slice(0, 120)}`);
      } catch (e) { record(`link-${name}`, false, e.message); }
    }
  } else {
    record('lld-link', false,
      fs.existsSync(p('ld.lld.wasm')) ? 'no compiled objects (compile checks failed)' : 'ld.lld.wasm missing');
  }

  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(24)} ${r.detail}`);
  }
  console.log(`\n${results.length - failed}/${results.length} acceptance checks passed${failed ? `; ${failed} FAILED` : ''}`);
  process.exitCode = failed ? 1 : 0;
}

// ---- --verify-published <dir>: static-origin verification, no WASI needed ----
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const PUBLISHED = ['clang.wasm', 'ld.lld.wasm', 'llvm-objcopy.wasm',
  'clang.wasm.br', 'ld.lld.wasm.br', 'llvm-objcopy.wasm.br',
  'bundle.json', 'include.tgz', 'sha256'];

async function verifyPublished(dir) {
  const root = path.resolve(dir);
  const problems = [];
  const files = {};
  for (const f of PUBLISHED) {
    const p = path.join(root, f);
    if (!fs.existsSync(p) || fs.statSync(p).size === 0) {
      problems.push(`missing-or-empty: ${f}`);
      continue;
    }
    files[f] = fs.readFileSync(p);
  }
  if (!files['sha256']) {
    console.error(`FAIL published-sha256: no sha256 file in ${root}`);
    process.exitCode = 1;
    return;
  }
  const expected = new Map();
  for (const line of files['sha256'].toString('utf8').split('\n')) {
    const m = line.match(/^([0-9a-f]{64})\s+\*?(\S+)$/);
    if (m) expected.set(m[2], m[1]);
  }
  for (const [f, got] of Object.entries(files)) {
    if (f === 'sha256') continue;
    const want = expected.get(f);
    if (!want) { problems.push(`sha256-entry-missing: ${f}`); continue; }
    const actual = sha256(got);
    if (actual !== want) problems.push(`sha256-mismatch: ${f} (got ${actual}, want ${want})`);
  }

  // brotli must decompress to byte-identical uncompressed artifacts
  for (const tool of ['clang', 'ld.lld', 'llvm-objcopy']) {
    const plain = `${tool}.wasm`, packed = `${plain}.br`;
    if (!files[plain] || !files[packed]) continue;
    try {
      const out = zlib.brotliDecompressSync(files[packed]);
      if (Buffer.compare(out, files[plain]) !== 0) problems.push(`brotli-content-mismatch: ${packed}`);
    } catch (e) { problems.push(`brotli-decompress-failed: ${packed} (${e.message})`); }
  }

  if (problems.length) {
    for (const p of problems) console.error(`FAIL ${p}`);
    console.error(`${PUBLISHED.length - problems.length}/${PUBLISHED.length} published files verified; ${problems.length} FAILED`);
    process.exitCode = 1;
    return;
  }

  let version = 'unknown';
  try { version = JSON.parse(files['bundle.json'].toString()).version ?? 'unknown'; } catch { /* non-fatal */ }
  const IMMUTABLE = 'public, max-age=31536000, immutable';
  const meta = {
    schema: 1, version, directory: root,
    staticHosting: PUBLISHED.filter(f => f !== 'sha256').map(f => ({
      path: `/toolchain/${version}/${f}`,
      contentType: f.endsWith('.wasm') || f.endsWith('.wasm.br') ? 'application/wasm' : 'application/octet-stream',
      contentEncoding: f.endsWith('.br') ? 'br' : 'identity',
      contentLength: files[f].length,
      cacheControl: IMMUTABLE,
      sha256: expected.get(f),
    })),
    verified: { files: PUBLISHED.length, sha256: 'pass', brotliRoundTrip: 'pass' },
  };
  console.log(JSON.stringify(meta, null, 2));
  process.exitCode = 0;
}

const vIdx = process.argv.indexOf('--verify-published');
if (vIdx >= 0) {
  const dir = process.argv[vIdx + 1];
  if (!dir) { console.error('FAIL --verify-published needs a directory'); process.exitCode = 1; }
  else verifyPublished(dir).catch(e => { console.error(`FAIL published-verifier: ${e.stack || e}`); process.exitCode = 1; });
} else {
  main().catch(e => {
    console.error(`FAIL  acceptance-runner: ${e.stack || e}`);
    process.exitCode = 1;
  });
}
