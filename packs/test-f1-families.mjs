#!/usr/bin/env node
// Guards for the STM32 F1 families/hook descriptor: verified profile only,
// named skips for every other F1 pnum, ready=false, no L2 claim, no guessed flags.
//   node --test packs/test-f1-families.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FAMILIES, F1_FQBN, F1_SKIP, getFamily, assertImplemented, fqbnReason,
  profileFor, hooksFor,
} from './families-stm32-f1.mjs';
import { verifyPackFile } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const seam = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/stm32/f1-seam.json'), 'utf8'));
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'packs/f1-pack-report.json'), 'utf8'));

test('stm32 descriptor exposes exactly the one verified F1 profile', () => {
  const f = getFamily('stm32');
  assert.equal(f.implemented, true);
  assert.deepEqual(f.fqbns, [F1_FQBN]);
  assert.deepEqual(Object.keys(f.fqbnProfiles), [F1_FQBN]);
  assert.equal(profileFor('stm32', F1_FQBN).name, 'f1-bluepill-f103c8');
  assert.doesNotThrow(() => assertImplemented('stm32'));
});

test('F1 profile is cortex-m3 / soft float with no guessed hard-float flags', () => {
  const p = profileFor('stm32', F1_FQBN);
  assert.equal(p.target, 'cortex-m3');
  assert.equal(p.floatAbi, 'soft');
  assert.match(p.gccMultilib, /nofp$/);
  assert.ok(p.abiFlags.includes('-mcpu=cortex-m3'));
  assert.ok(p.abiFlags.includes('-mthumb'));
  assert.ok(!p.abiFlags.some(a => /^-mfpu=|-mfloat-abi=hard|v7e-m\+fp/.test(a)));
  assert.deepEqual(p.abiFlags, seam.flags.abiFlags);
  assert.deepEqual(p.defines, seam.flags.defines);
  assert.deepEqual(p.includes, seam.flags.includes);
  assert.equal(p.flagsHash, seam.flags.flagsHash);
});

test('F1 profile points at the verified canonical pack and proves its flagsHash', () => {
  const p = profileFor('stm32', F1_FQBN);
  const packPath = path.join(ROOT, p.pack);
  assert.ok(fs.existsSync(packPath));
  assert.equal(p.packSha256, report.sha256);
  assert.equal(p.packBytes, report.bytes);
  const v = verifyPackFile(packPath, { expectedFlagsHash: p.flagsHash });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.stats.flagsHash, p.flagsHash);
});

test('ready stays false and no L2 is claimed', () => {
  const f = getFamily('stm32');
  assert.equal(f.ready, false);
  assert.equal(f.l2Claim, false);
  assert.equal(f.level, 'L1');
  assert.equal(profileFor('stm32', F1_FQBN).ready, false);
  assert.equal(seam.l2Claim, false);
  assert.equal(seam.ready, false);
  assert.equal(report.ready, false);
});

test('every other F1 pnum is a NAMED SKIP, never a guessed profile', () => {
  assert.equal(fqbnReason('stm32', F1_FQBN), null);
  const skip = FAMILIES.stm32.namedSkips[F1_SKIP];
  assert.ok(skip);
  for (const fqbn of skip.examples) {
    const why = fqbnReason('stm32', fqbn);
    assert.ok(why && why.includes(F1_SKIP), `${fqbn}: missing named skip`);
    assert.ok(why.includes('no harvested/verified F1 profile'));
    assert.equal(profileFor('stm32', fqbn), null);
    assert.equal(hooksFor('stm32', fqbn), null);
  }
  // Rule covers F1 pnums not enumerated in the examples, too.
  const extra = 'STMicroelectronics:stm32:GenF1:pnum=VCCGND_F103ZET6';
  assert.ok(fqbnReason('stm32', extra).includes(F1_SKIP));
  assert.equal(profileFor('stm32', extra), null);
  // Out-of-scope boards get a different named reason.
  assert.ok(fqbnReason('stm32', 'STMicroelectronics:stm32:GenF4:pnum=NUCLEO_F411RE').includes('OUT-OF-SCOPE'));
});

test('F1 hooks return the real pack-local linker script and no boot payload', () => {
  const hooks = hooksFor('stm32', F1_FQBN);
  assert.ok(hooks);
  assert.deepEqual(hooks.transformIncludeTree({ files: { 'include/a.h': Buffer.from('x') } }),
    { 'include/a.h': Buffer.from('x') });
  const r = hooks.transformLinkerScript({ name: 'ldscript.ld', bytes: Buffer.from('upstream') });
  assert.equal(r.name, 'f1-link/combined.ld');
  assert.match(r.bytes.toString('utf8'), /SECTIONS/);
  assert.deepEqual(hooks.bootArtifacts(), []);
  assert.equal(hooks.writeEspImage, null);
});
