#!/usr/bin/env node
// Guards for the native F1 L1 seam report: §9.3 bands, 0 unresolved, soft float,
// canonical flagsHash, real artifacts, and no L2 / ready claim.
//   node --test packs/test-f1-seam.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { flagsHash } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const seam = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/stm32/f1-seam.json'), 'utf8'));
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test('F1 seam is an L1 pass under the §9.3 bands with zero unresolved', () => {
  assert.equal(seam.fqbn, 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8');
  assert.equal(seam.board, 'BLUEPILL_F103C8');
  assert.equal(seam.verdict, 'L1-build pass');
  assert.equal(seam.l1, true);
  assert.equal(seam.level, 'L1');
  assert.equal(seam.unresolved.count, 0);
  assert.deepEqual(seam.unresolved.hard, []);
  assert.ok(seam.gates.zeroHardUnresolved);
  assert.ok(seam.gates.clangCompiled && seam.gates.lldLinked && seam.gates.elfValid);
  assert.ok(seam.bands.text && seam.bands.ram);
  assert.equal(seam.bands.source, 'plan.md §9.3: text -10%..+25%, RAM ±10%, 0 unresolved');
  assert.ok(seam.deltas.textPct >= -10 && seam.deltas.textPct <= 25);
  assert.ok(seam.deltas.ramPct >= -10 && seam.deltas.ramPct <= 10);
});

test('F1 seam uses soft-float Cortex-M3 flags, never the F411 hard-float flags', () => {
  assert.equal(seam.target, 'cortex-m3');
  assert.equal(seam.floatAbi, 'soft');
  assert.match(seam.flags.compilerFromMultilibDir, /nofp$/);
  const f = seam.flags.abiFlags;
  assert.ok(f.includes('-mcpu=cortex-m3'));
  assert.ok(f.includes('-mthumb'));
  assert.ok(!f.some(a => /^-mfpu=|-mfloat-abi=hard|cortex-m4|v7e-m/.test(a)));
  assert.equal(seam.elfValidity.softFloatABI, true);
  assert.equal(seam.elfValidity.hardFloatABI, false);
  assert.match(seam.elfValidity.flags, /soft-float ABI/);
  assert.equal(seam.elfValidity.machineARM, true);
  assert.equal(seam.elfValidity.executable, true);
});

test('flagsHash is the canonical hash of the harvested ABI flags and defines', () => {
  const h = flagsHash({ flags: seam.flags.abiFlags, defines: seam.flags.defines });
  assert.equal(seam.flags.flagsHash, h);
  assert.match(h, /^[0-9a-f]{64}$/);
});

test('seam bundles the real core.a plus the exact direct GCC object list', () => {
  assert.equal(seam.link.gccBuiltObjects, seam.link.directObjects.length);
  assert.ok(seam.link.directObjects.length > 100);
  assert.equal(seam.link.clangBuiltObjects, 1);
  const refDir = path.dirname(seam.artifacts.compileCommands);
  for (const rel of seam.link.directObjects) {
    assert.ok(fs.existsSync(path.join(refDir, rel)), `direct object missing: ${rel}`);
  }
  assert.ok(fs.existsSync(seam.artifacts.coreA));
  assert.ok(seam.link.linkerScripts.transforms.length >= 2);
  assert.ok(seam.libs.libgcc.path.includes('nofp'));
  assert.ok(seam.libs.libstdcxxNano.path.includes('nofp'));
});

test('seam artifacts exist with the recorded sha256, and L2/ready stay false', () => {
  for (const [key, p] of [['reference', seam.reference.elf], ['candidate', seam.candidate.elf]]) {
    assert.ok(fs.existsSync(p), `${key} ELF missing`);
    assert.equal(sha(p), seam[key].sha256);
  }
  assert.equal(seam.l2Claim, false);
  assert.equal(seam.ready, false);
});
