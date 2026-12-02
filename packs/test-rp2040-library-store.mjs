#!/usr/bin/env node
// Tests for the offline immutable rp2040 library store.
// Uses the REAL Wire pack built from unmodified core sources.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  prewarm, list, verify, resolve, storeKey, LibraryNotFound, LibraryStoreError,
} from './rp2040-library-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACK = path.join(ROOT, 'dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br');
const CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/rp2040/library-catalog.json'), 'utf8'));
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'libstore-'));
const root = path.join(tmp, 'store');
let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.stack}`); process.exitCode = 1; }
}
assert.ok(fs.existsSync(PACK), `missing real Wire pack: ${PACK}`);
const FH = '608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035';
const q = { name: 'Wire', version: '1.0', family: 'rp2040', flagsHash: FH };

test('key is stable and includes flagsHash', () => {
  assert.equal(storeKey(q), `Wire@1.0@rp2040@${FH}`);
  assert.notEqual(storeKey({ ...q, flagsHash: '0'.repeat(64) }), storeKey(q));
});

test('prewarm stores the verified real pack once', () => {
  const e = prewarm({ root, packPath: PACK });
  assert.equal(e.name, 'Wire');
  assert.equal(e.family, 'rp2040');
  assert.equal(e.flagsHash, FH);
  assert.match(e.sha256, /^[0-9a-f]{64}$/);
  assert.ok(e.bytes > 10000);
  assert.equal(fs.statSync(path.join(root, e.path)).size, e.bytes);
  const again = prewarm({ root, packPath: PACK });
  assert.equal(list({ root }).length, 1);
  assert.equal(again.sha256, e.sha256);
});

test('list + verify are offline and complete', () => {
  const l = list({ root });
  assert.equal(l.length, 1);
  const r = verify({ root });
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.count, 1);
});

test('resolver order: catalog first, local store second', () => {
  const fromCatalog = resolve({ root, catalog: { libraries: [{ ...q, arch: ['rp2040'], url: '/libs/wire' }] }, ...q });
  assert.equal(fromCatalog.source, 'catalog');
  assert.equal(fromCatalog.url, '/libs/wire');
  const fromStore = resolve({ root, catalog: CATALOG, ...q });
  assert.equal(fromStore.source, 'store');
  assert.equal(fromStore.sha256, list({ root })[0].sha256);
});

test('unknown library and flagsHash mismatch fail with named errors', () => {
  assert.throws(() => resolve({ root, catalog: CATALOG, ...q, version: '9.9' }), e =>
    e instanceof LibraryNotFound && e.message.includes('Wire@9.9@rp2040'));
  assert.throws(() => resolve({ root, catalog: CATALOG, ...q, flagsHash: '0'.repeat(64) }), e =>
    e instanceof LibraryNotFound && e.message.includes('0'.repeat(64)));
});

test('tampered stored pack is refused, not silently used', () => {
  const entry = list({ root })[0];
  const p = path.join(root, entry.path);
  const original = fs.readFileSync(p);
  fs.writeFileSync(p, Buffer.concat([original, Buffer.from('TAMPER')]));
  const r = verify({ root });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes('sha256 mismatch')));
  assert.throws(() => resolve({ root, catalog: CATALOG, ...q }), e =>
    e instanceof LibraryStoreError && (e.message.includes('verification') || e.message.includes('sha256 mismatch')));
  fs.writeFileSync(p, original);
});

test('prewarm refuses a non-library / corrupt pack', () => {
  const bad = path.join(tmp, 'corrupt.tar.br');
  fs.writeFileSync(bad, Buffer.from('not a pack'));
  assert.throws(() => prewarm({ root, packPath: bad }), e => e instanceof LibraryStoreError);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} tests passed (offline store; no runtime server)`);
if (process.exitCode) process.exit(process.exitCode);
