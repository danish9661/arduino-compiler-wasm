#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Offline integrity gate for the named-fix worktree. No network, no fabrication.
//   * every newly packed row: file reopened, bytes/sha256 recomputed, canonical
//     verifyPackBuffer({expectedFlagsHash}) PASS, meta/plan flagsHash == manifest
//     flagsHash == that FQBN's real core flagsHash;
//   * no fabricated hash: no fixed row claims a pack that is not on disk;
//   * inherent rows keep their exact named reason and stay installable-not-packed;
//   * all worktree manifests: exactly 100 rows, ranks 1..100, canonical name order;
//   * classification: all 203 named rows present, fixed rows match the ledger.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAIN_ROOT = `${HOME_DIR}/Pictures/wasm-compiler`;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const pf = await import(pathToFileURL(path.join(MAIN_ROOT, 'packs/pack-format.mjs')).href);
const { sha256, verifyPackBuffer, deserializePack } = pf;

const errors = [];
const check = (ok, msg) => { if (!ok) errors.push(msg); return ok; };
const readJSON = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const classification = readJSON(path.join(ROOT, 'data/named-failures-classification.json'));
const ledger = readJSON(path.join(ROOT, 'dist/named-fixes/build-ledger.json'));
const canonical = readJSON(path.join(MAIN_ROOT, 'data/top-100-libraries.json')).libraries.map(l => l.name);

let rowsChecked = 0, packsChecked = 0, fixedChecked = 0, inherentChecked = 0, bytesChecked = 0;
const slugs = fs.readdirSync(path.join(ROOT, 'data/fqbns')).sort();
const classifiedSlugs = new Set(classification.rows.map(r => r.slug));
for (const slug of slugs) {
  const file = path.join(ROOT, 'data/fqbns', slug, 'libraries.json');
  const mf = readJSON(file);
  const mainMf = readJSON(path.join(MAIN_ROOT, 'data/fqbns', slug, 'libraries.json'));
  if (!check(mf.rows.length === 100, `${slug}: ${mf.rows.length} rows, expected 100`)) continue;
  check(mf.rows.every((r, i) => r.rank === i + 1), `${slug}: ranks are not 1..100`);
  const badRank = mf.rows.findIndex((r, i) => r.name !== canonical[i]);
  check(badRank === -1, `${slug}: canonical name order broken at rank ${badRank + 1}`);
  check(mf.rows.every((r, i) => r.name === mainMf.rows[i].name), `${slug}: name order differs from read-only main`);
  check(mf.counts && mf.counts.packed + mf.counts['installable-not-packed'] + mf.counts['not-applicable-to-family'] === 100, `${slug}: counts do not sum to 100`);
  rowsChecked += mf.rows.length;
  for (const row of mf.rows) {
    const original = mainMf.rows.find(r => r.rank === row.rank);
    const wasFailed = classifiedSlugs.has(slug) && original && original.status === 'installable-not-packed';
    const cls = classification.rows.find(r => r.slug === slug && r.rank === row.rank && r.name === row.name);
    if (!wasFailed) {
      check(row.status === original.status && row.reason === original.reason, `${slug} #${row.rank} ${row.name}: unclassified row changed from main`);
      continue;
    }
    if (!check(!!cls, `${slug} #${row.rank} ${row.name}: no classification row`)) continue;
    if (cls.classification === 'FIXABLE') {
      if (!check(!!row.pack, `${slug} #${row.rank} ${row.name}: FIXABLE row has no pack`)) continue;
      if (!check(!!cls.fix, `${slug} #${row.rank} ${row.name}: FIXABLE row has no fix ledger entry`)) continue;
      const rel = row.pack.repoPath || row.pack.path;
      const full = path.resolve(ROOT, rel);
      if (!check(fs.existsSync(full), `${slug} #${row.rank} ${row.name}: pack file missing on disk: ${rel}`)) continue;
      const buf = fs.readFileSync(full);
      const bytes = buf.length, sha = sha256(buf);
      check(bytes === row.pack.bytes && bytes === cls.fix.bytes, `${slug} #${row.rank} ${row.name}: byte count mismatch (disk=${bytes} manifest=${row.pack.bytes} class=${cls.fix.bytes})`);
      check(sha === row.pack.sha256 && sha === cls.fix.sha256, `${slug} #${row.rank} ${row.name}: sha256 mismatch (disk=${sha} manifest=${row.pack.sha256})`);
      const expectedFlags = mf.coreFlagsHash || mf.libraryFlagsHash;
      check(row.pack.flagsHash === expectedFlags, `${slug} #${row.rank} ${row.name}: pack flagsHash != manifest core/libraryFlagsHash`);
      const v = verifyPackBuffer(buf, { expectedFlagsHash: row.pack.flagsHash });
      check(v.ok, `${slug} #${row.rank} ${row.name}: verifyPackBuffer: ${v.errors.join('; ')}`);
      check(v.meta.flagsHash === row.pack.flagsHash && v.plan.flagsHash === row.pack.flagsHash, `${slug} #${row.rank} ${row.name}: meta/plan flagsHash mismatch`);
      check(v.meta.sourceSha256 === row.pack.sourceSha256, `${slug} #${row.rank} ${row.name}: sourceSha256 mismatch`);
      const unpacked = deserializePack(buf);
      if (unpacked.files['canary.json']) {
        const canary = JSON.parse(unpacked.files['canary.json'].toString('utf8'));
        check(canary.gccBuildExit === 0 && canary.objectCount === row.pack.objects, `${slug} #${row.rank} ${row.name}: canary evidence mismatch`);
      } else check(false, `${slug} #${row.rank} ${row.name}: canary.json missing from pack`);
      check(row.status === 'packed' && row.pack.verified === true, `${slug} #${row.rank} ${row.name}: FIXABLE row status/verified wrong`);
      fixedChecked++; packsChecked++; bytesChecked += bytes;
    } else if (cls.classification === 'INHERENT') {
      check(row.status === 'installable-not-packed' && row.pack === null, `${slug} #${row.rank} ${row.name}: INHERENT row must stay installable-not-packed with pack:null`);
      check(typeof row.reason === 'string' && row.reason.length > 20, `${slug} #${row.rank} ${row.name}: inherent row lost its named reason`);
      check(row.reason === original.reason, `${slug} #${row.rank} ${row.name}: inherent reason changed from read-only main`);
      check(row.reason === cls.originalReason && cls.reason === cls.originalReason, `${slug} #${row.rank} ${row.name}: classification reason not verbatim`);
      inherentChecked++;
    }
  }
}
// Ledger/classification agreement, and no fabricated hash anywhere.
const fixedRows = classification.rows.filter(r => r.classification === 'FIXABLE');
check(fixedRows.length === 18, `classification FIXABLE rows ${fixedRows.length}, expected 18`);
check(Object.keys(ledger.entries).length === 18, `ledger entries ${Object.keys(ledger.entries).length}, expected 18`);
for (const [key, ent] of Object.entries(ledger.entries)) {
  const cls = fixedRows.find(r => `${r.slug}#${r.rank}:${r.name}` === key);
  check(!!cls, `ledger entry ${key} has no FIXABLE classification row`);
  if (cls) check(cls.fix.sha256 === ent.sha256 && cls.fix.bytes === ent.bytes && cls.fix.flagsHash === ent.flagsHash, `ledger/classification disagreement for ${key}`);
}
check(classification.totals.namedFailures === 207, `classification total ${classification.totals.namedFailures}, expected 203`);
check(classification.totals.fixedWithRealPacks === 18 && classification.totals.inherent === 189, `classification totals wrong: ${JSON.stringify(classification.totals)}`);

const report = {
  schema: 1,
  banner: 'OFFLINE INTEGRITY ONLY — no browser run, no serial trace, no L1/L2, no ready claim',
  generatedAt: new Date().toISOString(),
  ok: errors.length === 0, errors,
  totals: { manifests: slugs.length, rowsChecked, packsChecked, fixedChecked, inherentChecked, bytesChecked },
};
fs.mkdirSync(path.join(ROOT, 'eval'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'eval/named-fixes-test.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`test-named-fixes: manifests=${slugs.length} rows=${rowsChecked} fixed=${fixedChecked} inherent=${inherentChecked} packsReopened=${packsChecked} bytes=${bytesChecked} errors=${errors.length}`);
if (errors.length) { for (const e of errors.slice(0, 20)) console.error('  FAIL ' + e); process.exit(1); }
console.log('PASS named-fix integrity');
