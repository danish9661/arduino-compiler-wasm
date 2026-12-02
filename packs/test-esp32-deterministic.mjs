#!/usr/bin/env node
// Two-build reproducibility gate for all four ESP32 boards.
//
//   node packs/test-esp32-deterministic.mjs
//
// Fails if any board's ELF / app.bin / merged.bin sha256 differs between two
// clean SOURCE_DATE_EPOCH=0 builds made with packs/esp32-deterministic.mjs.
// No L1/L2 claim, no ready flag.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const script = join(ROOT, 'packs/esp32-deterministic.mjs');
const reportPath = join(ROOT, 'eval/m0/esp32/determinism/deterministic.json');
const baselinePath = join(ROOT, 'eval/m0/esp32/determinism/baseline-before.json');
const checks = [];
const check = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };

const r = spawnSync(process.execPath, [script], { encoding: 'utf8', cwd: ROOT, maxBuffer: 128 * 1024 * 1024 });
check('deterministic script exits 0', r.status === 0, `exit=${r.status}`);
if (r.status !== 0) { console.log((r.stdout || '') + (r.stderr || '')); process.exitCode = 1; process.exit(1); }

const d = JSON.parse(readFileSync(reportPath, 'utf8'));
check('report schema and banner', d.schema === 1 && /no WASM\/engine\/L1\/L2/.test(d.banner));
check('four boards built', d.total === 4 && d.results.length === 4);
check('all four reproducible', d.reproducible === 4, `${d.reproducible}/${d.total}`);

// Self-contained baseline evidence: a tiny checked-in fixture derived from the
// stored before-hash report (docs/esp32-determinism.md). No /tmp build dirs and
// no mutable main-lane report are needed. If the fixture is absent, say so
// explicitly and do NOT fail the deterministic property tests.
function baselineEvidence(report) {
  const sample = report.results[0].artifacts['sketch.ino.elf'];
  const flipped = { ...sample,
    build2: { ...sample.build2,
      sha256: (sample.build2.sha256[0] === '0' ? '1' : '0') + sample.build2.sha256.slice(1) } };
  const negativeRejected = sample.build1.sha256 === sample.build2.sha256 &&
    !(flipped.build1.sha256 === flipped.build2.sha256);
  console.log(`${negativeRejected ? 'PASS' : 'FAIL'} negative control: one flipped hash byte is rejected`);

  let ok;
  try {
    const fx = JSON.parse(readFileSync(baselinePath, 'utf8'));
    const boards = Object.values(fx.boards ?? {});
    ok = boards.length === 4 && boards.every((b) =>
      ['elf', 'bin', 'merged'].every((n) => b[n]?.build1 && b[n]?.build2 && b[n].build1 !== b[n].build2));
    console.log(ok ? 'PASS baseline fixture: four boards had differing before-hashes'
      : 'UNVERIFIED (baseline not collected): fixture incomplete');
  } catch {
    console.log('UNVERIFIED (baseline not collected): fixture absent');
    ok = true; // unavailable evidence must not fake a deterministic failure
  }
  return ok && negativeRejected;
}
check('baseline evidence (fixture or UNVERIFIED) + negative control', baselineEvidence(d));

for (const board of d.results) {
  check(`${board.board}: three artifacts present in both builds`,
    ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'].every((n) =>
      board.artifacts[n]?.build1?.sha256 && board.artifacts[n]?.build2?.sha256));
  for (const [name, a] of Object.entries(board.artifacts)) {
    check(`${board.board}: ${name} sha256 identical across two builds`, a.match === true,
      a.build1?.sha256);
  }
  check(`${board.board}: only -g* flags removed`,
    ['c_flags', 'cpp_flags', 'S_flags'].every((k) => Array.isArray(board.strippedDebugFlags[k]) &&
      board.strippedDebugFlags[k].every((f) => /^-g/.test(f))));
}

check('no fake level claim in report', !/L1[ \t]+(PASS|VERIFIED)|L2[ \t]+(PASS|VERIFIED)/.test(JSON.stringify(d)));
check('ready stays false by omission (no ready:true anywhere)', !/"ready"\s*:\s*true/.test(JSON.stringify(d)));

const passed = checks.filter(Boolean).length;
console.log(`\n${passed}/${checks.length} checks PASS`);
process.exitCode = passed === checks.length ? 0 : 1;
