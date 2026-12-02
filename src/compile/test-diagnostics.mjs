// PROTOTYPE test — see src/compile/README.md.
//   node --experimental-strip-types --test src/compile/test-diagnostics.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDiagnostics, mapPath, classifyTrap, crashMessage } from './diagnostics.ts';

const CLANG_ERR = [
  "/project/sketch/sketch.ino.cpp:7:12: error: use of undeclared identifier 'missing'",
  '  int y = missing;',
  '           ^',
  "/lib/MyLib/MyLib.cpp:20:3: warning: unused variable 'x'",
  '  int x = 1;',
  '      ^',
].join('\n');

test('parses clang diagnostics into fields and keeps the snippet', () => {
  const d = parseDiagnostics(CLANG_ERR);
  assert.equal(d.length, 2);
  assert.equal(d[0].file, '/project/sketch/sketch.ino.cpp');
  assert.equal(d[0].line, 7);
  assert.equal(d[0].col, 12);
  assert.equal(d[0].severity, 'error');
  assert.match(d[0].message, /use of undeclared identifier/);
  assert.match(d[0].snippet, /\^/);
  assert.equal(d[0].pathKind, 'project');
  assert.equal(d[0].tab, 'sketch/sketch.ino.cpp');
  assert.equal(d[1].severity, 'warning');
  assert.equal(d[1].library, 'MyLib');
  assert.equal(d[1].readOnly, true);
});

test('parses lld undeclared-symbol errors with no source position', () => {
  const d = parseDiagnostics('ld.lld: error: undefined symbol: loop()\n');
  assert.equal(d.length, 1);
  assert.equal(d[0].file, null);
  assert.equal(d[0].line, null);
  assert.equal(d[0].severity, 'error');
  assert.equal(d[0].message, 'undefined symbol: loop()');
});

test('maps /project/... to tabs and /lib/<name>/... to read-only library files', () => {
  assert.deepEqual(mapPath('/project/main.ino'), { kind: 'project', tab: 'main.ino', readOnly: false, path: '/project/main.ino' });
  assert.deepEqual(mapPath('/lib/FastLED/FastLED.h'), {
    kind: 'lib', library: 'FastLED', readOnly: true, path: '/lib/FastLED/FastLED.h',
  });
  assert.equal(mapPath('/core/Arduino.h').kind, 'other');
});

test('trap with prior stderr is a normal failed step; empty stderr is a crash', () => {
  const trap = new WebAssembly.RuntimeError('unreachable');
  const withStderr = classifyTrap(trap, 'clang', 'compile-sketch', 'error: bad token\n');
  assert.equal(withStderr.trapped, true);
  assert.equal(withStderr.crash, null);

  const empty = classifyTrap(trap, 'ld.lld', 'link', '   \n');
  assert.equal(empty.trapped, true);
  assert.equal(empty.crash?.tool, 'ld.lld');
  assert.equal(empty.crash?.step, 'link');
  assert.equal(empty.crash?.message, 'compiler crashed (ld.lld, link)');
  assert.equal(empty.crash?.message, crashMessage('ld.lld', 'link'));

  const plain = classifyTrap(new Error('ordinary failure'), 'clang', 'compile-sketch', '');
  assert.equal(plain.trapped, false);
  assert.equal(plain.crash, null);
});
