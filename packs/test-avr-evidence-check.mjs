#!/usr/bin/env node
// Synthetic good/bad/missing-evidence cases for packs/avr-evidence-check.mjs.
// This tests a CHECKER, not an engine; no L2 verdict is produced by any case.
import fs from 'node:fs';
import path from 'node:path';
import { checkEvidence, ROOT } from './avr-evidence-check.mjs';

const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-evidence-'));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
function fixture(dir, obj) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(obj, null, 2) + '\n');
  return dir;
}
function evidence(dir, serial, telemetry = {}) {
  fs.writeFileSync(path.join(dir, 'serial.txt'), serial);
  fs.writeFileSync(path.join(dir, 'telemetry.json'), JSON.stringify(telemetry));
}
const canon = { schema: 1, family: 'avr', sketch: 'synthetic', needles: ['F1ADC_VAL:'] };

// 1. Good transcript with a canonical needle.
const good = fixture(path.join(tmp, 'good'), canon);
evidence(good, 'F1ADC_VAL:512\r\nDONE\r\n', { volt: 2.51 });
const r1 = checkEvidence({ fixtureDir: good });
check('good evidence: status checked', r1.status === 'checked' && r1.verdict === null);
check('good evidence: canonical needle found', r1.needleMatches['F1ADC_VAL:']?.found === true);

// 2. Bad transcript (needle absent) — checked, but still NO pass/fail.
const bad = fixture(path.join(tmp, 'bad'), canon);
evidence(bad, 'NO_NEEDLE_HERE\r\n', {});
const r2 = checkEvidence({ fixtureDir: bad });
check('bad transcript: needle not found', r2.status === 'checked' && r2.needleMatches['F1ADC_VAL:']?.found === false);
check('bad transcript: verdict still null', r2.verdict === null && String(r2.note).includes('NO L2 verdict'));

// 3. Missing serial.txt -> insufficient, never pass/fail.
const noSerial = fixture(path.join(tmp, 'no-serial'), canon);
fs.writeFileSync(path.join(noSerial, 'telemetry.json'), '{}');
const r3 = checkEvidence({ fixtureDir: noSerial });
check('missing serial refuses pass/fail',
  r3.status === 'insufficient' && r3.verdict === null && r3.missing.includes('serial.txt'));

// 4. Missing telemetry.json -> insufficient.
const noTele = fixture(path.join(tmp, 'no-telemetry'), canon);
fs.writeFileSync(path.join(noTele, 'serial.txt'), 'F1ADC_VAL:1\n');
const r4 = checkEvidence({ fixtureDir: noTele });
check('missing telemetry refuses pass/fail',
  r4.status === 'insufficient' && r4.verdict === null && r4.missing.includes('telemetry.json'));

// 5. Invented needle name is a named error.
const inventedDir = fixture(path.join(tmp, 'invented'), { ...canon, needles: ['AVR_MADE_UP_NEEDLE'] });
evidence(inventedDir, 'AVR_MADE_UP_NEEDLE\n');
let threw = false, msg = '';
try { checkEvidence({ fixtureDir: inventedDir }); } catch (e) { threw = true; msg = e.message; }
check('invented needle name rejected', threw && msg.includes('invented needle name'), msg.slice(0, 120));

// 6. Normalization strips CRLF + leading timestamp before matching.
const norm = fixture(path.join(tmp, 'normalize'), canon);
evidence(norm, '\x1b[32m[1234] F1ADC_VAL:42\x1b[0m\r\n', {});
const r6 = checkEvidence({ fixtureDir: norm });
check('normalization finds timestamped token',
  r6.normalizedLines[0] === 'F1ADC_VAL:42' && r6.needleMatches['F1ADC_VAL:'].found === true,
  JSON.stringify(r6.normalizedLines));

// 7. Invalid telemetry JSON is named, no verdict.
const badTele = fixture(path.join(tmp, 'bad-tele'), canon);
fs.writeFileSync(path.join(badTele, 'serial.txt'), 'F1ADC_VAL:1\n');
fs.writeFileSync(path.join(badTele, 'telemetry.json'), '{not json');
const r7 = checkEvidence({ fixtureDir: badTele });
check('invalid telemetry named, no verdict',
  r7.status === 'insufficient' && r7.verdict === null && String(r7.error).includes('not valid JSON'));

// 8. Real corpus fixture (empty canonical needles) validates shape only.
const realDir = path.join(ROOT, 'eval/corpus/avr/f-string');
const copyDir = fixture(path.join(tmp, 'real-empty'), JSON.parse(fs.readFileSync(path.join(realDir, 'fixture.json'), 'utf8')));
evidence(copyDir, 'AVR-M0-CANARY\nFSTRING_OK:3\n', {});
const r8 = checkEvidence({ fixtureDir: copyDir });
check('empty-needle fixture has no needle assertions',
  r8.status === 'checked' && Object.keys(r8.needleMatches).length === 0 && r8.verdict === null);

const failed = results.filter((r) => !r.ok).length;
const out = {
  schema: 1, kind: 'evidence-checker-test', cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  l2: 'not_claimed (checker only, no engine)',
  results,
};
fs.writeFileSync(path.join(ROOT, 'eval/m0/avr/evidence-check.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; wrote eval/m0/avr/evidence-check.json`);
process.exit(failed ? 1 : 0);
