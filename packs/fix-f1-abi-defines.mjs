#!/usr/bin/env node
// STM32F1 plan repair: the pinned GCC maps int32_t/uint32_t to long types on
// ARM, while clang maps them to int. F411's plan already carries the ABI
// defines harvested from the pinned GCC; the F1 plan was missing them, so the
// skетch object mangled Adafruit_SSD1306's constructor differently from the
// real GCC library objects. Harvest the macros from the same pinned GCC
// (values are NEVER hard-coded here), mirror F411's `abiDefines` key, and add
// them to the sketch step's argv. flagsHash is computed from defines+abiFlags
// only, so it is unchanged. No upstream edit, no invented flag values.
//
//   node packs/fix-f1-abi-defines.mjs <pack.tar.br>

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  sha256, serializePack, deserializePack, verifyPackBuffer, planBytes,
} from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const PACK = process.argv[2] || 'dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-GenF1-pnum=BLUEPILL_F103C8/5509950b606e/pack.tar.br';
const GCC = '/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/bin/arm-none-eabi-gcc';

const macros = {};
for (const line of execFileSync(GCC, ['-dM', '-E', '-'], { input: '', encoding: 'utf8' }).split('\n')) {
  const m = /^#define\s+(__INT32_TYPE__|__UINT32_TYPE__)\s+(.+)$/.exec(line.trim());
  if (m) macros[m[1]] = m[2].trim();
}
if (!macros.__INT32_TYPE__ || !macros.__UINT32_TYPE__) throw new Error('pinned GCC ABI macros not found');
const abiDefines = [
  `-D__INT32_TYPE__=${macros.__INT32_TYPE__}`,
  `-D__UINT32_TYPE__=${macros.__UINT32_TYPE__}`,
];
console.log('harvested from pinned GCC:', abiDefines.join(' | '));

const bytes = fs.readFileSync(PACK);
const f = deserializePack(bytes);
if (Array.isArray(f.plan.abiDefines) && f.plan.abiDefines.length) {
  console.log('pack already carries abiDefines; unchanged');
  process.exit(0);
}
const plan = { ...f.plan, abiDefines };
plan.steps = f.plan.steps.map((s) => {
  if (s.id !== 'sketch' || !Array.isArray(s.argv)) return s;
  const at = s.argv.indexOf('-c');
  const argv = [...s.argv];
  argv.splice(at + 1, 0, ...abiDefines);
  return { ...s, argv };
});
const meta = { ...f.meta, files: { ...f.meta.files } };
delete meta.files['meta.json']; // self-referential: never store its own hash
meta.files['plan.json'] = sha256(planBytes(plan));
const buf = serializePack({ meta, plan, files: f.files });
const v = verifyPackBuffer(buf, { expectedFlagsHash: f.meta.flagsHash });
if (!v.ok) throw new Error(`repaired pack failed verification: ${v.errors.join('; ')}`);
if (deserializePack(buf).meta.flagsHash !== f.meta.flagsHash) throw new Error('flagsHash changed');
fs.writeFileSync(PACK, buf);
console.log('repaired', PACK, buf.length, 'sha256', sha256(buf));
