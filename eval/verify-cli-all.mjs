#!/usr/bin/env node
// Worktree copy of the main-lane reproducibility check. Identical to the main
// script EXCEPT that the four ESP32 boards use the deterministic `-g0` build
// path from packs/esp32-deterministic.mjs (build properties, no upstream edits).
// For every board: two clean builds (SOURCE_DATE_EPOCH=0), sha256 of artifacts,
// and comparison against eval/golden/<family>/<board>/blink/sha256.json if present.
//
//   node eval/verify-cli-all.mjs
//
// NATIVE arduino-cli evidence only: no WASM, no engine, no L1/L2, ready unchanged.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nodbgFlags, deterministicBuild, BOARDS as ESP32_BOARDS } from '../packs/esp32-deterministic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CLI = '/home/danish1075/bin/arduino-cli';
const OUT = path.join(ROOT, 'eval/verify-cli-hashes.json');
const BOARDS = [
  { family: 'avr', board: 'uno', fqbn: 'arduino:avr:uno', sketch: 'eval/m0/avr/sketch', artifacts: ['sketch.ino.hex', 'sketch.ino.elf'] },
  { family: 'avr', board: 'nano', fqbn: 'arduino:avr:nano:cpu=atmega328old', sketch: 'eval/m0/avr/sketch', artifacts: ['sketch.ino.hex', 'sketch.ino.elf'] },
  { family: 'avr', board: 'mega', fqbn: 'arduino:avr:mega:cpu=atmega2560', sketch: 'eval/m0/avr/sketch', artifacts: ['sketch.ino.hex', 'sketch.ino.elf'] },
  { family: 'avr', board: 'leonardo', fqbn: 'arduino:avr:leonardo', sketch: 'eval/m0/avr/sketch', artifacts: ['sketch.ino.hex', 'sketch.ino.elf'] },
  { family: 'rp2040', board: 'pico', fqbn: 'rp2040:rp2040:rpipico', sketch: 'eval/m0/rp2040/sketch', artifacts: ['sketch.ino.uf2', 'sketch.ino.elf'] },
  { family: 'rp2040', board: 'pico-w', fqbn: 'rp2040:rp2040:rpipicow', sketch: 'eval/m0/rp2040/sketch', artifacts: ['sketch.ino.uf2', 'sketch.ino.elf'] },
  { family: 'rp2040', board: 'pico2', fqbn: 'rp2040:rp2040:rpipico2', sketch: 'eval/m0/rp2040/sketch', artifacts: ['sketch.ino.uf2', 'sketch.ino.elf'] },
  { family: 'stm32', board: 'f411', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE', sketch: 'eval/m0/stm32/sketch', artifacts: ['sketch.ino.elf', 'sketch.ino.hex'] },
  { family: 'esp32', board: 'esp32', fqbn: 'esp32:esp32:esp32', sketch: 'eval/m0/esp32/sketch', artifacts: ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'] },
  { family: 'esp32', board: 'esp32c3', fqbn: 'esp32:esp32:esp32c3', sketch: 'eval/m0/esp32/sketch', artifacts: ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'] },
  { family: 'esp32', board: 'esp32s3', fqbn: 'esp32:esp32:esp32s3', sketch: 'eval/m0/esp32/sketch', artifacts: ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'] },
  { family: 'esp32', board: 'esp32c6', fqbn: 'esp32:esp32:esp32c6', sketch: 'eval/m0/esp32/sketch', artifacts: ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'] },
];

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

// RP2040's platform.txt embeds `-g` directly in the three compiler.*.flags
// properties. Strip only those `-g` tokens and override the properties; every
// other token (including all {placeholders}) is preserved verbatim.
function rp2040NoDbgProps() {
  const plat = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0/platform.txt';
  const text = fs.readFileSync(plat, 'utf8');
  const out = [];
  for (const key of ['compiler.c.flags', 'compiler.cpp.flags', 'compiler.S.flags']) {
    const m = text.match(new RegExp(`^${key.replaceAll('.', '\\.')}=(.*)$`, 'm'));
    if (!m) throw new Error(`missing property ${key}`);
    const val = m[1].trim().split(/\s+/).filter((t) => !/^-g(?:[0-9]|dwarf|gdb)?$/.test(t)).join(' ');
    out.push('--build-property', `${key}=${val}`);
  }
  return out;
}

function build(board, index) {
  if (board.family === 'esp32') {
    const spec = ESP32_BOARDS.find((b) => b.board === board.board);
    if (!spec) throw new Error(`no deterministic spec for ${board.board}`);
    return deterministicBuild(spec, index, nodbgFlags(spec));
  }
  const dir = path.join('/tmp/opencode', `cli-${board.family}-${board.board}-${index}`);
  fs.rmSync(dir, { recursive: true, force: true });
  const extra = board.family === 'rp2040' ? rp2040NoDbgProps() : [];
  const r = spawnSync(CLI, ['compile', '-b', board.fqbn, path.join(MAIN, board.sketch), '--build-path', dir, ...extra], {
    encoding: 'utf8', env: { ...process.env, SOURCE_DATE_EPOCH: '0' }, timeout: 300000,
  });
  if (r.status !== 0) return { ok: false, error: `${r.stderr || r.stdout}`.slice(-600), dir };
  const files = {};
  for (const name of board.artifacts) {
    const p = path.join(dir, name);
    files[name] = fs.existsSync(p) ? { bytes: fs.statSync(p).size, sha256: sha(p) } : null;
  }
  return { ok: true, files, dir };
}

const results = [];
for (const b of BOARDS) {
  const a = build(b, 1);
  const c = build(b, 2);
  let deterministic = false;
  const goldenPath = path.join(MAIN, `eval/golden/${b.family}/${b.board}/blink/sha256.json`);
  const golden = fs.existsSync(goldenPath) ? JSON.parse(fs.readFileSync(goldenPath, 'utf8')) : null;
  const artifacts = {};
  if (a.ok && c.ok) {
    deterministic = b.artifacts.every((n) => a.files[n]?.sha256 === c.files[n]?.sha256 && a.files[n]?.bytes === c.files[n]?.bytes);
    for (const n of b.artifacts) {
      artifacts[n] = {
        build1: a.files[n], build2: c.files[n],
        match: a.files[n]?.sha256 === c.files[n]?.sha256,
        golden: golden?.artifacts?.[n]?.sha256 ?? null,
        goldenMatch: golden ? a.files[n]?.sha256 === golden.artifacts?.[n]?.sha256 : null,
      };
    }
  }
  results.push({ family: b.family, board: b.board, fqbn: b.fqbn,
    buildMethod: b.family === 'esp32' ? 'deterministic -g0 build properties' : 'original arduino-cli',
    ok: a.ok && c.ok, deterministic, artifacts, error: a.error || c.error || null });
  console.log(`${a.ok && c.ok ? (deterministic ? 'DETERMINISTIC' : 'NONDETERMINISTIC') : 'BUILD-FAIL  '} ${b.family}/${b.board}`);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), sourceDateEpoch: '0',
  note: 'NATIVE arduino-cli only; ESP32 uses deterministic -g0 path; no WASM/engine/L1/L2', results }, null, 2));
const det = results.filter((r) => r.deterministic).length;
console.log(`\n${det}/${results.length} boards reproducible across two clean builds; wrote ${path.relative(ROOT, OUT)}`);
process.exitCode = det === results.length ? 0 : 1;
