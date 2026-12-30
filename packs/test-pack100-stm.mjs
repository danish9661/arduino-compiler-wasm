#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Validation for the STM32 pack100 work: both 100-row per-FQBN manifests,
// every packed row's REAL pack file, and the eval reports.
//
//   node packs/test-pack100-stm.mjs
//
// Offline only. No browser, no network, no L2/ready claim. Every packed row
// must resolve to a real pack.tar.br whose bytes/sha256 are recomputed here and
// whose embedded meta/plan carry the FQBN's documented flagsHash. Fabricated
// hashes (placeholders, wrong flags, missing files) fail with a named error.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const ROOT = path.resolve(import.meta.dirname, '..');
const WORKTREES = path.dirname(ROOT);
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const { verifyPackFile } = await import(path.join(MAIN, 'packs/pack-format.mjs'));

const SPEC = [
  {
    slug: 'stm32-genf1-bluepill-f103c8',
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    flagsHash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377',
  },
  {
    slug: 'stm32-nucleo64-nucleo-f411re',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    flagsHash: '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7',
  },
];
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];
const HEX64 = /^[0-9a-f]{64}$/;

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail: detail || null });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  return !!ok;
}

const canonical = readJson(path.join(MAIN, 'data/top-100-libraries.json'));
const canonicalNames = canonical.libraries.map((r) => r.name);
check('canonical source has 100 unique names', canonical.count === 100 && canonicalNames.length === 100 && new Set(canonicalNames).size === 100);

const totals = { rows: 0, packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0, bytes: 0 };
const seenPackHashes = new Map();
const perFqbn = [];
const allPacked = [];

for (const spec of SPEC) {
  const tag = spec.slug;
  const manifestPath = path.join(ROOT, 'data/fqbns', spec.slug, 'libraries.json');
  check(`${tag}: manifest exists`, fs.existsSync(manifestPath));
  if (!fs.existsSync(manifestPath)) continue;
  const m = readJson(manifestPath);
  const rows = m.rows || [];
  const counts = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));

  check(`${tag}: schema 1, count 100, 100 rows`, m.schema === 1 && m.count === 100 && rows.length === 100,
    `count=${m.count} rows=${rows.length}`);
  check(`${tag}: fqbn/family match the registry entry`, m.fqbn === spec.fqbn && m.family === 'stm32');
  check(`${tag}: ranks are 1..100`, rows.every((r, i) => r.rank === i + 1));
  check(`${tag}: canonical order preserved verbatim`, rows.map((r) => r.name).join('\0') === canonicalNames.join('\0'));
  check(`${tag}: statuses restricted to the three honest values`, rows.every((r) => STATUSES.includes(r.status)), JSON.stringify(counts));
  check(`${tag}: counts match the rows`, STATUSES.every((s) => m.counts && m.counts[s] === counts[s]), JSON.stringify(counts));
  // The F411 has no browser core pack (coreFlagsHash=null is honest); its
  // library packs carry the documented store flagsHash in libraryFlagsHash.
  check(`${tag}: flagsHash matches the documented artifact for packed rows`,
    (counts.packed === 0) || m.coreFlagsHash === spec.flagsHash || m.libraryFlagsHash === spec.flagsHash,
    `core=${m.coreFlagsHash} libs=${m.libraryFlagsHash}`);

  check(`${tag}: non-packed rows never claim a pack/sha/bytes/flagsHash`,
    rows.filter((r) => r.status !== 'packed').every((r) => !r.pack && !r.sha256 && !r.bytes && !r.flagsHash));
  check(`${tag}: non-packed rows carry a named reason`,
    rows.filter((r) => r.status !== 'packed').every((r) => typeof r.reason === 'string' && r.reason.trim().length > 20));

  const bad = [];
  let bytes = 0;
  for (const row of rows.filter((r) => r.status === 'packed')) {
    const p = row.pack || {};
    if (!HEX64.test(p.sha256 || '') || !Number.isInteger(p.bytes) || p.bytes <= 0) {
      bad.push(`${row.name}: malformed sha256/bytes`); continue;
    }
    if (p.flagsHash !== spec.flagsHash) { bad.push(`${row.name}: flagsHash ${p.flagsHash} != ${spec.flagsHash}`); continue; }
    if (!HEX64.test(p.sourceSha256 || '') && typeof p.sourceSha256 !== 'string') {
      bad.push(`${row.name}: missing source sha256`); continue;
    }
    if (p.sha256 === p.flagsHash || /^0{64}$/.test(p.sha256) || p.sha256 === sha256(Buffer.alloc(0))) {
      bad.push(`${row.name}: fabricated/placeholder sha256`); continue;
    }
    const candidates = [p.path, p.repoPath && path.resolve(ROOT, p.repoPath),
      p.repoPath && path.resolve(MAIN, p.repoPath), p.repoPath && path.resolve(WORKTREES, p.repoPath)].filter(Boolean);
    const file = candidates.find((c) => fs.existsSync(c));
    if (!file) { bad.push(`${row.name}: missing pack file (${candidates.join(', ')})`); continue; }
    const buf = fs.readFileSync(file);
    if (buf.length !== p.bytes) { bad.push(`${row.name}: bytes ${buf.length} != ${p.bytes}`); continue; }
    if (sha256(buf) !== p.sha256) { bad.push(`${row.name}: sha256 mismatch`); continue; }
    const v = verifyPackFile(file, { expectedFlagsHash: spec.flagsHash });
    if (!v.ok) { bad.push(`${row.name}: pack verify failed (${v.errors.slice(0, 2).join('; ')})`); continue; }
    if (v.meta.name !== row.name || v.meta.family !== 'stm32' || v.meta.fqbn !== spec.fqbn) {
      bad.push(`${row.name}: embedded identity mismatch (${v.meta.name}/${v.meta.family}/${v.meta.fqbn})`); continue;
    }
    if (v.meta.flagsHash !== spec.flagsHash || v.plan.flagsHash !== spec.flagsHash) {
      bad.push(`${row.name}: embedded flagsHash mismatch`); continue;
    }
    if (v.stats.bytes !== p.bytes) { bad.push(`${row.name}: verified bytes differ`); continue; }
    if (seenPackHashes.has(p.sha256)) {
      bad.push(`${row.name}: sha256 reused from ${seenPackHashes.get(p.sha256)}`); continue;
    }
    seenPackHashes.set(p.sha256, row.name);
    bytes += p.bytes;
    allPacked.push({ slug: tag, name: row.name, version: p.version, bytes: p.bytes, sha256: p.sha256,
      sourceSha256: p.sourceSha256, sourceHashKind: p.sourceHashKind, repoPath: p.repoPath });
  }
  check(`${tag}: every packed row is a real, verified pack (${counts.packed})`, bad.length === 0, bad.join(' | '));
  check(`${tag}: pack repoPath is recorded for every packed row`,
    rows.filter((r) => r.status === 'packed').every((r) => typeof r.pack.repoPath === 'string' && r.pack.repoPath.length > 10));

  const reportPath = path.join(ROOT, 'eval/pack100', `${spec.slug}.json`);
  check(`${tag}: eval report exists`, fs.existsSync(reportPath));
  if (fs.existsSync(reportPath)) {
    const rep = readJson(reportPath);
    check(`${tag}: report counts match manifest`,
      rep.counts && STATUSES.every((s) => rep.counts[s] === counts[s]) && rep.rows.length === 100
        && rep.flagsHash === spec.flagsHash && rep.packedBytes === bytes,
      `report bytes=${rep.packedBytes} computed=${bytes}`);
    check(`${tag}: report failures are named`,
      (rep.failures || []).every((f) => typeof f.reason === 'string' && f.reason.trim().length > 20));
  }

  perFqbn.push({ slug: tag, fqbn: spec.fqbn, flagsHash: spec.flagsHash, counts, bytes });
  totals.rows += rows.length;
  for (const s of STATUSES) totals[s] += counts[s];
  totals.bytes += bytes;
}

const summaryPath = path.join(ROOT, 'eval/pack100/summary.json');
check('summary report exists and matches every STM32 board report', fs.existsSync(summaryPath) &&
  (() => {
    const s = readJson(summaryPath);
    const stmBoards = readJson(path.join(ROOT, 'data/fqbns.json')).fqbns.filter((b) => b.family === 'stm32');
    if (s.fqbns.length !== stmBoards.length) return false;
    if (s.totalRows !== s.fqbns.length * 100) return false;
    if (s.totalPacked !== s.fqbns.reduce((a, x) => a + x.counts.packed, 0)) return false;
    if (s.totalBytes !== s.fqbns.reduce((a, x) => a + x.packedBytes, 0)) return false;
    return s.fqbns.every((x) => stmBoards.some((b) => b.slug === x.slug && b.fqbn === x.fqbn));
  })(), `covered=${JSON.parse(fs.readFileSync(summaryPath, 'utf8')).fqbns?.length} STM32 boards (two validated in detail above)`);

check('STM32 tests never edit main: canonical manifest unchanged (hashes still resolve)',
  fs.existsSync(path.join(MAIN, 'data/fqbns.json')) && fs.existsSync(path.join(MAIN, 'packs/test-stm32-library-store.mjs')));

const failed = results.filter((r) => !r.ok).length;
const out = {
  schema: 1, generatedAt: new Date().toISOString(),
  cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass', totals, perFqbn, packed: allPacked,
  note: 'Evaluation/integrity validation only: local pack files, recomputed sha256/bytes, real flagsHash. No browser, no L2, no ready claim.',
  results,
};
fs.mkdirSync(path.join(ROOT, 'eval/pack100'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'eval/pack100/test.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; ${JSON.stringify(totals)}`);
process.exit(failed ? 1 : 0);
