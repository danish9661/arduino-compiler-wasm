#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Worktree copy of test-esp-image.mjs. Uses the COLLECTED deterministic -g0
// classic artifacts under eval/m0/esp32/determinism/build/esp32-1 as the
// reference (the old debug reference/meta in the main lane is stale), and
// regenerates meta.json from those bytes. Passes from a main-lane cwd.
// No L1/L2 claim.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(new URL('..', import.meta.url).pathname);
const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const refDir = resolve(process.argv[2] ?? join(root, 'eval/m0/esp32/determinism/build/esp32-1'));
const outDir = resolve(process.argv[3] ?? join(root, 'eval/m0/esp32/image'));
mkdirSync(outDir, { recursive: true });
const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');
const node = process.execPath;
const manifest = JSON.parse(readFileSync(join(MAIN, 'eval/m0/esp32/harvest/manifest.json'), 'utf8'));
const flagsHash = manifest.flagsHash;
const metaPath = join(outDir, 'meta.json');

function run(argv) {
  const r = spawnSync(node, argv, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '');
  const m = out.match(/sha256=([0-9a-f]{64})/);
  return { ok: r.status === 0, status: r.status, sha: m ? m[1] : null, output: out };
}

const elf = `${refDir}/sketch.ino.elf`;
const appRef = `${refDir}/sketch.ino.bin`;
const mergedRef = `${refDir}/sketch.ino.merged.bin`;
const appOut = `${outDir}/app.candidate.bin`;
const mergedOut = `${outDir}/merged.candidate.bin`;

// Provenance is regenerated from the collected deterministic reference bytes.
writeFileSync(metaPath, JSON.stringify({
  schema: 1, flagsHash,
  elfSha256: hash(elf), appSha256: hash(appRef),
  source: 'deterministic -g0 reference under eval/m0/esp32/determinism/build/esp32-1',
  note: 'old debug meta superseded',
}, null, 2) + '\n');

let failures = 0;
const check = (label, got, wantBytes) => {
  const wantHash = hash(wantBytes);
  const ok = got.sha === wantHash;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: sha256=${got.sha ?? 'n/a'} expected=${wantHash}`);
  if (!ok) failures++;
  return ok;
};

const app = run([
  `${MAIN}/packs/esp-image.mjs`, '--elf', elf, '--out', appOut,
  '--meta', metaPath, '--flags-hash', flagsHash,
  '--flash-mode', 'dio', '--flash-size', '4MB', '--flash-freq', '80m',
  '--elf-sha256-offset', '0xb0', '--oracle', appRef,
]);
check('app image (ELF -> 0xE9 image, byte-for-byte, provenance bound)', app, appRef);

const merged = run([
  `${MAIN}/packs/esp-merge.mjs`, '--board', 'esp32',
  '--bootloader', `${refDir}/sketch.ino.bootloader.bin`,
  '--partitions', `${refDir}/sketch.ino.partitions.bin`,
  '--boot-app0', `${refDir}/boot_app0.bin`,
  '--app', appOut, '--out', mergedOut, '--oracle', mergedRef,
  '--meta', metaPath, '--flags-hash', flagsHash,
]);
check('merged image (bootloader@0x1000, parts@0x8000, boot_app0@0xe000, app@0x10000)', merged, mergedRef);

const pass = run([
  `${MAIN}/packs/esp-image.mjs`, '--app', appRef, '--out', `${outDir}/app.passthrough.bin`,
  '--meta', metaPath, '--flags-hash', flagsHash, '--oracle', appRef,
]);
check('prebuilt app.bin pass-through (provenance bound)', pass, appRef);

const badMeta = JSON.parse(readFileSync(metaPath, 'utf8'));
badMeta.flagsHash = '0'.repeat(64);
const badPath = `${outDir}/meta.bad-flags.json`;
writeFileSync(badPath, JSON.stringify(badMeta, null, 2) + '\n');
const badOut = `${outDir}/app.must-not-exist.bin`;
const neg = run([
  `${MAIN}/packs/esp-image.mjs`, '--elf', elf, '--out', badOut,
  '--meta', badPath, '--flags-hash', flagsHash, '--oracle', appRef,
]);
const negOk = !neg.ok && /flagsHash mismatch/.test(neg.output);
console.log(`${negOk ? 'PASS' : 'FAIL'} negative: swapped flagsHash refused (exit=${neg.status})`);
if (!negOk) failures++;

const noProv = JSON.parse(readFileSync(metaPath, 'utf8'));
delete noProv.elfSha256;
const noProvPath = `${outDir}/meta.no-provenance.json`;
writeFileSync(noProvPath, JSON.stringify(noProv, null, 2) + '\n');
const neg2 = run([
  `${MAIN}/packs/esp-image.mjs`, '--elf', elf, '--out', `${outDir}/app.must-not-exist-2.bin`,
  '--meta', noProvPath, '--flags-hash', flagsHash,
]);
const neg2Ok = !neg2.ok && /no provenance hash/.test(neg2.output);
console.log(`${neg2Ok ? 'PASS' : 'FAIL'} negative: missing provenance hash refused (exit=${neg2.status})`);
if (!neg2Ok) failures++;

const stillSame = hash(appOut) === hash(appRef) && hash(mergedOut) === hash(mergedRef);
console.log(`${stillSame ? 'PASS' : 'FAIL'} valid artifacts unchanged after negative tests`);
if (!stillSame) failures++;

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} — outputs in ${outDir}`);
process.exitCode = failures === 0 ? 0 : 1;
