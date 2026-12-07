#!/usr/bin/env node
// Strict-mode memory matrix: run web/mem-profile.mjs for each fixture twice,
// once with the default policy (pruned → full allowed) and once with strict
// packs (`?strictPacks=1`, allowFullFallback:false), then report peak PSS and
// which packs each build actually requested.
//
//   node web/strict-memory.mjs                 # full matrix, JSON + table
//   ONLY=c6 node web/strict-memory.mjs         # one fixture by id
//
// Compile artifacts only: no engine run, no L2, no ready claim.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const REPORT = process.env.OUT ?? path.join(WEB, 'STRICT-MEMORY.json');
const ONLY = process.env.ONLY ?? '';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'strict-memory-'));

// A header the C6 pruned pack deliberately omits (same canary as the classic
// ESP32 fallback test). Strict mode must fail by name on it; default mode must
// fall back to the full core pack, which is the memory cost being measured.
const OMIT_SKETCH = path.join(TMP, 'omit.ino');
fs.writeFileSync(OMIT_SKETCH, '#include <esp_app_trace.h>\nvoid setup() {}\nvoid loop() {}\n');

const CASES = [
  { id: 'classic-demo', label: 'ESP32 classic · shipped demo',
    FQBN: 'esp32:esp32:esp32', DEMO: 'esp32-canary' },
  { id: 'c6-demo', label: 'ESP32-C6 · shipped demo',
    FQBN: 'esp32:esp32:esp32c6', DEMO: 'esp32-canary' },
  { id: 'pico2-riscv-demo', label: 'Pico 2 RISC-V · shipped demo',
    FQBN: 'rp2040:rp2040:rpipico2:arch=riscv', DEMO: 'rp2040-blink' },
  { id: 'c6-omission', label: 'ESP32-C6 · forced omitted header',
    FQBN: 'esp32:esp32:esp32c6', SKETCH: OMIT_SKETCH, expectStrictFailure: true },
].filter((c) => !ONLY || c.id === ONLY);

function runProfile(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(WEB, 'mem-profile.mjs')], {
      cwd: WEB,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`mem-profile exit ${code}\n${err.slice(-4000)}`));
      try { resolve(JSON.parse(out)); } catch (e) { reject(new Error(`bad mem-profile JSON: ${e.message}\n${out.slice(-1000)}`)); }
    });
  });
}

/** Which of the two packs did this build request? Exact pack-key routes. */
function packSplit(report, runtimeBoard) {
  const pruned = runtimeBoard.packs.find((p) => p.kind === 'pruned');
  const full = runtimeBoard.packs.find((p) => p.kind !== 'pruned');
  const hit = (pack) => (report.packRequests ?? [])
    .filter((u) => u.includes(`/packs/core/${pack.key}/`)
      || u.includes(pack.path.replace(/\.tar\.(br|gz)$/, ''))).length;
  return { pruned: pruned.key, full: full.key, prunedHits: hit(pruned), fullHits: hit(full) };
}

const runtime = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
const rows = [];
let failures = 0;

for (const c of CASES) {
  const rt = runtime.boards.find((b) => b.fqbn === c.FQBN);
  if (!rt) throw new Error(`no board-runtime row for ${c.FQBN}`);
  for (const strict of [false, true]) {
    const tag = `${c.id} · ${strict ? 'strict' : 'default'}`;
    console.log(`\n## ${tag}`);
    const report = await runProfile({
      FQBN: c.FQBN,
      ...(c.DEMO ? { DEMO: c.DEMO } : {}),
      ...(c.SKETCH ? { SKETCH: c.SKETCH } : {}),
      ...(strict ? { STRICT: '1' } : {}),
    });
    const split = packSplit(report, rt);
    const ok = report.result?.ok === true;
    const omission = report.result?.omission?.code === 'E_PRUNED_OMISSION';
    const row = {
      id: c.id,
      label: c.label,
      fqbn: c.FQBN,
      demo: report.demo,
      strict,
      peakMB: report.peakMB,
      idleBeforeMB: report.idleBeforeMB,
      idleAfterMB: report.idleAfterMB,
      wallMs: report.wallMs,
      ok,
      fallback: report.result?.fallback ?? null,
      strictPacks: report.result?.strictPacks ?? null,
      omission,
      ...split,
    };
    rows.push(row);

    const policyOk = strict
      ? (split.fullHits === 0 && report.result?.strictPacks === true)
      : true;
    const expectationOk = c.expectStrictFailure
      ? (strict ? (!ok && omission) : (ok && !!row.fallback))
      : (ok && !row.fallback);
    if (!policyOk || !expectationOk) failures++;
    console.log(`${policyOk && expectationOk ? 'PASS' : 'FAIL'}  `
      + `peak ${row.peakMB} MB · ${ok ? 'ok' : 'failed'} · `
      + `pruned=${split.prunedHits} full=${split.fullHits}`
      + `${row.fallback ? ' · FALLBACK' : ''}${omission ? ' · E_PRUNED_OMISSION' : ''}`);
  }
}

// Pair the strict/default runs per fixture and check the contract.
const pairs = [];
for (const c of CASES) {
  const d = rows.find((r) => r.id === c.id && !r.strict);
  const s = rows.find((r) => r.id === c.id && r.strict);
  if (!d || !s) continue;
  const delta = s.peakMB - d.peakMB;
  pairs.push({ id: c.id, label: c.label, defaultMB: d.peakMB, strictMB: s.peakMB, deltaMB: delta });
  // Measurement noise is a few MB; 50 MB is a real second-pack difference on
  // these boards. Strict may never exceed default by more than noise.
  if (delta > 50) failures++;
}
console.log('\n## strict vs default peak (PSS)');
for (const p of pairs) {
  console.log(`  ${String(p.deltaMB).padStart(5)} MB  ${p.strictMB} vs ${p.defaultMB}  ${p.label}`);
}

const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  test: 'web/strict-memory.mjs',
  honesty: 'Chrome process-tree PSS during one compile. Compile artifact only: no engine run, no L2, no family-ready claim.',
  pairs,
  rows,
  failures,
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\nreport ${REPORT}`);
process.exit(failures ? 1 : 0);
