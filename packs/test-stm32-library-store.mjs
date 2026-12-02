#!/usr/bin/env node
// Tests for the STM32 top-50 library store.
// Validates EXACTLY 50 entries, honest statuses, and real hashes for packed rows.
//   node --test packs/test-stm32-library-store.mjs
//   node packs/test-stm32-library-store.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  REQUIRED_50, list, verify, stats, resolve, LibraryNotFound,
} from './stm32-library-store.mjs';
import { sha256, verifyPackFile } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rows = list();
const packed = rows.filter(r => r.status === 'packed');
const unpacked = rows.filter(r => r.status !== 'packed');

test('REQUIRED_50 has exactly 50 unique, pinned names', () => {
  assert.equal(REQUIRED_50.length, 50);
  assert.equal(new Set(REQUIRED_50).size, 50);
  assert.equal(REQUIRED_50[0], 'EEPROM');
  assert.equal(REQUIRED_50[49], 'Arduino MQTT');
  assert.ok(REQUIRED_50.includes('Adafruit ST7735 and ST7789 Library'));
  assert.ok(REQUIRED_50.includes('NeoPixelBus by Makuna'));
});

test('catalogue has exactly the 50 required rows, in order', () => {
  assert.equal(rows.length, 50);
  assert.deepEqual(rows.map(r => r.name), REQUIRED_50);
  assert.equal(new Set(rows.map(r => r.name)).size, 50);
});

test('every status is honest and unpacked rows claim no pack', () => {
  const ok = ['packed', 'installable-not-packed', 'not-applicable-to-family'];
  for (const r of rows) {
    assert.ok(ok.includes(r.status), `${r.name}: bad status ${r.status}`);
    if (r.status !== 'packed') {
      assert.equal(r.pack, null, `${r.name}: non-packed row claims a pack`);
      assert.ok(r.note && r.note.length > 10, `${r.name}: no honest reason`);
    }
  }
  assert.ok(packed.length >= 5, 'expected at least 5 real packs');
  assert.ok(unpacked.length > 0, 'the store must not pretend every name is packed');
});

test('every packed row has a real file with the recorded bytes and sha256', () => {
  const hashes = new Set();
  for (const r of packed) {
    const p = path.resolve(ROOT, r.pack.path);
    assert.ok(fs.existsSync(p), `${r.name}: missing pack ${p}`);
    const buf = fs.readFileSync(p);
    assert.equal(buf.length, r.pack.bytes, `${r.name}: bytes`);
    assert.equal(sha256(buf), r.pack.sha256, `${r.name}: sha256`);
    assert.match(r.pack.flagsHash, /^[0-9a-f]{64}$/, `${r.name}: flagsHash format`);
    hashes.add(r.pack.flagsHash);
    const v = verifyPackFile(p, { expectedFlagsHash: r.pack.flagsHash });
    assert.equal(v.ok, true, `${r.name}: ${v.errors.join('; ')}`);
    assert.equal(v.meta.name, r.name, `${r.name}: meta identity`);
    assert.equal(v.meta.family, 'stm32', `${r.name}: meta family`);
    assert.equal(v.meta.counts.objects, r.pack.objects, `${r.name}: object count`);
    assert.equal(v.meta.counts.headers, r.pack.headers, `${r.name}: header count`);
  }
  assert.equal(hashes.size, 1, 'all real packs share one harvested flagsHash');
});

test('offline verify() and stats() agree with the catalogue', () => {
  const v = verify();
  assert.equal(v.ok, true, v.errors.join('; '));
  assert.equal(v.count, 50);
  assert.equal(v.byStatus.packed, packed.length);
  const s = stats();
  assert.equal(s.total, 50);
  assert.equal(s.byStatus.packed, packed.length);
  assert.equal(s.allFlagsHash.length, 1);
});

test('resolve returns a verified pack or a named error', () => {
  const got = resolve(packed[0].name);
  assert.equal(got.source, 'store');
  assert.equal(got.sha256, packed[0].pack.sha256);
  assert.ok(fs.existsSync(got.packPath));
  assert.throws(() => resolve(unpacked[0].name), e =>
    e instanceof LibraryNotFound && e.message.includes(unpacked[0].name));
  assert.throws(() => resolve('Definitely Not A Library'), e =>
    e instanceof LibraryNotFound && e.message.includes('top-50'));
});

test('a tampered copy of a real pack is refused (original untouched)', () => {
  const p = path.resolve(ROOT, packed[0].pack.path);
  const original = fs.readFileSync(p);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stm32-store-test-'));
  const copy = path.join(tmp, 'pack.tar.br');
  // Flip a byte inside the brotli stream (trailing bytes are ignored by brotli,
  // so appending is not a real tamper of the archive content).
  const tampered = Buffer.from(original);
  const at = Math.floor(tampered.length / 2);
  tampered[at] ^= 0xFF;
  fs.writeFileSync(copy, tampered);
  const v = verifyPackFile(copy, { expectedFlagsHash: packed[0].pack.flagsHash });
  assert.equal(v.ok, false);
  assert.equal(fs.readFileSync(p).equals(original), true, 'original pack was modified');
  fs.rmSync(tmp, { recursive: true, force: true });
});

if (process.argv[1] && path.basename(process.argv[1]) === 'test-stm32-library-store.mjs') {
  // node:test runs automatically on import; print a compact tail when invoked directly.
  console.log(`catalogue: ${rows.length} rows; packed=${packed.length}, unpacked=${unpacked.length}`);
}
