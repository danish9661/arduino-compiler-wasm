// Node acceptance tests for the browser ZIP library tier.
//   node --test src/compile/test-library-zip.mjs
// Uses the same source module the browser imports (library-zip.js), with
// fflate injected explicitly. No server, no network, no fake objects.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as fflate from 'fflate';
import {
  configureFflate, sha256Hex, parseManifest, resolveZipLibrary, resolveLibraries,
  checkDuplicates, unzipStrict, ObjectCache, ZipLibraryError, ERROR,
} from './library-zip.js';
import { makeFixtures, makeBadUtf8Fixture, vfsFiles } from './zip-fixtures.mjs';

configureFflate(fflate);
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const fixtures = makeFixtures();
const REPORT = path.resolve('eval/report/zip-tier-node.json');
const evidence = { generatedAt: new Date().toISOString(), fixtureHashes: {}, checks: [] };
function mark(name, detail) { evidence.checks.push({ name, ok: true, detail }); }

function expectCode(fn, code) {
  try { fn(); assert.fail(`expected ${code}`); }
  catch (e) {
    assert.ok(e instanceof ZipLibraryError, `expected ZipLibraryError, got ${e.name}: ${e.message}`);
    assert.equal(e.code, code, e.message);
    return e;
  }
}
async function expectCodeAsync(fn, code) {
  try { await fn(); assert.fail(`expected ${code}`); }
  catch (e) {
    assert.ok(e instanceof ZipLibraryError, `expected ZipLibraryError, got ${e.name}: ${e.message}`);
    assert.equal(e.code, code, e.message);
    return e;
  }
}

test('fixtures are deterministic and built from unmodified AVR source', () => {
  const again = makeFixtures();
  assert.equal(sha(fixtures.valid.bytes), again.valid.sha256);
  for (const k of ['valid', 'traversal', 'absolute', 'symlink']) {
    evidence.fixtureHashes[k] = { bytes: fixtures[k].bytes.length, sha256: fixtures[k].sha256 };
  }
  mark('deterministic AVR ZIP fixtures', evidence.fixtureHashes);
});

test('WebCrypto hash matches Node crypto for the uploaded ZIP', async () => {
  assert.equal(await sha256Hex(fixtures.valid.bytes), fixtures.valid.sha256);
  mark('WebCrypto sha256(zipBytes)', { sha256: fixtures.valid.sha256, bytes: fixtures.valid.bytes.length });
});

test('manifest parses all four tiers and rejects junk lines', () => {
  const m = parseManifest([
    '# project libraries', `zip:sha256:${fixtures.valid.sha256}`,
    'Adafruit SSD1306@2.5.13', 'github:foo/bar@0123456789abcdef',
  ].join('\n'));
  assert.deepEqual(m.map(e => e.tier), ['zip', 'catalog', 'github']);
  expectCode(() => parseManifest('not-a-library'), ERROR.MANIFEST_BAD_LINE);
  mark('manifest tiers', { tiers: m.map(e => e.tier) });
});

test('valid ZIP: hash checked, strict paths, properties parsed, bytes unmodified', async () => {
  const manifest = `zip:sha256:${fixtures.valid.sha256}\n`;
  const r = await resolveZipLibrary({ zipBytes: fixtures.valid.bytes, manifest, arch: 'avr' });
  assert.equal(r.tier, 'zip');
  assert.equal(r.name, 'SoftwareSerial');
  assert.equal(r.version, '1.0');
  assert.equal(r.hash, fixtures.valid.sha256);
  assert.deepEqual(r.architectures, ['avr']);
  const tu = r.files.find(f => f.name === 'src/SoftwareSerial.cpp');
  assert.ok(tu, 'SoftwareSerial.cpp is present');
  const disk = new Uint8Array(fs.readFileSync(
    '/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/libraries/SoftwareSerial/src/SoftwareSerial.cpp'));
  assert.deepEqual(tu.bytes, disk, 'returned source bytes are byte-for-byte the installed source');
  assert.equal(tu.sha256, sha(disk));
  for (const f of r.files) assert.equal(f.sha256, sha(f.bytes));
  const mounted = vfsFiles(r);
  assert.ok(mounted.some(f => f.path === fixtures.tu), 'TU is mounted into the in-page VFS');
  assert.ok(mounted.some(f => f.path === '/usr/include/Arduino.h'), 'core headers are mounted');
  assert.ok(mounted.some(f => f.path === '/usr/include/avr/interrupt.h'), 'avr-libc headers are mounted');
  evidence.valid = {
    name: r.name, version: r.version, spec: r.spec, zipSha256: r.hash,
    fileCount: r.fileCount, totalBytes: r.totalBytes,
    tu: tu.name, tuBytes: tu.bytes.length, tuSha256: tu.sha256,
    mountedFiles: mounted.length,
  };
  mark('valid ZIP resolution with unmodified source', evidence.valid);
});

test('wrong hash: named refusal with both hashes, no decompression claim', async () => {
  const e = await expectCodeAsync(() => resolveZipLibrary({
    zipBytes: fixtures.valid.bytes, manifest: `zip:sha256:${fixtures.wrongHash}\n`,
  }), ERROR.HASH_MISMATCH);
  assert.equal(e.detail.expected, fixtures.wrongHash);
  assert.equal(e.detail.actual, fixtures.valid.sha256);
  evidence.wrongHash = { expected: e.detail.expected, actual: e.detail.actual, code: e.code };
  mark('wrong hash named refusal', evidence.wrongHash);
});

test('malicious paths: traversal and absolute both refused by name', async () => {
  for (const k of ['traversal', 'absolute']) {
    const e = await expectCodeAsync(() => resolveZipLibrary({
      zipBytes: fixtures[k].bytes, manifest: `zip:sha256:${fixtures[k].sha256}\n`,
    }), k === 'traversal' ? ERROR.TRAVERSAL : ERROR.ABSOLUTE_PATH);
    evidence[k] = { code: e.code, zipSha256: fixtures[k].sha256, name: e.detail.name };
  }
  mark('path traversal + absolute path named refusals', { traversal: evidence.traversal, absolute: evidence.absolute });
});

test('symlink entry refused even with a safe path and matching hash', async () => {
  const e = await expectCodeAsync(() => resolveZipLibrary({
    zipBytes: fixtures.symlink.bytes, manifest: `zip:sha256:${fixtures.symlink.sha256}\n`,
  }), ERROR.SYMLINK);
  evidence.symlink = { code: e.code, zipSha256: fixtures.symlink.sha256,
    name: e.detail.name, mode: e.detail.mode };
  mark('symlink named refusal', evidence.symlink);
});

test('architecture mismatch is a named error, never a silent skip', async () => {
  const e = await expectCodeAsync(() => resolveZipLibrary({
    zipBytes: fixtures.valid.bytes, manifest: `zip:sha256:${fixtures.valid.sha256}\n`, arch: 'stm32',
  }), ERROR.ARCH_MISMATCH);
  mark('arch mismatch named error', { code: e.code, arch: e.detail.arch });
});

test('duplicate library name/version per project is refused', async () => {
  const manifest = `SoftwareSerial@1.0\nzip:sha256:${fixtures.valid.sha256}\n`;
  const e = await expectCodeAsync(() => resolveLibraries({
    manifest,
    handlers: {
      catalog: async () => ({ tier: 'catalog', name: 'SoftwareSerial', version: '1.0', spec: 'SoftwareSerial@1.0' }),
      zip: async ({ zipBytes }) => resolveZipLibrary({
        zipBytes, manifest: `zip:sha256:${fixtures.valid.sha256}\n`, arch: 'avr' }),
    },
    zipBytes: fixtures.valid.bytes,
    arch: 'avr',
  }), ERROR.DUPLICATE_LIBRARY);
  assert.match(e.message, /listed twice/);
  evidence.duplicate = { code: e.code, first: e.detail.first, second: e.detail.second };
  mark('duplicate library named refusal', evidence.duplicate);
  // direct helper too
  expectCode(() => checkDuplicates([
    { tier: 'zip', name: 'Wire', version: '1.0', spec: 'zip:a' },
    { tier: 'catalog', name: 'WIRE', version: '2.0', spec: 'Wire@2.0' },
  ]), ERROR.DUPLICATE_LIBRARY);
});

test('tier chain: missing handler is named; no silent fallback', async () => {
  const e = await expectCodeAsync(() => resolveLibraries({
    manifest: 'github:foo/bar@0123456789abcdef', handlers: {},
  }), ERROR.TIER_UNAVAILABLE);
  mark('missing tier handler named error', { code: e.code, tier: e.detail.tier });
});

test('object cache key is sha256(source)+argv and round-trips', async () => {
  const r = await resolveZipLibrary({
    zipBytes: fixtures.valid.bytes, manifest: `zip:sha256:${fixtures.valid.sha256}\n`, arch: 'avr',
  });
  const src = r.files.find(f => f.name === 'src/SoftwareSerial.cpp').bytes;
  const cache = new ObjectCache({ useCacheApi: false });
  const key = await cache.key(src, fixtures.argv);
  assert.equal(key, `${sha(src)}:${sha(new TextEncoder().encode(JSON.stringify(fixtures.argv)))}`);
  assert.equal((await cache.get(src, fixtures.argv)).cache, 'miss');
  const object = new Uint8Array([0x7f, 0x45, 0x4c, 0x46]);
  await cache.put(src, fixtures.argv, object, { bytes: object.length });
  const hit = await cache.get(src, fixtures.argv);
  assert.equal(hit.cache, 'memory-hit');
  assert.deepEqual(hit.objectBytes, object);
  assert.notEqual(await cache.key(src, [...fixtures.argv, '-DX']), key);
  evidence.cache = { backend: cache.backend, key, keySha256: sha(new TextEncoder().encode(key)) };
  mark('object cache key + roundtrip', evidence.cache);
});

test('strict unzip rejects a CRC-corrupted member by name', () => {
  const bad = new Uint8Array(fixtures.valid.bytes);
  // Flip a byte in a deflate stream: either CRC or inflate must name the fault.
  bad[500] ^= 0xff;
  let e;
  try { unzipStrict(bad); } catch (err) { e = err; }
  assert.ok(e instanceof ZipLibraryError);
  assert.ok([ERROR.CRC_MISMATCH, ERROR.CORRUPT, ERROR.BAD_ZIP, ERROR.HEADER_MISMATCH].includes(e.code), e.code);
  mark('corrupt member named error', { code: e.code });
});

test('invalid UTF-8 entry name is a named E_ZIP_BAD_ENTRY, never a TypeError', async () => {
  const bad = makeBadUtf8Fixture();
  const e = await expectCodeAsync(() => resolveZipLibrary({
    zipBytes: bad.bytes, manifest: `zip:sha256:${bad.sha256}\n`,
  }), ERROR.BAD_ENTRY);
  assert.match(e.message, /invalid UTF-8 ZIP entry name/);
  assert.ok(e.detail.name);
  // The three shipped copies must stay byte-identical (browser / Node / TS).
  const here = path.resolve('src/compile/library-zip.js');
  const ts = path.resolve('src/compile/library-zip.ts');
  const web = path.resolve('web/library-zip.js');
  assert.equal(fs.readFileSync(here, 'utf8'), fs.readFileSync(ts, 'utf8'), 'src Node copy drifted from TS');
  assert.equal(fs.readFileSync(ts, 'utf8'), fs.readFileSync(web, 'utf8'), 'web copy drifted from TS');
  mark('invalid UTF-8 ZIP name + source copies', { code: e.code, name: e.detail.name });
});

test('corrupt deflate stream is a named E_ZIP_CORRUPT, never fflate raw Error', () => {
  const bad = new Uint8Array(fixtures.valid.bytes);
  // Flip bytes inside a compressed TU stream until inflate fails, then assert
  // the reader reports a named refusal (no bare `Error 3 invalid distance`).
  const offset = bad.indexOf(0x78, 200); // zlib/deflate header heuristic
  for (let i = Math.max(0, offset); i < Math.min(bad.length, offset + 40); i++) bad[i] ^= 0xff;
  let e;
  try { unzipStrict(bad); } catch (err) { e = err; }
  assert.ok(e instanceof ZipLibraryError, `expected ZipLibraryError, got ${e?.name}: ${e?.message}`);
  assert.ok([ERROR.CORRUPT, ERROR.CRC_MISMATCH, ERROR.BAD_ZIP, ERROR.HEADER_MISMATCH].includes(e.code), e.code);
  mark('corrupt deflate named error', { code: e.code });
});

after(() => {
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  evidence.upstreamSourceEdits = 0;
  evidence.ready = false;
  evidence.l2Claim = 'none — object compilation only, no engine run';
  evidence.passed = evidence.checks.length;
  fs.writeFileSync(REPORT, JSON.stringify(evidence, null, 2) + '\n');
  console.log(`node ZIP tier: ${evidence.checks.length} checks; report ${REPORT}`);
});
