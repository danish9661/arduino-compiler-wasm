#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// B2 proof: a pack-local transformed avr5.xn is accepted by lld 22.1.2 AND 23.1.1,
// while the upstream script is untouched. Links the real wide canary, not a toy.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  transformLinkerScript, assertSafePaths, sha256,
  UPSTREAM_ROOT, PINNED_AVR5_SHA256,
} from './avr-linker-script.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BUILD = path.join(ROOT, 'eval/m0/avr/build');
const GCCH = `${HOME_DIR}/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7`;
const UPSTREAM = path.join(GCCH, 'avr/lib/ldscripts/avr5.xn');
const LLD22 = `${HOME_DIR}/.rustup/toolchains/1.96.0-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld`;
const LLD23 = `${HOME_DIR}/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld`;
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const EXPECTED_TRANSFORMED = 'e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422';
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
function final() {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
function size(p) {
  const out = execFileSync(AVR_SIZE, ['-A', p], { encoding: 'utf8' });
  const m = out.match(/^\.text\s+(\d+)/m);
  return m ? +m[1] : null;
}

// 1-3. Transform on a harvested COPY, twice, with provenance and safety gates.
const before = sha256(UPSTREAM);
check('pinned upstream avr5.xn sha', before === PINNED_AVR5_SHA256, before);
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-ldscript-test-'));
const src = path.join(tmp, 'harvested'), out1 = path.join(tmp, 'out1'), out2 = path.join(tmp, 'out2');
fs.mkdirSync(src, { recursive: true });
fs.copyFileSync(UPSTREAM, path.join(src, 'avr5.xn'));
const m1 = transformLinkerScript({ srcDir: src, outDir: out1, expectSha256: PINNED_AVR5_SHA256 });
const m2 = transformLinkerScript({ srcDir: out1, outDir: out2 });
const b1 = fs.readFileSync(path.join(out1, 'avr5.xn'));
const b2 = fs.readFileSync(path.join(out2, 'avr5.xn'));
check('first pass applies exactly two KEEP rules',
  m1.changes.length === 2 && m1.alreadyApplied.length === 0, m1.changes.join(', '));
check('second pass is a no-op',
  m2.changes.length === 0 && m2.alreadyApplied.length === 2 && m2.idempotent);
check('transform twice = same bytes',
  crypto.createHash('sha256').update(b2).digest('hex') === m1.sha256.after,
  `${m1.sha256.before} -> ${m1.sha256.after}`);
check('transformed sha matches verified value', m1.sha256.after === EXPECTED_TRANSFORMED);
for (const [label, o] of [
  ['refuse upstream output', path.join(UPSTREAM_ROOT, 'nope')],
  ['refuse in-place transform', src],
]) {
  let refused = false;
  try { assertSafePaths(src, o); } catch { refused = true; }
  check(label, refused);
}
check('upstream unchanged after transforms', sha256(UPSTREAM) === before);

// 4. Negative control: the raw script must still be rejected by both llds.
const rawFailures = ['lld19-raw.log', 'lld23-raw.log'].map((f) => {
  const p = path.join(BUILD, 'probe', f);
  return fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('KEEP(SORT(*)(.ctors))');
});
check('raw upstream script rejected by lld', rawFailures.every(Boolean), rawFailures.join(','));

// 5. Positive control: transformed script links the real wide canary on both llds.
const obj = path.join(BUILD, 'sketch-wide/candidate/sketch-fixed.ino.cpp.o');
if (!fs.existsSync(obj)) {
  check('wide canary object exists (run run.sh first)', false, obj);
  final();
}
const linkArgs = (out) => [
  '-T', path.join(out2, 'avr5.xn'), '--gc-sections', '-Tdata', '0x800100',
  path.join(BUILD, 'link/crtatmega328p.o'), obj,
  path.join(BUILD, 'strip/core-stripped.a'), '-L' + path.join(BUILD, 'strip'),
  '--start-group', '-lgcc', '-lm', '-lc', '-latmega328p', '--end-group',
  '-o', out,
];
const sizes = {};
for (const [name, lld] of [['lld22', LLD22], ['lld23', LLD23]]) {
  const elf = path.join(tmp, `${name}.elf`), hex = path.join(tmp, `${name}.hex`);
  const r = spawnSync(lld, linkArgs(elf), { encoding: 'utf8' });
  check(`${name} links wide canary with transformed script`, r.status === 0,
    (r.stderr || '').split('\n').slice(0, 2).join(' | '));
  if (r.status !== 0) continue;
  sizes[name] = size(elf);
  execFileSync(OBJCOPY, ['-O', 'ihex', elf, hex]);
  console.log(`  ${name}: .text ${sizes[name]} B, hex ${fs.statSync(hex).size} B, sha256 ${sha256(hex)}`);
}
check('lld22 and lld23 produce identical .text',
  sizes.lld22 != null && sizes.lld22 === sizes.lld23, JSON.stringify(sizes));
check('upstream still unchanged after links', sha256(UPSTREAM) === before);

// 6. Report must record B2 as fixed only after both links succeeded.
const reportPath = path.join(ROOT, 'eval/m0/avr/report.json');
if (fs.existsSync(reportPath)) {
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  check('report marks B2 fixed in pack-local script copy',
    report.packScript?.bothLldVersionsLink === true &&
    report.blockers.find((b) => b.id === 'B2')?.status === 'fixed in pack-local script copy');
  check('report keeps L2 pending', report.levels.L2_execution.startsWith('not_claimed'));
}
console.log(`temp artifacts: ${tmp}`);
final();
