// Deterministic tests for L2 of the REAL browser-built artifacts.
// Run: node --test eval/l2-esp-emu/candidate/test-candidate.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCandidate, sha256File } from './run-candidate.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const META = JSON.parse(fs.readFileSync(path.join(HERE, 'build-metadata.json'), 'utf8'));
const NEEDLE = 'M0_ESP32_CANARY';
const read = (chip, name) => fs.readFileSync(path.join(HERE, chip, name), 'utf8');

test('browser-built source and artifacts are hash-bound to the UI metadata', () => {
  assert.equal(META.source.sha256, sha256File(path.join(HERE, 'canary.ino')));
  assert.match(read('esp32c3', 'telemetry.json') + read('esp32c6', 'telemetry.json'), /browser UI/);
  for (const [chip, board] of Object.entries(META.boards)) {
    const merged = path.join(HERE, chip, 'merged.bin');
    assert.equal(fs.statSync(merged).size, 4 * 1024 * 1024);
    assert.equal(sha256File(merged), board.merged.sha256);
    assert.equal(sha256File(merged), board.merged.appReportedSha256);
    assert.equal(board.artifact.machine, 243);
  }
});

test('esp32c3: browser-built candidate gives real needle, stable sha, repeatable serial', () => {
  const a = runCandidate('esp32c3');
  assert.equal(a.found, true);
  assert.equal(a.needleCount, 1);
  assert.equal(a.exitStatus, 0);
  assert.equal(a.sha256Before, a.sha256After);
  const serialA = read('esp32c3', 'serial.txt');
  assert.match(serialA, /ESP-ROM:esp32c3-api1-\d+/);
  assert.match(serialA, new RegExp(NEEDLE));
  const b = runCandidate('esp32c3');
  assert.equal(read('esp32c3', 'serial.txt'), serialA);
  assert.deepEqual(b.telemetry, a.telemetry);
});

test('esp32c6: browser-built candidate gives real needle and stable sha', () => {
  const r = runCandidate('esp32c6');
  assert.equal(r.found, true);
  assert.equal(r.needleCount, 1);
  assert.equal(r.exitStatus, 0);
  assert.equal(r.sha256Before, r.sha256After);
  const serial = read('esp32c6', 'serial.txt');
  assert.match(serial, /ESP-ROM:esp32c6-/);
  assert.match(serial, new RegExp(NEEDLE));
});

test('candidate evidence: needles/telemetry honest, no L3 or ready claim', () => {
  for (const [chip, board] of Object.entries(META.boards)) {
    const needles = JSON.parse(read(chip, 'needles.json'));
    const telemetry = JSON.parse(read(chip, 'telemetry.json'));
    assert.deepEqual(needles, { [NEEDLE]: true });
    assert.equal(telemetry.level, 'L2-simulator');
    assert.equal(telemetry.physicalHardware, false);
    assert.equal(telemetry.needleCount, 1);
    assert.equal(telemetry.sha256Before, telemetry.sha256After);
    assert.equal(telemetry.sha256Before, board.merged.sha256);
    assert.equal(telemetry.sourceSketch.sha256, META.source.sha256);
    assert.equal(telemetry.host.exitOnFound, true);
    assert.ok(/browser UI/.test(telemetry.artifact.builtBy));
    assert.equal(board.steps.length, 3);
    assert.ok(board.steps.every((s) => s.exit === 0), 'browser compile/link/image steps all exit 0');
    const claim = String(telemetry.claim);
    assert.match(claim, /NOT L3/);
    assert.match(claim, /NOT ready/);
  }
});
