#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// ESP32 reproducible native builds (no upstream source edits, no fake hashes).
//
//   node packs/esp32-deterministic.mjs [--board esp32|esp32c3|esp32s3|esp32c6] [--out …]
//
// Root cause (see eval/m0/esp32/determinism/root-cause.md): the Arduino ESP32 core
// compiles with `-gdwarf-4 -ggdb`. DWARF puts the *numbered build path* into
// .debug_str, and GCC emits the .debug_str string set in a different ORDER on
// every build (pointer/hash iteration). Every differing ELF byte is in
// .debug_info / .debug_str / .debug_line(1 B); no flashable byte differs.
// esptool then patches sha256(ELF) at app.bin:0xB0 and recomputes the image
// digest — the only 64 differing bytes in app.bin/merged.bin.
//
// Fix: clone the installed SDK response files into THIS worktree, remove only
// `-gdwarf-4 -ggdb` (all other ABI/link flags stay byte-identical), and point
// `compiler.{c,cpp,S}.flags` at the clones via arduino-cli --build-property.
// Two clean builds with SOURCE_DATE_EPOCH=0 then produce identical artifacts.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const SDK = `${HOME_DIR}/.arduino15/packages/esp32/tools`;
const EPOCH = '0';
const ARTIFACTS = ['sketch.ino.elf', 'sketch.ino.bin', 'sketch.ino.merged.bin'];
const BOARDS = [
  { board: 'esp32', fqbn: 'esp32:esp32:esp32', sdk: 'esp32-libs' },
  { board: 'esp32c3', fqbn: 'esp32:esp32:esp32c3', sdk: 'esp32c3-libs' },
  { board: 'esp32s3', fqbn: 'esp32:esp32:esp32s3', sdk: 'esp32s3-libs' },
  { board: 'esp32c6', fqbn: 'esp32:esp32:esp32c6', sdk: 'esp32c6-libs' },
];
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const DEBUG_FLAGS = new Set(['-g', '-g0', '-g1', '-g2', '-g3', '-ggdb', '-ggdb3', '-gdwarf-2', '-gdwarf-3', '-gdwarf-4', '-gdwarf-5']);

function nodbgFlags(board) {
  const src = path.join(SDK, board.sdk, '3.3.10/flags');
  const dst = path.join(ROOT, 'flags', board.board);
  fs.mkdirSync(dst, { recursive: true });
  const stripped = {};
  for (const name of ['c_flags', 'cpp_flags', 'S_flags']) {
    const text = fs.readFileSync(path.join(src, name), 'utf8');
    const toks = text.trim().split(/\s+/);
    const removed = toks.filter((t) => DEBUG_FLAGS.has(t));
    if (removed.length === 0) throw new Error(`${board.board}/${name}: no debug flags found — refuse to guess`);
    fs.writeFileSync(path.join(dst, name), toks.filter((t) => !DEBUG_FLAGS.has(t)).join(' ') + ' ');
    stripped[name] = removed;
  }
  return { dst, stripped };
}

function buildProps(flags) {
  const prop = (name, file) => `${name}=-MMD${name === 'compiler.S.flags' ? ' -c -x assembler-with-cpp' : ' -c'} @${path.join(flags.dst, file)}` +
    (name === 'compiler.S.flags' ? ' {compiler.warning_flags} {compiler.optimization_flags}'
      : ' {compiler.warning_flags} {compiler.optimization_flags} {compiler.common_werror_flags}');
  return ['--build-property', prop('compiler.c.flags', 'c_flags'),
    '--build-property', prop('compiler.cpp.flags', 'cpp_flags'),
    '--build-property', prop('compiler.S.flags', 'S_flags')];
}

function build(board, index, flags) {
  const dir = path.join(ROOT, 'eval/m0/esp32/determinism/build', `${board.board}-${index}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const args = ['compile', '-b', board.fqbn, path.join(MAIN, 'eval/m0/esp32/sketch'),
    '--build-path', dir, ...buildProps(flags)];
  const r = spawnSync(CLI, args, { encoding: 'utf8', timeout: 300000,
    env: { ...process.env, SOURCE_DATE_EPOCH: EPOCH }, maxBuffer: 64 * 1024 * 1024 });
  const files = {};
  if (r.status === 0) for (const n of ARTIFACTS) {
    const p = path.join(dir, n);
    files[n] = fs.existsSync(p) ? { bytes: fs.statSync(p).size, sha256: sha(p) } : null;
  }
  return { ok: r.status === 0, dir, files,
    error: r.status === 0 ? null : `${r.stderr || r.stdout}`.slice(-600),
    argv: args };
}

function maskedSha(file) {
  const b = fs.readFileSync(file);
  // app.bin: ELF-SHA256 at 0xB0..0xCF and image SHA256 in the last 32 bytes.
  b.fill(0, 0xb0, 0xd0);
  b.fill(0, b.length - 32, b.length);
  return crypto.createHash('sha256').update(b).digest('hex');
}

function main() {
  const args = process.argv;
  const want = args.includes('--board') ? args[args.indexOf('--board') + 1] : null;
  const outArg = args.indexOf('--out');
  const out = outArg >= 0 ? path.resolve(args[outArg + 1])
    : path.join(ROOT, 'eval/m0/esp32/determinism/deterministic.json');
  const boards = want ? BOARDS.filter((b) => b.board === want) : BOARDS;
  if (!boards.length) throw new Error(`unknown board: ${want}`);
  const results = [];
  for (const board of boards) {
    const flags = nodbgFlags(board);
    const a = build(board, 1, flags);
    if (!a.ok) throw new Error(`${board.board} build 1 failed: ${a.error}`);
    const b = build(board, 2, flags);
    if (!b.ok) throw new Error(`${board.board} build 2 failed: ${b.error}`);
    const artifacts = {};
    for (const n of ARTIFACTS) {
      artifacts[n] = { build1: a.files[n], build2: b.files[n],
        match: !!a.files[n] && a.files[n].sha256 === b.files[n].sha256 };
    }
    // Flash bytes must equal the baseline (debug-enabled) image once its two
    // volatile hash fields are masked.
    const base = `/tmp/opencode/cli-esp32-${board.board}-1/sketch.ino.bin`;
    const flashParity = fs.existsSync(base)
      ? { baseline: base, baselineMaskedSha256: maskedSha(base),
          candidateMaskedSha256: maskedSha(path.join(a.dir, 'sketch.ino.bin')),
          match: maskedSha(base) === maskedSha(path.join(a.dir, 'sketch.ino.bin')) }
      : { baseline: null, note: 'baseline build dir not present; parity not checked' };
    const deterministic = Object.values(artifacts).every((x) => x.match);
    results.push({ board: board.board, fqbn: board.fqbn, sourceDateEpoch: EPOCH,
      strippedDebugFlags: flags.stripped, buildDirs: [a.dir, b.dir],
      artifacts, deterministic, flashParity });
    console.log(`${deterministic ? 'DETERMINISTIC' : 'NONDETERMINISTIC'} ${board.board}` +
      (flashParity.match === false
        ? '  (note: -g0 changes codegen vs the -ggdb baseline; only -g0-to--g0 reproducibility is claimed)'
        : ''));
    for (const n of ARTIFACTS) console.log(`  ${n}: ${artifacts[n].build1.sha256} ${artifacts[n].match ? '==' : '!='} ${artifacts[n].build2.sha256}`);
  }
  const report = { schema: 1, at: new Date().toISOString(),
    banner: 'NATIVE arduino-cli reproducibility — no WASM/engine/L1/L2',
    method: 'SOURCE_DATE_EPOCH=0 + cloned SDK response files with only -g* removed (build properties)',
    results, reproducible: results.filter((r) => r.deterministic).length, total: results.length };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${report.reproducible}/${report.total} boards reproducible; wrote ${out}`);
  if (report.reproducible !== report.total) process.exitCode = 1;
}
export { nodbgFlags, buildProps, build as deterministicBuild, BOARDS, ARTIFACTS };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (e) { console.error(`esp32-deterministic: ${e.stack || e}`); process.exitCode = 1; }
}
