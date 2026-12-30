#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Guards for the deterministic F411 core pack: plan steps[], pack-relative paths,
// canonical flagsHash parity, real pack verification from main, and L1 evidence.
// NATIVE-ONLY; no browser/L2/ready claim is made by this test.
//   node --test packs/test-f411-core.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const { deserializePack, flagsHash, abiFlagsFrom, verifyPackFile } =
  await import(path.join(MAIN, 'packs/pack-format.mjs'));

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'packs/f411-pack-report.json'), 'utf8'));
const packPath = path.join(ROOT, report.packPath);
const packBuf = fs.readFileSync(packPath);
const { meta, plan, files } = deserializePack(packBuf);
const l1 = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/stm32/f411-pack.json'), 'utf8'));
const cc = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'eval/m0/stm32/f411/build/harvest/compile_commands.json'), 'utf8'));
const sketch = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
const ABS = /\/(home|tmp)\/|\.arduino15|wasm-worktrees|wasm-m0/;
const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';

test('pack is the F411 hard-float board, not F1', () => {
  assert.equal(plan.fqbn, FQBN);
  assert.equal(meta.fqbn, FQBN);
  assert.equal(plan.board, 'NUCLEO_F411RE');
  assert.equal(plan.target, 'cortex-m4');
  assert.equal(plan.floatAbi, 'hard');
  assert.ok(plan.abiFlags.includes('-mcpu=cortex-m4'));
  assert.ok(plan.abiFlags.includes('-mfpu=fpv4-sp-d16'));
  assert.ok(plan.abiFlags.includes('-mfloat-abi=hard'));
  assert.ok(!plan.abiFlags.some(a => /cortex-m3|-mfpu=|cortex-m4/.test(a) && a.includes('cortex-m3')));
  assert.ok(!plan.abiFlags.some(a => a.includes('nofp')));
});

test('plan has explicit steps[] with all browser placeholders', () => {
  assert.ok(Array.isArray(plan.steps) && plan.steps.length >= 2);
  const byId = Object.fromEntries(plan.steps.map(s => [s.id, s]));
  assert.deepEqual(Object.keys(byId).sort(), ['link', 'objcopy', 'sketch']);
  assert.equal(byId.sketch.tool, 'clang');
  assert.equal(byId.link.tool, 'ld.lld');
  assert.equal(byId.objcopy.tool, 'llvm-objcopy');
  const all = plan.steps.flatMap(s => s.argv);
  for (const ph of ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}', '{{OBJS}}', '{{LIBS}}',
    '{{LINK_SCRIPT}}', '{{SKETCH_OBJ}}']) {
    assert.ok(all.some(a => a.includes(ph)) || (ph === '{{SKETCH_OBJ}}' && plan.directObjects.includes(ph)),
      `placeholder ${ph} unused`);
  }
  assert.ok(byId.sketch.argv.includes('-c'));
  assert.ok(byId.link.argv.some(a => a.includes('--script={{LINK_SCRIPT}}')));
  assert.equal(plan.steps.length, meta.counts.steps);
});

test('plan and meta contain NO absolute host paths', () => {
  for (const [name, obj] of [['plan', plan], ['meta', meta]]) {
    assert.ok(!ABS.test(JSON.stringify(obj)), `${name} still contains an absolute path`);
  }
  assert.ok(!ABS.test(JSON.stringify(files)), 'pack file map contains host paths');
});

test('pack-relative includes/objects/libraries/linkerScript all exist in pack', () => {
  assert.ok(plan.includes.length > 0);
  for (const inc of plan.includes) {
    assert.ok(inc.startsWith('include/'), `not pack-relative: ${inc}`);
    assert.ok(Object.keys(files).some(f => f.startsWith(inc + '/')), `missing files under ${inc}`);
  }
  for (const key of ['directObjects', 'libraries']) {
    assert.ok(Array.isArray(plan[key]) && plan[key].length > 0);
    for (const entry of plan[key]) {
      if (entry === '{{SKETCH_OBJ}}') continue;
      assert.ok(entry.startsWith('/obj/') || entry.startsWith('/lnk/'), `bad pack path: ${entry}`);
      assert.ok(entry.slice(1) in files, `${key} entry not in pack: ${entry}`);
    }
  }
  assert.ok(plan.directObjects.includes('/obj/core.a'));
  assert.ok(plan.libraries.includes('/lnk/libgcc.a'));
  assert.ok(plan.linkerScript === 'lnk/combined.ld' && plan.linkerScript in files);
});

test('ABI flags/defines are harvested verbatim and flagsHash has full parity', () => {
  assert.ok(sketch, 'harvested sketch entry missing');
  assert.deepEqual(plan.abiFlags, abiFlagsFrom(sketch.arguments));
  assert.deepEqual(plan.defines, sketch.arguments.filter(a => a.startsWith('-D')));
  assert.equal(plan.abiDefines.length, 2);
  const canonical = flagsHash({ flags: plan.abiFlags, defines: plan.defines });
  assert.equal(canonical, plan.flagsHash);
  assert.equal(meta.flagsHash, plan.flagsHash);
  assert.equal(l1.flags.flagsHash, plan.flagsHash);
  assert.equal(report.flagsHash, plan.flagsHash);
  const v = verifyPackFile(packPath, { expectedFlagsHash: plan.flagsHash });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.stats.bytes, report.bytes);
  assert.equal(v.stats.flagsHash, plan.flagsHash);
});

test('native L1 evidence is a pass with zero unresolved and §9.3 bands', () => {
  assert.equal(l1.fqbn, FQBN);
  assert.equal(l1.verdict, 'L1-build pass');
  assert.equal(l1.l1, true);
  assert.equal(l1.unresolved.count, 0);
  assert.deepEqual(l1.unresolved.hard, []);
  assert.equal(l1.gates.zeroHardUnresolved, true);
  assert.equal(l1.gates.elfValid, true);
  assert.ok(l1.elfValidity.hardFloatABI);
  assert.ok(l1.bands.text && l1.bands.ram);
  assert.ok(l1.deltas.textPct >= -10 && l1.deltas.textPct <= 25);
  assert.ok(l1.deltas.ramPct >= -10 && l1.deltas.ramPct <= 10);
  assert.ok(fs.existsSync(l1.reference.elf) && fs.existsSync(l1.candidate.elf));
  assert.equal(l1.l2Claim, false);
  assert.equal(l1.ready, false);
});
