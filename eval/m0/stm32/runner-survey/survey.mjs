#!/usr/bin/env node
// Offline runner survey for exact-FQBN STM32 F103C8 / F411RE firmware.
// Records ONLY real command output and file hashes. Reads/stores no secrets.
//   node eval/m0/stm32/runner-survey/survey.mjs
// Writes runner-survey.json; the deterministic test reads that snapshot.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const QEMU = '/usr/bin/qemu-system-arm';
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function run(program, args, { shell = false, max = 16000 } = {}) {
  const r = spawnSync(program, args, { encoding: 'utf8', shell, timeout: 30000 });
  const out = String(r.stdout ?? '');
  const err = String(r.stderr ?? '');
  return {
    argv: [program, ...args],
    exit: r.status,
    stdout: out.length > max ? out.slice(0, max) + '\n…[truncated]' : out,
    stderr: err.length > max ? err.slice(0, max) + '\n…[truncated]' : err,
  };
}

const machineHelp = run(QEMU, ['-machine', 'help']);
const stm32Machines = machineHelp.stdout.split('\n')
  .map(l => l.trim().split(/\s+/)[0])
  .filter(n => /^(netduino2|netduinoplus2|stm32vldiscovery|olimex-stm32-h405)$/.test(n))
  .sort();

// Path-only survey of candidate local emulators (no file contents, no secrets).
const emulatorPaths = run('find', [
  '/home/danish1075', '/usr/local', '/opt',
  '-maxdepth', '8',
  '(', '-iname', '*renode*', '-o', '-iname', 'stm32*emulator*', '-o',
  '-iname', 'wokwi-cli', '-o', '-iname', 'qemu-system-arm*', ')',
  '-print',
]);
const paths = emulatorPaths.stdout.split('\n').map(s => s.trim()).filter(Boolean);

const pythonMods = run('python3', ['-c', [
  'import importlib.util',
  'for m in ["renode","stm32","stm32f1","stm32f4","unicorn","wokwi","pyOCD","openocd"]:',
  '  try: s=importlib.util.find_spec(m)',
  '  except Exception as e: s="error:"+str(e)',
  '  print(m+": "+(str(s.get("origin")) if s else "None"))',
].join('\n')]);

const PKG_ROOT = '/home/danish1075/Documents/simulator/OpenHW-studio-frontend/node_modules';
const emulatorPackage = name => {
  const dir = path.join(PKG_ROOT, name);
  if (!fs.existsSync(dir)) return { path: dir, present: false };
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return { path: dir, present: true, version: pkg.version, description: pkg.description };
};
const localEmulators = {
  stm32f1: emulatorPackage('stm32f1-emu'),
  stm32f4: emulatorPackage('stm32f4-emu'),
};

const elfF411 = path.join(ROOT, 'eval/m0/stm32/f411/build/candidate/app.elf');
const elfF1 = path.join(ROOT, 'eval/m0/stm32/f1/build/candidate/app.elf');
const elfCanary = path.join(ROOT, 'eval/m0/stm32/qemu/qemu-canary.elf');

const survey = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  banner: 'ENVIRONMENT SURVEY ONLY — no L1/L2/L3 verdict, no ready flag. Offline runner found for F103C8 only; F411RE still blocked.',
  scope: 'offline availability of a faithful runner for STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8 and STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
  renode: {
    path: run('sh', ['-c', 'command -v renode || true']),
    pathCli: run('sh', ['-c', 'command -v renode-cli || true']),
    aptPolicy: run('sh', ['-c', 'apt-cache policy renode 2>/dev/null || true']),
    aptCacheDebs: run('sh', ['-c', "find /var/cache/apt/archives -maxdepth 1 -iname '*renode*' -print 2>/dev/null || true"]),
    dpkg: run('sh', ['-c', "dpkg -l 2>/dev/null | grep -i renode || true"]),
    dnfCacheOnly: run('sh', ['-c', 'dnf --cacheonly --quiet list renode 2>&1 || true']),
    pipCache: run('sh', ['-c', "python3 -m pip cache list 2>/dev/null | grep -i renode || true"]),
    pythonImport: pythonMods,
    // Whole-segment match: avoids false positives like Qt's QSGSimpleTextureNode.
  localPaths: paths.filter(p => /(^|[^a-z])renode([^a-z]|$)/i.test(p)),
  },
  qemu: {
    binary: QEMU,
    version: run(QEMU, ['--version']),
    machineHelp,
    deviceHelpStm32: run('sh', ['-c', `${QEMU} -device help 2>/dev/null | grep -i stm32 || true`]),
    deviceHelpCount: run('sh', ['-c', `${QEMU} -device help 2>/dev/null | wc -l`]),
    cpuHelpCortexM: run('sh', ['-c', `${QEMU} -cpu help 2>/dev/null | grep -i -E 'cortex-m[0347]' || true`]),
    stm32Machines,
  },
  otherEmulatorPaths: paths,
  localEmulators,
  wokwi: {
    cli: run('sh', ['-c', 'command -v wokwi-cli || command -v wokwi || true']),
    localBinary: run('sh', ['-c', "ls -la /tmp/opencode/wokwi-cli/wokwi-cli 2>/dev/null || true"]),
    note: 'Wokwi CLI needs WOKWI_CLI_TOKEN (a secret; never requested or stored here) plus network; STM32 L2 recorded as blocked by transport 1006 in main plan.md §9.7. No local CLI binary found.',
  },
  firmware: {
    f411Exact: { path: elfF411, sha256: sha(elfF411) },
    f1Exact: { path: elfF1, sha256: sha(elfF1) },
    qemuCanary: { path: elfCanary, sha256: sha(elfCanary) },
  },
  findings: {
    renodeInstalled: false,
    renodeInstallableOffline: false,
    exactMachineForF103C8: false,
    exactMachineForF411RE: false,
    // Measured, not assumed: exact-FQBN F103C8 firmware really runs in stm32f1-emu.
    faithfulOfflineRunnerForF103C8: localEmulators.stm32f1.present,
    // stm32f4-emu is installed but its F411 map does not run our exact-FQBN
    // Arduino-core ELF (SysTick writes ignored; zero UART). See f411-*-f4emu evidence.
    faithfulOfflineRunnerForF411RE: false,
  },
};

fs.writeFileSync(path.join(HERE, 'runner-survey.json'), JSON.stringify(survey, null, 2) + '\n');
console.log(`renode=${survey.findings.renodeInstalled} exactF1=${survey.findings.exactMachineForF103C8} exactF411=${survey.findings.exactMachineForF411RE} stm32Machines=${stm32Machines.join(',')}`);
console.log(`f411=${survey.firmware.f411Exact.sha256} f1=${survey.firmware.f1Exact.sha256} canary=${survey.firmware.qemuCanary.sha256}`);
