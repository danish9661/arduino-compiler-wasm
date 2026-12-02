#!/usr/bin/env node
// Tests the AVR release-gate auditor, including the forged-ready negative case.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { auditReleaseGate, ROOT } from './avr-release-gate.mjs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
const script = path.join(ROOT, 'packs/avr-release-gate.mjs');

// 1. Audit without a ready flag completes but stays blocked / ready:false.
const clean = auditReleaseGate();
check('audit verdict blocked', clean.verdict === 'blocked' && clean.ready === false);
check('L2 gates unverified', clean.checks.find((c) => c.id === '§9.3 L2 execution')?.status === 'UNVERIFIED');
check('L2 pass exists but auditor never sets ready', clean.validL2Reports === 0 && clean.l2Reports >= 1);
const r1 = spawnSync(process.execPath, [script], { cwd: ROOT, encoding: 'utf8' });
check('CLI exits 0 with no ready flag', r1.status === 0 && /BLOCKED/.test(r1.stdout), (r1.stdout || '').trim());
const gateDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/avr/release-gate.json'), 'utf8'));
check('gate artifact never sets ready', gateDoc.ready === false && gateDoc.verdict === 'blocked');

// 2. Negative: forge ready=true with no L1+L2 serial/needle reports -> non-zero.
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-ready-forgery-'));
const readyPath = path.join(tmp, 'ready.json');
fs.writeFileSync(readyPath, JSON.stringify({ family: 'avr', ready: true }, null, 2) + '\n');
const outPath = path.join(tmp, 'gate.json');
const r2 = spawnSync(process.execPath, [script, '--ready', readyPath, '--out', outPath], { cwd: ROOT, encoding: 'utf8' });
const text2 = (r2.stdout || '') + (r2.stderr || '');
check('forged ready=true exits non-zero', r2.status !== 0, `exit=${r2.status}`);
check('forged ready refused with named reason', /REFUSE/.test(text2) && /without L1\+L2 serial\/needle reports/.test(text2),
  text2.split('\n').filter((l) => l.startsWith('REFUSE')).join(' | ').slice(0, 180));
const forged = JSON.parse(fs.readFileSync(outPath, 'utf8'));
check('forged audit still reports ready:false', forged.ready === false && forged.readyFlagFound === true);

// 3. A second forged-ready invocation is refused again (auditor is stateless).
const r3 = spawnSync(process.execPath, [script, '--ready', readyPath, '--out', path.join(tmp, 'gate2.json')], { cwd: ROOT, encoding: 'utf8' });
check('second forged-ready run still refused', r3.status !== 0);

const failed = results.filter((r) => !r.ok).length;
const out = {
  schema: 1, cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  note: 'Auditor only. No ready flag can be granted here; L2 remains UNVERIFIED.',
  results,
};
fs.writeFileSync(path.join(ROOT, 'eval/m0/avr/release-gate-test.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; wrote eval/m0/avr/release-gate-test.json`);
process.exit(failed ? 1 : 0);
