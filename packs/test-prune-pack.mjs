#!/usr/bin/env node
// Pruning tests (speed blocker fix). No browser/engine involved.
//   node packs/test-prune-pack.mjs
//
// Covers: idempotency, canary still compiles+links against the pruned pack,
// omitted header/object produce a named error, and before/after byte sizes.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deserializePack, OmittedPackFileError, assertAvailableHeader, assertAvailableObject } from './pack-format.mjs';
import { prunePack, provePack, materialize, compileArgv } from './prune-pack.mjs';

const CLANGXX = '/usr/bin/clang++';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'prune-test-'));
let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.stack}`); process.exitCode = 1; }
}

console.log('pruning original pack (clang -M graph + union link maps) ...');
const first = prunePack();
console.log(`  ${first.stats.originalBytes.toLocaleString()} B -> ${first.stats.prunedBytes.toLocaleString()} B (${first.stats.savedPct} % saved)`);

test('byte sizes: pruned pack is materially smaller', () => {
  assert.ok(first.stats.prunedBytes < first.stats.originalBytes);
  assert.ok(first.stats.savedPct > 50);
  console.log(`      before=${first.stats.originalBytes} after=${first.stats.prunedBytes} saved=${first.stats.savedBytes}`);
});

test('omitted files are recorded with counts in meta.json', () => {
  const o = first.meta.omitted;
  assert.ok(o.headerCount > 0 && o.headers.length === o.headerCount);
  assert.ok(o.objectCount > 0 && o.objects.length === o.objectCount);
  assert.ok(o.archiveMemberCount > 0 && o.archiveMembers.length === o.archiveMemberCount);
  assert.ok(o.policy.includes('reachability') && o.warning.includes('FAIL LOUDLY'));
  assert.equal(first.stats.keptHeaders, first.meta.counts.headers);
  assert.ok(o.headerCount > first.meta.counts.headers, 'more headers omitted than kept');
});

test('pruning is idempotent (second pass is byte-identical)', () => {
  const p1 = path.join(tmp, 'first.tar.br');
  fs.writeFileSync(p1, first.buf);
  const second = prunePack({ inPack: p1 });
  assert.equal(second.buf.length, first.buf.length);
  assert.equal(second.meta.flagsHash, first.meta.flagsHash);
  assert.deepEqual([...second.buf], [...first.buf]);
  assert.equal(second.stats.savedBytes, 0);
});

test('canary still compiles and links against the PRUNED pack', () => {
  const proof = provePack({ packBuf: first.buf, workDir: path.join(tmp, 'proof') });
  assert.equal(proof.arm, true);
  assert.equal(proof.softFloat, true);
  assert.equal(proof.undefinedGlobal, 0);
  assert.equal(proof.packFlagsHash, first.meta.flagsHash);
  console.log(`      ELF=${proof.bytes} B unresolved=${proof.undefinedGlobal}`);
});

test('omitted header produces a named error', () => {
  const omitted = first.meta.omitted.headers.find(h => h.startsWith('include/pico-sdk/'));
  assert.ok(omitted, 'expected an omitted pico-sdk header');
  assert.throws(() => assertAvailableHeader(first.meta, omitted), e =>
    e instanceof OmittedPackFileError && e.message.includes(omitted) && e.fileName === omitted);

  // Real compile against the pruned include tree also names the header.
  const d = path.join(tmp, 'missing-header');
  fs.mkdirSync(d, { recursive: true });
  const { plan, files } = deserializePack(first.buf);
  const payload = { ...files }; delete payload['meta.json']; delete payload['plan.json'];
  materialize(payload, d);
  const inc = omitted.slice('include/'.length);
  const marker = inc.lastIndexOf('/include/');
  const includeName = marker >= 0 ? inc.slice(marker + '/include/'.length) : inc.split('/').pop();
  const cpp = path.join(d, 'missing.cpp');
  fs.writeFileSync(cpp, `#include <${includeName}>\nint main(){return 0;}\n`);
  const r = spawnSync(CLANGXX, compileArgv(plan, d, cpp, path.join(d, 'missing.o'), null), { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, new RegExp(path.basename(omitted).replace(/\./g, '\\.')));
  console.log(`      guard: ${omitted}`);
});

test('omitted object produces a named error', () => {
  const omitted = first.meta.omitted.objects[0];
  assert.ok(omitted);
  assert.throws(() => assertAvailableObject(first.meta, omitted), e =>
    e instanceof OmittedPackFileError && e.message.includes(omitted));
});

test('pruned pack verifies offline with the shared verifier', () => {
  const p = path.join(tmp, 'pack.tar.br');
  fs.writeFileSync(p, first.buf);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'packs/verify.mjs'), tmp], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /1\/1 packs OK/);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} tests passed`);
if (process.exitCode) process.exit(process.exitCode);
