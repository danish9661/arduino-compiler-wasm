#!/usr/bin/env node
// Real L2-style execution of EXACT-FQBN F103C8 firmware in the locally installed
// stm32f1-emu (v3.3.0, Rust CPU + peripherals in WASM, offline, no token).
// Writes only measured evidence: exact UART bytes, sha256 before/after, telemetry,
// and needles from the exact read-only fixture vocabulary. No verdict, no ready.
//
//   node eval/m0/stm32/runner-survey/stm32f1-run.mjs \
//     --elf <firmware.elf> --out <evidence dir> [--max 300000000]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ENGINE_DIR = '/home/danish1075/Documents/simulator/OpenHW-studio-frontend/node_modules/stm32f1-emu';
const ENGINE_PKG = path.join(ENGINE_DIR, 'pkg');
const NEEDLES = '/home/danish1075/Pictures/wasm-compiler/eval/fixtures/needles.json';
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function args() {
  const a = process.argv.slice(2), o = { max: 300000000, batch: 2000000 };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--elf') o.elf = path.resolve(a[++i]);
    else if (a[i] === '--out') o.out = path.resolve(a[++i]);
    else if (a[i] === '--max') o.max = Number(a[++i]);
    else if (a[i] === '--batch') o.batch = Number(a[++i]);
    else throw new Error(`unknown arg ${a[i]}`);
  }
  if (!o.elf || !o.out) throw new Error('--elf and --out required');
  return o;
}

async function main() {
  const o = args();
  const { STM32F1 } = await import(pathToFileURL(path.join(ENGINE_PKG, 'stm32f1.js')).href);
  const version = JSON.parse(fs.readFileSync(path.join(ENGINE_DIR, 'package.json'), 'utf8')).version;
  const fixture = JSON.parse(fs.readFileSync(NEEDLES, 'utf8'));
  const bytes = fs.readFileSync(o.elf);
  const before = sha(o.elf);
  fs.mkdirSync(o.out, { recursive: true });

  const uart = { 1: [], 2: [], 3: [] };
  const mcu = await STM32F1.fromELF(new Uint8Array(bytes), {
    chip: 'stm32f103c8', flash_size: 0x10000, ram_size: 0x5000,
  });
  for (const n of [1, 2, 3]) mcu.usart[n].onData = b => uart[n].push(b & 0xff);

  const started = Date.now();
  // STM32F1.execute() returns the engine's CUMULATIVE instCount, not a delta:
  // call it once for the whole budget (it already drains events per 20K batch).
  const r = await mcu.execute(o.max);
  const instructions = r.instCount ?? 0;
  const stopped = !!r.stopped;
  const elapsedMs = Date.now() - started;
  const channels = Object.fromEntries(Object.entries(uart).map(([n, arr]) =>
    [`usart${n}`, { bytes: arr.length, text: Buffer.from(arr).toString('utf8') }]));
  const serial = Buffer.from([...uart[1], ...uart[2], ...uart[3]]);
  fs.writeFileSync(path.join(o.out, 'serial.txt'), serial);

  const needles = {};
  for (const token of fixture.quotedTokens) {
    if (!fixture.familyOverrides?.stm32?.blink?.includes(token)) continue;
    needles[token] = serial.includes(Buffer.from(token));
  }
  fs.writeFileSync(path.join(o.out, 'needles.json'), JSON.stringify(needles, null, 2) + '\n');

  const after = sha(o.elf);
  const telemetry = {
    schema: 1,
    kind: 'real simulator execution (offline stm32f1-emu), not hardware',
    runner: 'stm32f1-emu',
    runnerVersion: version,
    runnerPackage: ENGINE_DIR,
    engineWasm: path.join(ENGINE_PKG, 'stm32_bluepill_wasm_bg.wasm'),
    engineWasmSha256: sha(path.join(ENGINE_PKG, 'stm32_bluepill_wasm_bg.wasm')),
    chip: 'stm32f103c8', flashBytes: 0x10000, ramBytes: 0x5000,
    firmware: path.basename(o.elf),
    firmwareSha256Before: before,
    firmwareSha256After: after,
    firmwareUnchanged: before === after,
    instructionBudget: o.max,
    instructionsExecuted: instructions,
    stoppedEarly: stopped,
    elapsedMs,
    uartChannels: Object.fromEntries(Object.entries(channels).map(([k, v]) => [k, v.bytes])),
    uartCapturedFrom: Object.entries(channels).filter(([, v]) => v.bytes > 0).map(([k]) => k),
    observedUapprovedTokens: Object.entries(channels)
      .filter(([, v]) => v.text.includes('F1SWEEP_TICK'))
      .map(([k]) => `${k}:F1SWEEP_TICK (not in exact fixture vocabulary)`),
    banner: 'NO L1/L2/L3 verdict and NO ready flag is emitted by this driver',
  };
  fs.writeFileSync(path.join(o.out, 'telemetry.json'), JSON.stringify(telemetry, null, 2) + '\n');
  for (const [n, ch] of Object.entries(channels)) {
    if (ch.bytes) fs.writeFileSync(path.join(o.out, `uart${n}.txt`), ch.text);
  }
  mcu.close();
  console.log(`${path.basename(o.elf)}: ${serial.length} UART bytes, ${instructions} inst, sha ${before} unchanged=${before === after} needles=${JSON.stringify(needles)}`);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
