#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Deterministic native arduino-cli build path for RP2040 boards.
//
// WHY THIS EXISTS (evidence in docs/rp2040-determinism.md):
//   arduino-cli compiles every RP2040 board with -g. Two clean builds in two
//   different --build-path directories produce byte-identical BIN and UF2, but
//   byte-DIFFERENT ELF files. Every differing ELF byte lies in DWARF sections
//   (.debug_info, .debug_str, .debug_line) — never in code, data, symtab or
//   .comment. There are two independent volatile fields:
//
//     1. The absolute build path is embedded in .debug_str as DW_AT_comp_dir /
//        DW_AT_name, e.g. "/tmp/opencode/cli-rp2040-pico-1/sketch/sketch.ino.cpp".
//        Fix: -ffile-prefix-map=<buildPath>=/firmware (rewrites it at compile time).
//     2. GCC emits the .debug_str string pool in hash-table order, which changes
//        between compiler invocations; .debug_info strp offsets follow that order.
//        Fix: -frandom-seed=rp2040-det (stabilises the compiler hash order).
//     3. Most CUs get DW_AT_comp_dir = the invocation working directory. It is
//        stable across two builds from the same CWD (as in the original check),
//        but mapping it too makes the ELF independent of where the build is run.
//
//   These flags are debug-metadata-only: they do not change code generation.
//   Verified by comparing BIN/UF2 with and without the flags (identical hashes).
//   SOURCE_DATE_EPOCH=0 is the fixed epoch. No upstream core/library source is
//   edited, and no published pack is mutated.
//
// USAGE (all flags optional):
//   node packs/rp2040-deterministic.mjs --board pico|pico-w|pico2|all \
//        [--out /tmp/opencode/rp2040-det] [--sketch <dir>] [--cli <path>]
//
// Module API: BOARDS, ARTIFACTS, determinismFlags, buildProperties, sha256,
//             buildOnce, buildPair, verifyPair.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const BOARDS = Object.freeze({
  pico: 'rp2040:rp2040:rpipico',
  'pico-w': 'rp2040:rp2040:rpipicow',
  pico2: 'rp2040:rp2040:rpipico2',
});
export const ARTIFACTS = Object.freeze(['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.uf2']);
export const SOURCE_DATE_EPOCH = '0';
export const DEBUG_PREFIX = '/firmware';
export const CWD_PREFIX = '/workdir';
export const RANDOM_SEED = 'rp2040-det';

const MAIN_ROOT = process.env.WASM_COMPILER_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
export const DEFAULT_SKETCH = path.join(MAIN_ROOT, 'eval/m0/rp2040/sketch');
export const DEFAULT_OUT = process.env.RP2040_DET_OUT || '/tmp/opencode/rp2040-det';

function defaultCli() {
  if (process.env.ARDUINO_CLI) return process.env.ARDUINO_CLI;
  const known = `${HOME_DIR}/bin/arduino-cli`;
  if (fs.existsSync(known)) return known;
  return 'arduino-cli'; // fall back to PATH
}

export function sha256(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

// The determinism flags. The prefix maps must use the ACTUAL build path / CWD
// so that two different build directories map to the same DWARF prefix. GCC
// uses the LAST matching prefix map, so the more specific build-path map must
// be listed AFTER the CWD map (otherwise a CWD that encloses the build path
// shadows it and the build-path string leaks back into DWARF).
export function determinismFlags(buildPath, cwd = process.cwd()) {
  const maps = [];
  const resolvedCwd = path.resolve(cwd);
  const resolvedBuild = path.resolve(buildPath);
  if (resolvedCwd !== resolvedBuild && !resolvedCwd.startsWith(resolvedBuild + path.sep)) {
    maps.push(`-ffile-prefix-map=${resolvedCwd}=${CWD_PREFIX}`);
  }
  maps.push(`-ffile-prefix-map=${resolvedBuild}=${DEBUG_PREFIX}`);
  maps.push(`-frandom-seed=${RANDOM_SEED}`);
  return maps.join(' ');
}

// arduino-cli recipe properties that carry extra flags. Covers C, C++, assembly
// and the final link (the prelink boot2.S assembly as well).
export function buildProperties(buildPath) {
  const extra = determinismFlags(buildPath);
  return [
    `compiler.c.extra_flags=${extra}`,
    `compiler.cpp.extra_flags=${extra}`,
    `compiler.S.extra_flags=${extra}`,
    `compiler.c.elf.extra_flags=${extra}`,
  ];
}

// Build one board into one clean build path. Returns hashes of the three
// firmware artifacts. Throws with the compiler tail on failure (never fakes a
// passing build).
export function buildOnce({ fqbn, sketch = DEFAULT_SKETCH, buildPath, cli = defaultCli(), timeoutMs = 300000, deterministic = true, logPath = null, artifactPrefix = 'sketch' }) {
  fs.rmSync(buildPath, { recursive: true, force: true });
  const args = ['compile', '-b', fqbn, sketch, '--build-path', buildPath, '--clean'];
  if (deterministic) {
    for (const p of buildProperties(buildPath)) args.push('--build-property', p);
  }
  const r = spawnSync(cli, args, {
    encoding: 'utf8',
    env: { ...process.env, SOURCE_DATE_EPOCH },
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
  });
  const log = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (logPath) fs.writeFileSync(logPath, log);
  if (r.status !== 0 || r.error) {
    throw new Error(`arduino-cli failed (${r.status ?? r.error?.message}) for ${fqbn}: ${log.slice(-1200)}`);
  }
  const files = {};
  for (const base of ARTIFACTS) {
    const name = base.replace(/^sketch\./, `${artifactPrefix}.`);
    const p = path.join(buildPath, name);
    if (!fs.existsSync(p)) throw new Error(`missing artifact ${name} in ${buildPath}`);
    files[name] = { bytes: fs.statSync(p).size, sha256: sha256(p) };
  }
  return { board: fqbn, buildPath, deterministic, files };
}

// Two clean builds into DIFFERENT build paths — the condition under which the
// original ELF was nondeterministic.
export function buildPair({ fqbn, sketch = DEFAULT_SKETCH, out = DEFAULT_OUT, tag, cli = defaultCli(), timeoutMs = 300000 }) {
  const first = buildOnce({ fqbn, sketch, cli, timeoutMs,
    buildPath: path.join(out, `${tag}-1`), logPath: path.join(out, `${tag}-1.log`) });
  const second = buildOnce({ fqbn, sketch, cli, timeoutMs,
    buildPath: path.join(out, `${tag}-2`), logPath: path.join(out, `${tag}-2.log`) });
  const artifacts = {};
  for (const name of ARTIFACTS) {
    const a = first.files[name], b = second.files[name];
    artifacts[name] = {
      build1: a, build2: b,
      match: a.sha256 === b.sha256 && a.bytes === b.bytes,
    };
  }
  return {
    fqbn,
    deterministic: ARTIFACTS.every((n) => artifacts[n].match),
    artifacts,
  };
}

export function verifyPair(pair) {
  if (!pair.deterministic) {
    const bad = ARTIFACTS.filter((n) => !pair.artifacts[n].match);
    throw new Error(`nondeterministic artifacts for ${pair.fqbn}: ${bad.join(', ')}`);
  }
  return true;
}

function main() {
  const argv = process.argv.slice(2);
  const get = (flag, fallback) => {
    const i = argv.indexOf(flag);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const board = get('--board', 'all');
  const out = get('--out', DEFAULT_OUT);
  const sketch = get('--sketch', DEFAULT_SKETCH);
  const cli = get('--cli', defaultCli());
  if (!['pico', 'pico-w', 'pico2', 'all'].includes(board)) {
    console.error(`unknown board ${board}; use pico, pico-w, pico2 or all`);
    process.exit(2);
  }
  fs.mkdirSync(out, { recursive: true });
  const chosen = board === 'all' ? Object.keys(BOARDS) : [board];
  let failed = 0;
  for (const b of chosen) {
    const pair = buildPair({ fqbn: BOARDS[b], sketch, out, tag: `rp2040-${b}`, cli });
    verifyPair(pair);
    console.log(`${pair.deterministic ? 'DETERMINISTIC' : 'NONDETERMINISTIC'} ${b} (${BOARDS[b]})`);
    for (const n of ARTIFACTS) {
      console.log(`  ${n.padEnd(18)} ${pair.artifacts[n].build1.sha256}  bytes=${pair.artifacts[n].build1.bytes}`);
    }
    if (!pair.deterministic) failed++;
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
