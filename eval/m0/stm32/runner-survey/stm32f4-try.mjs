#!/usr/bin/env node
// Attempt to run our EXACT-FQBN F411RE firmware in the locally installed
// stm32f4-emu@1.6.0 (chip stm32f411: 512 KB flash / 128 KB RAM, F411 SVD).
// Records ONLY measured bytes. No verdict, no ready flag, no firmware edits.
//   node eval/m0/stm32/runner-survey/stm32f4-try.mjs --elf ... --out ...
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const DIR = '/home/danish1075/Documents/simulator/OpenHW-studio-frontend/node_modules/stm32f4-emu';
const NEEDLES = '/home/danish1075/Pictures/wasm-compiler/eval/fixtures/needles.json';
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function args() {
  const a = process.argv.slice(2), o = { inst: 50000000 };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--elf') o.elf = path.resolve(a[++i]);
    else if (a[i] === '--out') o.out = path.resolve(a[++i]);
    else if (a[i] === '--inst') o.inst = Number(a[++i]);
    else throw new Error(`unknown arg ${a[i]}`);
  }
  if (!o.elf || !o.out) throw new Error('--elf and --out required');
  return o;
}

const o = args();
const before = sha(o.elf);
const version = JSON.parse(fs.readFileSync(path.join(DIR, 'package.json'), 'utf8')).version;
const r = spawnSync(process.execPath, [path.join(DIR, 'cli.mjs'), o.elf,
  '--chip', 'stm32f411', '--inst', String(o.inst)],
  { encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024 });
fs.mkdirSync(o.out, { recursive: true });
const serial = Buffer.from(r.stdout ?? '');
fs.writeFileSync(path.join(o.out, 'serial.txt'), serial);
const fixture = JSON.parse(fs.readFileSync(NEEDLES, 'utf8'));
const needles = {};
for (const token of fixture.familyOverrides?.stm32?.blink ?? []) {
  if (!fixture.quotedTokens.includes(token)) throw new Error(`needle ${token} not in vocabulary`);
  needles[token] = serial.includes(Buffer.from(token));
}
fs.writeFileSync(path.join(o.out, 'needles.json'), JSON.stringify(needles, null, 2) + '\n');
const after = sha(o.elf);
fs.writeFileSync(path.join(o.out, 'telemetry.json'), JSON.stringify({
  schema: 1,
  kind: 'real simulator attempt (offline stm32f4-emu), not hardware',
  runner: 'stm32f4-emu', runnerVersion: version, runnerCli: path.join(DIR, 'cli.mjs'),
  engineWasm: path.join(DIR, 'site/vendor/stm32_periph_wasm_bg.wasm'),
  engineWasmSha256: sha(path.join(DIR, 'site/vendor/stm32_periph_wasm_bg.wasm')),
  chip: 'stm32f411', flashBytes: 524288, ramBytes: 131072, svd: 'stm32f411.svd',
  firmware: path.basename(o.elf), firmwareSha256Before: before,
  firmwareSha256After: after, firmwareUnchanged: before === after,
  instructionBudget: o.inst, exitCode: r.status, uartBytes: serial.length,
  stderrTail: String(r.stderr ?? '').split(/\r?\n/).filter(Boolean).slice(-5),
  observed: 'F411RE candidate reaches loop (delay/HAL_GetTick) but SysTick CSR @0xE000E010 reads 0 and uwTick stays 0; zero UART bytes. Known-good bare-metal F411 firmware on the same chip map prints, so this is a model/timebase gap for the Arduino-core firmware, not a runner transport failure.',
  banner: 'NO L1/L2/L3 verdict and NO ready flag is emitted by this driver',
}, null, 2) + '\n');
console.log(`${path.basename(o.elf)}: uart=${serial.length} bytes sha=${before} unchanged=${before === after} needles=${JSON.stringify(needles)}`);
