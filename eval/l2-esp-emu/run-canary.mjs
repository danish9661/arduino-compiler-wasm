#!/usr/bin/env node
// Real L2 execution canary for ESP32-C3/C6 using esp-emu (offline RISC-V
// emulator). This runs the *reference* merged firmware copied into this
// worktree; it is NOT evidence for a browser-built candidate and NOT L3.
// No token is used, requested or stored.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '../..');

export const NEEDLE = 'M0_ESP32_CANARY';
export const EVIDENCE_ROOT = path.join(HERE, 'evidence');
export const TARGETS = {
  esp32c3: {
    firmware: 'eval/wokwi/esp32-c3/sketch.ino.merged.bin',
    sha256: '4ed17e96f0cb8051a92da0b279a00d8a7d5a044820f24f76ee73e74ad4a8fda9',
  },
  esp32c6: {
    firmware: 'eval/wokwi/esp32-c6/sketch.ino.merged.bin',
    sha256: '2177cd58a49cc26f673427fee23ab609245564ea9df876f67ef190a31b59ba9a',
  },
};

export function sha256File(p) {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

export function emulatorVersion() {
  const r = spawnSync('esp-emu', ['--version'], { encoding: 'utf8', timeout: 10000 });
  if (r.error) throw new Error(`esp-emu unavailable: ${r.error.message}`);
  const m = String(r.stdout || '').match(/esp-emu\s+(\S+)/);
  return m ? m[1] : 'unknown';
}

function capture(line, re, group = 1) {
  const m = line.match(re);
  return m ? m[group] : null;
}

function parseHostState(log) {
  const lines = String(log).split(/\r?\n/);
  const state = {
    firmwareBytes: null,
    rom: null,
    romBytes: null,
    bootSource: null,
    romSymbols: null,
    romInterceptions: null,
    cpuResetPc: null,
    cpuResetSp: null,
    networkBackend: null,
    gateway: null,
    hostfwdRules: null,
    wifiSoftAp: null,
    exitOnFound: false,
  };
  for (const line of lines) {
    const fwBytes = capture(line, /\[INFO\s+esp_emu\] Loaded firmware: (\d+) bytes/);
    if (fwBytes) state.firmwareBytes = Number(fwBytes);
    const rom = line.match(/\[INFO\s+esp_emu\] Loaded ROM ELF: <([^>]+)> \((\d+) bytes\)/);
    if (rom) { state.rom = rom[1]; state.romBytes = Number(rom[2]); }
    state.bootSource ??= capture(line, /\[INFO\s+esp_emu\] Booting from (.+)/);
    const syms = capture(line, /\[INFO\s+machine\] ROM ELF: (\d+) symbols loaded/);
    if (syms) state.romSymbols = Number(syms);
    const patched = capture(line, /\[INFO\s+machine\] ROM ELF loaded, (\d+) functions patched for interception/);
    if (patched) state.romInterceptions = Number(patched);
    const cpu = line.match(/\[INFO\s+machine\] CPU reset at ROM entry: PC=(0x[0-9a-fA-F]+), SP=(0x[0-9a-fA-F]+)/);
    if (cpu) { state.cpuResetPc = cpu[1]; state.cpuResetSp = cpu[2]; }
    const net = line.match(/\[INFO\s+net_user\] user-net: backend ready \(gateway ([\d.]+), (\d+) hostfwd rules\)/);
    if (net) {
      state.gateway = net[1];
      state.hostfwdRules = Number(net[2]);
    }
    state.networkBackend ??= capture(line, /\[INFO\s+esp_emu\] Network backend: (.+)/);
    state.wifiSoftAp ??= capture(line, /\[INFO\s+machine\] WiFi SoftAP: (.+)/);
    if (line.includes("Exit-on string 'M0_ESP32_CANARY' found")) state.exitOnFound = true;
  }
  return state;
}

export function runCanary(chip, { evidenceDir = path.join(EVIDENCE_ROOT, chip) } = {}) {
  const target = TARGETS[chip];
  if (!target) throw new Error(`no canary target for chip ${chip}`);
  const firmware = path.join(WORKTREE, target.firmware);
  if (!fs.existsSync(firmware)) throw new Error(`firmware fixture missing: ${firmware}`);
  const sha256Before = sha256File(firmware);
  if (sha256Before !== target.sha256) {
    throw new Error(`firmware fixture drift for ${chip}: ${sha256Before} != ${target.sha256}`);
  }

  fs.rmSync(evidenceDir, { recursive: true, force: true });
  fs.mkdirSync(evidenceDir, { recursive: true });

  const args = [
    '--chip', chip,
    '--firmware', firmware,
    '--timeout', '10s',
    '--exit-on', NEEDLE,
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

  fs.writeFileSync(path.join(evidenceDir, 'serial.txt'), serial);
  fs.writeFileSync(path.join(evidenceDir, 'emulator.log'), emulatorLog);
  fs.writeFileSync(path.join(evidenceDir, 'needles.json'),
    JSON.stringify({ [NEEDLE]: needleCount > 0 }, null, 2) + '\n');

  const telemetry = {
    schema: 1,
    level: 'L2-simulator',
    physicalHardware: false,
    claim: 'reference firmware executed in esp-emu; NOT a browser-built candidate and NOT L3',
    runner: `esp-emu ${emulatorVersion()}`,
    chip,
    firmware: target.firmware,
    firmwareBytes: fs.statSync(firmware).size,
    sha256Before,
    sha256After,
    exitStatus,
    needle: NEEDLE,
    needleCount,
    args: ['--chip', chip, '--firmware', '<fixture>', '--timeout', '10s', '--exit-on', NEEDLE, '--log-color', 'never'],
    capture: { serial: 'serial.txt (UART stdout)', emulatorLog: 'emulator.log (stderr INFO)' },
    host: parseHostState(emulatorLog),
  };
  fs.writeFileSync(path.join(evidenceDir, 'telemetry.json'),
    JSON.stringify(telemetry, null, 2) + '\n');

  return { chip, evidenceDir, exitStatus, needleCount, sha256Before, sha256After, telemetry };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let failed = false;
  for (const chip of Object.keys(TARGETS)) {
    const r = runCanary(chip);
    const ok = r.exitStatus === 0 && r.needleCount > 0 && r.sha256Before === r.sha256After;
    console.log(`${chip}: exit=${r.exitStatus} needle=${r.needleCount} sha=${r.sha256Before.slice(0, 12)} -> ${r.sha256After.slice(0, 12)} ${ok ? 'PASS (reference firmware)' : 'FAIL'}`);
    if (!ok) failed = true;
  }
  process.exitCode = failed ? 1 : 0;
}
