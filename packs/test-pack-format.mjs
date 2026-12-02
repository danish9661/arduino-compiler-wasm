#!/usr/bin/env node
// Dependency-free tests for pack-format.mjs (plan §5.4).
// Covers: immutable flagsHash, tampered object rejected, flagsHash collision refused.
// Run: node packs/test-pack-format.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import {
  sha256, canonicalJSON, flagsHash, abiFlagsFrom, serializePack,
  deserializePack, fileHashes, verifyPackBuffer, verifyPackObjectsDeclared, planBytes, PACK_FILE,
} from './pack-format.mjs';

const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'packfmt-test-'));
let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.stack}`); process.exitCode = 1; }
}
function basePlan(over = {}) {
  const plan = {
    schema: 1, kind: 'core', family: 'rp2040', fqbn: 'rp2040:rp2040:rpipico',
    coreVersion: '6.0.0', arduinoCli: '1.5.1', target: 'thumbv6m-none-eabi',
    defines: ['-DARDUINO=10607', '-DARDUINO_ARCH_RP2040'],
    abiFlags: ['-march=armv6-m', '-mcpu=cortex-m0plus', '-mthumb', '-Os',
      '-ffunction-sections', '-fdata-sections', '-fno-exceptions', '-fno-rtti'],
    steps: [
      { id: 'sketch', tool: 'clang', argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] },
      { id: 'link', tool: 'ld.lld', argv: ['-T', '{{LINKER_SCRIPT}}', '{{OBJS}}', '{{LIBS}}', '-o', '{{OUT}}'] },
    ],
    ...over,
  };
  plan.flagsHash = hashOfPlan(plan);
  return plan;
}
const hashOfPlan = p => flagsHash({ flags: p.abiFlags, defines: p.defines });
function makeMeta(plan, over = {}) {
  return {
    schema: 1, kind: 'core', name: 'rp2040', version: '6.0.0', family: 'rp2040',
    fqbn: plan.fqbn, coreVersion: '6.0.0', flagsHash: hashOfPlan(plan),
    arduinoCliVersion: '1.5.1', builtAt: '1970-01-01T00:00:00.000Z',
    cliArgs: ['--family', 'rp2040'], ...over,
  };
}
function buildPack({ plan = basePlan(), obj = 'object-bytes-v1' } = {}) {
  const files = {
    'obj/sketch.ino.cpp.o': Buffer.from(obj),
    'include/Arduino.h': Buffer.from('#pragma once\n'),
    'link/memmap_default.ld': Buffer.from('MEMORY { FLASH(rx): ORIGIN=0x10000000, LENGTH=1M }\n'),
  };
  const meta = makeMeta(plan);
  meta.files = fileHashes({ ...files, 'plan.json': planBytes(plan) });
  const buf = serializePack({ meta, plan, files });
  return { buf, meta, plan, files };
}

// 1. immutable hash -----------------------------------------------------------
test('flagsHash is deterministic and canonical (key order independent)', () => {
  const a = flagsHash({ flags: ['-Os', '-mthumb'], defines: ['-DA', '-DB=2'] });
  const b = flagsHash({ defines: ['-DA', '-DB=2'], flags: ['-Os', '-mthumb'] });
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(canonicalJSON({ b: 1, a: [2, 1] }), '{"a":[2,1],"b":1}');
});
test('flagsHash changes when any ABI flag or define changes', () => {
  const base = { flags: ['-Os', '-mthumb'], defines: ['-DA'] };
  const h = flagsHash(base);
  assert.notEqual(h, flagsHash({ ...base, flags: ['-Os', '-mcpu=cortex-m0plus'] }));
  assert.notEqual(h, flagsHash({ ...base, defines: ['-DA', '-DB'] }));
  assert.notEqual(flagsHash({ flags: [], defines: [] }), h);
});
test('abiFlagsFrom keeps target/ABI flags and drops diagnostics', () => {
  const got = abiFlagsFrom(['-Werror=return-type', '-mthumb', '-Os', '-fno-exceptions', '-I/foo', '-std=gnu++23']);
  assert.deepEqual(got, ['-mthumb', '-Os', '-fno-exceptions', '-std=gnu++23']);
});

// 2. tampered object rejected -------------------------------------------------
test('valid pack verifies offline', () => {
  const { buf } = buildPack();
  const r = verifyPackBuffer(buf);
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.equal(r.stats.files, 5); // 3 payload + meta.json + plan.json
});
test('tampered object is refused (sha256 mismatch)', () => {
  const { meta, plan, files } = buildPack();
  const tampered = { ...files, 'obj/sketch.ino.cpp.o': Buffer.from('object-bytes-v2-TAMPERED') };
  const buf = serializePack({ meta, plan, files: tampered });
  const r = verifyPackBuffer(buf);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.startsWith('sha256 mismatch: obj/sketch.ino.cpp.o')), r.errors.join('; '));
});
test('dropped file and unreferenced file are refused', () => {
  const { meta, plan, files } = buildPack();
  const dropped = { ...files }; delete dropped['include/Arduino.h'];
  assert.equal(verifyPackBuffer(serializePack({ meta, plan, files: dropped })).ok, false);
  const added = { ...files, 'obj/extra.o': Buffer.from('surprise') };
  const r = verifyPackBuffer(serializePack({ meta, plan, files: added }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.startsWith('unreferenced file')));
});

// 3. flagsHash collision refused ---------------------------------------------
test('plan/meta flagsHash collision is refused', () => {
  const { meta, plan, files } = buildPack();
  const otherPlan = basePlan({ defines: ['-DARDUINO=10819'] });
  // Attacker claims the original hash while shipping different ABI flags.
  const forgedPlan = { ...otherPlan, flagsHash: meta.flagsHash };
  const forgedMeta = { ...meta, flagsHash: meta.flagsHash };
  const buf = serializePack({ meta: forgedMeta, plan: forgedPlan, files });
  const r = verifyPackBuffer(buf);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.startsWith('flagsHash mismatch')), r.errors.join('; '));
});
test('caller-supplied flagsHash mismatch is refused (pack swap)', () => {
  const { buf, meta } = buildPack();
  const r = verifyPackBuffer(buf, { expectedFlagsHash: '0'.repeat(64) });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.startsWith('flagsHash collision with caller')));
  assert.notEqual(meta.flagsHash, '0'.repeat(64));
});
test('round-trip tar/brotli preserves all bytes', () => {
  const { buf, files } = buildPack();
  const back = deserializePack(buf);
  for (const p of Object.keys(files)) assert.deepEqual(back.files[p], files[p]);
});

// A duplicate USTAR member must be refused by NAME — both on unpack and on
// offline verification — even when every checksum and hash still matches.
test('duplicate USTAR member is refused by name', () => {
  const { buf } = buildPack();
  const tar = brotliDecompressSync(buf);
  let off = 0, start = -1, memberLen = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const name = h.toString('utf8', 0, 100).replace(/\0.*$/, '');
    const size = parseInt(h.toString('utf8', 124, 136).replace(/\0/g, '').trim(), 8);
    const len = 512 + size + ((512 - (size % 512)) % 512);
    if (name === 'sketch.ino.cpp.o' || name.endsWith('/sketch.ino.cpp.o')) {
      start = off; memberLen = len; break;
    }
    off += len;
  }
  assert.ok(start >= 0, 'fixture member not found');
  const dup = Buffer.concat([
    tar.subarray(0, start + memberLen),
    tar.subarray(start, start + memberLen),
    tar.subarray(start + memberLen),
  ]);
  const dupBuf = brotliCompressSync(dup);
  assert.throws(() => deserializePack(dupBuf), /duplicate tar member: .*sketch\.ino\.cpp\.o/);
  const r = verifyPackBuffer(dupBuf);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes('duplicate tar member')), r.errors.join('; '));
});

// Object declaration honesty (opt-in: immutable legacy packs are untouched).
test('plan object declarations must match real obj members', () => {
  const { plan, files } = buildPack();
  const undeclared = verifyPackObjectsDeclared(plan, files);
  assert.equal(undeclared.ok, false);
  assert.deepEqual(undeclared.undeclared, ['obj/sketch.ino.cpp.o']);
  const declared = { ...plan, artifacts: { objects: ['obj/sketch.ino.cpp.o'] } };
  assert.deepEqual(verifyPackObjectsDeclared(declared, files),
    { ok: true, undeclared: [], phantom: [], members: 1, declared: 1 });
  const phantom = { ...plan, objects: ['obj/never-built.o'] };
  const r = verifyPackObjectsDeclared(phantom, files);
  assert.equal(r.ok, false);
  assert.deepEqual(r.phantom, ['obj/never-built.o']);
});

// CLI smoke: verify.mjs exits non-zero on a tampered pack and zero on a good one.
test('verify.mjs CLI exit codes', () => {
  const goodDir = path.join(tmp, 'good'); fs.mkdirSync(goodDir, { recursive: true });
  const badDir = path.join(tmp, 'bad'); fs.mkdirSync(badDir, { recursive: true });
  const good = buildPack();
  fs.writeFileSync(path.join(goodDir, PACK_FILE), good.buf);
  const tampered = buildPack({ obj: 'different' });
  fs.writeFileSync(path.join(badDir, PACK_FILE), serializePack({
    meta: tampered.meta, plan: tampered.plan,
    files: { ...tampered.files, 'obj/sketch.ino.cpp.o': Buffer.from('different-TAMPERED') },
  }));
  const cli = path.resolve('packs/verify.mjs');
  const ok = spawnSync(process.execPath, [cli, goodDir], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const bad = spawnSync(process.execPath, [cli, badDir], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /sha256 mismatch/);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} tests passed`);
if (process.exitCode) process.exit(process.exitCode);
