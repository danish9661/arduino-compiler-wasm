#!/usr/bin/env node
// Guards for the STM32F1 browser contract: plan.json must carry explicit steps[]
// with the WASI placeholders, pack-relative paths only, and canonical flagsHash
// parity with meta. No browser/L1/L2 claim is made by this test.
//   node --test packs/test-f1-plan-browser.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deserializePack, flagsHash, abiFlagsFrom, verifyPackFile,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'packs/f1-pack-report.json'), 'utf8'));
const packPath = path.join(ROOT, report.packPath);
const packBuf = fs.readFileSync(packPath);
const { meta, plan, files } = deserializePack(packBuf);
const seam = JSON.parse(fs.readFileSync(path.join(ROOT, 'eval/m0/stm32/f1-seam.json'), 'utf8'));
const cc = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'eval/m0/stm32/f1/build/harvest/compile_commands.json'), 'utf8'));
const sketch = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
const ABS = /\/(home|tmp)\/|\.arduino15|wasm-worktrees|wasm-m0/;

const flatTokens = (s) => plan.steps.flatMap(st => st.argv).filter(a => a.includes(s));

test('plan has explicit steps[] with the three browser tools and placeholder argv', () => {
  assert.ok(Array.isArray(plan.steps) && plan.steps.length >= 2, 'plan.steps missing');
  const byId = Object.fromEntries(plan.steps.map(s => [s.id, s]));
  assert.deepEqual(Object.keys(byId).sort(), ['link', 'objcopy', 'sketch']);
  assert.equal(byId.sketch.tool, 'clang');
  assert.equal(byId.link.tool, 'ld.lld');
  assert.equal(byId.objcopy.tool, 'llvm-objcopy');
  assert.ok(byId.sketch.argv.includes('-c'));
  assert.ok(byId.sketch.argv.includes('{{IN}}') && byId.sketch.argv.includes('{{OUT}}'));
  assert.ok(byId.link.argv.some(a => a === '{{LINK_SCRIPT}}' || a.includes('{{LINK_SCRIPT}}')));
  assert.ok(byId.link.argv.includes('{{OBJS}}') && byId.link.argv.includes('{{LIBS}}'));
  for (const ph of ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}', '{{LINK_SCRIPT}}']) {
    assert.ok(flatTokens(ph).length > 0, `placeholder ${ph} unused`);
  }
  assert.ok(plan.placeholders.includes('{{LINK_SCRIPT}}'));
  assert.ok(plan.placeholders.includes('{{DEFINES}}'));
  assert.ok(flatTokens('{{DEFINES}}').length > 0, 'defines placeholder unused');
  // The sketch object slot is a documented plan token, not a host path.
  assert.ok(plan.directObjects.includes('{{SKETCH_OBJ}}'));
});

test('plan and meta contain NO absolute host paths', () => {
  for (const [name, obj] of [['plan', plan], ['meta', meta]]) {
    const text = JSON.stringify(obj);
    assert.ok(!ABS.test(text), `${name} still contains an absolute/machine path`);
    for (const hit of text.match(/"[-I]?\/[^"]*"/g) || []) {
      assert.ok(!hit.startsWith('"/home') && !hit.startsWith('"-I/home'), `${name}: ${hit}`);
    }
  }
  assert.ok(!ABS.test(JSON.stringify(files)), 'pack file map contains host paths');
  assert.equal(meta.counts.steps, plan.steps.length);
});

test('includes are pack-relative and present in the pack', () => {
  assert.ok(Array.isArray(plan.includes) && plan.includes.length > 0);
  for (const inc of plan.includes) {
    assert.ok(inc.startsWith('include/'), `not pack-relative: ${inc}`);
    assert.ok(Object.keys(files).some(f => f.startsWith(inc + '/')), `no pack files under ${inc}`);
  }
  assert.equal(plan.includes.length, 23); // 24 harvested -I dirs minus the user sketch dir
});

test('object and library lists are pack-relative and every entry exists', () => {
  for (const key of ['directObjects', 'libraries']) {
    assert.ok(Array.isArray(plan[key]) && plan[key].length > 0, `${key} missing`);
    for (const entry of plan[key]) {
      if (entry === '{{SKETCH_OBJ}}') continue;
      assert.ok(entry.startsWith('/obj/') || entry.startsWith('/lnk/'), `bad pack path: ${entry}`);
      assert.ok((entry.replace(/^\//, '')) in files, `${key} entry not in pack: ${entry}`);
    }
  }
  assert.ok(plan.directObjects.includes('/obj/core.a'));
  assert.ok(plan.libraries.includes('/lnk/libgcc.a'));
  assert.ok(plan.linkerScript === 'lnk/combined.ld' && plan.linkerScript in files);
});

test('ABI flags/defines are harvested verbatim and flagsHash has parity', () => {
  assert.ok(sketch, 'harvested sketch entry missing');
  assert.deepEqual(plan.abiFlags, abiFlagsFrom(sketch.arguments));
  assert.deepEqual(plan.defines, sketch.arguments.filter(a => a.startsWith('-D')));
  assert.ok(!plan.abiFlags.some(a => /^-mfpu=|-mfloat-abi=hard|cortex-m4/.test(a)),
    'F1 must not carry F411 hard-float flags');
  const canonical = flagsHash({ flags: plan.abiFlags, defines: plan.defines });
  assert.equal(canonical, plan.flagsHash);
  assert.equal(meta.flagsHash, plan.flagsHash);
  assert.equal(seam.flags.flagsHash, plan.flagsHash);
  assert.equal(report.flagsHash, plan.flagsHash);
  const v = verifyPackFile(packPath, { expectedFlagsHash: plan.flagsHash });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.equal(v.stats.bytes, report.bytes);
});
