// PROTOTYPE test — see src/compile/README.md. Run with:
//   node --experimental-strip-types --test src/compile/test-plan.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { substitute, computeFlagsHash, checkFlagsHash, FlagsHashMismatch } from './plan.ts';
import { CACHE_KEYS } from './cache.ts';
import { canonicalJSON, flagsHash, abiFlagsFrom } from './hash.ts';
import { handleBuild } from './worker.ts';

function makePlan() {
  const plan = {
    schema: 1, kind: 'sketch', family: 'stm32', fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    coreVersion: '2.12.0', target: 'thumbv7em-none-eabi', flagsHash: '',
    defines: ['-DARDUINO_ARCH_STM32', '-DARDUINO=10607'],
    includes: ['/core', '/variant'],
    artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
    steps: [
      { id: 'sketch', tool: 'clang++', argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}',
        '-mcpu=cortex-m4', '-mfpu=fpv4-sp-d16', '-mfloat-abi=hard', '-std=gnu++17'] },
      { id: 'link', tool: 'ld.lld', argv: ['--gc-sections', '{{OBJS}}', '{{LIBS}}', '-o', '/build/app.elf'] },
    ],
  };
  plan.flagsHash = computeFlagsHash(plan);
  return plan;
}

test('substitutes scalar and list placeholders into flat argv', () => {
  const argv = ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{OBJS}}', '{{LIBS}}', 'prefix-{{OUT}}'];
  const got = substitute(argv, {
    IN: '/project/sketch.cpp', OUT: '/build/sketch.o',
    INCLUDES: ['/core', '/variant'], OBJS: ['/build/a.o', '/build/b.o'], LIBS: ['/link/libc.a'],
  });
  assert.deepEqual(got, ['-c', '/project/sketch.cpp', '-o', '/build/sketch.o',
    '/core', '/variant', '/build/a.o', '/build/b.o', '/link/libc.a', 'prefix-/build/sketch.o']);
});

test('flagsHash is deterministic over ABI flags and changes when one changes', () => {
  const plan = makePlan();
  assert.equal(computeFlagsHash(plan), plan.flagsHash);
  const changed = structuredClone(plan);
  changed.steps[0].argv.push('-mfloat-abi=soft'); // forbidden ABI drift
  assert.notEqual(computeFlagsHash(changed), plan.flagsHash);
  const reorderedDefines = structuredClone(plan);
  reorderedDefines.defines.reverse();
  assert.notEqual(computeFlagsHash(reorderedDefines), plan.flagsHash, 'define order is part of the ABI contract');
});

test('computeFlagsHash equals the canonical pack-format recipe byte-for-byte', () => {
  const fixture = {
    defines: ['-DARDUINO=10607', '-DARDUINO_ARCH_STM32'],
    flags: ['-march=armv6-m', '-mcpu=cortex-m0plus', '-mthumb', '-Os'],
  };
  // Independent recipe ported read-only from packs/pack-format.mjs:
  // sha256(canonicalJSON({defines, flags})), keys sorted, arrays in order.
  const expected = crypto.createHash('sha256')
    .update(`{"defines":${canonicalJSON(fixture.defines)},"flags":${canonicalJSON(fixture.flags)}}`)
    .digest('hex');
  assert.equal(flagsHash(fixture), expected);
  assert.equal(computeFlagsHash({ defines: fixture.defines, abiFlags: fixture.flags, steps: [] }), expected);
  assert.deepEqual(abiFlagsFrom(['-Os', '-I/x', '-mcpu=cortex-m0plus', '-w']), ['-Os', '-mcpu=cortex-m0plus']);
});

const REAL_PLAN = '/home/danish1075/Pictures/wasm-compiler/dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/plan.json';
test('real pack flagsHash is reproduced by the prototype hash', { skip: !fs.existsSync(REAL_PLAN) && 'real pack absent' }, () => {
  const real = JSON.parse(fs.readFileSync(REAL_PLAN, 'utf8'));
  assert.equal(computeFlagsHash(real), real.flagsHash);
  assert.equal(computeFlagsHash(real), flagsHash({ flags: real.abiFlags, defines: real.defines }));
});

test('checkFlagsHash refuses a mismatched pack/sketch plan', () => {
  const plan = makePlan();
  assert.doesNotThrow(() => checkFlagsHash(plan));
  const bad = structuredClone(plan);
  bad.flagsHash = '0'.repeat(64);
  assert.throws(() => checkFlagsHash(bad), (e) =>
    e instanceof FlagsHashMismatch && /refusing to link/.test(e.message));
});

test('cache keys are stable and include the flags hash', () => {
  const a = CACHE_KEYS.corePack('stm32', 'nucleo_f411', '2.12.0', 'abc');
  const b = CACHE_KEYS.corePack('stm32', 'nucleo_f411', '2.12.0', 'abc');
  assert.equal(a, b);
  assert.notEqual(a, CACHE_KEYS.corePack('stm32', 'nucleo_f411', '2.12.0', 'def'));
  assert.equal(CACHE_KEYS.object('deadbeef', ['-c', 'x.c']), CACHE_KEYS.object('deadbeef', ['-c', 'x.c']));
});

test('worker prototype refuses to fake a build without cached packs', () => {
  const plan = makePlan();
  const r = handleBuild({ plan, files: {}, toolchainReady: false });
  assert.equal(r.ok, false);
  assert.equal(r.error?.kind, 'compile-unavailable');
  assert.equal(r.steps.length, 0, 'no fabricated build steps');
});
