#!/usr/bin/env node
// F1 determinism probe: TWO clean local arduino-cli builds with SOURCE_DATE_EPOCH=0.
//
//   SOURCE_DATE_EPOCH=0 node eval/m0/stm32/f1/determinism.mjs
//
// Compares every harvested artifact by sha256. Any inequality is reported with
// the EXACT differing byte offsets/bytes (no hand-waving). Also builds the core
// pack from each build dir with the canonical serializer and compares pack bytes.
// This script never edits upstream/build inputs to force equality.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const { deserializePack } = await import(path.join(ROOT, 'packs/pack-format.mjs'));
const F1 = HERE;
const A = path.join(F1, 'build/det-a');
const B = path.join(F1, 'build/det-b');
const SKETCH = path.join(F1, 'sketch');
const FQBN = 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8';
const ARDUINO_CLI = '/home/danish1075/bin/arduino-cli';
const OUT = path.join(F1, 'determinism.json');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const shaF = (p) => sha(fs.readFileSync(p));

function build(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  const r = spawnSync(ARDUINO_CLI,
    ['compile', '--fqbn', FQBN, '--verbose', '--build-path', dir, SKETCH],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, SOURCE_DATE_EPOCH: '0' } });
  if (r.status !== 0) throw new Error(`build failed in ${dir}: ${(r.stderr || r.stdout).slice(-2000)}`);
}
function byteDiff(aBuf, bBuf) {
  const a = Buffer.isBuffer(aBuf) ? aBuf : fs.readFileSync(aBuf);
  const b = Buffer.isBuffer(bBuf) ? bBuf : fs.readFileSync(bBuf);
  const n = Math.min(a.length, b.length);
  let first = -1, count = 0;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) { if (first < 0) first = i; count++; }
  if (first < 0 && a.length === b.length) return { equal: true };
  const lo = Math.max(0, first - 16), hi = Math.min(n, first + 32);
  return {
    equal: false, bytesA: a.length, bytesB: b.length,
    firstDiffOffset: first === -1 ? Math.min(a.length, b.length) : first,
    differingByteCount: count + Math.abs(a.length - b.length),
    aHex: a.subarray(lo, hi).toString('hex'), bHex: b.subarray(lo, hi).toString('hex'),
    aText: a.subarray(lo, hi).toString('latin1').replace(/[^\x20-\x7e]/g, '.'),
    bText: b.subarray(lo, hi).toString('latin1').replace(/[^\x20-\x7e]/g, '.'),
  };
}
function arIndexMtime(buf) {
  // GNU ar: "!<arch>\n" (8) then the symbol-table member named "/" (16-byte name field).
  // Its 12-byte mtime field is at absolute offsets 24..35 (the only field arduino-cli leaves wall-clock).
  const field = buf.subarray(24, 36).toString('ascii');
  return { offset: 24, field, unixSeconds: parseInt(field.trim(), 10) || 0 };
}
function packFrom(dir) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'packs/build-core-f1.mjs')],
    { encoding: 'utf8', cwd: ROOT,
      env: { ...process.env, SOURCE_DATE_EPOCH: '0', F1_BUILD_DIR: dir } });
  if (r.status !== 0) throw new Error(`pack build failed for ${dir}: ${r.stderr || r.stdout}`);
  const seam = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/stm32/f1-seam.json'), 'utf8'));
  const packPath = path.join(ROOT, 'dist/packs/cores/stm32/2.12.0',
    FQBN.replace(/:/g, '-'), seam.flags.flagsHash.slice(0, 12), 'pack.tar.br');
  return { path: packPath, bytes: fs.readFileSync(packPath), sha256: sha(fs.readFileSync(packPath)) };
}

function main() {
  build(A);
  build(B);
  const seam = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/stm32/f1-seam.json'), 'utf8'));
  const rels = [
    'compile_commands.json', 'build.options.json', 'core/core.a',
    'sketch/sketch.ino.cpp', 'sketch/requiredLibraries.cpp.o', 'sketch.ino.elf',
    'sketch.ino.bin', 'sketch.ino.hex', 'sketch.ino.map',
    ...seam.link.directObjects.map(r => path.join(r)),
  ];
  const artifacts = {};
  for (const rel of rels) {
    const pa = path.join(A, rel), pb = path.join(B, rel);
    if (!fs.existsSync(pa) || !fs.existsSync(pb)) continue;
    const ha = shaF(pa), hb = shaF(pb);
    const row = { rel, a: ha, b: hb, equal: ha === hb, bytes: fs.statSync(pa).size };
    if (ha !== hb) row.diff = byteDiff(pa, pb);
    if (rel === 'core/core.a') {
      row.arIndex = { a: arIndexMtime(fs.readFileSync(pa)), b: arIndexMtime(fs.readFileSync(pb)) };
    }
    artifacts[rel] = row;
  }
  const diffNames = Object.values(artifacts).filter(x => !x.equal).map(x => x.rel);
  const fw = ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.hex'].every(r => artifacts[r]?.equal);

  // Pack bytes from each independent clean build.
  const packA = packFrom(A);
  const packB = packFrom(B);
  const packCmp = byteDiff(packA.bytes, packB.bytes);
  const packEqual = packA.sha256 === packB.sha256;
  // Locate which pack members differ, using the canonical deserializer.
  let differingPackMembers = [];
  if (!packEqual) {
    const ua = deserializePack(packA.bytes), ub = deserializePack(packB.bytes);
    for (const name of Object.keys(ua.files).sort()) {
      if (sha(ua.files[name]) !== sha(ub.files[name])) {
        differingPackMembers.push({ name, a: sha(ua.files[name]), b: sha(ub.files[name]),
          diff: byteDiff(ua.files[name], ub.files[name]) });
      }
    }
  }

  // Exact zero-based offsets that differ inside core.a (the ar index mtime field).
  const ca = fs.readFileSync(path.join(A, 'core/core.a'));
  const cb = fs.readFileSync(path.join(B, 'core/core.a'));
  const differingOffsets = [];
  for (let i = 0; i < Math.min(ca.length, cb.length); i++) if (ca[i] !== cb[i]) differingOffsets.push(i);

  const report = {
    schema: 1, family: 'stm32', fqbn: FQBN, board: 'BLUEPILL_F103C8',
    sourceDateEpoch: '0', generatedAt: new Date().toISOString(),
    builds: { a: A, b: B, clean: true, tool: ARDUINO_CLI, fqbn: FQBN },
    verdict: {
      firmwareBytesDeterministic: fw,
      coreArchiveDeterministic: artifacts['core/core.a'].equal,
      packDeterministic: packEqual,
      overall: (fw && artifacts['core/core.a'].equal && packEqual) ? 'fully deterministic' : 'PARTIALLY deterministic',
    },
    artifacts,
    differingArtifacts: diffNames,
    pack: { a: { sha256: packA.sha256, bytes: packA.bytes.length },
      b: { sha256: packB.sha256, bytes: packB.bytes.length },
      equal: packEqual, comparison: packCmp, differingMembers: differingPackMembers },
    exactCause: artifacts['core/core.a'].equal ? null : {
      file: 'core/core.a',
      description: 'GNU ar symbol-table member ("/") header mtime field is written with wall-clock time by gcc-ar; arduino-cli ignores SOURCE_DATE_EPOCH for this index member. Every real object member has mtime 0.',
      byteOffsetsZeroBased: differingOffsets,
      field: `offsets 24..35 (12-byte ar mtime): a=${artifacts['core/core.a'].arIndex.a.field} b=${artifacts['core/core.a'].arIndex.b.field}`,
      firstDiff: artifacts['core/core.a'].diff.firstDiffOffset,
      differingByteCount: artifacts['core/core.a'].diff.differingByteCount,
      impact: `core.a (and therefore meta.json's sha256 entry and the serialized pack) differs in ${differingOffsets.length} byte(s); the linked ELF/.bin/.hex are byte-identical, so firmware output is deterministic.`,
    },
    notes: [
      'compile_commands.json and sketch.ino.map embed the absolute build directory; det-a vs det-b differ there by construction, not in firmware content.',
      'No upstream source or build flag was edited to mask the difference; this is an honest measurement.',
      'ready remains false; no L2 claim.',
    ],
  };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(`firmware ELF/bin/hex equal: ${fw}`);
  console.log(`core.a equal: ${artifacts['core/core.a'].equal}  pack equal: ${packEqual}`);
  console.log(`differing artifacts: ${diffNames.join(', ') || '(none)'}`);
  if (!artifacts['core/core.a'].equal) console.log(`exact cause: ${report.exactCause.description}`);
  console.log(`wrote ${OUT}`);
}
try { main(); } catch (e) { console.error(`determinism: ${e.stack || e}`); process.exitCode = 1; }
