#!/usr/bin/env node
// Self-contained exact-byte proof for packs/esp32-prune.mjs.
//
//   node packs/test-esp32-classic-prune.mjs [--out <temp-dir>]
//
// Steps:
//   1. Build the reference SSD1306 firmware with the FULL ESP32 classic pack
//      using the pinned clang.wasm and the real plan argv (harness).
//   2. Prune that pack with the map/deps from step 1.
//   3. Rebuild the same sketch with the PRUNED pack.
//   4. Require identical sketch-object and ELF sha256. The ESP app image embeds
//      the ELF SHA256 at 0xb0, so an ELF hash match is a firmware-byte match.
//   5. Verify the pruned pack and check the loud omission guards.
//
// No engine run, no L1/L2/ready claim.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  deserializePack, verifyPackBuffer, OmittedPackFileError,
  assertAvailableHeader, assertAvailableObject, assertAvailableArchiveMember,
} from './pack-format.mjs';
import { pruneEsp32ClassicPack } from './esp32-prune.mjs';
import { CLASSIC, runClassicBuild } from './esp32-classic-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const outRoot = path.resolve(arg('out', path.join(ROOT, 'eval/esp32/classic-prune-test')));
const fullDir = path.join(outRoot, 'full');
const prunedDir = path.join(outRoot, 'pruned');
fs.mkdirSync(fullDir, { recursive: true });
fs.mkdirSync(prunedDir, { recursive: true });

let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---- 1. reference build with the full pack --------------------------------
const full = await runClassicBuild({
  corePack: CLASSIC.fullPack, outDir: fullDir, writeArtifacts: true,
});
check(full.elfSha256 === CLASSIC.expectedElfSha256,
  'full pack reproduces reference ELF', `${full.elfBytes} B ${full.elfSha256}`);
check(full.objSha256 === CLASSIC.expectedObjSha256,
  'full pack reproduces reference sketch object', `${full.objBytes} B ${full.objSha256}`);

// ---- 2. prune using the real map/deps -------------------------------------
const prunedPath = path.join(outRoot, 'pack-pruned.tar.br');
const r1 = pruneEsp32ClassicPack({
  inPack: CLASSIC.fullPack,
  map: full.map,
  deps: full.deps,
  fqbn: CLASSIC.fqbn,
});
fs.writeFileSync(prunedPath, r1.buf);

check(r1.stats.savedPct > 50 && r1.stats.prunedBytes < r1.stats.originalBytes / 2,
  'pack substantially reduced',
  `${r1.stats.originalBytes} -> ${r1.stats.prunedBytes} B (${r1.stats.savedPct}% saved)`);
check(r1.meta.compression?.quality === 11 && r1.meta.compression?.lgwin === 24,
  'brotli quality 11 / lgwin 24', JSON.stringify(r1.meta.compression));
check(r1.meta.fqbn === CLASSIC.fqbn, 'pruned meta carries fqbn', String(r1.meta.fqbn));
check(r1.omitted.headerCount > 0, 'headers omitted', String(r1.omitted.headerCount));
check(r1.omitted.archiveMemberCount > 0, 'archive members omitted', String(r1.omitted.archiveMemberCount));

// Plan/argv must be untouched: the pruner only removes payload files.
const fullUnpacked = deserializePack(fs.readFileSync(CLASSIC.fullPack));
const prunedUnpacked = deserializePack(r1.buf);
const fullPlanBytes = fullUnpacked.files['plan.json'];
const prunedPlanBytes = prunedUnpacked.files['plan.json'];
check(Buffer.compare(fullPlanBytes, prunedPlanBytes) === 0,
  'plan.json byte-identical (argv/includes/libs unchanged)');
check(prunedUnpacked.plan.flagsHash === fullUnpacked.plan.flagsHash,
  'flagsHash unchanged', prunedUnpacked.plan.flagsHash);

// ---- 3. canonical verification + determinism ------------------------------
const v = verifyPackBuffer(r1.buf, { expectedFlagsHash: prunedUnpacked.plan.flagsHash });
check(v.ok, 'pruned pack verifies', v.errors.join(' | ') || `${v.stats.files} files`);
const r2 = pruneEsp32ClassicPack({
  inPack: CLASSIC.fullPack, map: full.map, deps: full.deps, fqbn: CLASSIC.fqbn,
});
check(sha(r1.buf) === sha(r2.buf), 'prune deterministic under same SOURCE_DATE_EPOCH', sha(r1.buf));

// ---- 4. rebuild with the pruned pack --------------------------------------
const pruned = await runClassicBuild({
  corePack: prunedPath, outDir: prunedDir, writeArtifacts: true,
});
check(pruned.objSha256 === CLASSIC.expectedObjSha256,
  'pruned pack reproduces reference sketch object',
  `${pruned.objBytes} B ${pruned.objSha256}`);
check(pruned.elfBytes === CLASSIC.expectedElfBytes && pruned.elfSha256 === CLASSIC.expectedElfSha256,
  'pruned pack reproduces exact reference ELF (firmware bytes)',
  `${pruned.elfBytes} B ${pruned.elfSha256}`);

// ---- 5. loud omission guards ----------------------------------------------
const omittedHeader = r1.omitted.headers[0];
let hErr = null;
try { assertAvailableHeader(r1.meta, omittedHeader); } catch (e) { hErr = e; }
check(hErr instanceof OmittedPackFileError && hErr.fileName === omittedHeader
  && hErr.message.includes(omittedHeader),
  'omitted header throws named OmittedPackFileError', omittedHeader);

const omittedMember = r1.omitted.archiveMembers[0];
let mErr = null;
try { assertAvailableArchiveMember(r1.meta, omittedMember.archive, omittedMember.member); }
catch (e) { mErr = e; }
check(mErr instanceof OmittedPackFileError && mErr.fileName === `${omittedMember.archive}(${omittedMember.member})`
  && mErr.message.includes(omittedMember.member),
  'omitted archive member throws named OmittedPackFileError',
  `${omittedMember.archive}(${omittedMember.member})`);

const omittedObject = r1.omitted.objects[0];
if (omittedObject) {
  let oErr = null;
  try { assertAvailableObject(r1.meta, omittedObject); } catch (e) { oErr = e; }
  check(oErr instanceof OmittedPackFileError && oErr.fileName === omittedObject,
    'omitted object throws named OmittedPackFileError', omittedObject);
} else {
  check(true, 'no whole archive omitted (all 59 archives contribute members)', 'guards covered by header/member checks');
}

console.log(failures === 0 ? '\nOK' : `\n${failures} FAILURE(S)`);
if (failures !== 0) process.exitCode = 1;
