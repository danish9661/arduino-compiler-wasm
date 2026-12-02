#!/usr/bin/env node
// Plugs the AVR hook into a local copy of families.mjs and proves an Uno pack
// is really produced. Never edits main-lane files or the upstream package.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { FAMILIES, assertImplemented, fqbnReason } from './families-avr-local.mjs';
import {
  hooks, familyDescriptor, CORE_DIR, GCC_PKG,
} from './avr-family-hook.mjs';
import { sha256, deserializePack, verifyPackFile } from './pack-format.mjs';

const UP_PGM = path.join(GCC_PKG, 'avr/include/avr/pgmspace.h');
const UP_SCRIPT = path.join(GCC_PKG, 'avr/lib/ldscripts/avr5.xn');
const SHA_PGM = '5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45';
const SHA_PGM_FIX = 'd3308d89895f616571188180f59ca6c539dc05b85221d7510c2c7b23a7b5d9c6';
const SHA_SCRIPT = '064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954';
const SHA_SCRIPT_FIX = 'e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422';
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
const h = (b) => crypto.createHash('sha256').update(b).digest('hex');
const shaPath = (p) => h(fs.readFileSync(p));

// 1. Registry snapshot is AVR-owned and self-contained. The main-lane registry
// is RP2040-owned and may gain boards; this test must not depend on its bytes.
check('AVR-owned registry snapshot is self-contained',
  FAMILIES.avr.id === 'avr' && familyDescriptor.fqbns.length === 4 &&
  !String(new URL(import.meta.url).pathname).includes('main'),
  familyDescriptor.fqbns.join(', '));

// 2. Plug the hook into the frozen-registry entry (entries are mutable objects).
const beforePgm = shaPath(UP_PGM), beforeScript = shaPath(UP_SCRIPT);
Object.assign(FAMILIES.avr, {
  implemented: familyDescriptor.implemented, reason: familyDescriptor.reason,
  hooks: familyDescriptor.hooks,
  unimplementedFqbns: familyDescriptor.unimplementedFqbns,
});
let implemented = false;
try { assertImplemented('avr'); implemented = true; } catch (e) { console.error(e.message); }
check('registry accepts AVR after hook plug-in', implemented);
check('all four harvestable boards are allowed FQBNs',
  ['arduino:avr:uno', 'arduino:avr:nano:cpu=atmega328old', 'arduino:avr:mega:cpu=atmega2560', 'arduino:avr:leonardo']
    .every((b) => fqbnReason('avr', b) === null));
check('attiny85 is a named stub with the exact CLI error',
  String(fqbnReason('avr', 'arduino:avr:attiny85')).includes('Invalid FQBN: board arduino:avr:attiny85 not found'));

// 3. Hook transforms operate on in-memory copies and are idempotent.
const key = 'include/system/avr/pgmspace.h';
const files = { [key]: fs.readFileSync(UP_PGM) };
const once = hooks.transformIncludeTree({ files });
check('include hook transform sha',
  beforePgm === SHA_PGM && h(once[key]) === SHA_PGM_FIX);
const twice = hooks.transformIncludeTree({ files: once });
check('include hook is idempotent', h(once['include/system/avr/pgmspace.h']) === h(twice['include/system/avr/pgmspace.h']));
const s1 = hooks.transformLinkerScript({ name: 'link/avr5.xn', bytes: fs.readFileSync(UP_SCRIPT) });
const s2 = hooks.transformLinkerScript({ name: 'link/avr5.xn', bytes: s1.bytes });
check('script hook transform sha', beforeScript === SHA_SCRIPT && h(s1.bytes) === SHA_SCRIPT_FIX);
check('script hook is idempotent', s1.bytes.equals(s2.bytes));
check('bootArtifacts sources exist and are per-board',
  ['arduino:avr:uno', 'arduino:avr:nano:cpu=atmega328old', 'arduino:avr:mega:cpu=atmega2560', 'arduino:avr:leonardo']
    .every((b) => {
      const a = hooks.bootArtifacts({ fqbn: b });
      return a.length === 2 && a.every((x) => fs.existsSync(x.source));
    }) &&
  hooks.bootArtifacts({ fqbn: 'arduino:avr:nano:cpu=atmega328old' }).some((a) => a.packPath.includes('ATmegaBOOT')) &&
  hooks.bootArtifacts({ fqbn: 'arduino:avr:mega:cpu=atmega2560' }).some((a) => a.packPath.includes('stk500boot')) &&
  hooks.bootArtifacts({ fqbn: 'arduino:avr:leonardo' }).some((a) => a.packPath.includes('Caterina')));

// 4. Build wrapper really produces an Uno pack with a real flagsHash.
const out = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-family-hook-test-'));
let result;
try { result = hooks.build({ out }); }
catch (e) { check('build wrapper produced a pack', false, String(e.stderr || e.message).slice(0, 400)); final(); }
function findPack(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findPack(p); if (r) return r; }
    else if (e.name === 'pack.tar.br') return p;
  }
  return null;
}
const packPath = findPack(out);
check('build wrapper produced a pack', !!packPath, result.packPath);
const v = verifyPackFile(packPath);
check('pack verifies offline', v.ok, v.errors.join('; '));
check('flagsHash is real (not a placeholder)',
  /^[0-9a-f]{64}$/.test(result.flagsHash) && result.flagsHash === path.basename(path.dirname(packPath)) &&
  result.flagsHash === v.meta.flagsHash && result.flagsHash === v.plan.flagsHash,
  result.flagsHash);
const unpacked = deserializePack(fs.readFileSync(packPath));
check('pack contains transformed pgmspace.h',
  h(unpacked.files['include/system/avr/pgmspace.h']) === SHA_PGM_FIX);
check('pack contains transformed avr5.xn',
  h(unpacked.files['link/avr5.xn']) === SHA_SCRIPT_FIX);
check('pack contains plain non-LTO core.a',
  !unpacked.files['obj/core.a'].includes('.gnu.lto_'));

// 5. Upstream untouched throughout.
check('upstream pgmspace.h unchanged', shaPath(UP_PGM) === beforePgm);
check('upstream avr5.xn unchanged', shaPath(UP_SCRIPT) === beforeScript);
console.log(`pack: ${result.packPath} (${result.bytes} B, sha ${result.sha256.slice(0, 16)}…)`);
final();
