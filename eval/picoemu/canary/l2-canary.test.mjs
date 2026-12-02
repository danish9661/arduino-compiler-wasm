// Deterministic L2 (simulator) canary for RP2040 / RP2350 ARM using the
// offline native picoemu runner. No network, no token, no hardware, no L3.
//
//   node --test eval/picoemu/canary/l2-canary.test.mjs
//
// The firmware bytes are pinned by SHA-256 and the emulator is driven with a
// fixed instruction budget (not wall-clock time), so a second run must produce
// byte-identical serial output. Evidence written here comes only from the
// real process's stdout/stderr; needles.json is derived from that transcript.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = '/home/danish1075/Documents/rp2350/Pico-emu/picoemu';
const QEMU = '/usr/bin/qemu-system-arm';
const NEEDLES_FILE = path.resolve(HERE, '../../fixtures/needles.json');
const NEEDLE = 'PICOSWEEP_TICK';
const STEPS = 10_000_000;
const CLOCK_MHZ = 125;
const EVIDENCE = path.join(HERE, 'evidence');
const BOARDS = {
  rpipico: {
    sha256: '46b5122ad9599f241d36ba50f94a3f2f9ce2e52e4d8e2ac2c78adbc8ab7d7963',
    arch: 'm0+',
    detail: 'RP2040 / Raspberry Pi Pico, Cortex-M0+',
  },
  rpipico2: {
    sha256: 'b51d724f2cd1e71e1f75d209935df05f0ac6133fdc352099544d29973f9435d9',
    arch: 'm33',
    detail: 'RP2350 / Raspberry Pi Pico 2, Cortex-M33',
  },
};

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const firmwarePath = (board) => path.join(HERE, `build-${board}`, 'sketch.ino.elf');

function runOnce(board) {
  const fw = firmwarePath(board);
  assert.ok(fs.existsSync(RUNNER), `native picoemu runner missing: ${RUNNER}`);
  assert.ok(fs.existsSync(fw), `pinned firmware missing: ${fw}`);
  const before = sha256(fs.readFileSync(fw));
  const r = spawnSync(RUNNER, [fw, '-clock', String(CLOCK_MHZ), '-max-steps', String(STEPS)], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000,
  });
  const after = sha256(fs.readFileSync(fw));
  return {
    stdout: r.stdout || '', stderr: r.stderr || '', error: r.error?.message || null,
    exitCode: r.status, before, after,
  };
}

function needleCount(stdout) {
  return stdout.split(/\r?\n/).filter((line) => line.trim() === NEEDLE).length;
}

function writeEvidence(board, run) {
  const dir = path.join(EVIDENCE, board);
  fs.mkdirSync(dir, { recursive: true });
  const serialPath = path.join(dir, 'serial.txt');
  const stderrPath = path.join(dir, 'runner.stderr.log');
  const telemetryPath = path.join(dir, 'telemetry.json');
  const needlesPath = path.join(dir, 'needles.json');
  fs.writeFileSync(serialPath, run.stdout);
  fs.writeFileSync(stderrPath, run.stderr);
  const needles = { [NEEDLE]: needleCount(run.stdout) > 0 };
  fs.writeFileSync(needlesPath, JSON.stringify(needles, null, 2) + '\n');
  const telemetry = {
    level: 'L2',
    kind: 'simulator execution (native picoemu, not hardware)',
    board,
    detail: BOARDS[board].detail,
    runner: { path: RUNNER, sha256: sha256(fs.readFileSync(RUNNER)) },
    firmware: {
      path: firmwarePath(board),
      sha256Before: run.before,
      sha256After: run.after,
      unchanged: run.before === run.after,
    },
    invocation: [RUNNER, firmwarePath(board), '-clock', String(CLOCK_MHZ), '-max-steps', String(STEPS)],
    clockMHz: CLOCK_MHZ,
    maxSteps: STEPS,
    exitCode: run.exitCode,
    spawnError: run.error,
    serial: { path: serialPath, bytes: Buffer.byteLength(run.stdout), sha256: sha256(run.stdout) },
    needleCounts: { [NEEDLE]: needleCount(run.stdout) },
    stderrLog: stderrPath,
    note: 'serial.txt is raw stdout of the real emulator process; needles.json is derived from it.',
  };
  fs.writeFileSync(telemetryPath, JSON.stringify(telemetry, null, 2) + '\n');
  return { serialPath, telemetryPath, needlesPath, telemetry };
}

test('needle comes from the real fixture vocabulary (no invented token)', () => {
  const fixture = JSON.parse(fs.readFileSync(NEEDLES_FILE, 'utf8'));
  assert.ok(fixture.quotedTokens.includes(NEEDLE), `${NEEDLE} missing from ${NEEDLES_FILE}`);
  assert.ok(fixture.familyOverrides.rp2040.blink.includes(NEEDLE));
});

for (const [board, pin] of Object.entries(BOARDS)) {
  test(`${board}: deterministic real-execution canary captures ${NEEDLE}`, () => {
    const first = runOnce(board);
    const ev = writeEvidence(board, first);
    const second = runOnce(board);

    assert.equal(first.before, pin.sha256, 'firmware bytes are not the pinned build');
    assert.equal(first.before, first.after, 'emulator mutated the firmware file');
    assert.equal(second.before, second.after, 'second run mutated the firmware file');
    assert.equal(first.error, null);
    assert.equal(first.exitCode, 0, `runner failed: ${first.stderr.slice(-500)}`);
    assert.equal(first.stdout, second.stdout, 'step-budgeted execution is not deterministic');
    assert.ok(needleCount(first.stdout) > 0, `no ${NEEDLE} in captured serial output`);
    assert.equal(ev.telemetry.firmware.unchanged, true);

    const needles = JSON.parse(fs.readFileSync(ev.needlesPath, 'utf8'));
    assert.deepEqual(needles, { [NEEDLE]: true });
    const telemetry = JSON.parse(fs.readFileSync(ev.telemetryPath, 'utf8'));
    assert.equal(telemetry.level, 'L2');
    assert.equal(telemetry.needleCounts[NEEDLE], needleCount(fs.readFileSync(ev.serialPath, 'utf8')));
    assert.equal(fs.existsSync(ev.serialPath), true);
  });
}

test('QEMU system ARM has no RP2040 machine (why QEMU is not the runner)', (t) => {
  if (!fs.existsSync(QEMU)) return t.skip('qemu-system-arm not installed');
  const r = spawnSync(QEMU, ['-machine', 'help'], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /^\s*(raspberrypi-pico|pico2?|rp2040)\b/im);
});
