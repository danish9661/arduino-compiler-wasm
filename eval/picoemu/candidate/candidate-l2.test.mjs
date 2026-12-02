// Deterministic L2 test for the REAL browser-built candidate artifacts.
//
//   node --test eval/picoemu/candidate/candidate-l2.test.mjs
//
// The ELF/UF2 files here were downloaded from the live browser UI with
// browser-build.cjs; this test only runs them through the native picoemu
// binary with a fixed instruction budget and captures raw stdout as evidence.
// No frontend edits, no network, no token, no hardware, no fabricated needle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = '/home/danish1075/Documents/rp2350/Pico-emu/picoemu';
const NEEDLES_FILE = path.resolve(HERE, '../../fixtures/needles.json');
const NEEDLE = 'PICOSWEEP_TICK';
const STEPS = 10_000_000;
const CLOCK_MHZ = 125;
const BOARDS = {
  pico: {
    fqbn: 'rp2040:rp2040:rpipico', arch: 'm0+',
    elf: 'f2489eb1f9d2fa2e4551f101d0d4a82d7848a5a86109f36939a69306436a339c',
    uf2: 'ed93f20c68dfdfaecc39c872666605565c325ae39c9bed49aeabf627cf371da7',
  },
  pico2: {
    fqbn: 'rp2040:rp2040:rpipico2', arch: 'm33',
    elf: 'c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641',
    uf2: 'bc1492d667fe6b8176d1b33e7b0976a14c18bee91fef7ed3bcb1ab24cbcca87f',
  },
};

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const needleCount = (stdout) => stdout.split(/\r?\n/).filter((l) => l.trim() === NEEDLE).length;

function runOnce(board) {
  const pin = BOARDS[board];
  const fw = path.join(HERE, board, `${board}.elf`);
  assert.ok(fs.existsSync(RUNNER), `native picoemu missing: ${RUNNER}`);
  assert.ok(fs.existsSync(fw), `browser-built ELF missing: ${fw}`);
  const before = sha256(fs.readFileSync(fw));
  const args = [fw, '-clock', String(CLOCK_MHZ), '-max-steps', String(STEPS), '-arch', pin.arch];
  const r = spawnSync(RUNNER, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  const after = sha256(fs.readFileSync(fw));
  return { stdout: r.stdout || '', stderr: r.stderr || '', error: r.error?.message || null,
    exitCode: r.status, before, after, args, arch: pin.arch };
}

test('needle is the real fixture token and the recorded sketch is byte-identical', () => {
  const fixture = JSON.parse(fs.readFileSync(NEEDLES_FILE, 'utf8'));
  assert.ok(fixture.quotedTokens.includes(NEEDLE));
  assert.ok(fixture.familyOverrides.rp2040.blink.includes(NEEDLE));
  const source = fs.readFileSync(path.join(HERE, 'sketch.ino'));
  for (const board of Object.keys(BOARDS)) {
    const report = JSON.parse(fs.readFileSync(path.join(HERE, board, 'browser-build.json'), 'utf8'));
    assert.equal(report.sourceSha256, sha256(source), `${board}: recorded sketch source differs`);
  }
});

for (const [board, pin] of Object.entries(BOARDS)) {
  test(`${board}: browser-built artifact runs in picoemu and captures ${NEEDLE}`, () => {
    const dir = path.join(HERE, board);
    const report = JSON.parse(fs.readFileSync(path.join(dir, 'browser-build.json'), 'utf8'));
    assert.equal(report.ok, true);
    assert.equal(report.fqbn, pin.fqbn);
    assert.equal(report.elfSha256, pin.elf, `${board}: browser UI artifact hash differs`);
    assert.equal(report.artifact.sha256, pin.elf);
    assert.equal(sha256(fs.readFileSync(path.join(dir, `${board}.elf`))), pin.elf);
    assert.equal(sha256(fs.readFileSync(path.join(dir, `${board}.uf2`))), pin.uf2);

    const first = runOnce(board);
    const serialPath = path.join(dir, 'serial.txt');
    const telemetryPath = path.join(dir, 'telemetry.json');
    const needlesPath = path.join(dir, 'needles.json');
    const stderrPath = path.join(dir, 'runner.stderr.log');
    fs.writeFileSync(serialPath, first.stdout);
    fs.writeFileSync(stderrPath, first.stderr);
    const needles = { [NEEDLE]: needleCount(first.stdout) > 0 };
    fs.writeFileSync(needlesPath, JSON.stringify(needles, null, 2) + '\n');
    fs.writeFileSync(telemetryPath, JSON.stringify({
      level: 'L2',
      kind: 'simulator execution of browser-built candidate (native picoemu, not hardware)',
      board, fqbn: pin.fqbn, arch: pin.arch,
      sketch: { path: path.join(HERE, 'sketch.ino'), sha256: sha256(fs.readFileSync(path.join(HERE, 'sketch.ino'))) },
      browserArtifact: {
        elf: path.join(dir, `${board}.elf`), sha256: first.before,
        uiReportedSha256: report.artifact.sha256,
        uf2: path.join(dir, `${board}.uf2`), uf2Sha256: pin.uf2,
      },
      runner: { path: RUNNER, sha256: sha256(fs.readFileSync(RUNNER)) },
      invocation: [RUNNER, ...first.args.slice(1)],
      clockMHz: CLOCK_MHZ, maxSteps: STEPS, exitCode: first.exitCode, spawnError: first.error,
      firmware: { sha256Before: first.before, sha256After: first.after, unchanged: first.before === first.after },
      serial: { path: serialPath, bytes: Buffer.byteLength(first.stdout), sha256: sha256(first.stdout) },
      needleCounts: { [NEEDLE]: needleCount(first.stdout) },
      stderrLog: stderrPath,
      note: 'serial.txt is raw stdout of picoemu; needles.json is derived from it.',
    }, null, 2) + '\n');

    const second = runOnce(board);
    assert.equal(first.before, pin.elf);
    assert.equal(first.before, first.after, 'firmware mutated by emulator');
    assert.equal(second.before, second.after);
    assert.equal(first.error, null);
    assert.equal(first.exitCode, 0, `picoemu failed: ${first.stderr.slice(-500)}`);
    assert.equal(first.stdout, second.stdout, 'step-budgeted execution is not deterministic');
    assert.ok(needleCount(first.stdout) > 0, `no ${NEEDLE} in real serial transcript`);
    assert.deepEqual(JSON.parse(fs.readFileSync(needlesPath, 'utf8')), { [NEEDLE]: true });
    const telemetry = JSON.parse(fs.readFileSync(telemetryPath, 'utf8'));
    assert.equal(telemetry.browserArtifact.uiReportedSha256, pin.elf);
    assert.equal(telemetry.firmware.unchanged, true);
    assert.equal(fs.existsSync(serialPath), true);
  });
}
