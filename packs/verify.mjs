#!/usr/bin/env node
// Offline pack integrity gate (agent.md §3: `node packs/verify.mjs <dir>`).
// Exits non-zero on any mismatch: bad sha256, missing/unreferenced file, bad
// schema, or a flagsHash mismatch/collision. No network calls whatsoever.

import fs from 'node:fs';
import path from 'node:path';
import { findPacks, verifyPackFile } from './pack-format.mjs';

function usage() {
  console.error('usage: node packs/verify.mjs <dir> [--flags-hash <sha256>]');
  process.exit(2);
}
const [dir, ...rest] = process.argv.slice(2);
if (!dir) usage();
let expectedFlagsHash;
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--flags-hash' && rest[i + 1]) { expectedFlagsHash = rest[++i]; }
  else usage();
}

let packs;
try { packs = findPacks(dir); } catch (e) { console.error(`verify: ${e.message}`); process.exit(2); }
if (packs.length === 0) { console.error(`verify: no pack.tar.br found under ${dir}`); process.exit(2); }

let failed = 0;
for (const p of packs) {
  const r = verifyPackFile(p, { expectedFlagsHash });
  if (r.ok) {
    console.log(`PASS ${path.relative(process.cwd(), p)}  files=${r.stats.files} bytes=${r.stats.bytes} flagsHash=${r.stats.flagsHash.slice(0, 12)}…`);
  } else {
    failed++;
    console.error(`FAIL ${p}`);
    for (const e of r.errors) console.error(`  - ${e}`);
  }
}
console.log(`verify: ${packs.length - failed}/${packs.length} packs OK`);
process.exit(failed ? 1 : 0);
