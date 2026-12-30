#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// RP2040 plan repair: the pinned pqt-gcc maps int32_t/uint32_t to long types
// while clang maps them to int. The real GCC-built Adafruit SSD1306 objects
// therefore export a constructor mangled with `m` (unsigned long); a clang-
// compiled sketch mangles it with `j` (unsigned int) unless these macros are
// overridden. Harvest the values from the EXACT pinned pqt-gcc (never hard-
// coded here) and add them to each plan's sketch step, mirroring the STM32
// F411 lane. flagsHash covers only defines+abiFlags, so it stays unchanged.
//
//   node packs/fix-rp2040-abi-defines.mjs <root>   # root = main or worktree
// Patches both full core packs and their pruned companions.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  sha256, serializePack, deserializePack, verifyPackBuffer, planBytes,
} from './pack-format.mjs';

const ROOT = path.resolve(process.argv[2] || '.');
const GCC = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-gcc`;
const macros = {};
for (const line of execFileSync(GCC, ['-dM', '-E', '-'], { input: '', encoding: 'utf8' }).split('\n')) {
  const m = /^#define\s+(__INT32_TYPE__|__UINT32_TYPE__)\s+(.+)$/.exec(line.trim());
  if (m) macros[m[1]] = m[2].trim();
}
if (!macros.__INT32_TYPE__ || !macros.__UINT32_TYPE__) throw new Error('pinned pqt-gcc ABI macros not found');
const abiDefines = [
  `-D__INT32_TYPE__=${macros.__INT32_TYPE__}`,
  `-D__UINT32_TYPE__=${macros.__UINT32_TYPE__}`,
];
console.log('harvested from pinned pqt-gcc:', abiDefines.join(' | '));

const SLUGS = {
  'rp2040-rp2040-rpipico': '608479fd',
  'rp2040-rp2040-rpipicow': 'eda4c591',
  'rp2040-rp2040-rpipico2': 'b29d7277',
  'rp2040-rp2040-rpipico2-arch-riscv': '4eb5501e',
};
const result = {};
for (const [slug, fh] of Object.entries(SLUGS)) {
  for (const kind of ['cores', 'pruned']) {
    const rel = `dist/packs/${kind}/rp2040/6.0.0/${slug}/${fh}/pack.tar.br`;
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) { console.log('skip', rel); continue; }
    const f = deserializePack(fs.readFileSync(file));
    if (Array.isArray(f.plan.abiDefines) && f.plan.abiDefines.length) {
      console.log('already patched', rel); continue;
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
    if (!v.ok) throw new Error(`${rel}: repaired pack failed verification: ${v.errors.join('; ')}`);
    if (deserializePack(buf).meta.flagsHash !== f.meta.flagsHash) throw new Error(`${rel}: flagsHash changed`);
    fs.writeFileSync(file, buf);
    result[rel] = { bytes: buf.length, sha256: sha256(buf) };
    console.log('patched', rel, buf.length, result[rel].sha256.slice(0, 12));
  }
}
console.log(JSON.stringify(result, null, 2));
