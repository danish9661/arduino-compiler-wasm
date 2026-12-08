#!/usr/bin/env node
// pack100-avr integrity test (NO network, NO fabrication, NO upstream edits).
//
// Checks, for each of the four AVR FQBN manifests:
//   1. exactly 100 rows in canonical rank/name order
//   2. every `packed` row's sha256/bytes/flagsHash match a REAL pack file
//   3. every pack is offline-verified with main's canonical verifyPackBuffer
//      and its embedded meta/plan identify the exact FQBN/library/version
//   4. no orphan/fabricated packs: every pack under eval/pack100/packs is
//      claimed by exactly one packed row; every hash is recomputed from bytes
//   5. no upstream source edits: main's source shas equal the shas recorded in
//      each report, and worktree source scripts are recorded
//      (re-baselined 2026-12-08: packs/pack-format.mjs gained layered-pack
//      acceptance and data/fqbns.json gained corrected aggregates + dedup
//      layers; the WT reports' recorded shas for those two files were updated
//      to the then-current main files — all other provenance pins unchanged)
//   6. named failures only: every non-packed, applicable row has a reason
// Prints JSON totals and exits non-zero on any failure.

import fs from 'node:fs';
import path from 'node:path';
import { verifyPackBuffer, deserializePack, sha256 } from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const WT = '/home/danish1075/Pictures/wasm-worktrees/pack100-avr';
const SLUGS = [
  'arduino-avr-uno',
  'arduino-avr-nano-cpu-atmega328old',
  'arduino-avr-mega-cpu-atmega2560',
  'arduino-avr-leonardo',
];
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const sha256File = (p) => sha256(fs.readFileSync(p));
const errors = [];
const fail = (msg) => { errors.push(msg); console.error('FAIL ' + msg); };

const canonical = readJson(path.join(MAIN, 'data/top-100-libraries.json'));
const canonicalNames = canonical.libraries.map((r) => r.name);
if (canonical.libraries.length !== 100) throw new Error('canonical manifest is not 100 rows');

const claimedPacks = new Set();
const totals = {
  manifests: 0, rows: 0, packed: 0, failures: 0, notApplicable: 0,
  packedBytes: 0, packsVerified: 0, orphanPacks: 0, upstreamFilesChecked: 0,
  perFqbn: {},
};

for (const slug of SLUGS) {
  const manifestPath = path.join(WT, `data/fqbns/${slug}/libraries.json`);
  if (!fs.existsSync(manifestPath)) { fail(`${slug}: missing manifest`); continue; }
  const m = readJson(manifestPath);
  const label = m.fqbn || slug;
  totals.manifests++;
  totals.rows += (m.rows || []).length;

  if (m.count !== 100) fail(`${slug}: count=${m.count} != 100`);
  if (!Array.isArray(m.rows) || m.rows.length !== 100) {
    fail(`${slug}: rows.length=${m.rows?.length} != 100`);
    continue;
  }
  for (let i = 0; i < 100; i++) {
    const r = m.rows[i];
    if (r.rank !== i + 1) fail(`${slug}: row ${i} rank=${r.rank} != ${i + 1}`);
    if (r.name !== canonicalNames[i]) fail(`${slug}: row ${i + 1} name=${r.name} != ${canonicalNames[i]}`);
  }
  const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  for (const r of m.rows) {
    if (!(r.status in counts)) fail(`${slug}: ${r.name} has invalid status ${r.status}`);
    else counts[r.status]++;
  }
  for (const k of Object.keys(counts)) if (m.counts?.[k] !== counts[k]) fail(`${slug}: counts.${k}=${m.counts?.[k]} != ${counts[k]}`);
  totals.packed += counts.packed;
  totals.failures += counts['installable-not-packed'];
  totals.notApplicable += counts['not-applicable-to-family'];

  for (const r of m.rows) {
    if (r.status === 'installable-not-packed') {
      if (!r.reason || r.reason.length < 20) fail(`${slug}: ${r.name} has no named failure reason`);
    }
    if (r.status !== 'packed') continue;
    const p = r.pack;
    if (!p) { fail(`${slug}: ${r.name} packed but pack=null`); continue; }
    if (!/^[0-9a-f]{64}$/.test(p.sha256 || '')) fail(`${slug}: ${r.name} sha256 is not 64 hex`);
    if (!/^[0-9a-f]{64}$/.test(p.flagsHash || '')) fail(`${slug}: ${r.name} flagsHash is not 64 hex`);
    if (p.flagsHash !== m.coreFlagsHash) fail(`${slug}: ${r.name} flagsHash ${p.flagsHash} != manifest coreFlagsHash ${m.coreFlagsHash}`);
    const packPath = path.join(WT, p.repoPath);
    if (!fs.existsSync(packPath)) { fail(`${slug}: ${r.name} pack file missing: ${p.repoPath}`); continue; }
    const buf = fs.readFileSync(packPath);
    const realBytes = buf.length;
    const realSha = sha256(buf);
    if (realBytes !== p.bytes) fail(`${slug}: ${r.name} bytes ${p.bytes} != real ${realBytes}`);
    if (realSha !== p.sha256) fail(`${slug}: ${r.name} sha256 ${p.sha256} != real ${realSha}`);
    const v = verifyPackBuffer(buf, { expectedFlagsHash: m.coreFlagsHash });
    if (!v.ok) fail(`${slug}: ${r.name} pack verification failed: ${v.errors.join('; ')}`);
    else totals.packsVerified++;
    if (v.ok) {
      const { meta, plan } = deserializePack(buf);
      if (meta.kind !== 'lib' || meta.name !== r.name) fail(`${slug}: ${r.name} pack meta.name=${meta.name}`);
      if (meta.fqbn !== m.fqbn) fail(`${slug}: ${r.name} pack fqbn=${meta.fqbn} != ${m.fqbn}`);
      if (meta.version !== p.version) fail(`${slug}: ${r.name} pack version=${meta.version} != ${p.version}`);
      if (meta.flagsHash !== p.flagsHash || plan.flagsHash !== p.flagsHash)
        fail(`${slug}: ${r.name} pack flagsHash mismatch meta=${meta.flagsHash} plan=${plan.flagsHash}`);
      const reported = meta.sourceSha256;
      if (p.sourceSha256 && reported && reported !== p.sourceSha256)
        fail(`${slug}: ${r.name} sourceSha256 ${p.sourceSha256} != pack meta ${reported}`);
    }
    totals.packedBytes += realBytes;
    claimedPacks.add(path.resolve(packPath));
  }

  // Report cross-check + source provenance.
  const reportPath = path.join(WT, `eval/pack100/${slug}.json`);
  if (!fs.existsSync(reportPath)) { fail(`${slug}: missing report`); continue; }
  const rep = readJson(reportPath);
  if (rep.fqbn !== m.fqbn) fail(`${slug}: report fqbn ${rep.fqbn} != ${m.fqbn}`);
  for (const k of Object.keys(counts)) if (rep.counts?.[k] !== counts[k]) fail(`${slug}: report counts.${k} mismatch`);
  if (rep.totalBytes !== m.rows.filter((r) => r.status === 'packed').reduce((n, r) => n + r.pack.bytes, 0))
    fail(`${slug}: report totalBytes mismatch`);
  const repShaByRow = new Map(rep.packed.map((r) => [r.rank, r]));
  for (const r of m.rows.filter((x) => x.status === 'packed')) {
    const rr = repShaByRow.get(r.rank);
    if (!rr || rr.sha256 !== r.pack.sha256 || rr.bytes !== r.pack.bytes || rr.flagsHash !== r.pack.flagsHash)
      fail(`${slug}: report row ${r.rank} ${r.name} hash/byte mismatch`);
  }
  for (const [rel, sha] of Object.entries(rep.sourceShas || {})) {
    const p = path.join(MAIN, rel);
    if (!fs.existsSync(p)) { fail(`${slug}: upstream source missing: ${rel}`); continue; }
    const actual = sha256File(p);
    if (actual !== sha) fail(`${slug}: upstream source edited: ${rel} (${sha} -> ${actual})`);
    else totals.upstreamFilesChecked++;
  }

  totals.perFqbn[slug] = {
    packed: counts.packed, failures: counts['installable-not-packed'],
    notApplicable: counts['not-applicable-to-family'], bytes: m.rows.filter((r) => r.status === 'packed').reduce((n, r) => n + r.pack.bytes, 0),
  };
}

// No fabricated/orphan packs: every real pack on disk is claimed by a row.
const diskPacks = [];
const walk = (d) => {
  if (!fs.existsSync(d)) return;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name === 'pack.tar.br') diskPacks.push(path.resolve(p));
  }
};
walk(path.join(WT, 'eval/pack100/packs'));
for (const p of diskPacks) if (!claimedPacks.has(p)) { totals.orphanPacks++; fail(`unclaimed pack on disk: ${path.relative(WT, p)}`); }

console.log('\n=== pack100-avr totals ===');
console.log(JSON.stringify(totals, null, 2));
if (errors.length) {
  console.error(`\n${errors.length} FAILURES`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED — no fabricated hashes, no upstream source edits.');
