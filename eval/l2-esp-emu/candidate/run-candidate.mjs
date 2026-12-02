#!/usr/bin/env node
// L2 execution of the REAL browser-built candidate merged.bin via esp-emu.
// Evidence goes to candidate/<chip>/{serial.txt,emulator.log,telemetry.json,needles.json}.
// This is L2 simulator evidence for a browser artifact; NOT L3 and NOT ready.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const NEEDLE = 'M0_ESP32_CANARY';
const META = JSON.parse(fs.readFileSync(path.join(HERE, 'build-metadata.json'), 'utf8'));
export const sha256File = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

export function emulatorVersion() {
  const r = spawnSync('esp-emu', ['--version'], { encoding: 'utf8', timeout: 10000 });
  if (r.error) throw new Error(`esp-emu unavailable: ${r.error.message}`);
  return String(r.stdout || '').match(/esp-emu\s+(\S+)/)?.[1] || 'unknown';
}

function hostState(log) {
  const out = {};
  for (const line of String(log).split(/\r?\n/)) {
    const rom = line.match(/\[INFO\s+esp_emu\] Loaded ROM ELF: <([^>]+)> \((\d+) bytes\)/);
    if (rom) { out.rom = rom[1]; out.romBytes = Number(rom[2]); }
    if (/\[INFO\s+esp_emu\] Booting from real ROM reset vector/.test(line)) out.boot = 'real ROM reset vector';
    const cpu = line.match(/\[INFO\s+machine\] CPU reset at ROM entry: PC=(0x[0-9a-fA-F]+), SP=(0x[0-9a-fA-F]+)/);
    if (cpu) { out.resetPc = cpu[1]; out.resetSp = cpu[2]; }
    const net = line.match(/\[INFO\s+net_user\] user-net: backend ready \(gateway ([\d.]+), (\d+) hostfwd rules\)/);
    if (net) { out.gateway = net[1]; out.hostfwdRules = Number(net[2]); }
    const backend = line.match(/\[INFO\s+esp_emu\] Network backend: (.+)/);
    if (backend) out.networkBackend = backend[1];
    if (line.includes(`Exit-on string '${NEEDLE}' found`)) out.exitOnFound = true;
  }
  return out;
}

export function runCandidate(chip) {
  const board = META.boards[chip];
  if (!board) throw new Error(`no browser build metadata for ${chip}`);
  const firmware = path.join(HERE, chip, 'merged.bin');
  if (!fs.existsSync(firmware)) throw new Error(`browser-built firmware missing: ${firmware}`);
  const sha256Before = sha256File(firmware);
  if (sha256Before !== board.merged.sha256) {
    throw new Error(`${chip}: firmware drift ${sha256Before} != ${board.merged.sha256}`);
  }

  const args = [
    '--chip', chip,
    '--firmware', firmware,
    '--exit-on', NEEDLE,
    '--timeout', '10s',
    '--log-color', 'never',
  ];
  const r = spawnSync('esp-emu', args, {
    encoding: 'utf8',
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, RUST_LOG: 'info', NO_COLOR: '1' },
  });
  if (r.error) throw new Error(`esp-emu could not run: ${r.error.message}`);
  const sha256After = sha256File(firmware);
  const serial = String(r.stdout || '');
  const emulatorLog = String(r.stderr || '');
  const needleCount = serial.split(NEEDLE).length - 1;
  const exitStatus = r.status === null ? -1 : r.status;
  const found = needleCount > 0;

  fs.writeFileSync(path.join(HERE, chip, 'serial.txt'), serial);
  fs.writeFileSync(path.join(HERE, chip, 'emulator.log'), emulatorLog);
  fs.writeFileSync(path.join(HERE, chip, 'needles.json'),
    JSON.stringify({ [NEEDLE]: found }, null, 2) + '\n');

  const telemetry = {
    schema: 1,
    level: 'L2-simulator',
    physicalHardware: false,
    claim: 'browser-built candidate executed in esp-emu; NOT L3, NOT ready',
    runner: `esp-emu ${emulatorVersion()}`,
    chip,
    fqbn: board.fqbn,
    sourceSketch: {
      path: META.source.path,
      sha256: META.source.sha256,
      bytes: META.source.bytes,
    },
    artifact: {
      elf: { name: board.artifact.name, bytes: board.artifact.bytes, sha256: board.artifact.sha256, machine: board.artifact.machine },
      merged: { bytes: board.merged.bytes, sha256: board.merged.sha256, appBinSha256: board.merged.appBinSha256, placed: board.merged.placed },
      buildSteps: board.steps,
      builtBy: `real browser UI at ${META.base} via ${META.browser}`,
    },
    firmwareBytes: fs.statSync(firmware).size,
    sha256Before,
    sha256After,
    exitStatus,
    needle: NEEDLE,
    needleCount,
    args: ['--chip', chip, '--firmware', '<browser-built merged.bin>', '--exit-on', NEEDLE, '--timeout', '10s', '--log-color', 'never'],
    capture: { serial: 'serial.txt (UART stdout)', emulatorLog: 'emulator.log (stderr INFO)' },
    host: hostState(emulatorLog),
  };
  fs.writeFileSync(path.join(HERE, chip, 'telemetry.json'), JSON.stringify(telemetry, null, 2) + '\n');
  return { chip, needleCount, found, exitStatus, sha256Before, sha256After, telemetry };
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  let failed = false;
  for (const chip of Object.keys(META.boards)) {
    const r = runCandidate(chip);
    const ok = r.found && r.exitStatus === 0 && r.sha256Before === r.sha256After;
    console.log(`${chip}: needle=${r.needleCount} exit=${r.exitStatus} sha=${r.sha256Before.slice(0, 12)} -> ${r.sha256After.slice(0, 12)} ${ok ? 'L2 PASS (browser-built)' : 'FAIL'}`);
    if (!ok) failed = true;
  }
  process.exitCode = failed ? 1 : 0;
}
