#!/usr/bin/env node
// Cold first-run benchmark skeleton (plan §10 measurement gate).
//
//   node eval/bench-first-run.mjs --dry-run      # structure check ONLY
//   node eval/bench-first-run.mjs --validate     # alias of --dry-run
//   node eval/bench-first-run.mjs --url http://localhost:5173 [--out <report>]
//
// THIS WORKTREE CANNOT RUN A REAL BENCHMARK: there is no frontend repo/app URL
// and the engine adapter is a stub. Dry-run emits NO timing numbers and NO
// verdict — it only checks that this script contains the required protocol
// steps and prints the named blockers. No number here is a measurement.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const FRONTEND = path.resolve(ROOT, '..', 'OpenHW-studio-frontend');
const ADAPTER = path.join(ROOT, 'adapters/engine.mjs');

function parseArgs() {
  const o = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--dry-run' || a === '--validate') o.dryRun = true;
    else if (a === '--url' || a === '--out') o[a.slice(2)] = process.argv[++i];
    else { console.error(`bench-first-run: unknown argument ${a}`); process.exit(2); }
  }
  return o;
}

// Markers of the required protocol (docs/benchmark-protocol.md).
const MARKERS = [
  'fresh profile',
  'new tab',
  'third edit',
  'median of 3',
  '20 Mbit/s',
  '4x CPU',
  '40 ms',
  '--url',
  'Cache API',
];

function structureCheck() {
  const src = fs.readFileSync(SELF, 'utf8');
  return MARKERS.map(m => ({ marker: m, present: src.includes(m) }));
}

function blockers() {
  const out = [];
  if (!fs.existsSync(FRONTEND)) out.push('no OpenHW-studio-frontend repo in this worktree (no app to serve)');
  if (!fs.existsSync(path.join(ROOT, '..', 'node_modules'))) out.push('no node_modules / built app here');
  let adapterPresent = false;
  try { adapterPresent = /ADAPTER_PRESENT\s*=\s*true/.test(fs.readFileSync(ADAPTER, 'utf8')); }
  catch { out.push('no engine adapter file'); }
  if (!adapterPresent) out.push('engine adapter is a stub (ADAPTER_PRESENT=false): no runner to execute artifacts');
  return out;
}

function dryRun() {
  const checks = structureCheck();
  const missing = checks.filter(c => !c.present);
  console.log('bench-first-run: STRUCTURE VALIDATION ONLY — no benchmark was executed');
  for (const c of checks) console.log(`  ${c.present ? 'marker present' : 'MARKER MISSING'}: ${c.marker}`);
  console.log('blockers preventing a real run:');
  for (const b of blockers()) console.log(`  - ${b}`);
  if (missing.length) console.log(`structure incomplete: ${missing.length}/${checks.length} markers missing`);
  else console.log(`structure complete: ${checks.length}/${checks.length} protocol markers present`);
  console.log('no timing numbers, no sha256, and no benchmark verdict are emitted in this mode');
  process.exit(missing.length ? 1 : 0);
}

function realRun(opts) {
  const b = blockers();
  if (!opts.url) b.unshift('no app URL (pass --url or export OPENHW_APP_URL)');
  if (b.length) {
    console.error('bench-first-run: cannot run a real benchmark here:');
    for (const x of b) console.error(`  - ${x}`);
    console.error('see docs/benchmark-protocol.md; no timing numbers are reported');
    process.exit(2);
  }
  // Real implementation placeholder: drive a fresh Chromium profile against
  // opts.url, open a new tab, make the third edit, record median of 3 cold
  // builds, then repeat under the throttled profile. NEVER invented here.
  console.error('bench-first-run: engine adapter present but driver not implemented in this lane');
  process.exit(2);
}

const opts = parseArgs();
if (opts.dryRun) dryRun();
else realRun({ ...opts, url: opts.url || process.env.OPENHW_APP_URL });
