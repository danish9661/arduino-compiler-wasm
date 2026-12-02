#!/usr/bin/env node
// Native-only benchmark for the rp2040 lane (plan §10 arithmetic comparison).
//
//   node eval/bench-native-rp2040.mjs [--out bench-rp2040.json]
//
// Measures REAL wall-clock time (median of 3) for four native operations:
//   1. cold arduino-cli compile (empty --build-path, real sketch + 3 libraries)
//   2. warm arduino-cli rebuild (same build tree, no edits)
//   3. clang + verified-pack compile/link for the multilib canary
//   4. core-pack prune + offline verification
// This is NOT a browser benchmark. No first-run/return-visit/Run verdict can be
// drawn here: there is no frontend, no engine and no network throttling. The
// §10 comparison is arithmetic only (bytes / 20 Mbit-s), explicitly labelled.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sha256 } from '../packs/pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CLI = '/home/danish1075/bin/arduino-cli';
const FQBN = 'rp2040:rp2040:rpipico';
const SKETCH = path.join(ROOT, 'eval/m0/rp2040/multilib/multilib');
const BENCH = path.join(ROOT, 'dist/bench');
const COLD = path.join(BENCH, 'cold');
const PRUNE = path.join(BENCH, 'prune-full');
const FLAGS = '608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035';
const CORE_PACK = path.join(MAIN, 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br');
const LIB_PACKS = {
  Wire: path.join(MAIN, 'dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br'),
  SPI: path.join(ROOT, 'dist/libs/spi/1.0/rp2040/608479fd/pack.tar.br'),
  'Adafruit NeoPixel': path.join(ROOT, 'dist/libs/neopixel/1.15.5/rp2040/608479fd/pack.tar.br'),
};
const TOOLCHAIN_BYTES_20MB_BROTLI = 15_600_000; // plan §10 measured reference toolchain

let outFile = path.join(ROOT, 'bench-rp2040.json');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') outFile = path.resolve(process.argv[++i]);
  else { console.error(`bench: unknown argument ${process.argv[i]}`); process.exit(2); }
}

function timed(label, argv, { cwd = ROOT, log } = {}) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  if (log) {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.writeFileSync(log, (r.stdout || '') + (r.stderr || ''));
  }
  if (r.status !== 0) throw new Error(`${label} failed (exit ${r.status}); see ${log || 'stderr'}`);
  return +ms.toFixed(1);
}
function median(samples) {
  const s = [...samples].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}
function scenario(name, definition, reps) {
  const samples = [];
  let error = null;
  for (let i = 0; i < 3; i++) {
    try { samples.push(reps(i)); }
    catch (e) { error = `${e.message}`; break; }
  }
  return { name, definition, samplesMs: samples, medianMs: samples.length ? median(samples) : null,
    repetitions: 3, error, l1EvidenceOnly: true };
}
function bytes(p) { return fs.statSync(p).size; }

fs.mkdirSync(BENCH, { recursive: true });
const results = {};

results.coldArduinoCli = scenario('cold arduino-cli',
  'empty --build-path per repetition; real rpipico build of the 3-library sketch', i => {
    fs.rmSync(COLD, { recursive: true, force: true });
    fs.mkdirSync(COLD, { recursive: true });
    return timed(`cold-${i}`, [CLI, 'compile', '-b', FQBN, '--build-path', COLD, SKETCH, '--verbose'],
      { log: path.join(BENCH, `cold-${i}.log`) });
  });

results.warmRebuild = scenario('warm arduino-cli rebuild',
  'same build tree as the last cold run; no source edits (incremental)', i =>
    timed(`warm-${i}`, [CLI, 'compile', '-b', FQBN, '--build-path', COLD, SKETCH],
      { log: path.join(BENCH, `warm-${i}.log`) }));

results.clangPackCompileLink = scenario('clang + pack compile/link',
  'verify packs, unpack, clang++ compile, ld.lld link of the multilib canary', i =>
    timed(`clang-${i}`, [process.execPath, path.join(ROOT, 'eval/m0/rp2040/multilib/tools/build-multilib.mjs')],
      { log: path.join(BENCH, `clang-${i}.log`) }));

results.pruneVerify = scenario('prune + offline verify',
  'prune-pack.mjs full mode on the main-lane canary into this worktree, then verify.mjs', i => {
    fs.rmSync(PRUNE, { recursive: true, force: true });
    const a = timed(`prune-${i}`, [process.execPath, path.join(MAIN, 'packs/prune-pack.mjs'),
      '--in', CORE_PACK, '--sketch', path.join(MAIN, 'eval/m0/rp2040/build/candidate/sketch.ino.cpp'),
      '--map', path.join(MAIN, 'eval/m0/rp2040/build/reference/sketch.ino.map'),
      '--lld-map', path.join(MAIN, 'eval/m0/rp2040/build/candidate/app.map'),
      '--out', path.join(PRUNE, 'pack.tar.br')], { log: path.join(BENCH, `prune-${i}.log`) });
    const b = timed(`verify-${i}`, [process.execPath, path.join(MAIN, 'packs/verify.mjs'), PRUNE,
      '--flags-hash', FLAGS], { log: path.join(BENCH, `verify-${i}.log`) });
    return +(a + b).toFixed(1);
  });

// ---- arithmetic comparison to plan §10 (never a browser measurement) --------
const coreBytes = fs.existsSync(path.join(PRUNE, 'pack.tar.br')) ? bytes(path.join(PRUNE, 'pack.tar.br')) : bytes(CORE_PACK);
const libBytes = Object.fromEntries(Object.entries(LIB_PACKS).map(([k, v]) => [k, bytes(v)]));
const packBytes = coreBytes + Object.values(libBytes).reduce((a, b) => a + b, 0);
const wireBytes = TOOLCHAIN_BYTES_20MB_BROTLI + packBytes;
const downloadSeconds = +(wireBytes * 8 / 20_000_000).toFixed(3); // 20 Mbit/s, plan §10
const plan = {
  section: 'plan.md §10',
  budgets: {
    coldFirstBuild: '<= 12 s desktop Chrome (browser)',
    returnVisit: '<= 3 s (browser)',
    editAndRun: '<= 500 ms stretch (browser)',
    runNoEdits: '0 compile',
  },
  reference: {
    measured: '3.6-4.2 s unthrottled; 14.8-16.1 s at 4x CPU + 20 Mbit/s; ~15.6 MB brotli on wire',
    projectedPrunedFirstRun: '15.55-16.85 s (arithmetic; plan §10)',
    acceptedPrunedCorePackBytes: 1_864_253,
  },
};
const arithmeticComparison = {
  note: 'Arithmetic only. Native wall-clock times and byte-count/download math are NOT browser measurements; no §10 budget is passed or failed here.',
  plan,
  wire: {
    toolchainBytes: TOOLCHAIN_BYTES_20MB_BROTLI, corePackBytes: coreBytes, libraryPackBytes: libBytes,
    totalPackBytes: packBytes, onWireBytes: wireBytes, bitrate: '20 Mbit/s',
    downloadSeconds, planReferenceDownloadSeconds: 6.24, deltaSeconds: +(downloadSeconds - 6.24).toFixed(3),
    planPrunedProjectionSeconds: '15.55-16.85',
  },
  rows: [
    { scenario: 'cold first build', budget: plan.budgets.coldFirstBuild, nativeMedianMs: results.coldArduinoCli.medianMs,
      arithmetic: 'native CLI has no downloads; not comparable to a browser budget' },
    { scenario: 'return visit', budget: plan.budgets.returnVisit, nativeMedianMs: results.warmRebuild.medianMs,
      arithmetic: 'warm native rebuild is not a cached-wasm browser run' },
    { scenario: 'edit + Run', budget: plan.budgets.editAndRun, nativeMedianMs: results.clangPackCompileLink.medianMs,
      arithmetic: 'pack materialization + clang + ld.lld is native-only; no browser verdict' },
    { scenario: 'prune + verify', budget: 'CI-only; no §10 browser counterpart', nativeMedianMs: results.pruneVerify.medianMs,
      arithmetic: 'offline gate cost, not part of first-run download' },
  ],
};

const report = {
  schema: 1,
  banner: 'NATIVE ONLY — not browser',
  generatedAt: new Date().toISOString(),
  family: 'rp2040', board: 'pico', fqbn: FQBN,
  level: 'L1', l1Verdict: Object.values(results).every(r => !r.error) ? 'measured' : 'partial',
  l2Claimed: false, ready: false,
  l2Reason: 'No frontend repo, engine or runner in this worktree; no serial/telemetry trace and no browser timing.',
  protocol: { medianOf: 3, clock: 'process.hrtime.bigint() wall clock', sketch: 'eval/m0/rp2040/multilib/multilib/multilib.ino',
    definitions: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.definition])) },
  artifacts: { coldBuild: COLD, prunedPack: path.join(PRUNE, 'pack.tar.br'),
    pruneSha256: fs.existsSync(path.join(PRUNE, 'pack.tar.br')) ? sha256(fs.readFileSync(path.join(PRUNE, 'pack.tar.br'))) : null,
    logs: BENCH },
  results, arithmeticComparison,
  blockers: [
    'no OpenHW-studio-frontend repo / app URL here (eval/bench-first-run.mjs --dry-run reports the same)',
    'no engine runner: no L2 serial or peripheral telemetry',
    'native arduino-cli and clang timings cannot be used as §10 browser evidence',
  ],
};
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');
console.log(`NATIVE ONLY — not browser; wrote ${outFile}`);
for (const [k, v] of Object.entries(results)) {
  console.log(`  ${k.padEnd(24)} median=${v.medianMs ?? 'n/a'} ms  samples=${JSON.stringify(v.samplesMs)}${v.error ? ` ERROR ${v.error}` : ''}`);
}
console.log(`  wire=${wireBytes} B -> ${downloadSeconds} s at 20 Mbit/s (arithmetic; plan §10)`);
if (report.l1Verdict !== 'measured') process.exitCode = 1;
