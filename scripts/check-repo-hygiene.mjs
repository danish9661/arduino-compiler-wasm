#!/usr/bin/env node
// Fast repo hygiene verifier (zero network, zero mutation).
// Checks generated counts, worker cache-key isolation, and reports /home/ paths.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

let failed = false;
const ok = (msg) => console.log(`PASS: ${msg}`);
const warn = (msg) => console.log(`WARN: ${msg}`);
const fail = (msg) => { console.error(`FAIL: ${msg}`); failed = true; };

// 1. Canonical counts
const fqbns = readJson('data/fqbns.json');
const boards = fqbns.fqbns || fqbns.entries || fqbns.boards || [];
const libIdx = readJson('libraries/index.json');
const distinctNames = new Set((libIdx.libraries || []).map((r) => r.name));
ok(`boards=${boards.length}, packedRows=${libIdx.counts?.entries ?? 0}, distinctLibraryNames=${distinctNames.size}, uniquePackEntries=${libIdx.counts?.uniqueLibraries ?? 0}`);

if (fs.existsSync(path.join(ROOT, 'data/gcc-wasm-verified.json'))) {
  const verified = readJson('data/gcc-wasm-verified.json');
  const rows = Array.isArray(verified) ? verified : (verified.boards || verified.results || Object.values(verified));
  ok(`data/gcc-wasm-verified.json present (${rows.length} top-level entries)`);
}

// 2. Worker cache-key & backend guard
const workerSrc = read('web/full-worker.js');
if (workerSrc.includes('`backend:${cfg.compilerBackend')) ok('full-worker.js sigInput includes compilerBackend');
else fail('full-worker.js sigInput is missing compilerBackend');

if (workerSrc.includes('E_BACKEND_UNAVAILABLE')) ok('full-worker.js rejects non-clang compilerBackend');
else fail('full-worker.js is missing E_BACKEND_UNAVAILABLE guard');

// 3. Report hardcoded /home/ paths in scripts/ and packs/ (informational WARN so CI stays actionable)
const scanDirs = ['packs', 'scripts'];
const hits = [];
for (const dir of scanDirs) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) continue;
  for (const name of fs.readdirSync(abs)) {
    if (!/\.(mjs|js|cjs|sh|py)$/.test(name)) continue;
    if (dir === 'scripts' && name === 'check-repo-hygiene.mjs') continue;
    const text = fs.readFileSync(path.join(abs, name), 'utf8');
    if (text.includes('/home/danish1075')) hits.push(`${dir}/${name}`);
  }
}
if (hits.length === 0) ok('no hardcoded /home/danish1075 paths in packs/ or scripts/');
else warn(`${hits.length} file(s) still contain /home/danish1075 (migrate to packs/paths.mjs)`);

process.exit(failed ? 1 : 0);
