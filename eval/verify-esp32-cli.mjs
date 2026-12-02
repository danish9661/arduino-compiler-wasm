#!/usr/bin/env node
// Regenerate ESP32 blink golden identity vectors from the SAME deterministic
// `-g0` build path used by packs/esp32-deterministic.mjs. Two clean builds per
// board must agree byte-for-byte; golden files are written from the measured
// bytes/sha256 only — no hash is hand-written.
//
//   node eval/verify-esp32-cli.mjs
//
// NATIVE arduino-cli evidence only. No L1/L2, no ready flag.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nodbgFlags, deterministicBuild, BOARDS } from '../packs/esp32-deterministic.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const ARTIFACTS = ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'];
const FIXED = ['sketch.ino.bootloader.bin', 'sketch.ino.partitions.bin', 'boot_app0.bin'];
const NOTE = '-g0 deterministic path; old debug golden superseded';
const OUT = path.join(ROOT, 'eval/verify-esp32-cli.json');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function goldenArtifact(goldenDir, file) {
  return { path: path.relative(goldenDir, file), bytes: fs.statSync(file).size, sha256: sha(file) };
}

function main() {
  const cliVersion = spawnSync('/home/danish1075/bin/arduino-cli', ['version'], { encoding: 'utf8' })
    .stdout.split('\n')[0] || 'arduino-cli 1.5.1';
  const results = [];
  for (const board of BOARDS) {
    const flags = nodbgFlags(board);
    const b1 = deterministicBuild(board, 1, flags);
    const b2 = deterministicBuild(board, 2, flags);
    if (!b1.ok || !b2.ok) throw new Error(`${board.board}: build failed: ${b1.error || b2.error}`);
    const files = {};
    for (const name of [...ARTIFACTS, ...FIXED]) {
      const p1 = path.join(b1.dir, name);
      const p2 = path.join(b2.dir, name);
      if (!fs.existsSync(p1) || !fs.existsSync(p2)) throw new Error(`${board.board}: missing ${name}`);
      const h1 = sha(p1), h2 = sha(p2);
      files[name] = { build1: h1, build2: h2, match: h1 === h2,
        bytes: fs.statSync(p1).size, bytesMatch: fs.statSync(p1).size === fs.statSync(p2).size };
    }
    const deterministic = ARTIFACTS.every((n) => files[n].match && files[n].bytesMatch);

    const goldenDir = path.join(ROOT, 'eval/golden/esp32', board.board, 'blink');
    fs.mkdirSync(goldenDir, { recursive: true });
    const goldenFile = path.join(goldenDir, 'sha256.json');
    const golden = {
      schema: 1, kind: 'golden-identity', family: 'esp32',
      board: board.board, fqbn: board.fqbn, sketch: 'blink',
      regeneratedAt: new Date().toISOString(),
      tool: { arduinoCli: cliVersion },
      note: NOTE,
      buildMethod: 'SOURCE_DATE_EPOCH=0 + compiler.{c,cpp,S}.flags with only -gdwarf-4/-ggdb removed (build properties)',
      artifacts: {
        elf: goldenArtifact(goldenDir, path.join(b1.dir, 'sketch.ino.elf')),
        appBin: goldenArtifact(goldenDir, path.join(b1.dir, 'sketch.ino.bin')),
        mergedBin: goldenArtifact(goldenDir, path.join(b1.dir, 'sketch.ino.merged.bin')),
        bootloader: goldenArtifact(goldenDir, path.join(b1.dir, 'sketch.ino.bootloader.bin')),
        partitions: goldenArtifact(goldenDir, path.join(b1.dir, 'sketch.ino.partitions.bin')),
      },
    };
    fs.writeFileSync(goldenFile, JSON.stringify(golden, null, 2) + '\n');

    results.push({ board: board.board, fqbn: board.fqbn, deterministic,
      buildDirs: [b1.dir, b2.dir], goldenFile, note: NOTE, files,
      golden: Object.fromEntries(['elf', 'appBin', 'mergedBin', 'bootloader', 'partitions']
        .map((k) => [k, golden.artifacts[k].sha256])) });
    console.log(`${deterministic ? 'DETERMINISTIC' : 'NONDETERMINISTIC'} ${board.board} -> ${path.relative(ROOT, goldenFile)}`);
    for (const n of ARTIFACTS) console.log(`  ${n}: ${files[n].build1} ${files[n].match ? '==' : '!='} ${files[n].build2}`);
  }
  const report = { schema: 1, at: new Date().toISOString(),
    banner: 'NATIVE arduino-cli golden regeneration — no WASM/engine/L1/L2',
    note: NOTE, method: 'two deterministic -g0 builds per board; golden written from measured bytes',
    results, reproducible: results.filter((r) => r.deterministic).length, total: results.length,
    claims: { L1: 'NOT CLAIMED', L2: 'NOT CLAIMED', ready: false } };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${report.reproducible}/${report.total} boards deterministic; golden regenerated; wrote ${path.relative(ROOT, OUT)}`);
  if (report.reproducible !== report.total) process.exitCode = 1;
}
try { main(); } catch (e) { console.error(`verify-esp32-cli: ${e.stack || e}`); process.exitCode = 1; }
