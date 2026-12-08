#!/usr/bin/env node
// Unit tests for the pure engine library policy (src/engine/libraries.js) and
// the generated library catalog (libraries/index.json).
//
// These run with no browser, no WASM and no network:
//   node --test tests/engine-libraries.test.mjs
//
// The catalog test re-derives every packed row from the per-FQBN manifests and
// compares it with the generated index, then runs the generator's `--check`.
// A stale index or a resolver that disagrees with data/core-libraries.json is
// a failure here, before any UI test runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_CORE_POLICY,
  normalizeCorePolicy,
  normalizeLibraryRow,
  isBuiltinLibrary,
  libraryKey,
  usesHeader,
  resolveLibraryRows,
  effectiveLibraryKeys,
} from '../src/engine/libraries.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_POLICY = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/core-libraries.json'), 'utf8'));

const SHA = (c) => c.repeat(64);

/** One packed 100-row manifest row, shaped exactly like the real files. */
function packedRow(name, version = '1.0', extra = {}) {
  return {
    rank: 1,
    name,
    status: 'packed',
    pack: {
      repoPath: `packs/${name}/${version}/pack.tar.br`,
      sha256: SHA('a'),
      bytes: 1234,
      version,
      flagsHash: 'f'.repeat(64),
    },
    reason: 'test fixture',
    ...extra,
  };
}

function rowsFor(names, version = '1.0') {
  return names.map((name) => packedRow(name, version));
}

const BUILTINS = ['EEPROM', 'SPI', 'Wire', 'SoftwareSerial'];
const BUSIO = packedRow('Adafruit BusIO', '1.16.1');
const ALL_ROWS = [...rowsFor(BUILTINS), BUSIO];

// ---- policy data ------------------------------------------------------------

test('data/core-libraries.json matches the embedded DEFAULT_CORE_POLICY', () => {
  assert.deepEqual([...CORE_POLICY.builtin].sort(), [...DEFAULT_CORE_POLICY.builtin].sort());
  assert.equal(CORE_POLICY.defaultMode, DEFAULT_CORE_POLICY.defaultMode);
  assert.equal(CORE_POLICY.autoAdd.onInclude, DEFAULT_CORE_POLICY.autoAdd.onInclude);
  assert.deepEqual(
    [...CORE_POLICY.autoAdd.whenAnyLibrarySelected].sort(),
    [...DEFAULT_CORE_POLICY.autoAdd.whenAnyLibrarySelected].sort(),
  );
});

test('normalizeCorePolicy refuses an unknown default mode', () => {
  assert.throws(() => normalizeCorePolicy({ defaultMode: 'sometimes' }), /defaultMode/);
  assert.equal(normalizeCorePolicy({ defaultMode: 'always' }).defaultMode, 'always');
  // Unknown fields are ignored rather than copied into the policy.
  assert.equal(normalizeCorePolicy({ defaultMode: 'auto', extra: true }).extra, undefined);
});

test('the default mode is auto, never always', () => {
  assert.equal(normalizeCorePolicy().defaultMode, 'auto');
});

// ---- row normalisation ------------------------------------------------------

test('a row is built-in only when it is packed and named by the policy', () => {
  const wire = normalizeLibraryRow(packedRow('Wire'), CORE_POLICY);
  assert.equal(wire.builtin, true);
  assert.equal(wire.repoPath, 'packs/Wire/1.0/pack.tar.br');
  assert.equal(wire.sha256, SHA('a'));

  // Named by the policy but not packed: not built-in, no invented pack.
  const missing = normalizeLibraryRow(
    { rank: 2, name: 'Wire', status: 'installable-not-packed' }, CORE_POLICY,
  );
  assert.equal(missing.builtin, false);
  assert.equal(missing.repoPath, null);
  assert.equal(missing.sha256, null);

  // Packed but not in the policy: an ordinary library.
  assert.equal(normalizeLibraryRow(BUSIO, CORE_POLICY).builtin, false);
  assert.equal(isBuiltinLibrary('Wire', CORE_POLICY), true);
  assert.equal(isBuiltinLibrary('Adafruit BusIO', CORE_POLICY), false);
});

test('libraryKey is stable and versioned', () => {
  assert.equal(libraryKey({ name: 'Wire', version: '1.0' }), 'Wire@1.0');
});

test('usesHeader matches angle and quoted includes only', () => {
  assert.equal(usesHeader('#include <Wire.h>', 'Wire'), true);
  assert.equal(usesHeader('#include "Wire.h"', 'Wire'), true);
  assert.equal(usesHeader('#include <Wire.h>', 'SPI'), false);
  assert.equal(usesHeader('// #include <Wire.h>', 'Wire'), true, 'a commented include is still text');
  assert.equal(usesHeader('#include <Wireless.h>', 'Wire'), false);
});

// ---- resolution -------------------------------------------------------------

test('no sketch include and no manual selection mounts no core pack', () => {
  assert.deepEqual(effectiveLibraryKeys({ rows: ALL_ROWS, policy: CORE_POLICY }), []);
});

test('a sketch include materialises exactly that built-in', () => {
  const rows = resolveLibraryRows({
    rows: ALL_ROWS,
    tabs: [{ source: '#include <EEPROM.h>\nvoid setup(){}' }],
    policy: CORE_POLICY,
  });
  assert.deepEqual(rows.map(libraryKey), ['EEPROM@1.0']);
});

test('selecting a non-core library makes Wire and SPI available, not EEPROM', () => {
  const rows = resolveLibraryRows({
    rows: ALL_ROWS,
    selected: ['Adafruit BusIO@1.16.1'],
    policy: CORE_POLICY,
  });
  assert.deepEqual(rows.map(libraryKey).sort(), [
    'Adafruit BusIO@1.16.1', 'SPI@1.0', 'Wire@1.0',
  ]);
  assert.equal(rows.some((r) => r.name === 'EEPROM'), false);
  assert.equal(rows.some((r) => r.name === 'SoftwareSerial'), false);
});

test('an uploaded ZIP of a built-in name shadows the catalog row', () => {
  const rows = resolveLibraryRows({
    rows: ALL_ROWS,
    tabs: [{ source: '#include <Wire.h>' }],
    uploads: [{ name: 'Wire', version: '9.9.9', sha256: SHA('b') }],
    policy: CORE_POLICY,
  });
  // The uploaded Wire replaces the catalog Wire. SPI is still auto-added
  // because a manual library is selected; that is the documented policy, not
  // a duplicate of the shadowed name.
  assert.equal(rows.some((r) => r.name === 'Wire'), false,
    'the user-supplied source wins; no duplicate symbols');
  assert.deepEqual(rows.map((r) => r.name), ['SPI']);

  const eeprom = resolveLibraryRows({
    rows: ALL_ROWS,
    tabs: [{ source: '#include <EEPROM.h>' }],
    uploads: [{ name: 'EEPROM', version: '9.9.9', sha256: SHA('c') }],
    policy: CORE_POLICY,
  });
  assert.equal(eeprom.some((r) => r.name === 'EEPROM'), false);
});

test('two versions of one library name are refused', () => {
  const rows = [
    packedRow('Wire', '1.0'),
    packedRow('Wire', '2.0'),
  ];
  assert.throws(
    () => resolveLibraryRows({ rows, selected: ['Wire@1.0', 'Wire@2.0'], policy: CORE_POLICY }),
    (err) => err.code === 'E_DUPLICATE_LIBRARY_NAME',
  );
});

test('selected rows without a real pack are omitted', () => {
  const rows = resolveLibraryRows({
    rows: [
      { rank: 1, name: 'Ghost', status: 'installable-not-packed' },
      ...ALL_ROWS,
    ],
    selected: ['Ghost@1.0'],
    policy: CORE_POLICY,
  });
  assert.deepEqual(rows, []);
});

test('always mode mounts every packed built-in', () => {
  const rows = resolveLibraryRows({
    rows: ALL_ROWS,
    policy: normalizeCorePolicy({ ...CORE_POLICY, defaultMode: 'always' }),
  });
  assert.deepEqual(rows.map(libraryKey).sort(), BUILTINS.map((n) => `${n}@1.0`).sort());
});

test('a selected built-in is not duplicated by the implicit pass', () => {
  const rows = resolveLibraryRows({
    rows: ALL_ROWS,
    tabs: [{ source: '#include <Wire.h>' }],
    selected: ['Wire@1.0'],
    policy: CORE_POLICY,
  });
  // One Wire only (implicit + manual dedupe); SPI is auto-added by policy.
  assert.deepEqual(rows.map(libraryKey).sort(), ['SPI@1.0', 'Wire@1.0']);
  assert.equal(rows.filter((r) => r.name === 'Wire').length, 1);
});

// ---- generated catalog ------------------------------------------------------

function readJSON(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

test('libraries/index.json is current (generator --check)', () => {
  const out = execFileSync(
    process.execPath,
    [path.join(ROOT, 'packs/build-library-index.mjs'), '--check'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  assert.match(out, /is current/);
});

test('libraries/index.json covers every packed manifest row exactly once', () => {
  const index = readJSON('libraries/index.json');
  const registry = readJSON('data/fqbns.json');
  assert.equal(index.schema, 1);
  assert.equal(index.counts.fqbns, 15);
  assert.equal(index.counts.rows, 1500);
  assert.equal(index.counts.extensionRows, 526);
  assert.equal(index.entries.length, index.counts.packed);

  const byId = new Map(index.entries.map((e) => [e.id, e]));
  let packed = 0;
  for (const board of registry.fqbns) {
    const manifest = readJSON(board.libraryManifest);
    assert.equal(manifest.count, 100);
    const seenIds = new Set();
    for (const row of [...manifest.rows, ...(manifest.extensions ?? [])]) {
      if (row.status !== 'packed') continue;
      // Generator dedupes an extension row whose id already appeared as a
      // canonical packed row on this board (riscv EEPROM/SPI/Wire/Servo):
      // canonical wins, the extension duplicate is not catalogued again.
      const entryId = `${board.fqbn}/${row.name}@${row.pack.version ?? ''}`;
      if (seenIds.has(entryId)) {
        assert.equal(row.extension, true, `duplicate packed canonical row ${entryId}`);
        continue;
      }
      seenIds.add(entryId);
      packed++;
      const entry = byId.get(`${board.fqbn}/${row.name}@${row.pack.version ?? ''}`);
      assert.ok(entry, `missing index entry for ${board.fqbn}/${row.name}`);
      assert.equal(entry.sha256, row.pack.sha256);
      assert.equal(entry.bytes, row.pack.bytes);
      assert.equal(entry.fqbn, board.fqbn);
      assert.equal(entry.builtin, CORE_POLICY.builtin.includes(row.name));
    }
  }
  assert.equal(packed, index.counts.packed);
});
