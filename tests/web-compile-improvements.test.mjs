import test from 'node:test';
import assert from 'node:assert/strict';
import { preprocess } from '../web/preprocess.js';
import { checkAvrAssemblyTabs } from '../web/asm-check.js';
import { parseDiagnostics } from '../web/diagnostics.js';

test('preprocess accepts .S and .s assembly tabs alongside .ino/.cpp/.c/.h', () => {
  const res = preprocess([
    { name: 'main.ino', source: 'void setup() {}\nvoid loop() {}\n' },
    { name: 'fast.S', source: '.global fast_fn\nfast_fn:\n  ret\n' },
    { name: 'raw.s', source: '.global raw_fn\nraw_fn:\n  nop\n' },
    { name: 'helper.cpp', source: 'int helper() { return 1; }\n' },
    { name: 'helper.h', source: 'int helper();\n' },
  ]);
  assert.deepEqual(res.tus, ['helper.cpp']);
  assert.deepEqual(res.asmTus, ['fast.S', 'raw.s']);
  assert.deepEqual(res.headers, ['helper.h']);
});

test('preprocess handles multi-line signatures, default arguments, #if guards, and nested paths', () => {
  const res = preprocess([
    {
      name: 'main.ino',
      source: [
        '#ifdef USE_HELPER',
        'int addScaled(',
        '  int a,',
        '  int scale = 2',
        ') {',
        '  return a * scale;',
        '}',
        '#endif',
        'void setup() {}',
        'void loop() {}',
      ].join('\n'),
    },
    { name: 'src/motor.h', source: 'void motorInit();\n' },
    { name: 'src/motor.cpp', source: '#include "motor.h"\nvoid motorInit() {}\n' },
  ]);
  assert.deepEqual(res.tus, ['src/motor.cpp']);
  assert.deepEqual(res.headers, ['src/motor.h']);
  assert.ok(res.source.includes('#ifdef USE_HELPER\nint addScaled(int a, int scale = 2);\n#endif'), 'prototype keeps #if guard and default arg');
  assert.ok(res.source.includes('int addScaled(int a, int scale) {'), 'definition strips default arg');
  assert.throws(() => preprocess([{ name: '../bad.ino', source: '' }]), /invalid tab name/);
  assert.throws(() => preprocess([{ name: '/abs.ino', source: '' }]), /invalid tab name/);
});

test('checkAvrAssemblyTabs catches out-of-range AVR operands and accepts valid ones', () => {
  const bad = checkAvrAssemblyTabs([
    {
      name: 'bad.S',
      source: [
        'ldi r16, 300',
        'sbi 32, 0',
        'cbi 5, 8',
        'in r16, 64',
        'adiw r24, 64',
      ].join('\n'),
    },
  ]);
  assert.equal(bad.ok, false);
  assert.equal(bad.diagnostics.length, 5);
  assert.ok(bad.stderr.includes('bad.S:1:1: error: ldi immediate 300'));
  assert.ok(bad.stderr.includes('bad.S:2:1: error: sbi I/O address 32'));
  assert.ok(bad.stderr.includes('bad.S:3:1: error: cbi bit number 8'));
  assert.ok(bad.stderr.includes('bad.S:4:1: error: in I/O address 64'));
  assert.ok(bad.stderr.includes('bad.S:5:1: error: adiw immediate 64'));

  const good = checkAvrAssemblyTabs([
    {
      name: 'good.S',
      source: [
        'ldi r16, 0xff ; comment with 999',
        'sbi 5, 7',
        'out 0x18, r16',
        'sbiw r24, 1',
      ].join('\n'),
    },
  ]);
  assert.equal(good.ok, true);
  assert.equal(good.diagnostics.length, 0);
});

test('parseDiagnostics maps /build/<tab> and bare tab names into clickable records', () => {
  const stderr = [
    'main.ino:12:5: error: use of undeclared identifier \'foo\'',
    '/build/helper.cpp:4:9: warning: unused variable \'x\' [-Wunused-variable]',
    'ld.lld: error: undefined symbol: missing_fn',
  ].join('\n');
  const diags = parseDiagnostics(stderr, ['main.ino', 'helper.cpp']);
  assert.equal(diags.length, 3);
  assert.deepEqual(diags[0], {
    file: 'main.ino',
    line: 12,
    col: 5,
    severity: 'error',
    message: "use of undeclared identifier 'foo'",
    pathKind: 'project',
    tab: 'main.ino',
  });
  assert.deepEqual(diags[1], {
    file: '/build/helper.cpp',
    line: 4,
    col: 9,
    severity: 'warning',
    message: "unused variable 'x' [-Wunused-variable]",
    pathKind: 'project',
    tab: 'helper.cpp',
  });
  assert.equal(diags[2].severity, 'error');
  assert.equal(diags[2].tab, null);
});

