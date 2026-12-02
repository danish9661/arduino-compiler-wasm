// Tests for check.mjs --verify-published using a synthetic dist dir.
//   node --test toolchain/test-verify-published.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';

const CHECK = path.join(import.meta.dirname, 'check.mjs');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function makeDist() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'published-'));
  const wasm = {};
  for (const [name, body] of Object.entries({
    'clang.wasm': Buffer.from('\0asm fake-clang'),
    'ld.lld.wasm': Buffer.from('\0asm fake-lld'),
    'llvm-objcopy.wasm': Buffer.from('\0asm fake-objcopy'),
  })) {
    fs.writeFileSync(path.join(dir, name), body);
    wasm[name] = body;
    fs.writeFileSync(path.join(dir, `${name}.br`), zlib.brotliCompressSync(body));
  }
  fs.writeFileSync(path.join(dir, 'bundle.json'), JSON.stringify({ schema: 1, version: 'clang-v1' }));
  fs.writeFileSync(path.join(dir, 'include.tgz'), Buffer.from('fake tgz'));
  const hashes = ['clang.wasm', 'ld.lld.wasm', 'llvm-objcopy.wasm',
    'clang.wasm.br', 'ld.lld.wasm.br', 'llvm-objcopy.wasm.br',
    'bundle.json', 'include.tgz']
    .map(f => `${sha(fs.readFileSync(path.join(dir, f)))}  ${f}`).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'sha256'), hashes);
  return dir;
}
function verify(dir) {
  return spawnSync(process.execPath, [CHECK, '--verify-published', dir], { encoding: 'utf8' });
}

test('consistent synthetic dist passes and emits static-hosting metadata', () => {
  const dir = makeDist();
  const r = verify(dir);
  assert.equal(r.status, 0, r.stderr);
  const meta = JSON.parse(r.stdout);
  assert.equal(meta.version, 'clang-v1');
  assert.equal(meta.verified.files, 9);
  assert.equal(meta.staticHosting.length, 8);
  const clang = meta.staticHosting.find(x => x.path.endsWith('/clang.wasm'));
  assert.equal(clang.contentType, 'application/wasm');
  assert.equal(clang.cacheControl, 'public, max-age=31536000, immutable');
  assert.equal(clang.contentLength, fs.statSync(path.join(dir, 'clang.wasm')).size);
  const br = meta.staticHosting.find(x => x.path.endsWith('/clang.wasm.br'));
  assert.equal(br.contentEncoding, 'br');
  assert.equal(br.contentType, 'application/wasm');
});

test('tampered sha256 fails with a named error', () => {
  const dir = makeDist();
  fs.writeFileSync(path.join(dir, 'clang.wasm'), Buffer.from('\0asm TAMPERED'));
  const r = verify(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /sha256-mismatch: clang\.wasm/);
});

test('partial dist (missing .br) fails with a named error', () => {
  const dir = makeDist();
  fs.unlinkSync(path.join(dir, 'ld.lld.wasm.br'));
  const r = verify(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /missing-or-empty: ld\.lld\.wasm\.br/);
});

test('brotli that decompresses to different bytes fails even when sha256 matches', () => {
  const dir = makeDist();
  fs.writeFileSync(path.join(dir, 'clang.wasm.br'), zlib.brotliCompressSync(Buffer.from('different content')));
  const hashes = ['clang.wasm', 'ld.lld.wasm', 'llvm-objcopy.wasm',
    'clang.wasm.br', 'ld.lld.wasm.br', 'llvm-objcopy.wasm.br',
    'bundle.json', 'include.tgz']
    .map(f => `${sha(fs.readFileSync(path.join(dir, f)))}  ${f}`).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'sha256'), hashes);
  const r = verify(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /brotli-content-mismatch: clang\.wasm\.br/);
});
