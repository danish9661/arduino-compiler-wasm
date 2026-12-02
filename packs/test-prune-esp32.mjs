#!/usr/bin/env node
// Self-contained test for packs/prune-esp32.mjs: builds the base pack in its
// own temp tree, prunes it, proves the C3 canary links with 0 unresolved
// globals, verifies the pruned pack, and checks the loud omission guards.
//   node packs/test-prune-esp32.mjs [--out <temp-dir>]
// No engine/L1/L2 claim.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  deserializePack, verifyPackFile, OmittedPackFileError,
  assertAvailableHeader, assertAvailableObject, assertAvailableArchiveMember,
} from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';
import { pruneEsp32Pack, proveEsp32Pack } from './prune-esp32.mjs';

const root = path.resolve(new URL('..', import.meta.url).pathname);
const evalDir = path.join(root, 'eval/m0/esp32');
const idx = process.argv.indexOf('--out');
const outRoot = path.resolve(idx >= 0 ? process.argv[idx + 1] : path.join(evalDir, 'prune-test'));
fs.mkdirSync(outRoot, { recursive: true });
const baseDir = path.join(outRoot, 'base');
fs.mkdirSync(baseDir, { recursive: true });
const build = spawnSync(process.execPath, [path.join(root, 'packs/build-cores-esp32.mjs'),
  '--fqbn', 'esp32:esp32:esp32c3', '--out', baseDir], { encoding: 'utf8',
  env: { ...process.env, SOURCE_DATE_EPOCH: '0' }, maxBuffer: 16 * 1024 * 1024 });
if (build.status !== 0) throw new Error('base pack build failed: ' + (build.stderr || build.stdout));
const baseReport = JSON.parse(fs.readFileSync(path.join(baseDir, 'pack-report.json'), 'utf8'));
const inPack = path.join(baseDir, baseReport.packs[0].packPath);
const plan = JSON.parse(fs.readFileSync(path.join(evalDir, 'plan.json'), 'utf8'));
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const opts = {
  fqbn: 'esp32:esp32:esp32c3', inPack, plan,
  sketch: path.join(evalDir, 'build/c3/sketch/sketch.ino.cpp'),
  gnuMap: path.join(evalDir, 'build/c3/sketch.ino.map'),
  lldMap: path.join(evalDir, 'link-lld/c3-proposed.map'),
};
const r1 = pruneEsp32Pack(opts);
const prunedPath = path.join(outRoot, 'pack-pruned.tar.br');
fs.writeFileSync(prunedPath, r1.buf);
const sha1 = createHash('sha256').update(r1.buf).digest('hex');
check(r1.stats.savedPct > 50 && r1.stats.prunedBytes < r1.stats.originalBytes / 2,
  'pack substantially reduced', `${r1.stats.originalBytes} -> ${r1.stats.prunedBytes} B (${r1.stats.savedPct}%)`);
check(r1.meta.compression.quality === 11 && r1.meta.compression.lgwin === 24,
  'brotli quality 11 / lgwin 24', JSON.stringify(r1.meta.compression));
check(r1.meta.sourceDateEpoch === '0' && r1.meta.builtAt === new Date(0).toISOString(),
  'SOURCE_DATE_EPOCH fixed metadata', r1.meta.builtAt);

// Canonical verifier + deterministic second prune.
const v = verifyPackFile(prunedPath, { expectedFlagsHash: plan.flagsHash });
check(v.ok, 'pruned pack verifies', v.errors.join(' | ') || `${v.stats.files} files`);
const r2 = pruneEsp32Pack(opts);
const sha2 = createHash('sha256').update(r2.buf).digest('hex');
check(sha1 === sha2, 'prune deterministic under same SOURCE_DATE_EPOCH', sha1);

// Link proof with the pruned archives and the diagnostic (ASSERT-stripped) scripts.
const proof = proveEsp32Pack({ packBuf: r1.buf, workDir: path.join(outRoot, 'link-proof'),
  fqbn: 'esp32:esp32:esp32c3', plan,
  sketch: path.join(evalDir, 'build/c3/sketch/sketch.ino.cpp'),
  scriptsDir: path.join(evalDir, 'link-lld/c3-proposed') });
check(proof.undefinedSymbols.length === 0, 'C3 canary: zero unresolved globals',
  `exit=${proof.exit}, errors=${proof.errors.length}`);
check(proof.errors.length === 0, 'C3 canary: lld exits cleanly', proof.errors.slice(0, 2).join(' | '));

// Omission guards must throw OmittedPackFileError naming the missing item.
const omittedHeader = r1.omitted.headers[0];
let hErr = null;
try { assertAvailableHeader(r1.meta, omittedHeader); } catch (e) { hErr = e; }
check(hErr instanceof OmittedPackFileError && hErr.fileName === omittedHeader
  && hErr.message.includes(omittedHeader), 'omitted header throws named OmittedPackFileError', omittedHeader);

const omittedObj = r1.omitted.objects[0];
if (omittedObj) {
  let oErr = null;
  try { assertAvailableObject(r1.meta, omittedObj); } catch (e) { oErr = e; }
  check(oErr instanceof OmittedPackFileError && oErr.fileName === omittedObj,
    'omitted object throws named OmittedPackFileError', omittedObj);
} else {
  const m = r1.omitted.archiveMembers[0];
  let mErr = null;
  try { assertAvailableArchiveMember(r1.meta, m.archive, m.member); } catch (e) { mErr = e; }
  check(mErr instanceof OmittedPackFileError && mErr.message.includes(m.member),
    'omitted archive member throws named OmittedPackFileError', `${m.archive}(${m.member})`);
}

// The pruned pack really dropped those headers.
const pack = deserializePack(r1.buf);
check(!pack.files[omittedHeader] && !!pack.files['obj/core.a'],
  'pruned pack omits the header but keeps core.a');

fs.writeFileSync(path.join(outRoot, 'prune-result.json'), JSON.stringify({
  fqbn: 'esp32:esp32:esp32c3', basePack: inPack, prunedSha256: sha1,
  stats: r1.stats, omittedCounts: {
    headers: r1.omitted.headerCount, objects: r1.omitted.objectCount,
    archiveMembers: r1.omitted.archiveMemberCount,
  },
  proof: { exit: proof.exit, unresolved: proof.undefinedSymbols.length, errors: proof.errors.length },
}, null, 2) + '\n');
console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} — ESP32 prune (no L1/L2 claim)`);
process.exitCode = failures === 0 ? 0 : 1;
