// Deterministic tests for the real esp-emu canary path.
// Run: node --test eval/l2-esp-emu/test-canary.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runCanary, sha256File, TARGETS, NEEDLE } from './run-canary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '../..');
const MAIN_ENGINE = '/home/danish1075/Pictures/wasm-compiler/eval/adapters/engine.mjs';

function evidence(dir, name) {
  return fs.readFileSync(path.join(dir, name), 'utf8');
}

test('esp32c3: real canary, needle captured, firmware unchanged, repeatable', () => {
  const a = runCanary('esp32c3');
  assert.equal(a.exitStatus, 0);
  assert.ok(a.needleCount > 0, 'needle must come from real emulator UART output');
  assert.equal(a.sha256Before, a.sha256After, 'firmware must not change during run');
  assert.equal(a.sha256Before, TARGETS.esp32c3.sha256);

  const serialA = evidence(a.evidenceDir, 'serial.txt');
  assert.match(serialA, /ESP-ROM:esp32c3-api1-\d+/);
  assert.match(serialA, new RegExp(NEEDLE));

  const b = runCanary('esp32c3');
  assert.equal(evidence(b.evidenceDir, 'serial.txt'), serialA, 'UART transcript is byte-identical across runs');
  assert.deepEqual(b.telemetry, a.telemetry, 'telemetry is deterministic');
});

test('esp32c6: real canary, needle captured, firmware unchanged', () => {
  const r = runCanary('esp32c6');
  assert.equal(r.exitStatus, 0);
  assert.ok(r.needleCount > 0);
  assert.equal(r.sha256Before, r.sha256After);
  assert.equal(r.sha256Before, TARGETS.esp32c6.sha256);
  const serial = evidence(r.evidenceDir, 'serial.txt');
  assert.match(serial, /ESP-ROM:esp32c6-/);
  assert.match(serial, new RegExp(NEEDLE));
});

test('captured evidence files are well-formed and hash-bound', () => {
  for (const [chip, target] of Object.entries(TARGETS)) {
    const dir = path.join(HERE, 'evidence', chip);
    const telemetry = JSON.parse(evidence(dir, 'telemetry.json'));
    const needles = JSON.parse(evidence(dir, 'needles.json'));
    assert.equal(telemetry.level, 'L2-simulator');
    assert.equal(telemetry.physicalHardware, false);
    assert.equal(telemetry.chip, chip);
    assert.equal(telemetry.sha256Before, telemetry.sha256After);
    assert.equal(telemetry.sha256Before, sha256File(path.join(WORKTREE, target.firmware)));
    assert.ok(telemetry.needleCount > 0);
    assert.equal(needles[NEEDLE], true);
    assert.equal(telemetry.host.exitOnFound, true);
    assert.ok(telemetry.host.rom);
    assert.ok(telemetry.host.cpuResetPc);
  }
});

test('classic ESP32 and ESP32-S3 are unsupported by esp-emu (Xtensa, no runner)', () => {
  const firmware = path.join(WORKTREE, TARGETS.esp32c3.firmware);
  for (const chip of ['esp32', 'esp32s3']) {
    const r = spawnSync('esp-emu', ['--chip', chip, '--firmware', firmware], {
      encoding: 'utf8', timeout: 10000,
    });
    if (r.error) throw r.error;
    assert.match(String(r.stderr), /Unknown --chip/);
    assert.match(String(r.stderr), /Supported: esp32c3, esp32c6, esp32h2, esp32p4, esp32s31/);
  }
});

test('main engine adapter is still a stub: no false L2 claim', { skip: !fs.existsSync(MAIN_ENGINE) }, async () => {
  const adapter = await import('file://' + MAIN_ENGINE);
  assert.equal(adapter.ADAPTER_PRESENT, false);
  await assert.rejects(() => adapter.runInEngine({}), /no frontend engine\/runner adapter/);
});
