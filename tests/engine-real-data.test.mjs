#!/usr/bin/env node
// Integration test: the public engine API against the REAL data files.
//
//   node --test tests/engine-real-data.test.mjs
//
// This is the check that the shipped registry, overlay, policy and generated
// catalog still fit the engine contract. It reads only repo files and performs
// no compile.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createEngine } from '../src/engine/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJSON = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const registry = readJSON('data/fqbns.json');
const overlay = readJSON('web/board-runtime.json');
const policy = readJSON('data/core-libraries.json');
const catalog = readJSON('libraries/index.json');

test('real data: 15 boards with unique FQBNs and honest pack status', () => {
  const engine = createEngine({ registry, overlay, policy, catalog });
  const boards = engine.boards();
  assert.equal(boards.length, 15);
  assert.equal(new Set(boards.map((b) => b.fqbn)).size, 15);
  assert.equal(boards.every((b) => b.status === 'pack' || b.status === 'firmware-only'), true);
  assert.equal(boards.filter((b) => b.status === 'pack').length, 15);
  assert.equal(boards.every((b) => b.packs.some((p) => p.kind === 'core')), true);
  for (const board of boards) {
    assert.ok(board.libraryManifest, `${board.fqbn} has a manifest`);
    assert.equal(board.packs.filter((p) => p.kind === 'core').length, 1);
  }
});

test('real data: catalog exposes 1514 packed rows in rank order', () => {
  const engine = createEngine({ registry, overlay, policy, catalog });
  assert.equal(engine.libraries.stats().entries, 1514);
  assert.equal(engine.libraries.list().length, 1514);
  for (const board of engine.boards()) {
    const rows = engine.libraries.rowsFor(board.fqbn);
    const manifest = readJSON(board.libraryManifest);
    // Catalog dedupes extension rows duplicating a canonical packed row
    // (riscv EEPROM/SPI/Wire/Servo, canonical wins) — mirror the generator.
    const packed = [];
    const seenIds = new Set();
    for (const r of [...manifest.rows, ...(manifest.extensions ?? [])]) {
      if (r.status !== 'packed') continue;
      const id = `${r.name}@${r.pack.version ?? ''}`;
      if (seenIds.has(id)) {
        assert.equal(r.extension, true, `duplicate packed canonical row ${board.fqbn}/${id}`);
        continue;
      }
      seenIds.add(id);
      packed.push(r);
    }
    assert.equal(rows.length, packed.length, `${board.fqbn} packed rows`);
    assert.deepEqual(rows.map((r) => r.rank), packed.map((r) => r.rank).sort((a, b) => a - b));
    assert.equal(rows.every((r) => r.status === 'packed' && r.sha256.length === 64), true);
  }
});

test('real data: resolve uses the shipped core policy and catalog', () => {
  const engine = createEngine({ registry, overlay, policy, catalog });
  const uno = engine.resolve({
    fqbn: 'arduino:avr:uno', selected: ['Servo@1.3.0'],
  });
  assert.equal(uno.libraries.some((l) => l.name === 'Servo'), true);
  assert.equal(uno.libraries.some((l) => l.name === 'Wire'), true);
  assert.equal(uno.libraries.some((l) => l.name === 'SPI'), true);
  assert.equal(uno.libraries.some((l) => l.name === 'EEPROM'), false);
  assert.equal(uno.missing.length, 0);

  const eeprom = engine.resolve({
    fqbn: 'arduino:avr:uno', tabs: [{ name: 'main.ino', source: '#include <EEPROM.h>' }],
  });
  assert.deepEqual(eeprom.libraries.map((l) => l.name), ['EEPROM']);
  assert.equal(eeprom.libraries[0].builtin, true);
});

test('real data: an unknown FQBN or selection is refused/reported, not faked', () => {
  const engine = createEngine({ registry, overlay, policy, catalog });
  assert.throws(
    () => engine.resolve({ fqbn: 'nope:nope:nope' }),
    (err) => err.code === 'E_UNKNOWN_BOARD',
  );
  const missing = engine.resolve({ fqbn: 'arduino:avr:uno', selected: ['Ghost@9.9'] });
  assert.deepEqual(missing.libraries, []);
  assert.equal(missing.missing.length, 1);
});

test('real data: compile without a host refuses', async () => {
  const engine = createEngine({ registry, overlay, policy, catalog });
  await assert.rejects(
    () => engine.compile({ fqbn: 'arduino:avr:uno', tabs: [{ name: 'main.ino', source: 'void setup(){}' }] }),
    (err) => err.code === 'E_NO_COMPILE_HOST',
  );
});
