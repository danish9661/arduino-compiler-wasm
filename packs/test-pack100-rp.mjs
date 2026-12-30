#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Offline integrity gate for the pack100-rp worktree.
//
//   node packs/test-pack100-rp.mjs
//
// Checks, for each of the five RP2040 FQBN manifests in THIS worktree:
//   * exactly 100 rows in the canonical data/top-100-libraries.json order;
//   * counts agree with the rows;
//   * every `packed` row points at a real file whose bytes + sha256 are
//     recomputed here, and whose embedded meta/plan carry that FQBN's real
//     core-pack flagsHash (verified with the canonical pack-format verifier);
//   * no fabricated hash/byte count/flagsHash is accepted;
//   * non-packed rows carry a named, non-empty reason;
//   * the RISC-V FQBN has a core pack but zero packed library rows.
// No network, no browser, no L2/ready claim.
import fs from 'node:fs';
import path from 'node:path';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const WT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const { sha256, verifyPackFile, deserializePack } = await import(`${MAIN}/packs/pack-format.mjs`);
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const slugOf = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
const validSha = (s) => /^[0-9a-f]{64}$/.test(s || '');

const canonicalNames = readJson(path.join(MAIN, 'data/top-100-libraries.json')).libraries.map(r => r.name);
const registry = readJson(path.join(MAIN, 'data/fqbns.json'));
const slugs = registry.fqbns.filter(f => f.family === 'rp2040').map(f => f.slug);
if (slugs.length !== 5) throw new Error(`expected five RP2040 FQBNs, got ${slugs.length}`);
const errors = [];
const check = (ok, msg) => { if (!ok) errors.push(msg); return ok; };
const reports = [];
const totals = { fqbns: 0, rows: 0, packed: 0, installableNotPacked: 0, notApplicable: 0, packedBytes: 0, packsVerified: 0 };

for (const slug of slugs) {
  const entry = registry.fqbns.find(f => f.slug === slug);
  const manifestPath = path.join(WT, 'data/fqbns', slug, 'libraries.json');
  if (!fs.existsSync(manifestPath)) { errors.push(`${slug}: missing worktree manifest`); continue; }
  const m = readJson(manifestPath);
  const coreFlagsHash = entry.corePack?.flagsHash ?? null;
  const rows = m.rows || [];
  if (!check(rows.length === 100, `${slug}: expected 100 rows, got ${rows.length}`)) continue;
  check(rows.map(r => r.rank).join(',') === Array.from({ length: 100 }, (_, i) => i + 1).join(','),
    `${slug}: ranks are not canonical 1..100`);
  check(rows.map(r => r.name).join('\n') === canonicalNames.join('\n'), `${slug}: row names/order differ from canonical manifest`);
  const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  let bytes = 0;
  for (const row of rows) {
    if (!Object.hasOwn(counts, row.status)) { errors.push(`${slug}:${row.rank} invalid status ${row.status}`); continue; }
    counts[row.status]++;
    if (!check(typeof row.reason === 'string' && row.reason.trim().length > 0, `${slug}:${row.rank} empty reason`)) continue;
    if (row.status !== 'packed') {
      check(row.pack === null || row.pack === undefined, `${slug}:${row.rank} non-packed row has a pack`);
      if (!coreFlagsHash && row.status === 'installable-not-packed') {
        check(/no core pack/i.test(row.reason) && row.evidence?.noCorePack === true,
          `${slug}:${row.rank} RISC-V blocker must be named in reason and evidence`);
      }
      continue;
    }
    const pk = row.pack;
    if (!check(pk && typeof pk === 'object', `${slug}:${row.rank} packed row has no pack object`)) continue;
    const p = path.isAbsolute(pk.path) ? pk.path : path.join(WT, pk.path);
    if (!check(fs.existsSync(p) && fs.statSync(p).isFile(), `${slug}:${row.rank} pack file missing: ${pk.path}`)) continue;
    const buf = fs.readFileSync(p);
    const gotBytes = buf.length, gotSha = sha256(buf);
    check(gotBytes > 0 && pk.bytes === gotBytes, `${slug}:${row.rank} bytes ${pk.bytes} != real ${gotBytes}`);
    check(validSha(pk.sha256) && pk.sha256 === gotSha, `${slug}:${row.rank} sha256 ${pk.sha256} != real ${gotSha}`);
    check(validSha(pk.flagsHash) && pk.flagsHash === coreFlagsHash,
      `${slug}:${row.rank} flagsHash ${pk.flagsHash} != real core ${coreFlagsHash}`);
    if (!coreFlagsHash) { errors.push(`${slug}:${row.rank} packed without a core pack (invented flags)`); continue; }
    const v = verifyPackFile(p, { expectedFlagsHash: coreFlagsHash });
    check(v.ok, `${slug}:${row.rank} pack verification failed: ${v.errors.join('; ')}`);
    if (!v.ok) continue;
    const d = deserializePack(buf);
    check(d.meta.flagsHash === coreFlagsHash && d.plan.flagsHash === coreFlagsHash,
      `${slug}:${row.rank} embedded meta/plan flagsHash disagree with core pack`);
    check(d.meta.name === row.name || slugOf(path.basename(String(d.meta.sourcePath || ''))) === slugOf(row.name),
      `${slug}:${row.rank} pack identity ${d.meta.name} != row ${row.name}`);
    check(String(d.meta.version) === String(pk.version), `${slug}:${row.rank} version mismatch ${d.meta.version} != ${pk.version}`);
    if (pk.sourceSha256) check(pk.sourceSha256 === d.meta.sourceSha256, `${slug}:${row.rank} source sha mismatch`);
    bytes += gotBytes;
    totals.packsVerified++;
  }
  check(counts.packed === (m.counts?.packed ?? -1) && counts['installable-not-packed'] === (m.counts?.['installable-not-packed'] ?? -1) &&
    counts['not-applicable-to-family'] === (m.counts?.['not-applicable-to-family'] ?? -1), `${slug}: counts disagree with rows`);
  if (!coreFlagsHash) check(counts.packed === 0, `${slug}: no-core-pack FQBN must have zero packed rows`);
  totals.fqbns++; totals.rows += rows.length;
  totals.packed += counts.packed; totals.installableNotPacked += counts['installable-not-packed'];
  totals.notApplicable += counts['not-applicable-to-family']; totals.packedBytes += bytes;
  reports.push({ slug, fqbn: entry.fqbn, coreFlagsHash, rows: rows.length, counts, packedBytes: bytes });
  console.log(`${slug}: rows=${rows.length} packed=${counts.packed} installable=${counts['installable-not-packed']} n/a=${counts['not-applicable-to-family']} bytes=${bytes}`);
}

const result = {
  schema: 1, generatedAt: new Date().toISOString(),
  banner: 'OFFLINE FILESYSTEM/ABI INTEGRITY ONLY — no browser run, no serial trace, no L2, no ready claim',
  ok: errors.length === 0, errors, totals, fqbns: reports,
};
fs.mkdirSync(path.join(WT, 'eval/pack100'), { recursive: true });
fs.writeFileSync(path.join(WT, 'eval/pack100/test-results.json'), JSON.stringify(result, null, 2) + '\n');
console.log(`TOTAL fqbns=${totals.fqbns} rows=${totals.rows} packed=${totals.packed} installable=${totals.installableNotPacked} n/a=${totals.notApplicable} bytes=${totals.packedBytes} verifiedPacks=${totals.packsVerified} errors=${errors.length}`);
if (errors.length) { for (const e of errors.slice(0, 50)) console.error(`FAIL ${e}`); process.exitCode = 1; }
else console.log('PASS pack100-rp integrity');
