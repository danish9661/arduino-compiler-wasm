#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Gate for the ESP32 pack100 lane: 100 canonical rows per FQBN, and every
// packed row's bytes/sha256/flagsHash/sourceSha256 proven against a real file.
// No fabricated hashes can pass: each pack is deserialized and re-verified.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAIN_ROOT = `${HOME_DIR}/Pictures/wasm-compiler`;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// --main checks the collected main-lane manifests; default checks this worktree.
// PACK100_ROOT overrides where repo-relative pack paths are resolved (default main).
const DATA_ROOT = process.argv.includes('--main') ? MAIN_ROOT : ROOT;
const RESOLVE_ROOT = process.env.PACK100_ROOT ? path.resolve(process.env.PACK100_ROOT) : MAIN_ROOT;
const SLUGS = ['esp32-esp32-esp32', 'esp32-esp32-esp32s3', 'esp32-esp32-esp32c3', 'esp32-esp32-esp32c6', 'esp32-esp32-esp32h2', 'esp32-esp32-esp32p4', 'esp32-esp32-esp32c5', 'esp32-esp32-esp32s31'];
// Classic/S3/C3/C6 share the cb661e family flagsHash; H2 and P4 were built
// with their own (eb63ca2bdd19 / ecc4a5f6f5e3).
const EXPECTED_FLAGS = {
  'esp32-esp32-esp32': 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2',
  'esp32-esp32-esp32s3': 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2',
  'esp32-esp32-esp32c3': 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2',
  'esp32-esp32-esp32c6': 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2',
  'esp32-esp32-esp32h2': 'eb63ca2bdd196a55097f70878955bba973a15a410520b2401690d58369452713',
  'esp32-esp32-esp32p4': 'ecc4a5f6f5e3d8a9830a9c95309e125a20cb4532ef1cd72d64c89f14c6fb23f4',
  'esp32-esp32-esp32c5': 'dab77c7e74fe76a71d80be18e3464886272d89951fa040cbb7e696b34b44938f',
  'esp32-esp32-esp32s31': 'c922a3726d0b3502b2092dd649396254fd0107f35747d6ee5fa474475dbf97e0',
};
const pf = await import(pathToFileURL(path.join(MAIN_ROOT, 'packs/pack-format.mjs')).href);
const { sha256, canonicalJSON, deserializePack, verifyPackFile } = pf;

const canonical = JSON.parse(fs.readFileSync(path.join(MAIN_ROOT, 'data/top-100-libraries.json'), 'utf8')).libraries.map((l) => l.name);
const totals = { boards: 0, rows: 0, packed: 0, notPacked: 0, na: 0, bytes: 0, packsVerified: 0, failures: 0 };
for (const slug of SLUGS) {
  const reg = JSON.parse(fs.readFileSync(path.join(MAIN_ROOT, 'data/fqbns.json'), 'utf8')).fqbnCount;
  assert.equal(reg, 70, 'FQBN registry count');
  const mf = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'data/fqbns', slug, 'libraries.json'), 'utf8'));
  const report = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, 'eval/pack100', `${slug}.json`), 'utf8'));
  assert.equal(mf.count, 100, `${slug}: manifest count`);
  assert.equal(mf.rows.length, 100, `${slug}: manifest rows`);
  assert.deepEqual(mf.rows.map((r) => r.name), canonical, `${slug}: canonical name order`);
  assert.deepEqual(mf.rows.map((r) => r.rank), Array.from({ length: 100 }, (_, i) => i + 1), `${slug}: ranks`);
  assert.ok(Array.isArray(mf.statuses) && mf.statuses.every((s) => ['packed', 'installable-not-packed', 'not-applicable-to-family'].includes(s)), `${slug}: statuses`);
  for (const s of mf.statuses) assert.equal(mf.counts[s], mf.rows.filter((r) => r.status === s).length, `${slug}: counts.${s}`);
  assert.equal(mf.coreFlagsHash, EXPECTED_FLAGS[slug], `${slug}: own coreFlagsHash`);
  assert.equal(report.counts.packed, mf.counts.packed, `${slug}: report matches manifest`);
  assert.equal(report.rows.length, 100, `${slug}: report rows`);

  for (const row of mf.rows) {
    totals.rows++;
    if (row.status !== 'packed') {
      assert.equal(row.pack, null, `${slug}/${row.name}: non-packed row must not claim a pack`);
      assert.ok(row.reason && row.reason.length > 20, `${slug}/${row.name}: named reason required`);
      if (row.status === 'installable-not-packed') {
        totals.notPacked++; totals.failures++;
        assert.ok(/failed|failure|does not compile|no canary|no pinned|missing|could not be installed|not found|no C\/C\+\+ header/i.test(row.reason), `${slug}/${row.name}: failure needs a concrete reason`);
      } else totals.na++;
      continue;
    }
    const p = row.pack;
    assert.ok(p.repoPath && !path.isAbsolute(p.repoPath), `${slug}/${row.name}: relative repoPath required`);
    // Resolve repo-relative paths against main by default (PACK100_ROOT can
    // override); legacy absolute paths from the first collection are accepted
    // only when they point at one of these real roots. Nothing is trusted by
    // name alone: bytes/sha/flagsHash/source sha are recomputed below.
    const candidates = [...new Set([RESOLVE_ROOT, ROOT, MAIN_ROOT])].map((r) => path.resolve(r, p.repoPath));
    const abs = candidates.find((f) => fs.existsSync(f));
    assert.ok(abs, `${slug}/${row.name}: no real pack file at ${candidates.join(' | ')}`);
    const declared = path.isAbsolute(p.path || '') ? path.resolve(p.path) : path.resolve(RESOLVE_ROOT, p.path || p.repoPath);
    assert.ok(declared === abs || candidates.includes(declared), `${slug}/${row.name}: path/repoPath mismatch (${declared} vs ${abs})`);
    const buf = fs.readFileSync(abs);
    assert.equal(buf.length, p.bytes, `${slug}/${row.name}: bytes mismatch`);
    assert.equal(sha256(buf), p.sha256, `${slug}/${row.name}: sha256 mismatch`);
    const v = verifyPackFile(abs, { expectedFlagsHash: mf.coreFlagsHash });
    assert.ok(v.ok, `${slug}/${row.name}: canonical verification failed: ${v.errors.join('; ')}`);
    const { meta, plan, files } = deserializePack(buf);
    assert.equal(meta.name, row.name, `${slug}/${row.name}: meta.name`);
    assert.equal(meta.version, p.version, `${slug}/${row.name}: meta.version`);
    assert.equal(meta.flagsHash, p.flagsHash, `${slug}/${row.name}: meta.flagsHash`);
    assert.equal(plan.flagsHash, mf.coreFlagsHash, `${slug}/${row.name}: plan.flagsHash`);
    assert.equal(meta.fqbn, mf.fqbn, `${slug}/${row.name}: meta.fqbn`);
    const hashes = {};
    for (const k of Object.keys(files).filter((k) => k.startsWith(`include/${row.name}/`)).sort()) hashes[k] = sha256(files[k]);
    assert.equal(sha256(canonicalJSON(hashes)), p.sourceSha256, `${slug}/${row.name}: sourceSha256 mismatch`);
    assert.deepEqual(hashes, p.sourceFiles, `${slug}/${row.name}: sourceFiles mismatch`);
    assert.equal(JSON.parse(files['canary.json'].toString()).gccBuildExit, 0, `${slug}/${row.name}: real canary required`);
    const rr = report.rows.find((x) => x.rank === row.rank);
    assert.equal(rr.sha256, p.sha256, `${slug}/${row.name}: report sha256`);
    assert.equal(rr.bytes, p.bytes, `${slug}/${row.name}: report bytes`);
    assert.equal(rr.sourceSha256, p.sourceSha256, `${slug}/${row.name}: report sourceSha256`);
    totals.packed++; totals.bytes += p.bytes; totals.packsVerified++;
  }
  totals.boards++;
}
assert.equal(totals.rows, 800);
console.log(`PASS pack100-esp [${DATA_ROOT === MAIN_ROOT ? 'main' : 'worktree'} manifests, resolved from ${RESOLVE_ROOT}]: ${totals.boards} boards, ${totals.rows} rows, ${totals.packed} packed (${totals.packsVerified} files re-verified), ${totals.notPacked} named failures, ${totals.na} not-applicable, ${totals.bytes} bytes`);
