#!/usr/bin/env node
// Honesty/lint test for the 50-most-used AVR library store ledger.
// Checks exactly 50 rows in verbatim order, one of the three allowed statuses,
// named reasons for non-packed rows, and a recomputed sha256 for every packed row.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ROOT, STATUSES, TOP50_CLASSES, TOP50_REPORT, loadTop50Names,
  recordTop50, verifyStore, verifyTop50, loadStore,
} from './library-store.mjs';
import { sha256, verifyPackFile } from './pack-format.mjs';

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};

const names = loadTop50Names();
check('exactly 50 unique names in verbatim order', names.length === 50 && new Set(names).size === 50);
const r = JSON.parse(fs.readFileSync(TOP50_REPORT, 'utf8'));
check('top50 report exists with 50 rows', Array.isArray(r.rows) && r.rows.length === 50);
check('report row order matches the source list', r.rows.map((x) => x.name).join('\n') === names.join('\n'));
const statuses = Object.fromEntries(STATUSES.map((s) => [s, r.rows.filter((x) => x.status === s).length]));
check('all statuses are one of the three honest values', r.rows.every((x) => STATUSES.includes(x.status)), JSON.stringify(statuses));
check('counts match rows', STATUSES.every((s) => r.counts[s] === statuses[s]));
check('packed rows exist (five bundled at minimum)', statuses.packed >= 5, `${statuses.packed} packed`);

let packedIntegrity = 0, packedBad = [];
for (const row of r.rows.filter((x) => x.status === 'packed')) {
  const p = path.isAbsolute(row.path) ? row.path : path.join(ROOT, row.path);
  if (!fs.existsSync(p)) { packedBad.push(`${row.name}: missing file`); continue; }
  const buf = fs.readFileSync(p);
  if (!/^[0-9a-f]{64}$/.test(row.sha256 || '')) { packedBad.push(`${row.name}: no sha256`); continue; }
  if (sha256(buf) !== row.sha256 || buf.length !== row.bytes) { packedBad.push(`${row.name}: sha256/bytes mismatch`); continue; }
  const v = verifyPackFile(p, { expectedFlagsHash: row.flagsHash });
  if (!v.ok || v.meta.name !== row.name) { packedBad.push(`${row.name}: pack verification failed`); continue; }
  packedIntegrity++;
}
check('every packed row has a real verified pack + recomputed sha256', packedBad.length === 0 && packedIntegrity === statuses.packed,
  packedBad.join(' | ') || `${packedIntegrity} verified`);

const nonPacked = r.rows.filter((x) => x.status !== 'packed');
check('every non-packed row has a named non-empty reason', nonPacked.every((x) => typeof x.reason === 'string' && x.reason.trim().length > 20));
check('installable-not-packed rows name install/version/source', nonPacked.filter((x) => x.status === 'installable-not-packed')
  .every((x) => /manager|install|version|source|compile|canary/i.test(x.reason)));
check('not-applicable-to-family rows name architectures or family', nonPacked.filter((x) => x.status === 'not-applicable-to-family')
  .every((x) => /architect|avr|family/i.test(x.reason)));
check('non-packed rows do not claim a sha256/bytes/flagsHash', nonPacked.every((x) => !x.sha256 && !x.bytes && !x.flagsHash));

const classes = JSON.parse(fs.readFileSync(TOP50_CLASSES, 'utf8'));
check('classification file covers every non-packed row', nonPacked.every((x) => classes[x.name]?.status === x.status && classes[x.name]?.reason === x.reason));
const store = loadStore();
check('every store pack belongs to a packed top50 row', Object.values(store.entries)
  .every((e) => r.rows.some((x) => x.status === 'packed' && x.name === e.name && x.version === e.version && x.sha256 === e.sha256)));

check('verifyStore passes', verifyStore().ok, `${verifyStore().count} packs`);
const vt = verifyTop50();
check('verifyTop50 passes', vt.ok, vt.errors.join(' | ') || `${vt.count} rows`);
const before = fs.readFileSync(TOP50_REPORT);
recordTop50();
check('recordTop50 is idempotent', fs.readFileSync(TOP50_REPORT).equals(before));
const cli = (args) => spawnSync(process.execPath, [path.join(ROOT, 'packs/library-store.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' });
check('CLI verify exits 0', cli(['verify']).status === 0);
check('CLI list prints the top50 ledger', /top50:.*\(50 rows\)/.test(cli(['list']).stdout));

const failed = results.filter((x) => !x.ok).length;
const out = {
  schema: 1, cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass', statuses,
  note: 'Local developer/CI store only; no runtime server, no browser, no L2, ready=false.',
  results,
};
fs.writeFileSync(path.join(ROOT, 'eval/m0/avr/top50-store-test.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; statuses ${JSON.stringify(statuses)}`);
process.exit(failed ? 1 : 0);
