#!/usr/bin/env node
// Catalog integrity: pack existence/hash/size, flagsHash parity with the Uno
// core pack, and no verified:true without an actual L2 report. No fake verification.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack, verifyPackFile, sha256 } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const catalogPath = path.join(ROOT, 'dist/packs/catalog.json');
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
if (!fs.existsSync(catalogPath)) { check('catalog.json exists', false); final(); }
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
check('catalog schema is 1', catalog.schema === 1);
check('catalog has the five bundled libraries', catalog.libraries.length === 5, `${catalog.libraries.length}`);
check('one version per library name',
  new Set(catalog.libraries.map((l) => l.name)).size === catalog.libraries.length);

const coreRoot = path.join(ROOT, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHashDir = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
const corePath = path.join(coreRoot, coreHashDir, 'pack.tar.br');
const core = deserializePack(fs.readFileSync(corePath));
check('core flagsHash matches catalog',
  core.meta.flagsHash === catalog.coreFlagsHash && path.basename(coreHashDir) === catalog.coreFlagsHash,
  catalog.coreFlagsHash);

for (const entry of catalog.libraries) {
  const packRel = entry.packs?.avr?.path || entry.packPath;
  const p = path.join(ROOT, packRel || '');
  check(`${entry.name}: pack exists`, !!packRel && fs.existsSync(p), packRel);
  if (!fs.existsSync(p)) continue;
  const buf = fs.readFileSync(p);
  check(`${entry.name}: bytes match`, buf.length === entry.packs.avr.bytes, `${buf.length}/${entry.packs.avr.bytes}`);
  check(`${entry.name}: sha256 matches`, sha256(buf) === entry.packs.avr.sha256, entry.packs.avr.sha256.slice(0, 16));
  const v = verifyPackFile(p, { expectedFlagsHash: catalog.coreFlagsHash });
  check(`${entry.name}: verify.mjs rules pass`, v.ok, v.errors.join('; '));
  const unpacked = deserializePack(buf);
  check(`${entry.name}: pack flagsHash parity`,
    unpacked.meta.flagsHash === catalog.coreFlagsHash && unpacked.plan.flagsHash === catalog.coreFlagsHash);
  check(`${entry.name}: version pinned`, unpacked.meta.version === entry.version, `${entry.version}/${unpacked.meta.version}`);
  for (const [family, value] of Object.entries(entry.verified || {})) {
    if (value !== true) { check(`${entry.name}: verified.${family} honest (false)`, true); continue; }
    const rp = entry.l2Report ? path.join(ROOT, entry.l2Report)
      : path.join(ROOT, 'eval/report/avr', `${entry.name}.json`);
    const hasL2 = fs.existsSync(rp) && (() => {
      const j = JSON.parse(fs.readFileSync(rp, 'utf8'));
      return j.verdict === 'pass' && /L2/.test(String(j.level || ''));
    })();
    check(`${entry.name}: verified.${family} has L2 report`, hasL2, path.relative(ROOT, rp));
  }
}

// Unknown-library skip path must be named and must not publish a fake pack.
const skip = spawnSync(process.execPath,
  ['packs/build-libs-avr.mjs', '--all', '--only', 'DefinitelyNotAnInstalledLibrary'],
  { cwd: ROOT, encoding: 'utf8' });
const skipText = (skip.stdout || '') + (skip.stderr || '');
check('unknown library is SKIPped with a named reason',
  skip.status === 0 && /SKIP DefinitelyNotAnInstalledLibrary:/.test(skipText) && !/wrote .* library packs/.test(skipText),
  skipText.trim().split('\n').slice(0, 3).join(' | '));
check('skip path wrote no fake pack',
  !fs.existsSync(path.join(ROOT, 'dist/packs/libs/definitelynotaninstalledlibrary')));
final();
