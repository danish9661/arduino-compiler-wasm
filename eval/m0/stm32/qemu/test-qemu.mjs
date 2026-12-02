// Deterministic QEMU feasibility/regression test for lane m0/stm32.
// Run: node --test eval/m0/stm32/qemu/test-qemu.mjs
//
// It proves two things without fabricating anything:
//  1. the unmodified F411RE / F103C8 candidate ELFs produce ZERO serial bytes
//     on every installed QEMU machine that could plausibly match them;
//  2. a genuinely clang/lld-built QEMU-adapted canary (WEAK clock override,
//     NOT the FQBN firmware) does print the exact vocabulary needle and its
//     firmware SHA is unchanged by the run.
// No verdict, no L2 claim, no ready flag is written by this test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROBE = path.join(HERE, 'probe.mjs');
const NEEDLES = '/home/danish1075/Pictures/wasm-compiler/eval/fixtures/needles.json';
const ENGINE = '/home/danish1075/Pictures/wasm-compiler/eval/adapters/engine.mjs';
const F411 = path.resolve(HERE, '../f411/build/candidate/app.elf');
const F1 = path.resolve(HERE, '../f1/build/candidate/app.elf');
const CANARY = path.join(HERE, 'qemu-canary.elf');
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function probe(elf, machine, { seconds = 1, telemetry = false } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir ? os.tmpdir() : '/tmp', 'stm32-qemu-test-'));
  const args = [PROBE, '--elf', elf, '--machine', machine, '--out', out,
    '--seconds', String(seconds)];
  if (telemetry) args.push('--telemetry');
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, `probe failed for ${machine}: ${r.stdout}\n${r.stderr}`);
  return {
    out,
    serial: fs.readFileSync(path.join(out, 'serial.txt'), 'utf8'),
    needles: JSON.parse(fs.readFileSync(path.join(out, 'needles.json'), 'utf8')),
    telemetry: fs.existsSync(path.join(out, 'telemetry.json'))
      ? JSON.parse(fs.readFileSync(path.join(out, 'telemetry.json'), 'utf8')) : null,
  };
}

test('needle vocabulary is the exact fixture vocabulary', () => {
  const doc = JSON.parse(fs.readFileSync(NEEDLES, 'utf8'));
  const expected = doc.familyOverrides.stm32.blink;
  assert.deepEqual(expected, ['F4SWEEP_TICK']);
  assert.ok(expected.every(n => doc.quotedTokens.includes(n)));
  assert.ok(!doc.quotedTokens.includes('F1SWEEP_TICK')); // explicitly removed upstream
});

test('unmodified FQBN candidate ELFs never reach UART on installed QEMU machines', () => {
  const cases = [
    [F411, 'netduinoplus2'],
    [F411, 'olimex-stm32-h405'],
    [F1, 'netduino2'],
    [F1, 'stm32vldiscovery'],
  ];
  for (const [elf, machine] of cases) {
    const before = sha(elf);
    const r = probe(elf, machine, { seconds: 1 });
    assert.equal(r.serial, '', `${machine} unexpectedly printed ${JSON.stringify(r.serial)}`);
    assert.equal(sha(elf), before, `${machine} mutated the firmware file`);
    assert.equal(r.needles.F4SWEEP_TICK, false);
  }
});

test('QEMU-adapted canary (clang/lld, WEAK clock override) prints F4SWEEP_TICK; SHA unchanged', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, 'build.json'), 'utf8'));
  assert.equal(manifest.banner.includes('NO L2 claim'), true);
  assert.equal(sha(CANARY), manifest.elfSha256, 'checked-in canary does not match its build manifest');

  const r = probe(CANARY, 'netduinoplus2', { seconds: 2, telemetry: true });
  assert.match(r.serial, /F4SWEEP_TICK boot/);
  assert.match(r.serial, /F4SWEEP_TICK 1/);
  assert.deepEqual(r.needles, { F4SWEEP_TICK: true });
  assert.equal(r.telemetry.machine, 'netduinoplus2');
  assert.equal(r.telemetry.kernelSha256Before, manifest.elfSha256);
  assert.equal(r.telemetry.kernelSha256After, manifest.elfSha256);
  assert.equal(r.telemetry.kernelSha256Before, r.telemetry.kernelSha256After);
  assert.equal(sha(CANARY), manifest.elfSha256);
  assert.equal(r.telemetry.uartCapturedFrom, 'serial_hd(1)');
  // RCC_CR from QMP: HSEON|HSEBYP|HSION may be stored, but HSERDY/PLLRDY are absent.
  const cr = r.telemetry.peripheral?.registers?.RCC_CR || '';
  assert.ok(/0x[0-9a-f]+/i.test(cr), `no RCC_CR telemetry: ${cr}`);
});

test('main adapter stub still refuses L2 (read-only check)', async () => {
  const adapter = await import(pathToFileURL(ENGINE).href);
  assert.equal(adapter.ADAPTER_PRESENT, false);
  await assert.rejects(() => adapter.runInEngine({}), /EngineUnavailable/);
});

test('blocker evidence banner remains honest', () => {
  const b = JSON.parse(fs.readFileSync(path.join(HERE, 'blocker.json'), 'utf8'));
  assert.equal(b.verdict, 'BLOCKED');
  assert.equal(b.l2Claim, false);
  assert.equal(b.l3Claim, false);
  assert.equal(b.ready, false);
});
