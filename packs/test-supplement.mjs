#!/usr/bin/env node
// Self-contained supplement tests. Uses ONLY collected files:
//   - dist/packs/**/pack.tar.br (base pruned + full + delta supplements)
//   - eval/fixtures/{canary.cpp,i2c-wire.cpp,i2c-wire.ino}
// It does NOT regenerate packs, does NOT read harvested clang argv, and does
// NOT consult the installed core/toolchain. Run from any cwd:
//   node /abs/path/to/packs/test-supplement.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deserializePack, loadLayeredPackFile, assertAvailableHeader, OmittedPackFileError, sha256, findPacks,
} from './pack-format.mjs';
import { provePack, sketchSignature, mergeMountedPackFiles, payloadFiles } from './prune-pack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'supp-test-'));
let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.stack}`); process.exitCode = 1; }
}

const packs = findPacks(path.join(ROOT, 'dist/packs'));
const supp = packs.filter(p => p.includes('/supplement/'));
// The base is whichever pruned pack the supplements were built against —
// match by the recorded basePackSha256, not by discovery order (other
// families' pruned packs now sort earlier alphabetically).
const suppMeta = supp.length ? deserializePack(fs.readFileSync(supp[0])).meta : null;
const basePath = packs.find(p => p.includes('/pruned/') && !p.includes('/supplement/')
  && (!suppMeta?.basePackSha256 || sha256(fs.readFileSync(p)) === suppMeta.basePackSha256));
const fullPath = supp.find(p => p.includes('/full/'));
const deltaPath = supp.find(p => p.includes('/delta/'));
if (!basePath || !fullPath || !deltaPath) {
  console.error('collected packs missing: expected base pruned + full + delta supplements under dist/packs');
  process.exit(2);
}
const baseBuf = fs.readFileSync(basePath);
const fullBuf = fs.readFileSync(fullPath);
const deltaBuf = fs.readFileSync(deltaPath);
const canaryCpp = path.join(ROOT, 'eval/fixtures/canary.cpp');
const wireCpp = path.join(ROOT, 'eval/fixtures/i2c-wire.cpp');
const wireIno = path.join(ROOT, 'eval/fixtures/i2c-wire.ino');

test('collected packs share the project flagsHash and carry their keys', () => {
  const b = deserializePack(baseBuf), f = deserializePack(fullBuf), d = deserializePack(deltaBuf);
  assert.equal(b.plan.flagsHash, f.plan.flagsHash);
  assert.equal(b.plan.flagsHash, d.plan.flagsHash);
  assert.equal(f.meta.sketchSignature, d.meta.sketchSignature);
  assert.equal(f.meta.basePackSha256, sha256(baseBuf));
  assert.equal(d.meta.basePackSha256, sha256(baseBuf));
  assert.equal(f.meta.supplementMode, 'full');
  assert.equal(d.meta.supplementMode, 'delta');
});

test('sketchSignature recomputes from the .ino + collected include bytes', () => {
  const d = deserializePack(deltaBuf);
  const files = d.files;
  const wire = files['include/lib/Wire/Wire.h'];
  const i2c = Object.entries(files).find(([k]) => k.startsWith('include/') && k.endsWith('/hardware/i2c.h'));
  assert.ok(wire && i2c, 'supplement must carry Wire.h and hardware/i2c.h');
  const resolved = [
    { name: 'Wire.h', sha256: sha256(wire) },
    { name: 'hardware/i2c.h', sha256: sha256(i2c[1]) },
  ];
  assert.equal(sketchSignature(wireIno, resolved), d.meta.sketchSignature);
  const changed = path.join(tmp, 'changed.ino');
  fs.writeFileSync(changed, fs.readFileSync(wireIno, 'utf8') + '\n// changed\n');
  assert.notEqual(sketchSignature(changed, resolved), d.meta.sketchSignature);
});

test('delta is small and never silently ships the full pack or whole archives', () => {
  const files = deserializePack(deltaBuf).files;
  assert.ok(deltaBuf.length < baseBuf.length);
  assert.ok(deltaBuf.length < 500000, `delta too large: ${deltaBuf.length}`);
  assert.equal(Object.keys(files).filter(k => k.startsWith('link/') && k.endsWith('.a')).length, 0);
  // Extra objects arrive as compiled library objects (obj/lib/<lib>/…); archive
  // members are extracted to obj/extra/ only when base/full archives differ
  // (RP2040 pruned archives are byte-identical to full, so none are needed).
  assert.ok(Object.keys(files).some(k => k.startsWith('obj/extra/') || k.startsWith('obj/lib/')), 'delta must carry extra objects');
  console.log(`      base=${baseBuf.length} B  full=${fullBuf.length} B  delta=${deltaBuf.length} B`);
});

test('canary compiles+links against the base pruned pack', () => {
  // Base may be a layered delta: prove against its mounted view.
  const p = provePack({ packBuf: baseBuf, filesOverride: payloadFiles(loadLayeredPackFile(basePath)), workDir: path.join(tmp, 'canary'), sketch: canaryCpp });
  assert.equal(p.undefinedGlobal, 0);
  assert.equal(p.arm, true);
  assert.equal(p.softFloat, true);
});

test('second sketch compiles+links against its full per-signature pack', () => {
  const p = provePack({ packBuf: fullBuf, workDir: path.join(tmp, 'full'), sketch: wireCpp });
  assert.equal(p.undefinedGlobal, 0);
  assert.equal(p.arm, true);
  assert.equal(p.softFloat, true);
});

test('second sketch compiles+links against base + delta merged view', () => {
  const merged = mergeMountedPackFiles(basePath, deltaBuf);
  const p = provePack({ packBuf: deltaBuf, filesOverride: merged, workDir: path.join(tmp, 'delta'), sketch: wireCpp });
  assert.equal(p.undefinedGlobal, 0);
  assert.equal(p.arm, true);
  assert.equal(p.softFloat, true);
});

test('a file omitted from both base and delta throws a named error', () => {
  const baseMeta = deserializePack(baseBuf).meta;
  const deltaFiles = deserializePack(deltaBuf).files;
  const name = baseMeta.omitted.headers.find(h => !deltaFiles[h]);
  assert.ok(name);
  assert.throws(() => assertAvailableHeader(baseMeta, name), e =>
    e instanceof OmittedPackFileError && e.fileName === name && e.message.includes(name));
  console.log(`      ${name}`);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} tests passed (collected files only; no core/toolchain harvest)`);
if (process.exitCode) process.exit(process.exitCode);
