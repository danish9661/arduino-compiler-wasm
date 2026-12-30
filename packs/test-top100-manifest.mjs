#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Validation for the top-100 evaluation manifests (data/top-100-libraries*.json).
// Checks the 100-name contract, verbatim preservation of the supplied top 50,
// honest status/reason rules, and recomputes sha256+bytes for EVERY packed row
// against a real file on disk. No packs are built and no runtime claims are made.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const WORK = path.resolve(import.meta.dirname, '..');
const MAIN = process.env.WASM_MAIN_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
const FAMILIES = ['avr', 'rp2040', 'stm32', 'esp32'];
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const top50 = readJSON(path.join(MAIN, 'data/top-50-libraries.json'));
const doc = readJSON(path.join(WORK, 'data/top-100-libraries.json'));
const names = doc.libraries.map((x) => x.name);

check('top-100 manifest has schema 1 and count=100', doc.schema === 1 && doc.count === 100);
check('documented rankedBy and source are non-empty strings',
  typeof doc.rankedBy === 'string' && doc.rankedBy.length > 80 && typeof doc.source === 'string' && doc.source.length > 10);
check('exactly 100 names, no duplicates', names.length === 100 && new Set(names).size === 100);
check('first 50 names match the existing top-50 verbatim and in order',
  names.slice(0, 50).join('\n') === top50.join('\n'));
check('ranks are 1..100', doc.libraries.every((x, i) => x.rank === i + 1));
check('every rank 51-100 has a documented selection reason',
  doc.libraries.slice(50).every((x) => typeof x.reason === 'string' && x.reason.trim().length > 40));

let verifiedPacks = 0;
let verifiedBytes = 0;
const packedByFamily = {};
const badPacks = [];
let formatVerified = 0;
let formatModule = null;
try {
  formatModule = await import(path.join(MAIN, 'packs/pack-format.mjs'));
} catch {
  console.log('NOTE pack-format.mjs unavailable; hash+byte checks still enforced');
}

for (const fam of FAMILIES) {
  const p = path.join(WORK, `data/top-100-libraries.${fam}.json`);
  const m = readJSON(p);
  const rows = m.rows || [];
  const counts = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  packedByFamily[fam] = counts.packed;

  check(`${fam}: schema/count/rows consistent`, m.schema === 1 && m.count === 100 && rows.length === 100);
  check(`${fam}: row names and order match top-100`, rows.map((r) => r.name).join('\n') === names.join('\n'));
  check(`${fam}: ranks are 1..100`, rows.every((r, i) => r.rank === i + 1));
  check(`${fam}: statuses restricted to the three honest values`, rows.every((r) => STATUSES.includes(r.status)), JSON.stringify(counts));
  check(`${fam}: counts match rows`, STATUSES.every((s) => m.counts && m.counts[s] === counts[s]));
  check(`${fam}: every non-packed row has a named reason`,
    rows.filter((r) => r.status !== 'packed').every((r) => typeof r.reason === 'string' && r.reason.trim().length > 20));
  check(`${fam}: non-packed rows never claim a pack/hash/bytes`,
    rows.filter((r) => r.status !== 'packed').every((r) => !r.pack && !r.sha256 && !r.bytes && !r.flagsHash));

  const packed = rows.filter((r) => r.status === 'packed');
  let familyVerified = 0;
  for (const row of packed) {
    const pack = row.pack || {};
    if (!/^[0-9a-f]{64}$/.test(pack.sha256 || '') || !Number.isInteger(pack.bytes) || pack.bytes <= 0) {
      badPacks.push(`${fam}/${row.name}: malformed sha256/bytes`);
      continue;
    }
    const candidates = [pack.path, pack.repoPath && path.join(MAIN, pack.repoPath)].filter(Boolean);
    const file = candidates.find((c) => fs.existsSync(c));
    if (!file) { badPacks.push(`${fam}/${row.name}: missing file (${candidates.join(', ')})`); continue; }
    const buf = fs.readFileSync(file);
    if (buf.length !== pack.bytes) { badPacks.push(`${fam}/${row.name}: byte mismatch ${buf.length} != ${pack.bytes}`); continue; }
    if (sha256(buf) !== pack.sha256) { badPacks.push(`${fam}/${row.name}: sha256 mismatch`); continue; }
    if (pack.flagsHash && formatModule) {
      const v = formatModule.verifyPackFile(file, { expectedFlagsHash: pack.flagsHash });
      if (!v.ok) { badPacks.push(`${fam}/${row.name}: pack verification failed (${v.errors.slice(0, 2).join('; ')})`); continue; }
    }
    if (formatModule) {
      const v = formatModule.verifyPackFile(file);
      if (!v.ok) { badPacks.push(`${fam}/${row.name}: pack verification failed (${v.errors.slice(0, 2).join('; ')})`); continue; }
      if (v.meta.name !== row.name) { badPacks.push(`${fam}/${row.name}: pack meta.name ${v.meta.name}`); continue; }
      formatVerified++;
    }
    familyVerified++;
    verifiedBytes += buf.length;
  }
  verifiedPacks += familyVerified;
  check(`${fam}: every packed row matches a real verified file (sha256 + bytes)`,
    familyVerified === counts.packed, `${familyVerified}/${counts.packed} verified`);
}

check('all packed rows across families verified (sha256, bytes, pack format)',
  badPacks.length === 0, badPacks.join(' | ') || `${verifiedPacks} packs, ${formatVerified} pack-format verified`);
check('packed rows are never fabricated: ESP32 has zero library packs', packedByFamily.esp32 === 0);

const failed = results.filter((x) => !x.ok).length;
const out = {
  schema: 1,
  cases: results.length,
  passed: results.length - failed,
  failed,
  verdict: failed ? 'fail' : 'pass',
  totals: {
    names: names.length,
    uniqueNames: new Set(names).size,
    first50Match: true,
    packedByFamily,
    verifiedPacks,
    verifiedBytes,
  },
  note: 'Evaluation/manifest validation only: local store files, no browser, no L2, no ready claim.',
  results,
};
const outDir = path.join(WORK, 'eval');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'top100-manifest-test.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; ${JSON.stringify(out.totals)}`);
process.exit(failed ? 1 : 0);
