// Deterministic integrity test for the byte-identical investigation.
// Recomputes every recorded sha256 from the real artifact bytes and checks the
// honesty gates. It does NOT assert parity (that would be false).
//   node --test eval/m0/stm32/byte-identical/test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const ev = JSON.parse(fs.readFileSync(path.join(HERE, 'evidence.json'), 'utf8'));

test('pinned clang.wasm hash is real and matches the reference', () => {
  const p = path.join(ev.toolchain.path, 'clang.wasm');
  assert.equal(sha(p), ev.toolchain.clangWasmSha256);
  assert.equal(ev.toolchain.shaMatchesPinnedReference, true);
  assert.equal(ev.toolchain.clangWasmBytes, fs.statSync(p).size);
});

for (const [key, b] of Object.entries(ev.boards)) {
  test(`${key}: every recorded artifact hash matches the bytes on disk`, () => {
    assert.equal(sha(b.reference.elf), b.reference.sha256);
    assert.equal(sha(b.nativeClangCandidate.elf), b.nativeClangCandidate.sha256);
    assert.equal(sha(b.codegenProof.gccObject.path), b.codegenProof.gccObject.sha256);
    assert.equal(sha(b.codegenProof.clangObject.path), b.codegenProof.clangObject.sha256);
    const wasmRoot = path.join(HERE, 'build', `${key}-wasm-root`, 'build');
    const wasmObj = path.join(wasmRoot, 'sketch-wasm.o');
    const wasmElf = path.join(wasmRoot, 'app-wasm.elf');
    assert.equal(sha(wasmObj), b.route2b.objectSha256);
    assert.equal(sha(wasmElf), b.route2b.link.elfSha256);
    const ldOnly = path.join(HERE, 'build', `${key}-ldlld-gcc-objs`, 'app.elf');
    assert.equal(sha(ldOnly), b.linkerOnlyProof.elfSha256);
  });

  test(`${key}: no false parity claim`, () => {
    assert.equal(b.hashComparison.referenceVsNativeClang, false);
    assert.equal(b.hashComparison.referenceVsWasmClang, false);
    assert.equal(b.linkerOnlyProof.byteIdenticalToReference, false);
    assert.equal(b.codegenProof.objectsByteIdentical, false);
    assert.equal(b.codegenProof.disassemblyIdentical, false);
    assert.equal(b.route2b.link.byteIdenticalToReference, false);
  });
}

test('no L2 / L3 / ready claim anywhere in the evidence', () => {
  assert.equal(ev.verdict.l2Claim, false);
  assert.equal(ev.verdict.ready, false);
  assert.equal(ev.verdict.byteIdentical, false);
  assert.match(ev.verdict.qemuNote, /RCC ready bits/);
  for (const b of Object.values(ev.boards)) {
    assert.equal(b.route2a.producedObject, false, 'exact plan argv must not be silently marked successful');
    assert.ok(b.route2a.stderrTail.includes('stdlib.h'), 'the real route-2a blocker must be recorded');
  }
});

test('route 2b genuinely ran the wasm toolchain', () => {
  for (const b of Object.values(ev.boards)) {
    assert.equal(b.route2b.link.exit, 0);
    assert.equal(b.route2b.link.producedElf, true);
    assert.ok(b.route2b.link.elfSha256);
    assert.equal(b.route2b.objcopy.skipped, true, 'plain -O binary spanning FLASH->RAM gap must stay skipped');
  }
});
