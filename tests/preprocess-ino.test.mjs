import assert from 'node:assert/strict';
import test from 'node:test';
import { preprocess } from '../web/preprocess.js';

test('inserts #include <Arduino.h> and extracts forward prototypes', () => {
  const out = preprocess([
    {
      name: 'main.ino',
      source: [
        'void setup() {',
        '  helper(42);',
        '}',
        'void loop() {}',
        'int helper(int x) {',
        '  return x + 1;',
        '}',
        '',
      ].join('\n'),
    },
  ]);
  const text = out.inoSource ?? out.source ?? out.code ?? String(out);
  assert.match(text, /#include\s+<Arduino\.h>/);
  assert.match(text, /int\s+helper\s*\(\s*int\s+x\s*\)\s*;/);
});

test('handles single-line function body opening brace and semicolon', () => {
  const out = preprocess([
    {
      name: 'main.ino',
      source: [
        'void setup(){ pinMode(13, OUTPUT);',
        '}',
        'void loop(){ digitalWrite(13, HIGH); }',
        'void blink() { digitalWrite(13, LOW); }',
        '',
      ].join('\n'),
    },
  ]);
  const text = out.inoSource ?? out.source ?? out.code ?? String(out);
  assert.match(text, /void\s+blink\s*\(\s*\)\s*;/);
});

test('handles function with nested braces on one line without mangling prototype', () => {
  const out = preprocess([
    {
      name: 'main.ino',
      source: [
        'void setup() { spin(3); }',
        'void loop() {}',
        'void spin(int n) { for (int i = 0; i < n; i++) { delay(1); } }',
        '',
      ].join('\n'),
    },
  ]);
  const text = out.inoSource ?? out.source ?? out.code ?? String(out);
  assert.match(text, /void\s+spin\s*\(\s*int\s+n\s*\)\s*;/);
});
