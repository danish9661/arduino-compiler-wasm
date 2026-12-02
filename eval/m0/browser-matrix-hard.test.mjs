#!/usr/bin/env node
// Deterministic check of the recorded hard browser matrix. No browser needed.
//   node --test eval/m0/browser-matrix-hard.test.mjs
// The evidence file is produced by browser-matrix-hard.mjs against a real browser UI.

import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const file = path.join(import.meta.dirname, 'browser-matrix-hard.json');
const report = JSON.parse(fs.readFileSync(file, 'utf8'));

const BOARDS = ['uno', 'pico', 'pico2', 'f411', 'f1', 'esp32', 'c3', 's3', 'c6'];
const CASES = ['large-const-table', 'nested-templates', 'multi-tu-3files', 'five-libraries', 'interrupt-timer'];
const LIB_KEYS = ['EEPROM', 'SPI', 'Wire', 'Time', 'Streaming'];
const TABS_3 = ['sketch.ino', 'helper.h', 'helper.cpp'];

// Exact, real failures from the pinned live-UI run. Nothing is fabricated and
// no compiler/linker failure was retried away.
const FAILURES = {
  'f411/multi-tu-3files': 'ld.lld: error: undefined symbol: gCounter',
  'f1/multi-tu-3files': 'ld.lld: error: undefined symbol: gCounter',
  'esp32/multi-tu-3files': 'ld.lld: error: undefined symbol: gCounter',
  'c3/multi-tu-3files': 'ld.lld: error: undefined symbol: gCounter',
  's3/multi-tu-3files': 'ld.lld: error: undefined symbol: gCounter',
  'c6/multi-tu-3files': 'ld.lld: error: undefined symbol: gCounter',
  'f411/five-libraries': 'ld.lld: error: undefined symbol: setTime(int, int, int, int, int, int)',
  'f1/five-libraries': 'ld.lld: error: undefined symbol: setTime(int, int, int, int, int, int)',
};

test('matrix covers all 9 named boards × 5 hard cases exactly once', () => {
  assert.deepEqual(report.boards.map((b) => b.label), BOARDS);
  assert.deepEqual(report.cases, CASES);
  assert.equal(report.results.length, 45);
  const keys = report.results.map((r) => `${r.board}/${r.sketch}`);
  assert.equal(new Set(keys).size, 45, 'duplicate board/case cell');
  for (const b of BOARDS) for (const s of CASES) assert.ok(keys.includes(`${b}/${s}`), `missing ${b}/${s}`);
  assert.equal(report.summary.harnessRetries, 0, 'final run had a harness retry');
});

test('every cell records console errors and exact stderr fields', () => {
  for (const r of report.results) {
    const key = `${r.board}/${r.sketch}`;
    assert.ok(Array.isArray(r.consoleErrors), `${key}: console errors not recorded`);
    assert.equal(r.consoleErrors.length, 0, `${key}: unexpected browser console error`);
    assert.equal(typeof r.firstStderrLine, 'string', `${key}: firstStderrLine missing`);
    assert.equal(typeof r.firstErrorLine, 'string', `${key}: firstErrorLine missing`);
    assert.equal(typeof r.stderr, 'string', `${key}: stderr missing`);
    assert.ok(Object.hasOwn(r, 'elfBytes') && Object.hasOwn(r, 'elfSha256'), `${key}: ELF evidence missing`);
    assert.equal(r.attempts, 1, `${key}: cell was retried`);
    const text = `${r.error?.message ?? ''} ${r.stderr}`;
    assert.doesNotMatch(text, /pack hash mismatch|ERR_CONNECTION_REFUSED|HTTP 404/,
      `${key}: environment/harness failure leaked into the evidence`);
  }
});

test('37 passing builds have real ELF bytes and sha256', () => {
  const passing = report.results.filter((r) => r.ok);
  assert.equal(passing.length, 37);
  for (const r of passing) {
    const key = `${r.board}/${r.sketch}`;
    assert.ok(Number.isInteger(r.elfBytes) && r.elfBytes > 0, `${key}: bad ELF byte count`);
    assert.match(r.elfSha256 ?? '', /^[0-9a-f]{64}$/, `${key}: bad ELF sha256`);
    assert.equal(r.firstStderrLine, '', `${key}: stderr on a passing build`);
    assert.equal(r.firstErrorLine, '', `${key}: error line on a passing build`);
    assert.equal(r.error, null, `${key}: error on a passing build`);
  }
});

test('exact real failure set with exact first stderr lines', () => {
  const actual = Object.fromEntries(report.results.filter((r) => !r.ok)
    .map((r) => [`${r.board}/${r.sketch}`, r.firstStderrLine]));
  assert.deepEqual(actual, FAILURES);
  for (const r of report.results.filter((x) => !x.ok)) {
    const key = `${r.board}/${r.sketch}`;
    assert.ok(r.stderr.startsWith(r.firstStderrLine), `${key}: stderr does not start with recorded line`);
    assert.equal(r.firstErrorLine, r.firstStderrLine, `${key}: unexpected first error line`);
    assert.equal(r.elfSha256, null, `${key}: failed build has an ELF artifact`);
    assert.equal(r.elfBytes, null, `${key}: failed build has ELF bytes`);
    assert.match(r.error?.message ?? '', /clang exited 1|ld\.lld exited 1/, `${key}: not a compiler failure`);
  }
  const multi = report.summary.failures.filter((f) => f.sketch === 'multi-tu-3files');
  assert.equal(multi.length, 6, 'six boards must report the third-TU link gap');
  const libs = report.summary.failures.filter((f) => f.sketch === 'five-libraries');
  assert.equal(libs.length, 2, 'two STM32 boards must report the missing Time objects');
});

test('summary totals and per-board / per-case counts', () => {
  assert.equal(report.summary.total, 45);
  assert.equal(report.summary.ok, 37);
  assert.equal(report.summary.failed, 8);
  for (const b of BOARDS) {
    assert.equal(report.summary.perBoard[b].total, 5);
    assert.equal(report.summary.perBoard[b].ok, b === 'f411' || b === 'f1' ? 3 : b === 'uno' || b === 'pico' || b === 'pico2' ? 5 : 4);
    assert.equal(report.summary.perBoard[b].sketches.length, 5);
  }
  assert.equal(report.summary.perSketch['multi-tu-3files'].ok, 3); // uno, pico, pico2
  assert.equal(report.summary.perSketch['five-libraries'].ok, 7);
  for (const s of ['large-const-table', 'nested-templates', 'interrupt-timer']) {
    assert.equal(report.summary.perSketch[s].total, 9);
    assert.equal(report.summary.perSketch[s].ok, 9, `${s} should build on all boards`);
  }
});

test('five-libraries selected five real packed rows from the live table on every board', () => {
  for (const b of BOARDS) {
    const r = report.results.find((x) => x.board === b && x.sketch === 'five-libraries');
    assert.deepEqual(r.requestedLibs, LIB_KEYS, `${b}: requested libraries`);
    assert.equal(r.selectedLibs.length, 5, `${b}: library checkboxes not all selected`);
    for (let i = 0; i < 5; i++) {
      assert.match(r.selectedLibs[i], new RegExp(`^\\d+\\. ${LIB_KEYS[i]}@`), `${b}: row ${i} mismatch`);
    }
  }
});

test('multi-tu-3files injected three real tabs on every board', () => {
  for (const b of BOARDS) {
    const r = report.results.find((x) => x.board === b && x.sketch === 'multi-tu-3files');
    assert.deepEqual(r.tabs, TABS_3, `${b}: tab set mismatch`);
  }
  for (const r of report.results) {
    if (r.sketch !== 'multi-tu-3files') assert.deepEqual(r.tabs, ['sketch.ino']);
  }
});
