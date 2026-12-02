#!/usr/bin/env node
// Tests for the source-identity GCC pack fallback (queue item 3/4).
//   node --test packs/test-gcc-fallback.mjs
// All fixtures come from the REAL installed unmodified FastLED source and the
// REAL verified CI GCC pack. No network, no server, no fabricated object bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  sourceTreeSha256FromDir, sourceTreeSha256FromZip, resolveGCCFallback, loadGCCCatalog,
  GCCSourceMismatchError, GCCPackIntegrityError, keyOf, AVR_UNO_FLAGS_HASH, ROOT,
} from './gcc-fallback.mjs';
import { verifyPackBuffer, deserializePack, sha256 } from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const LIB_DIR = path.join(ROOT, 'scratch/arduino-user/libraries/FastLED');
const CATALOG = path.join(ROOT, 'dist/gcc-fallback/catalog.json');
const NAME = 'FastLED', VERSION = '3.10.10', FAMILY = 'avr';
const KEY = keyOf({ name: NAME, version: VERSION, family: FAMILY, flagsHash: AVR_UNO_FLAGS_HASH });

// ---- minimal stored-ZIP writer (CRC32 + local/central headers + EOCD) -------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); t[i] = c; }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = (c >>> 8) ^ CRC_TABLE[(c ^ b) & 0xff];
  return (c ^ -1) >>> 0;
}
function makeZip(files, mutate = null) {
  const locals = [], central = [];
  let offset = 0;
  for (const name of Object.keys(files).sort()) {
    let data = files[name];
    if (mutate && name === mutate.path) data = Buffer.concat([data, Buffer.from('\n// modified-by-test\n')]);
    const nb = Buffer.from(name, 'utf8'), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(0, 8); lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nb.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nb, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8); ch.writeUInt16LE(0, 10); ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nb.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36); ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    central.push(ch, nb);
    offset += lh.length + nb.length + data.length;
  }
  const cd = Buffer.concat(central), eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}
function sourceFiles() {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out[path.relative(LIB_DIR, p).split(path.sep).join('/')] = fs.readFileSync(p);
    }
  };
  walk(LIB_DIR);
  return out;
}

const sources = sourceFiles();
const catalog = loadGCCCatalog(CATALOG);
const entry = catalog.entries[KEY];

test('catalog records a real source sha256, real pack and the exact clang stderr', () => {
  assert.ok(entry, `missing catalog entry ${KEY}`);
  assert.match(entry.sourceSha256, /^[0-9a-f]{64}$/);
  assert.match(entry.sha256, /^[0-9a-f]{64}$/);
  assert.equal(entry.flagsHash, AVR_UNO_FLAGS_HASH);
  assert.equal(entry.clangStderr, fs.readFileSync(path.join(ROOT, 'scratch/logs/clang-stderr.txt'), 'utf8'));
  assert.match(entry.clangStderr, /couldn't allocate output register for constraint 'r'/);
  assert.equal(sourceTreeSha256FromDir(LIB_DIR).sha256, entry.sourceSha256);
});

test('identical source ZIP selects the CI GCC pack and emits the explicit log line', () => {
  const zip = makeZip(sources);
  assert.equal(sourceTreeSha256FromZip(zip), entry.sourceSha256);
  const logs = [];
  const result = resolveGCCFallback({ zipBuffer: zip, name: NAME, version: VERSION,
    family: FAMILY, flagsHash: AVR_UNO_FLAGS_HASH, catalogPath: CATALOG, log: (s) => logs.push(s) });
  assert.equal(logs.length, 1);
  assert.equal(logs[0], 'source verified identical to catalog FastLED@3.10.10 — using CI GCC pack (clang cannot compile this source)');
  assert.equal(result.logLine, logs[0]);
  assert.equal(result.verified, true);
  assert.equal(result.sourceSha256, entry.sourceSha256);
  assert.equal(result.bytes, entry.bytes);
  assert.equal(result.sha256, entry.sha256);
  assert.equal(sha256(result.packBytes), entry.sha256);
  assert.equal(Buffer.from(result.packBytes).equals(fs.readFileSync(path.join(ROOT, entry.packPath))), true);
});

test('modified source throws the named error with exact clang stderr, no pack returned', () => {
  const zip = makeZip(sources, { path: 'src/FastLED.h' });
  assert.notEqual(sourceTreeSha256FromZip(zip), entry.sourceSha256);
  assert.throws(() => resolveGCCFallback({ zipBuffer: zip, name: NAME, version: VERSION,
    family: FAMILY, flagsHash: AVR_UNO_FLAGS_HASH, catalogPath: CATALOG, log: () => { throw new Error('must not log a successful fallback'); } }),
  (e) => {
    assert.equal(e.name, 'GCCSourceMismatchError');
    assert.ok(e instanceof GCCSourceMismatchError);
    assert.match(e.message, /requires a CI-built pack for this source/);
    assert.ok(e.message.includes(entry.clangStderr), 'exact clang stderr must be present');
    assert.equal(e.clangStderr, entry.clangStderr);
    assert.equal(e.expectedSha256, entry.sourceSha256);
    return true;
  });
});

test('selected pack bytes are real: offline verify, identity, non-LTO AVR GCC ELF objects', () => {
  const result = resolveGCCFallback({ sourceSha256: entry.sourceSha256, name: NAME, version: VERSION,
    family: FAMILY, flagsHash: AVR_UNO_FLAGS_HASH, catalogPath: CATALOG, log: () => {} });
  const v = verifyPackBuffer(Buffer.from(result.packBytes), { expectedFlagsHash: AVR_UNO_FLAGS_HASH });
  assert.equal(v.ok, true, v.errors.join('; '));
  const { meta, plan, files } = deserializePack(Buffer.from(result.packBytes));
  assert.equal(meta.kind, 'lib');
  assert.equal(meta.name, NAME);
  assert.equal(meta.version, VERSION);
  assert.equal(meta.family, FAMILY);
  assert.equal(meta.flagsHash, AVR_UNO_FLAGS_HASH);
  assert.equal(plan.flagsHash, AVR_UNO_FLAGS_HASH);
  const objects = plan.artifacts.objects;
  assert.ok(objects.length >= 30, `expected real GCC objects, got ${objects.length}`);
  for (const o of objects) {
    assert.ok(files[o], `missing object ${o}`);
    assert.equal(files[o].subarray(0, 4).toString('hex'), '7f454c46', `${o} is not an ELF object`);
  }
  assert.ok(!objects.some((o) => /lto/i.test(o)), 'objects must be plain non-LTO objects');
  assert.equal(entry.objectCount, objects.length);
});

test('pack integrity failure is a named error (no silent substitution)', () => {
  const bad = path.join(ROOT, 'scratch/gcc-fallback-bad-catalog.json');
  const broken = JSON.parse(JSON.stringify(catalog));
  broken.entries[KEY].sha256 = '0'.repeat(64);
  fs.writeFileSync(bad, JSON.stringify(broken));
  assert.throws(() => resolveGCCFallback({ sourceSha256: entry.sourceSha256, name: NAME, version: VERSION,
    family: FAMILY, flagsHash: AVR_UNO_FLAGS_HASH, catalogPath: bad, log: () => {} }),
  (e) => e.name === 'GCCPackIntegrityError' && e instanceof GCCPackIntegrityError);
  fs.rmSync(bad, { force: true });
});
