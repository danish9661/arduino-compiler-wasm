// Deterministic survey/regression test for lane m0/stm32 (runner search).
//   node --test eval/m0/stm32/runner-survey/test-runner-survey.mjs
//
// Reads the recorded environment snapshot (survey.mjs) and freshly captured
// QEMU evidence. NO L1/L2/L3 verdict, no ready flag, no fabricated bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const read = p => fs.readFileSync(path.join(HERE, p), 'utf8');
const json = p => JSON.parse(read(p));
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const survey = json('runner-survey.json');
const blocker = json('../qemu/blocker.json');
const canaryBuild = json('../qemu/build.json');
const canary = json('evidence/canary/telemetry.json');
const f411 = json('evidence/f411-exact/telemetry.json');
const f1 = json('evidence/f1-exact/telemetry.json');

test('no Renode: not in PATH, no apt/dnf/pip/dpkg package, no local binary', () => {
  assert.deepEqual(survey.findings.renodeInstalled, false);
  assert.deepEqual(survey.findings.renodeInstallableOffline, false);
  assert.equal(survey.renode.path.stdout.trim(), '');
  assert.equal(survey.renode.pathCli.stdout.trim(), '');
  assert.equal(survey.renode.aptPolicy.stdout.trim(), '');
  assert.equal(survey.renode.aptCacheDebs.stdout.trim(), '');
  assert.equal(survey.renode.dpkg.stdout.trim(), '');
  assert.match(survey.renode.dnfCacheOnly.stdout, /No matching packages to list/);
  assert.equal(survey.renode.pipCache.stdout.trim(), '');
  assert.match(survey.renode.pythonImport.stdout, /renode: None/);
  assert.deepEqual(survey.renode.localPaths, []);
});

test('QEMU 10.1.5 offers only four STM32 machines, none is the exact FQBN', () => {
  assert.match(survey.qemu.version.stdout, /QEMU emulator version 10\.1\.5/);
  assert.deepEqual(survey.qemu.stm32Machines.sort(), [
    'netduino2', 'netduinoplus2', 'olimex-stm32-h405', 'stm32vldiscovery',
  ]);
  assert.equal(survey.findings.exactMachineForF103C8, false);
  assert.equal(survey.findings.exactMachineForF411RE, false);
  assert.equal(survey.qemu.deviceHelpStm32.stdout.trim(), '');
  assert.ok(!survey.qemu.machineHelp.stdout.match(/F103C8|F411RE/i));
  assert.match(survey.qemu.cpuHelpCortexM.stdout, /cortex-m4/);
});

test('local emulators: stm32f1-emu and stm32f4-emu present; Wokwi CLI absent', () => {
  assert.equal(survey.localEmulators.stm32f1.present, true);
  assert.equal(survey.localEmulators.stm32f1.version, '3.3.0');
  assert.equal(survey.localEmulators.stm32f4.present, true);
  assert.equal(survey.localEmulators.stm32f4.version, '1.6.0');
  assert.equal(survey.findings.faithfulOfflineRunnerForF103C8, true);
  assert.equal(survey.findings.faithfulOfflineRunnerForF411RE, false);
  assert.equal(survey.wokwi.cli.stdout.trim(), '');
  assert.equal(survey.wokwi.localBinary.stdout.trim(), '');
  assert.match(survey.wokwi.note, /No local CLI binary found/);
});

test('firmware hashes: exact FQBN ELFs differ from the QEMU-adapted canary', () => {
  const f411Path = path.join(ROOT, 'eval/m0/stm32/f411/build/candidate/app.elf');
  const f1Path = path.join(ROOT, 'eval/m0/stm32/f1/build/candidate/app.elf');
  const canaryPath = path.join(ROOT, 'eval/m0/stm32/qemu/qemu-canary.elf');
  assert.equal(sha(f411Path), survey.firmware.f411Exact.sha256);
  assert.equal(sha(f1Path), survey.firmware.f1Exact.sha256);
  assert.equal(sha(canaryPath), survey.firmware.qemuCanary.sha256);
  assert.equal(survey.firmware.f411Exact.sha256,
    'b97f6294e3f57acf80a22ab03349d6c8c1064ba1a5c798cab27d17e30303c0ba');
  assert.equal(survey.firmware.f1Exact.sha256,
    '3e9bf7a0f717b1179d236722e9246d5df5f7c69d7a7258a846cf8b76df01836c');
  assert.equal(survey.firmware.qemuCanary.sha256,
    '388d3dd2e88f9026b26cb5f15cd935798cc67631d9d932d2c13faf10b5ed8539');
  assert.notEqual(canaryBuild.elfSha256, survey.firmware.f411Exact.sha256);
  assert.match(canaryBuild.banner, /NOT the unmodified F411RE firmware/);
  assert.match(canaryBuild.banner, /NO L2 claim/);
});

test('captured needle: adapted canary prints F4SWEEP_TICK with unchanged SHA', () => {
  assert.equal(canary.machine, 'netduinoplus2');
  assert.equal(canary.kernelSha256Before, survey.firmware.qemuCanary.sha256);
  assert.equal(canary.kernelSha256After, survey.firmware.qemuCanary.sha256);
  assert.equal(canary.uartCapturedFrom, 'serial_hd(1)');
  const serial = read('evidence/canary/serial.txt');
  assert.match(serial, /F4SWEEP_TICK boot/);
  assert.match(serial, /F4SWEEP_TICK 1/);
  assert.deepEqual(json('evidence/canary/needles.json'), { F4SWEEP_TICK: true });
  // RCC ready bits (HSERDY 0x4 / PLLRDY 0x20) are absent even for the canary.
  const cr = Number(canary.peripheral.registers.RCC_CR);
  assert.equal(cr & 0x24, 0);
});

test('exact-FQBN ELFs print zero bytes on the closest machines; SHA unchanged', () => {
  for (const [t, shaKey, machine] of [
    [f411, survey.firmware.f411Exact.sha256, 'netduinoplus2'],
    [f1, survey.firmware.f1Exact.sha256, 'netduino2'],
  ]) {
    assert.equal(t.machine, machine);
    assert.equal(t.kernelSha256Before, shaKey);
    assert.equal(t.kernelSha256After, shaKey);
    assert.equal(t.uartCapturedFrom, null);
    assert.ok(t.uartChannels.every(c => c.bytes === 0));
    assert.deepEqual(json(`evidence/${t === f411 ? 'f411-exact' : 'f1-exact'}/needles.json`),
      { F4SWEEP_TICK: false });
  }
});

test('EXACT F103C8 firmware runs in stm32f1-emu: real UART, sha unchanged, two builds agree', () => {
  const cases = [
    ['f1-candidate-emu', '3e9bf7a0f717b1179d236722e9246d5df5f7c69d7a7258a846cf8b76df01836c'],
    ['f1-reference-emu', 'f525d38613e4bc86619a8e77dc7ac4362ad52ec7c6895369f157e6d744569713'],
  ];
  const transcripts = [];
  for (const [dir, expectedSha] of cases) {
    const t = json(`evidence/${dir}/telemetry.json`);
    assert.equal(t.runner, 'stm32f1-emu');
    assert.equal(t.runnerVersion, '3.3.0');
    assert.equal(t.chip, 'stm32f103c8');
    assert.equal(t.flashBytes, 0x10000);
    assert.equal(t.ramBytes, 0x5000);
    assert.equal(t.firmwareSha256Before, expectedSha);
    assert.equal(t.firmwareSha256After, expectedSha);
    assert.equal(t.firmwareUnchanged, true);
    assert.deepEqual(t.uartCapturedFrom, ['usart1']);
    const serial = read(`evidence/${dir}/serial.txt`);
    for (const token of ['F1SWEEP_TICK boot', 'F1SWEEP_TICK 1', 'F1SWEEP_TICK 2',
      'F1SWEEP_TICK 3', 'F1SWEEP_TICK 4']) assert.ok(serial.includes(token), token);
    // Exact fixture vocabulary for STM32 blink is F4SWEEP_TICK: correctly false here.
    assert.deepEqual(json(`evidence/${dir}/needles.json`), { F4SWEEP_TICK: false });
    transcripts.push(serial);
    assert.equal(sha(path.join(ROOT, dir === 'f1-candidate-emu'
      ? 'eval/m0/stm32/f1/build/candidate/app.elf'
      : 'eval/m0/stm32/f1/build/reference/sketch.ino.elf')), expectedSha);
  }
  assert.equal(transcripts[0], transcripts[1], 'clang candidate and GCC reference transcripts differ');
});

test('EXACT F411RE firmware does not run in stm32f4-emu: zero UART, sha unchanged', () => {
  for (const [dir, expectedSha] of [
    ['f411-candidate-f4emu', 'b97f6294e3f57acf80a22ab03349d6c8c1064ba1a5c798cab27d17e30303c0ba'],
    ['f411-reference-f4emu', '6561d9c7427c949c6999ebb3944769c8ae6bacf90adca0916aca34467f3f4c21'],
  ]) {
    const t = json(`evidence/${dir}/telemetry.json`);
    assert.equal(t.runner, 'stm32f4-emu');
    assert.equal(t.chip, 'stm32f411');
    assert.equal(t.flashBytes, 524288);
    assert.equal(t.ramBytes, 131072);
    assert.equal(t.firmwareSha256Before, expectedSha);
    assert.equal(t.firmwareSha256After, expectedSha);
    assert.equal(t.firmwareUnchanged, true);
    assert.equal(t.uartBytes, 0);
    assert.equal(read(`evidence/${dir}/serial.txt`), '');
    assert.deepEqual(json(`evidence/${dir}/needles.json`), { F4SWEEP_TICK: false });
    assert.match(t.observed, /SysTick CSR @0xE000E010 reads 0/);
  }
});

test('honesty banners remain: BLOCKED, no L2/L3/ready; real adapter has no STM32 runner', async () => {
  assert.equal(blocker.verdict, 'BLOCKED');
  assert.equal(blocker.l2Claim, false);
  assert.equal(blocker.l3Claim, false);
  assert.equal(blocker.ready, false);
  // Main's adapter may support other families; it must still refuse STM32.
  const engine = await import(pathToFileURL(
    '/home/danish1075/Pictures/wasm-compiler/eval/adapters/engine.mjs').href);
  assert.ok(!Object.keys(engine.RUNNERS).some(k => k.startsWith('stm32/')));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stm32-runner-survey-'));
  for (const [board, elf] of [
    ['NUCLEO_F411RE', path.join(ROOT, 'eval/m0/stm32/f411/build/candidate/app.elf')],
    ['BLUEPILL_F103C8', path.join(ROOT, 'eval/m0/stm32/f1/build/candidate/app.elf')],
  ]) {
    await assert.rejects(
      () => engine.runInEngine({ artifactPath: elf, family: 'stm32', board, workDir }),
      /no real offline runner for stm32\//);
  }
});
