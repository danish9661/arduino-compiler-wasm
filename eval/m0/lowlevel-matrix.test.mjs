#!/usr/bin/env node
// Deterministic replay check of the recorded low-level browser matrix evidence.
// No browser needed: it asserts the exact results of the real UI run recorded
// in lowlevel-matrix.json by lowlevel-matrix.mjs.
//
//   node --test eval/m0/lowlevel-matrix.test.mjs

import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const report = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'lowlevel-matrix.json'), 'utf8'));

const EXPECT = {
  'f1/stm32-hal-direct': { ok: false, firstStderrLine: 'In file included from <built-in>:472:',
    firstErrorLine: "sketch.ino:1:10: fatal error: 'stm32yyxx_hal.h' file not found",
    steps: ['sketch (plan.json):clang:1'] },
  'f411/stm32-hal-direct': { ok: false, firstStderrLine: 'In file included from <built-in>:479:',
    firstErrorLine: "sketch.ino:1:10: fatal error: 'stm32yyxx_hal.h' file not found",
    steps: ['sketch (plan.json):clang:1'] },
  'f1/stm32-hal-family': { ok: true, elfBytes: 154348,
    elfSha256: 'efdd5a50557b9d579b7248ad219457056692b9ed63422bfa16ccb57243ca8aa7',
    steps: ['sketch (plan.json):clang:0', 'link (plan.json):ld.lld:0', 'js packager → f1.bin:js:0'] },
  'f411/stm32-hal-family': { ok: true, elfBytes: 155004,
    elfSha256: 'f2ae205a318f67b209a3853883fa720266d2ae9001c54417ecb95b7152210889',
    steps: ['sketch (plan.json):clang:0', 'link (plan.json):ld.lld:0', 'js packager → f411.bin:js:0'] },
  'uno/avr-avrlibc-direct': { ok: false,
    firstStderrLine: 'ld.lld: error: undefined symbol: __builtin_avr_delay_cycles(unsigned long)',
    firstErrorLine: 'ld.lld: error: undefined symbol: __builtin_avr_delay_cycles(unsigned long)',
    undefinedSymbols: ['__builtin_avr_delay_cycles(unsigned long)'],
    steps: ['clang (plan.json) → sketch.o:clang:0', 'ld.lld (plan.json) → app.elf:ld.lld:1'] },
  'uno/avr-avrlibc-regs': { ok: true, elfBytes: 18368,
    elfSha256: '39f8a1e591bd59a5cbb086696621da490596fbcb73cffb049aaa24410f712935',
    steps: ['clang (plan.json) → sketch.o:clang:0', 'ld.lld (plan.json) → app.elf:ld.lld:0', 'js packager → uno.hex:js:0'] },
  'pico/rp2040-sdk-direct': { ok: true, elfBytes: 2410488,
    elfSha256: 'f0d5ac9713f74e2de14c538e92feb831425ff17c64f583c185b7fffa6832abe4',
    steps: ['clang (plan.json) → sketch.o:clang:0', 'ld.lld (plan.json) → app.elf:ld.lld:0', 'js packager → pico.uf2:js:0'] },
  'uno/inline-asm': { ok: true, elfBytes: 18252,
    elfSha256: '0b07b0d63b48540c64c3a7d8f290a0b4025520e72eea4f776d83a0d2ca216989',
    steps: ['clang (plan.json) → sketch.o:clang:0', 'ld.lld (plan.json) → app.elf:ld.lld:0', 'js packager → uno.hex:js:0'] },
  'f1/inline-asm': { ok: true, elfBytes: 154232,
    elfSha256: 'c56ed5cb9914bbd696fa1c444b39beb7d3ea2d487bbf9c216d5a814ce631b017',
    steps: ['sketch (plan.json):clang:0', 'link (plan.json):ld.lld:0', 'js packager → f1.bin:js:0'] },
  'f411/inline-asm': { ok: true, elfBytes: 154888,
    elfSha256: '9368d2280ff961459aaa935116009080054eb787e7b5dd84a9fdf56b8d290ce9',
    steps: ['sketch (plan.json):clang:0', 'link (plan.json):ld.lld:0', 'js packager → f411.bin:js:0'] },
  'uno/asm-tab': { ok: false, firstStderrLine: 'invalid tab name: asm.S',
    firstErrorLine: 'invalid tab name: asm.S', steps: [] },
};
const keyOf = (r) => `${r.board}/${r.case}`;

test('report covers exactly the 11 named board/case cells once, no retries', () => {
  assert.equal(report.schema, 1);
  assert.deepEqual(report.cases, ['stm32-hal-direct', 'stm32-hal-family', 'avr-avrlibc-direct',
    'avr-avrlibc-regs', 'rp2040-sdk-direct', 'inline-asm', 'asm-tab']);
  assert.deepEqual(report.boards.map((b) => b.label), ['f1', 'f411', 'uno', 'pico']);
  assert.equal(report.results.length, 11);
  assert.deepEqual(report.results.map(keyOf).sort(), Object.keys(EXPECT).sort());
  for (const r of report.results) {
    assert.equal(r.attempts, 1, `${keyOf(r)}: cell was retried`);
    assert.equal(typeof r.firstStderrLine, 'string');
    assert.equal(typeof r.stderr, 'string');
    assert.ok(Array.isArray(r.steps));
    assert.ok(Array.isArray(r.consoleErrors));
    assert.equal(r.consoleErrors.length, 0, `${keyOf(r)}: browser console error`);
  }
  assert.equal(report.pinnedWebUnchanged, true, 'main/web changed during the browser run');
  assert.equal(report.summary.total, 11);
  assert.equal(report.summary.ok, 7);
  assert.equal(report.summary.failed, 4);
});

test('every cell matches its recorded real result exactly', () => {
  for (const r of report.results) {
    const e = EXPECT[keyOf(r)];
    assert.equal(r.ok, e.ok, `${keyOf(r)}: ok mismatch`);
    assert.deepEqual(r.steps.map((s) => `${s.name}:${s.tool}:${s.exit}`), e.steps, `${keyOf(r)}: steps`);
    assert.equal(r.firstStderrLine, e.firstStderrLine ?? '', `${keyOf(r)}: first stderr line`);
    assert.equal(r.firstErrorLine, e.firstErrorLine ?? '', `${keyOf(r)}: first error line`);
    assert.deepEqual(r.undefinedSymbols, e.undefinedSymbols ?? [], `${keyOf(r)}: undefined symbols`);
    if (e.ok) {
      assert.equal(r.elfBytes, e.elfBytes, `${keyOf(r)}: ELF bytes`);
      assert.equal(r.elfSha256, e.elfSha256, `${keyOf(r)}: ELF sha256`);
      assert.match(r.elfSha256, /^[0-9a-f]{64}$/);
      assert.equal(r.error, null, `${keyOf(r)}: unexpected error`);
    } else {
      assert.equal(r.elfBytes, null, `${keyOf(r)}: failed build produced an ELF`);
      assert.equal(r.elfSha256, null, `${keyOf(r)}: failed build produced a sha`);
    }
  }
});

test('exact real failures keep their verbatim diagnostics', () => {
  const stm32Literal = report.results.filter((r) => r.case === 'stm32-hal-direct');
  assert.equal(stm32Literal.length, 2);
  for (const r of stm32Literal) {
    assert.match(r.error.stderr, /fatal error: 'stm32yyxx_hal.h' file not found/);
    assert.match(r.error.message, /clang exited 1/);
    assert.deepEqual(r.undefinedSymbols, [], 'compile stopped before link');
  }
  const avr = report.results.find((r) => keyOf(r) === 'uno/avr-avrlibc-direct');
  assert.equal(avr.error.step, 'ld.lld (plan.json) → app.elf');
  assert.equal(avr.error.exit, 1);
  assert.ok(avr.stderr.includes('>>> referenced by sketch.cpp'));
  assert.ok(avr.stderr.includes('/build/sketch.o:(setup)'));
  for (const m of ['clang (plan.json) → sketch.o', 'ld.lld (plan.json) → app.elf']) {
    assert.ok(avr.steps.some((s) => s.name === m), `${m} missing`);
  }
});

test('asm-tab is named-behaviour evidence: UI refuses .S, programmatic .S throws unhandled', () => {
  const r = report.results.find((x) => x.case === 'asm-tab');
  assert.deepEqual(r.namedBehavior.uiAddDialogs, [
    { index: 0, type: 'prompt', message: 'New tab name (.ino/.cpp/.c/.h):' },
    { index: 1, type: 'alert', message: 'Invalid or duplicate tab name' },
  ]);
  assert.deepEqual(r.namedBehavior.tabsAfterUiAdd, ['sketch.ino'], 'UI added a .S tab despite refusing it');
  assert.deepEqual(r.namedBehavior.programmatic, {
    buildCount: 0, status: 'idle', named: '', namedHidden: true,
    preprocessed: false, lastResult: null,
  });
  assert.deepEqual(r.pageErrors, ['invalid tab name: asm.S'],
    'unhandled preprocess rejection not surfaced as recorded');
  assert.equal(r.status, 'idle', 'UI failed to show FAILED status on a refused tab name');
});
