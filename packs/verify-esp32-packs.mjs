#!/usr/bin/env node
// Canonical ESP32 pack verifier. Verifies ONLY the expected flagsHash
// directory per board; other hash directories (stray/experimental) are listed
// as IGNORED, not verified and not failed.
//   node packs/verify-esp32-packs.mjs <dist/packs> [--flags-hash <sha>]
// The expected hash comes from --flags-hash or eval/m0/esp32/plan.json.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { verifyPackFile } from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const argv = process.argv.slice(2);
const root = resolve(argv[0] ?? 'dist/packs');
const HERE = resolve(new URL('..', import.meta.url).pathname);
const hi = argv.indexOf('--flags-hash');
let expectedFlagsHash = hi >= 0 ? argv[hi + 1] : null;
if (!expectedFlagsHash) {
  const planPath = join(HERE, 'eval/m0/esp32/plan.json');
  if (!existsSync(planPath)) throw new Error('no --flags-hash and eval/m0/esp32/plan.json missing');
  expectedFlagsHash = JSON.parse(readFileSync(planPath, 'utf8')).flagsHash;
}
const short = expectedFlagsHash.slice(0, 12);
const BOARDS = ['esp32-esp32-esp32', 'esp32-esp32-esp32c3',
  'esp32-esp32-esp32s3', 'esp32-esp32-esp32c6'];
const ignored = [];

function dirsUnder(p) {
  if (!existsSync(p)) return [];
  return readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
}
function listForeign(base, familyPath) {
  const family = join(base, familyPath);
  for (const slug of dirsUnder(family)) {
    if (slug.startsWith('3.')) continue; // core-version level
    for (const h of dirsUnder(join(family, slug))) {
      if (h === short) continue;
      ignored.push(relative(root, join(family, slug, h)));
    }
  }
  for (const version of dirsUnder(family).filter((d) => d.startsWith('3.'))) {
    for (const slug of dirsUnder(join(family, version))) {
      if (!BOARDS.includes(slug)) { ignored.push(relative(root, join(family, version, slug))); continue; }
      for (const h of dirsUnder(join(family, version, slug))) {
        if (h !== short) ignored.push(relative(root, join(family, version, slug, h)));
      }
    }
  }
}
listForeign(root, 'cores/esp32');
listForeign(root, 'pruned/esp32');

let failed = 0;
function verify(rel) {
  const p = join(root, rel);
  if (!existsSync(p)) { failed++; console.error(`FAIL missing canonical pack: ${rel}`); return; }
  const r = verifyPackFile(p, { expectedFlagsHash });
  if (r.ok) console.log(`PASS ${rel} files=${r.stats.files} bytes=${r.stats.bytes} flagsHash=${short}…`);
  else {
    failed++;
    console.error(`FAIL ${rel}`);
    for (const e of r.errors) console.error(`  - ${e}`);
  }
}
for (const slug of BOARDS) {
  verify(join('cores/esp32/3.3.10', slug, short, 'pack.tar.br'));
  const pruned = join('pruned/esp32/3.3.10', slug, short, 'pack.tar.br');
  if (existsSync(join(root, pruned))) verify(pruned);
}
for (const rel of [...new Set(ignored)].sort()) {
  console.log(`IGNORE ${rel} (non-canonical flagsHash directory or non-ESP32 slug; left untouched)`);
}
console.log(`verify-esp32-packs: canonical ${BOARDS.length} boards, ${failed} failure(s); ${new Set(ignored).size} ignored path(s)`);
process.exitCode = failed ? 1 : 0;
