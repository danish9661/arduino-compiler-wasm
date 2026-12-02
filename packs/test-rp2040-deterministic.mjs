#!/usr/bin/env node
// Two-build determinism test for RP2040 firmware (native arduino-cli only).
//
//   node packs/test-rp2040-deterministic.mjs [--out <dir>] [--quick]
//
// For pico, pico-w and pico2 it performs two CLEAN builds with different
// --build-path directories using the deterministic flags from
// rp2040-deterministic.mjs, and FAILS if ELF, BIN or UF2 differ in bytes/hash.
// For pico and pico2 it additionally builds once WITHOUT the flags and asserts
// that the firmware payload (BIN, UF2) is unchanged — i.e. the fix touches only
// DWARF metadata, not code generation. No WASM, no engine, no L2 claim.

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  BOARDS, ARTIFACTS, DEFAULT_OUT, DEFAULT_SKETCH,
  buildOnce, buildPair, determinismFlags,
} from './rp2040-deterministic.mjs';

const argv = process.argv.slice(2);
const get = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const OUT = get('--out', path.join('/tmp/opencode', 'rp2040-det-test'));
const SKETCH = get('--sketch', DEFAULT_SKETCH);
const QUICK = argv.includes('--quick'); // skip the extra baseline build

fs.mkdirSync(OUT, { recursive: true });

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS  ${name}`);
    passed++;
  } catch (e) {
    console.error(`FAIL  ${name}\n      ${e.message}`);
    failed++;
    process.exitCode = 1;
  }
}
function table(title, pair) {
  console.log(`      ${title}`);
  for (const n of ARTIFACTS) {
    console.log(`      ${n.padEnd(18)} ${pair.artifacts[n].build1.sha256}  (${pair.artifacts[n].build1.bytes} B)`);
  }
}

// Pico 1 first — this board is the explicit priority.
const ORDER = ['pico', 'pico2', 'pico-w'];

for (const board of ORDER) {
  const tag = `rp2040-${board}`;
  let pair;
  try {
    pair = buildPair({ fqbn: BOARDS[board], sketch: SKETCH, out: OUT, tag });
  } catch (e) {
    test(`${board}: two clean deterministic builds succeed`, () => { throw e; });
    continue;
  }
  test(`${board}: two clean builds are byte-identical (ELF+BIN+UF2)`, () => {
    for (const n of ARTIFACTS) {
      const a = pair.artifacts[n];
      assert.equal(a.build1.bytes, a.build2.bytes, `${n} size differs`);
      assert.equal(a.build1.sha256, a.build2.sha256, `${n} sha256 differs`);
    }
  });
  table(`deterministic ${board} (flags: ${determinismFlags(path.join(OUT, `${tag}-1`))})`, pair);

  test(`${board}: DWARF no longer contains the absolute build path`, () => {
    const elf = fs.readFileSync(path.join(OUT, `${tag}-1`, 'sketch.ino.elf'));
    const b1 = Buffer.from(path.join(OUT, `${tag}-1`));
    const b2 = Buffer.from(path.join(OUT, `${tag}-2`));
    assert.equal(elf.includes(b1), false, 'build-1 path leaked into ELF');
    assert.equal(elf.includes(b2), false, 'build-2 path leaked into ELF');
    assert.equal(elf.includes(Buffer.from('/firmware')), true, 'fixed debug prefix missing');
    const cwd = Buffer.from(process.cwd());
    if (!Buffer.from(path.join(OUT, `${tag}-1`)).includes(cwd)) {
      assert.equal(elf.includes(cwd), false, 'invocation CWD leaked into ELF');
    }
  });

  // Firmware-payload check (skip in --quick). Baseline uses a third distinct
  // path so the old nondeterminism is reproduced in the same run.
  if (!QUICK && (board === 'pico' || board === 'pico2')) {
    let baseline;
    try {
      baseline = buildOnce({
        fqbn: BOARDS[board], sketch: SKETCH,
        buildPath: path.join(OUT, `${tag}-baseline`),
        deterministic: false,
      });
    } catch (e) {
      test(`${board}: baseline (unflagged) build succeeds`, () => { throw e; });
      continue;
    }
    test(`${board}: determinism flags do not change firmware (BIN+UF2)`, () => {
      for (const n of ['sketch.ino.bin', 'sketch.ino.uf2']) {
        assert.equal(baseline.files[n].sha256, pair.artifacts[n].build1.sha256, `${n} changed with flags`);
      }
    });
    console.log(`      baseline ${board} (no flags) BIN ${baseline.files['sketch.ino.bin'].sha256}`);
    console.log(`      baseline ${board} (no flags) UF2 ${baseline.files['sketch.ino.uf2'].sha256}`);
    console.log(`      baseline ${board} (no flags) ELF ${baseline.files['sketch.ino.elf'].sha256}  (DWARF-only difference expected)`);
  }
}

console.log(`\n${passed} tests passed, ${failed} failed (native arduino-cli; no WASM/engine/L2)`);
if (process.exitCode) process.exit(process.exitCode);
