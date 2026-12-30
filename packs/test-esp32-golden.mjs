#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Worktree copy of test-esp32-golden.mjs. Resolves the regenerated deterministic
// golden artifacts relative to the GOLDEN FILE directory (where the collected
// build artifacts actually live), instead of the stale repo-root relative paths.
// Reads the plan from the read-only main lane. Passes from a main-lane cwd.
// No L1/L2 claim.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(new URL('..', import.meta.url).pathname);
const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const evalDir = join(MAIN, 'eval/m0/esp32');
const goldenRoot = join(root, 'eval/golden/esp32');
const plan = JSON.parse(readFileSync(join(evalDir, 'plan.json'), 'utf8'));
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const BOARDS = [
  { board: 'esp32', build: 'build/reference' },
  { board: 'esp32c3', build: 'build/c3' },
];
const BINARY_RE = /\.(elf|bin|hex|uf2|tar|br|o|a|map)$/i;
const FAKE_L2_RE = /L2\s*(PASS|VERIFIED)|serialMatch\s*:\s*true|needles\s*:\s*\{[^}]*[a-z]/i;
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};
const artifactPath = (dir, meta) => {
  for (const p of [resolve(dir, meta.path), join(root, meta.path), join(MAIN, meta.path)]) {
    if (existsSync(p)) return p;
  }
  return resolve(dir, meta.path);
};

for (const b of BOARDS) {
  const dir = join(goldenRoot, b.board, 'blink');
  const hashes = JSON.parse(readFileSync(join(dir, 'sha256.json'), 'utf8'));
  const sizesDoc = JSON.parse(readFileSync(join(dir, 'sizes.json'), 'utf8'));
  const source = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8'));

  check(hashes.fqbn === source.fqbn && source.fqbn.startsWith('esp32:esp32:'),
    `${b.board}: fqbn identity`, source.fqbn);
  check(source.coreVersion === '3.3.10' && source.arduinoCliVersion === '1.5.1'
    && source.flagsHash === plan.flagsHash,
  `${b.board}: core/CLI/flagsHash provenance`, source.flagsHash.slice(0, 12));

  let allHashesOk = true;
  for (const [name, meta] of Object.entries(hashes.artifacts)) {
    const p = artifactPath(dir, meta);
    const ok = existsSync(p) && sha(p) === meta.sha256 && readFileSync(p).length === meta.bytes;
    check(ok, `${b.board}: ${name} hash/size`, meta.sha256.slice(0, 12));
    allHashesOk &&= ok;
  }

  const elf = artifactPath(dir, hashes.artifacts.elf);
  const out = spawnSync('/usr/bin/llvm-readelf', ['-S', elf], { encoding: 'utf8' }).stdout || '';
  let sectionsOk = true;
  for (const [name, want] of Object.entries(sizesDoc.sections)) {
    const line = out.split('\n').find((l) => l.includes(`] ${name} `));
    const m = line && /\[\s*\d+\]\s+(\S+)\s+\S+\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/.exec(line);
    const got = m ? parseInt(m[4], 16) : null;
    sectionsOk &&= got === want.size;
  }
  check(sectionsOk, `${b.board}: section sizes match reference ELF`,
    `${Object.keys(sizesDoc.sections).length} sections`);

  const files = readdirSync(dir);
  const binaries = files.filter((f) => BINARY_RE.test(f));
  check(binaries.length === 0, `${b.board}: golden dir contains no binaries`,
    binaries.join(', ') || 'none');
  check(!existsSync(join(dir, 'serial.txt')) && !existsSync(join(dir, 'telemetry.json'))
    && source.serial.status === 'pending' && source.telemetry.status === 'pending'
    && source.serial.present === false && source.telemetry.present === false,
  `${b.board}: serial/telemetry absent with status pending`);
  const fake = files.filter((f) => f.endsWith('.json') && FAKE_L2_RE.test(readFileSync(join(dir, f), 'utf8')));
  check(fake.length === 0, `${b.board}: rejects fake L2 evidence`, fake.join(', ') || 'none');
  check(allHashesOk, `${b.board}: all artifact hashes recomputed OK`);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} — golden identity vectors (worktree path fix, no L1/L2 claim)`);
process.exitCode = failures === 0 ? 0 : 1;
