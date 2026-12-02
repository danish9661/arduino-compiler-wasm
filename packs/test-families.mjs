#!/usr/bin/env node
// Family registry / hook contract tests. No arduino-cli build needed.
// Run: node packs/test-families.mjs

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { FAMILIES, assertImplemented, fqbnReason, profileFor, UnimplementedFamilyHook } from './families.mjs';

let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.stack}`); process.exitCode = 1; }
}

test('rp2040 is implemented with the four hook slots present', () => {
  assert.equal(FAMILIES.rp2040.implemented, true);
  for (const h of ['transformIncludeTree', 'transformLinkerScript', 'bootArtifacts']) {
    assert.equal(typeof FAMILIES.rp2040.hooks[h], 'function');
  }
  assert.equal(FAMILIES.rp2040.hooks.writeEspImage, null); // not applicable
});

test('rp2040 hooks are the verified identity/artifact set', () => {
  const files = { 'obj/core.a': Buffer.from('x') };
  assert.equal(FAMILIES.rp2040.hooks.transformIncludeTree({ files }), files);
  const ld = { name: 'link/memmap_default.ld', bytes: Buffer.from('MEMORY{}') };
  assert.deepEqual(FAMILIES.rp2040.hooks.transformLinkerScript(ld), ld);
  const boots = FAMILIES.rp2040.hooks.bootArtifacts({
    linkDir: '/core/lib/rp2040', buildDir: '/build', workDir: '/work',
  });
  assert.deepEqual(boots.map(b => b.packPath), [
    'link/boot2.o', 'link/boot2.bin', 'link/ota.o',
  ]);
});

test('avr / stm32 / esp32 are explicitly unimplemented with named reasons', () => {
  for (const id of ['avr', 'stm32', 'esp32']) {
    const f = FAMILIES[id];
    assert.equal(f.implemented, false, id);
    assert.ok(f.reason.length > 40, `${id} needs a descriptive reason`);
    assert.throws(() => assertImplemented(id), e => e.message.includes(`[${id}]`) && e.message.includes(f.reason));
    for (const [name, hook] of Object.entries(f.hooks)) {
      if (hook === null) continue;
      assert.equal(hook.unimplemented, true, `${id}.${name}`);
      assert.throws(() => hook({}), e =>
        e instanceof UnimplementedFamilyHook && e.hook === `${id}.${name}` && e.reason.length > 40);
    }
  }
});

test('esp32 has an ESP image writer stub; avr/stm32 do not', () => {
  assert.equal(typeof FAMILIES.esp32.hooks.writeEspImage, 'function');
  assert.equal(FAMILIES.esp32.hooks.writeEspImage.unimplemented, true);
  assert.equal(FAMILIES.avr.hooks.writeEspImage, null);
  assert.equal(FAMILIES.stm32.hooks.writeEspImage, null);
});

test('pico, pico W and pico 2 have real harvest profiles', () => {
  const expected = {
    'rp2040:rp2040:rpipico': { chip: 'rp2040', target: 'thumbv6m-none-eabi' },
    'rp2040:rp2040:rpipicow': { chip: 'rp2040', target: 'thumbv6m-none-eabi' },
    'rp2040:rp2040:rpipico2': { chip: 'rp2350', target: 'thumbv8m-none-eabi' },
  };
  for (const [fqbn, prof] of Object.entries(expected)) {
    assert.equal(fqbnReason('rp2040', fqbn), null, fqbn);
    assert.deepEqual(profileFor('rp2040', fqbn), prof);
  }
});

test('unsupported pico2 W is named, not silently harvested', () => {
  const b = 'rp2040:rp2040:rpipico2w';
  const r = fqbnReason('rp2040', b);
  assert.ok(r && r.includes(b) && r.length > 60, `${b} reason: ${r}`);
  assert.ok(fqbnReason('avr', 'arduino:avr:uno').includes('[avr]'));
  assert.throws(() => assertImplemented('nope'), /unknown family/);
});

test('build-cores.mjs refuses an unimplemented family without writing a pack', () => {
  const out = '/tmp/opencode/family-test-nopack';
  const r = spawnSync(process.execPath, [
    'packs/build-cores.mjs', '--family', 'avr', '--fqbn', 'arduino:avr:uno',
    '--core', '1.8.8', '--out', out,
  ], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /\[avr\]/);
  assert.match(r.stderr, /LTO IR/);
  assert.ok(!r.stdout.includes('pack:'), 'no pack line may be printed');
});

console.log(`\n${passed} tests passed`);
if (process.exitCode) process.exit(process.exitCode);
