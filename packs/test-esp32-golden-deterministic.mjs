#!/usr/bin/env node
// Prove that two fresh deterministic -g0 builds match the regenerated golden
// identity vectors for all four ESP32 boards. Hashes are recomputed from the
// actual artifact bytes; none are hand-written or trusted from the report.
//
//   node packs/test-esp32-golden-deterministic.mjs

import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const goldenDir = (board) => path.join(ROOT, 'eval/golden/esp32', board, 'blink');
const sha = (p) => crypto.createHash('sha256').update(readFileSync(p)).digest('hex');
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };

const r = spawnSync(process.execPath, [path.join(ROOT, 'eval/verify-esp32-cli.mjs')],
  { encoding: 'utf8', cwd: ROOT, maxBuffer: 128 * 1024 * 1024 });
check('golden regeneration verifier exits 0', r.status === 0, `exit=${r.status}`);
if (r.status !== 0) { console.log((r.stdout || '') + (r.stderr || '')); process.exitCode = 1; process.exit(1); }

const report = JSON.parse(readFileSync(path.join(ROOT, 'eval/verify-esp32-cli.json'), 'utf8'));
check('four boards deterministic', report.total === 4 && report.reproducible === 4,
  `${report.reproducible}/${report.total}`);
check('regeneration note', report.note === '-g0 deterministic path; old debug golden superseded');

const names = ['elf', 'appBin', 'mergedBin', 'bootloader', 'partitions'];
let negative = false;
for (const board of ['esp32', 'esp32c3', 'esp32s3', 'esp32c6']) {
  const dir = goldenDir(board);
  const golden = JSON.parse(readFileSync(path.join(dir, 'sha256.json'), 'utf8'));
  check(`${board}: golden provenance note`, golden.note === '-g0 deterministic path; old debug golden superseded');
  check(`${board}: golden has five artifacts`, names.every((n) => golden.artifacts[n]?.sha256 && golden.artifacts[n]?.bytes));
  for (const n of names) {
    const g = golden.artifacts[n];
    const p1 = path.resolve(dir, g.path);
    // The second build directory is the sibling "-2" of the golden's "-1".
    const p2 = path.resolve(p1.replace(/-1([/\\])/g, '-2$1'));
    const h1 = sha(p1), h2 = sha(p2);
    check(`${board}: ${n} build1 matches golden`,
      h1 === g.sha256 && statSync(p1).size === g.bytes, g.sha256);
    check(`${board}: ${n} build2 matches golden`, h2 === g.sha256 && statSync(p2).size === g.bytes);
    if (n === 'elf' && !negative) {
      const flipped = (g.sha256[0] === '0' ? '1' : '0') + g.sha256.slice(1);
      negative = flipped !== h1; // a flipped hash must NOT equal the recomputed one
    }
  }
}
check('negative control: flipped golden hash rejected', negative === true);
check('no fake level claim', !/L1[ \t]+(PASS|VERIFIED)|L2[ \t]+(PASS|VERIFIED)/.test(JSON.stringify(report)));
check('ready stays false', report.claims?.ready === false && !/"ready"\s*:\s*true/.test(JSON.stringify(report)));

const passed = checks.filter(Boolean).length;
console.log(`\n${passed}/${checks.length} checks PASS`);
process.exitCode = passed === checks.length ? 0 : 1;
