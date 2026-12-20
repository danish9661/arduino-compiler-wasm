import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compileOptionTokens,
  filterCompileTokens,
  isCompileOptionInput,
  splitOptionInputs,
} from '../web/option-tokens.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('board option splitting drops object and archive inputs from compile tokens', () => {
  const inputs = [
    { kind: 'defines', token: '-DARDUINO_BLACKPILL_F411CE', value: 'BLACKPILL_F411CE' },
    { kind: 'directObjects', token: '/obj/direct/core/variant_BLACKPILL_F411CE.cpp.o', value: 'BLACKPILL_F411CE' },
    { kind: 'artifacts.crt', token: 'link/crtatmega328p.o', value: 'atmega328p' },
    { kind: 'artifacts.libs', token: 'link/libatmega328p.a', value: 'atmega328p' },
    { kind: 'abiFlags', token: '-mcpu=cortex-m4', value: '74' },
  ];
  assert.equal(isCompileOptionInput(inputs[0]), true);
  assert.equal(isCompileOptionInput(inputs[1]), false);
  assert.equal(isCompileOptionInput(inputs[2]), false);
  assert.equal(isCompileOptionInput(inputs[3]), false);

  const split = splitOptionInputs(inputs);
  assert.deepEqual(split.compile.map((p) => p.token), ['-DARDUINO_BLACKPILL_F411CE', '-mcpu=cortex-m4']);
  assert.equal(split.link.length, 3);
  assert.deepEqual(compileOptionTokens(inputs), ['-DARDUINO_BLACKPILL_F411CE', '-mcpu=cortex-m4']);
  assert.deepEqual(filterCompileTokens(['-Os', '/obj/direct/core/variant.o', 'link/libx.a', '-DFOO=bar.o']),
    ['-Os', '-DFOO=bar.o']);
});

test('shipped board-options compile tokens contain no object/archive paths', () => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/board-options.json'), 'utf8'));
  let linkInputs = 0;
  for (const board of data.boards) {
    for (const menu of board.menus ?? []) {
      if (!menu.available) continue;
      for (const opt of menu.options ?? []) {
        const planInputs = (opt.planInputs ?? []).filter((p) => String(p.value ?? '').trim() !== '');
        const split = splitOptionInputs(planInputs);
        linkInputs += split.link.length;
        for (const token of compileOptionTokens(planInputs)) {
          assert.doesNotMatch(token, /(?:^|\/)[^/]+\.(?:o|a)$/i,
            `${board.fqbn} ${menu.id}=${opt.value} leaked ${token}`);
        }
      }
    }
  }
  assert.ok(linkInputs > 0, 'expected real linker inputs in board-options.json');
});
