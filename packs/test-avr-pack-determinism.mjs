#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Proves the AVR pack is byte-identical for identical inputs via BOTH the CLI
// (build-cores-avr.mjs) and the family hook, with canonical tar/metadata and an
// offline verify.mjs gate. No wall-clock or absolute-path provenance allowed.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { brotliDecompressSync } from 'node:zlib';
import { sha256, deserializePack, verifyPackFile } from './pack-format.mjs';
import { ROOT as HOOK_ROOT, hooks } from './avr-family-hook.mjs';

const ROOT = HOOK_ROOT;
const CLI = path.join(ROOT, 'packs/build-cores-avr.mjs');
const GCCH = `${HOME_DIR}/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7`;
const UP_PGM = path.join(GCCH, 'avr/include/avr/pgmspace.h');
const UP_SCRIPT = path.join(GCCH, 'avr/lib/ldscripts/avr5.xn');
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
function final() {
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
function findPack(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findPack(p); if (r) return r; }
    else if (e.name === 'pack.tar.br') return p;
  }
  return null;
}
const before = { pgm: sha256(fs.readFileSync(UP_PGM)), script: sha256(fs.readFileSync(UP_SCRIPT)) };
const cleanEnv = { ...process.env };
delete cleanEnv.SOURCE_DATE_EPOCH;

// 1. Two rebuilds through the CLI.
const dirs = Array.from({ length: 4 }, () => fs.mkdtempSync(path.join('/tmp/opencode', 'avr-det-test-')));
for (const d of dirs.slice(0, 2)) execFileSync(process.execPath, [CLI, '--out', d], { env: cleanEnv, stdio: 'pipe' });
// 2. Two rebuilds through the family hook (same canonical serializer).
const savedEpoch = process.env.SOURCE_DATE_EPOCH;
delete process.env.SOURCE_DATE_EPOCH;
for (const d of dirs.slice(2)) hooks.build({ out: d });
if (savedEpoch !== undefined) process.env.SOURCE_DATE_EPOCH = savedEpoch;

const packs = dirs.map(findPack);
check('all four entry-point builds produced a pack', packs.every(Boolean));
if (packs.some((p) => !p)) final();
const shas = packs.map((p) => sha256(fs.readFileSync(p)));
const sizes = packs.map((p) => fs.statSync(p).size);
console.log('shas:', shas.join('\n      '));
console.log('sizes:', sizes.join(', '));
check('CLI rebuilds are byte-identical', shas[0] === shas[1]);
check('hook rebuilds are byte-identical', shas[2] === shas[3]);
check('CLI and hook share the same pack bytes', new Set(shas).size === 1);

// 3. Metadata provenance must be canonical, not wall-clock / machine-specific.
const unpacked = deserializePack(fs.readFileSync(packs[0]));
const m = unpacked.meta;
check('builtAt is the fixed epoch', m.builtAt === '1970-01-01T00:00:00.000Z', m.builtAt);
check('sourceDateEpoch recorded', m.sourceDateEpoch === 0);
check('cliArgs has no absolute local path',
  !m.cliArgs.some((a) => a.startsWith('/')) && m.cliArgs.includes('eval/m0/avr/sketch'),
  JSON.stringify(m.cliArgs.slice(0, 5)));
check('flagsHash is real and matches both meta/plan',
  /^[0-9a-f]{64}$/.test(m.flagsHash) && m.flagsHash === unpacked.plan.flagsHash);

// 4. Canonical tar: sorted member names, mode 0644, mtime 0, type '0'.
const tar = brotliDecompressSync(fs.readFileSync(packs[0]));
const names = [];
let off = 0, bad = [];
while (off + 512 <= tar.length) {
  const h = tar.subarray(off, off + 512);
  if (h.every((b) => b === 0)) break;
  const name = h.toString('utf8', 0, 100).replace(/\0.*$/, '');
  const prefix = h.toString('utf8', 345, 500).replace(/\0.*$/, '');
  names.push(prefix ? prefix + '/' + name : name);
  const mode = h.toString('utf8', 100, 108);
  const mtime = h.toString('utf8', 136, 148);
  const type = h.toString('utf8', 156, 157);
  if (mode !== '0000644\0' || mtime !== '00000000000\0' || type !== '0')
    bad.push(`${names.at(-1)}: mode=${JSON.stringify(mode)} mtime=${JSON.stringify(mtime)} type=${type}`);
  const size = parseInt(h.toString('utf8', 124, 136).replace(/\0/g, '').trim(), 8);
  off += 512 + size + ((512 - (size % 512)) % 512);
}
check('tar members are path-sorted', JSON.stringify(names) === JSON.stringify([...names].sort()), `${names.length} members`);
check('tar modes/mtimes/types are canonical', bad.length === 0, bad.slice(0, 3).join(' | '));

// 5. Canonical verifier (the exact command CI runs).
const verifyDir = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-det-verify-'));
// Place the pack under a fresh tree and run verify there.
const target = path.join(verifyDir, 'cores/avr/1.8.8/arduino-avr-uno', m.flagsHash, 'pack.tar.br');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.copyFileSync(packs[0], target);
const vr = spawnSync('node', [path.join(ROOT, 'packs/verify.mjs'), verifyDir], { encoding: 'utf8' });
check('verify.mjs passes 1/1', vr.status === 0 && vr.stdout.includes('1/1 packs OK'), (vr.stdout + vr.stderr).trim().split('\n').slice(-2).join(' | '));
check('verifyPackFile also passes', verifyPackFile(packs[0]).ok);

// 6. Upstream untouched.
check('upstream pgmspace.h unchanged', sha256(fs.readFileSync(UP_PGM)) === before.pgm);
check('upstream avr5.xn unchanged', sha256(fs.readFileSync(UP_SCRIPT)) === before.script);
console.log(`canonical pack sha256: ${shas[0]} (${sizes[0]} B)`);
final();
