#!/usr/bin/env node
// Run the whole AVR test lane in order and record real exit codes + totals.
// Exits non-zero if ANY suite fails. No suite is marked pass on exit 0 alone:
// the expected "X/Y checks passed" / "N/N packs OK" / completion marker must appear.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Explicit AVR_ROOT override lets a main-lane cwd drive a collected worktree
// lane; otherwise resolve the lane that contains this test script.
const ROOT = process.env.AVR_ROOT
  ? path.resolve(process.env.AVR_ROOT)
  : path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'eval/m0/avr/all-tests.json');

const suites = [
  { name: 'progmemo', command: 'node packs/test-avr-progmemo.mjs', argv: [process.execPath, ['packs/test-avr-progmemo.mjs']], pattern: /(\d+)\/(\d+) checks passed/, kind: 'checks' },
  { name: 'linker-script', command: 'node packs/test-avr-linker-script.mjs', argv: [process.execPath, ['packs/test-avr-linker-script.mjs']], pattern: /(\d+)\/(\d+) checks passed/, kind: 'checks' },
  { name: 'family-hook', command: 'node packs/test-avr-family-hook.mjs', argv: [process.execPath, ['packs/test-avr-family-hook.mjs']], pattern: /(\d+)\/(\d+) checks passed/, kind: 'checks' },
  { name: 'pack-determinism', command: 'node packs/test-avr-pack-determinism.mjs', argv: [process.execPath, ['packs/test-avr-pack-determinism.mjs']], pattern: /(\d+)\/(\d+) checks passed/, kind: 'checks' },
  { name: 'pack-verify', command: 'node packs/verify.mjs dist/packs', argv: [process.execPath, ['packs/verify.mjs', 'dist/packs']], pattern: /(\d+)\/(\d+) packs OK/, kind: 'packs' },
  { name: 'run.sh', command: 'bash eval/m0/avr/run.sh', argv: ['bash', ['eval/m0/avr/run.sh']], pattern: /M0 AVR seam proof finished/, kind: 'marker' },
  { name: 'seam-other-boards', command: 'node eval/m0/avr/seam-other-boards.mjs', argv: [process.execPath, ['eval/m0/avr/seam-other-boards.mjs']], pattern: /all three L1 seams pass/, kind: 'marker' },
  { name: 'evidence-check', command: 'node packs/test-avr-evidence-check.mjs', argv: [process.execPath, ['packs/test-avr-evidence-check.mjs']], pattern: /(\d+)\/(\d+) cases passed/, kind: 'checks' },
  { name: 'release-gate', command: 'node packs/test-avr-release-gate.mjs', argv: [process.execPath, ['packs/test-avr-release-gate.mjs']], pattern: /(\d+)\/(\d+) cases passed/, kind: 'checks' },
  { name: 'release-gate-cli', command: 'node packs/avr-release-gate.mjs', argv: [process.execPath, ['packs/avr-release-gate.mjs']], pattern: /release gate: BLOCKED — ready=false/, kind: 'marker' },
];

const results = [];
for (const s of suites) {
  const r = spawnSync(s.argv[0], s.argv[1], { cwd: ROOT, encoding: 'utf8', timeout: 600000 });
  const text = (r.stdout || '') + (r.stderr || '');
  const m = s.pattern.exec(text);
  const passed = m && s.kind !== 'marker' ? +m[1] : (s.kind === 'marker' && m ? 1 : null);
  const total = m && s.kind !== 'marker' ? +m[2] : (s.kind === 'marker' ? 1 : null);
  const ok = r.status === 0 && (s.kind === 'marker' ? !!m : (passed !== null && passed === total));
  const last = text.split('\n').filter(Boolean).slice(-4);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${s.name.padEnd(18)} exit=${r.status} ${passed ?? '?'}/${total ?? '?'} ${s.kind}`);
  results.push({
    name: s.name, command: s.command, exitCode: r.status,
    passed, total, kind: s.kind, ok,
    evidence: last,
  });
}

const failed = results.filter((r) => !r.ok).length;
const summary = {
  schema: 1,
  family: 'avr',
  ranAt: new Date().toISOString(),
  overall: failed ? 'fail' : 'pass',
  suites: results.length,
  suitesPassed: results.length - failed,
  totals: {
    checks: results.filter((r) => r.kind === 'checks').reduce((n, r) => n + (r.passed || 0), 0),
    checksPossible: results.filter((r) => r.kind === 'checks').reduce((n, r) => n + (r.total || 0), 0),
    packsVerified: results.find((r) => r.name === 'pack-verify')?.passed ?? null,
  },
  l2: 'not_claimed (fixtures only, no engine in this lane)',
  results,
};
fs.writeFileSync(OUT, JSON.stringify(summary, null, 2) + '\n');
console.log(`\n${results.length - failed}/${results.length} suites passed; ${summary.totals.checks}/${summary.totals.checksPossible} checks; ${summary.totals.packsVerified} packs verified`);
console.log(`wrote ${path.relative(ROOT, OUT)}`);
process.exit(failed ? 1 : 0);
