#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Tests for packs/avr-progmemo.mjs: idempotence, copy-only upstream safety,
// and canary RAM parity after recompiling with the transformed header.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { transformIncludeTree, assertSafePaths, sha256, UPSTREAM_ROOT, PINNED_PGMSPACE_SHA256 } from './avr-progmemo.mjs';

// AVR_ROOT override: run.sh must be resolved from the lane under test, never
// from a hard-coded temporary worktree path.
const ROOT = process.env.AVR_ROOT
  ? path.resolve(process.env.AVR_ROOT)
  : path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const GCCH = `${HOME_DIR}/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7`;
const UPSTREAM_FILE = path.join(GCCH, 'avr/include/avr/pgmspace.h');
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
function final() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

// 1. Upstream hash before; harvest a COPY into a temp include tree.
const beforeUpstream = sha256(UPSTREAM_FILE);
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-progmemo-test-'));
const srcDir = path.join(tmp, 'harvested');
const out1 = path.join(tmp, 'out1');
const out2 = path.join(tmp, 'out2');
fs.mkdirSync(path.join(srcDir, 'avr'), { recursive: true });
fs.copyFileSync(UPSTREAM_FILE, path.join(srcDir, 'avr/pgmspace.h'));
check('pinned upstream sha matches provenance', beforeUpstream === PINNED_PGMSPACE_SHA256, beforeUpstream);

// 2. Transform twice: second pass must be a byte-identical no-op.
const m1 = transformIncludeTree({ srcDir, outDir: out1, expectSha256: PINNED_PGMSPACE_SHA256 });
const m2 = transformIncludeTree({ srcDir: out1, outDir: out2, expectSha256: m1.sha256.after });
const b1 = fs.readFileSync(path.join(out1, 'avr/pgmspace.h'));
const b2 = fs.readFileSync(path.join(out2, 'avr/pgmspace.h'));
check('first transform applies exactly two rules',
  m1.changes.length === 2 && m1.alreadyApplied.length === 0, m1.changes.join(', '));
check('second transform is a no-op',
  m2.changes.length === 0 && m2.alreadyApplied.length === 2 && m2.idempotent,
  m2.alreadyApplied.join(', '));
check('transform twice = same bytes', crypto.createHash('sha256').update(b2).digest('hex') === m1.sha256.after,
  `sha ${m1.sha256.before} -> ${m1.sha256.after}`);
check('transformed copy matches verified prototype',
  m1.sha256.after === 'd3308d89895f616571188180f59ca6c539dc05b85221d7510c2c7b23a7b5d9c6');

// 3. Safety gate: never write into upstream, never in-place.
for (const [label, src, out] of [
  ['refuse upstream output', srcDir, path.join(UPSTREAM_ROOT, 'should-not-exist')],
  ['refuse in-place transform', srcDir, srcDir],
]) {
  let refused = false;
  try { assertSafePaths(src, out); } catch { refused = true; }
  check(label, refused);
}
check('upstream header unchanged after transforms', sha256(UPSTREAM_FILE) === beforeUpstream, beforeUpstream);

// 4. Recompile canaries through run.sh (which now uses this module) and check RAM parity.
let report;
try {
  execFileSync('bash', [path.join(ROOT, 'eval/m0/avr/run.sh')], { cwd: ROOT, stdio: 'pipe', timeout: 300000 });
  report = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/avr/report.json'), 'utf8'));
} catch (e) {
  check('canary rebuild via run.sh', false, String(e.stderr || e.message).slice(0, 400));
  final();
}
check('canary rebuild via run.sh', true);
const sketches = Object.values(report.sketches);
check('all canaries reach RAM parity after fix',
  sketches.every((s) => s.progmem_fixed.ramParityVsNoltoGCC && s.progmem_fixed.undefinedSymbols.strong.length === 0),
  sketches.map((s) => `${s.progmem_fixed.sizes.ram}/${s.nolto_GCC.sizes.ram}`).join(' '));
check('report verdict reflects verified fix', report.verdict === 'L1 pass + progmem fix verified', report.verdict);
check('upstream still unchanged after recompile', sha256(UPSTREAM_FILE) === beforeUpstream);

console.log(`temp artifacts: ${tmp}`);
final();
