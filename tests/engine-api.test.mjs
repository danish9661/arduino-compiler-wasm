#!/usr/bin/env node
// Tests for the public engine API: boards, catalog, request resolution and
// createEngine's compile-host boundary.
//
//   node --test tests/engine-api.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createEngine, listBoards, normalizeBoard,
} from '../src/engine/index.js';
import { createCatalog } from '../src/engine/catalog.js';
import { normalizeUploads, resolveRequest } from '../src/engine/request.js';

const SHA = (c) => c.repeat(64);
const FQBN = 'arduino:avr:uno';
const PICO = 'rp2040:rp2040:rpipico';

function registry() {
  return {
    fqbnCount: 2,
    fqbns: [
      {
        fqbn: FQBN, slug: 'arduino-avr-uno', family: 'avr', board: 'uno',
        coreVersion: '1.8.8',
        corePack: {
          repoPath: 'dist/packs/cores/avr/uno/pack.tar.br',
          bytes: 100, sha256: SHA('a'), flagsHash: 'f'.repeat(64),
        },
        libraryManifest: 'data/fqbns/arduino-avr-uno/libraries.json',
        libraryFlagsHash: 'f'.repeat(64),
      },
      {
        fqbn: PICO, slug: 'rp2040-rp2040-rpipico', family: 'rp2040', board: 'rpipico',
        coreVersion: '6.0.0', corePack: null,
        noCorePackReason: 'no core pack in this fixture',
        libraryManifest: 'data/fqbns/rp2040-rp2040-rpipico/libraries.json',
      },
    ],
  };
}

function overlay() {
  return {
    boards: [
      {
        fqbn: FQBN, label: 'Arduino Uno', board: 'uno', family: 'avr',
        mode: 'big', demo: 'avr-big', limits: { flash: 32256, ram: 2048 },
        packs: [
          { key: 'avr-uno-pruned', kind: 'pruned', path: 'dist/packs/pruned/avr-uno/pack.tar.br', bytes: 50, sha256: SHA('b') },
          { key: 'ignored-core', kind: 'core', path: 'dist/ignored.tar.br' },
        ],
        auxPacks: [{ key: 'aux', sha256: SHA('c') }],
      },
      { fqbn: PICO, label: 'Pico', board: 'rpipico', family: 'rp2040', mode: 'rp2040', demo: 'rp2040-blink' },
    ],
  };
}

function catalog() {
  return {
    schema: 1,
    counts: { fqbns: 1, rows: 2, packed: 2, entries: 2, uniqueLibraries: 2, uniquePacks: 2 },
    libraries: [
      { id: 'avr/Wire@1.0', family: 'avr', name: 'Wire', version: '1.0' },
      { id: 'avr/Servo@1.3.0', family: 'avr', name: 'Servo', version: '1.3.0' },
    ],
    entries: [
      {
        id: `${FQBN}/Wire@1.0`, fqbn: FQBN, slug: 'arduino-avr-uno', family: 'avr',
        name: 'Wire', version: '1.0', rank: 1, status: 'packed', builtin: true,
        flagsHash: 'f'.repeat(64), repoPath: 'packs/Wire/pack.tar.br',
        sha256: SHA('d'), bytes: 10,
      },
      {
        id: `${FQBN}/Servo@1.3.0`, fqbn: FQBN, slug: 'arduino-avr-uno', family: 'avr',
        name: 'Servo', version: '1.3.0', rank: 2, status: 'packed', builtin: false,
        flagsHash: 'f'.repeat(64), repoPath: 'packs/Servo/pack.tar.br',
        sha256: SHA('e'), bytes: 20,
      },
    ],
  };
}

// ---- boards ----------------------------------------------------------------

test('listBoards merges registry and overlay without inventing packs', () => {
  const boards = listBoards(registry(), overlay(), {
    urlFor: (pack) => `url:${pack.key}:${pack.kind}`,
  });
  assert.equal(boards.length, 2);

  const uno = boards[0];
  assert.equal(uno.status, 'pack');
  assert.equal(uno.label, 'Arduino Uno');
  assert.equal(uno.mode, 'big');
  assert.equal(uno.boardId, 'uno');
  assert.equal(uno.packs.length, 2);
  assert.deepEqual(uno.packs.map((p) => p.kind), ['core', 'pruned']);
  assert.equal(uno.packs[0].repoPath, 'dist/packs/cores/avr/uno/pack.tar.br');
  assert.equal(uno.packs[0].url, 'url:arduino-avr-uno:core');
  assert.equal(uno.packs[1].url, 'url:avr-uno-pruned:pruned');
  assert.equal(uno.limits.flash, 32256);
  assert.equal(uno.auxPacks.length, 1);

  const pico = boards[1];
  assert.equal(pico.status, 'firmware-only');
  assert.equal(pico.corePack, null);
  assert.equal(pico.packs.length, 0);
  assert.match(pico.note, /no core pack/);
});

test('normalizeBoard rejects a mismatched overlay family', () => {
  assert.throws(
    () => normalizeBoard(registry().fqbns[0], { fqbn: FQBN, family: 'esp32' }),
    (err) => err.code === 'E_BOARD_INVALID',
  );
});

test('listBoards rejects unknown overlay boards and duplicate FQBNs', () => {
  assert.throws(
    () => listBoards(registry(), { boards: [{ fqbn: 'x:y:z' }] }),
    /unknown board/,
  );
  const dup = registry();
  dup.fqbns.push(dup.fqbns[0]);
  assert.throws(() => listBoards(dup), /more than once/);
});

test('a core pack without a slug is refused', () => {
  const entry = { ...registry().fqbns[0], slug: undefined };
  assert.throws(() => normalizeBoard(entry), /requires a registry slug/);
});

// ---- catalog ---------------------------------------------------------------

test('createCatalog filters, gets and orders rows', () => {
  const cat = createCatalog(catalog());
  assert.equal(cat.counts.entries, 2);
  assert.deepEqual(cat.list({ fqbn: FQBN }).map((e) => e.name), ['Wire', 'Servo']);
  assert.deepEqual(cat.list({ fqbn: FQBN, builtin: false }).map((e) => e.name), ['Servo']);
  assert.deepEqual(cat.list({ query: 'serv' }).map((e) => e.name), ['Servo']);
  assert.deepEqual(cat.list({ fqbn: FQBN, offset: 1, limit: 1 }).map((e) => e.name), ['Servo']);
  assert.equal(cat.get(`${FQBN}/Wire@1.0`).bytes, 10);
  assert.equal(cat.get('missing'), null);
  assert.equal(cat.find({ fqbn: FQBN, name: 'Servo' }).version, '1.3.0');
  assert.equal(cat.find({ fqbn: FQBN, name: 'Servo', version: '9' }), null);
  assert.deepEqual(cat.rowsFor(FQBN).map((e) => e.rank), [1, 2]);
  assert.deepEqual(cat.stats(FQBN), { entries: 2, byFamily: { avr: 2 } });
});

test('createCatalog refuses a duplicate id or a count mismatch', () => {
  const dup = catalog();
  dup.entries.push({ ...dup.entries[0] });
  assert.throws(() => createCatalog(dup), /duplicate catalog entry id/);

  const badCount = catalog();
  badCount.counts.entries = 3;
  assert.throws(() => createCatalog(badCount), /does not match/);
});

test('createCatalog refuses a non-packed or hashless entry', () => {
  const bad = catalog();
  bad.entries[0].status = 'installable-not-packed';
  assert.throws(() => createCatalog(bad), /status must be "packed"/);

  const noHash = catalog();
  noHash.entries[0].sha256 = 'nope';
  assert.throws(() => createCatalog(noHash), /sha256/);
});

// ---- request ---------------------------------------------------------------

test('resolveRequest uses catalog rows and applies the core policy', () => {
  const cat = createCatalog(catalog());
  const board = listBoards(registry(), overlay())[0];
  const resolved = resolveRequest({
    board, catalog: cat, selected: ['Servo@1.3.0'],
  });
  assert.deepEqual(resolved.libraries.map((l) => l.key).sort(), [
    'Servo@1.3.0', 'Wire@1.0',
  ]);
  assert.equal(resolved.missing.length, 0);
  assert.equal(resolved.fqbn, FQBN);
});

test('a sketch include pulls the built-in without a manual selection', () => {
  const cat = createCatalog(catalog());
  const board = listBoards(registry(), overlay())[0];
  const resolved = resolveRequest({
    board, catalog: cat, tabs: [{ source: '#include <Wire.h>' }],
  });
  assert.deepEqual(resolved.libraries.map((l) => l.key), ['Wire@1.0']);
  assert.equal(resolved.libraries[0].builtin, true);
});

test('an unknown selection is reported, not silently substituted', () => {
  const cat = createCatalog(catalog());
  const board = listBoards(registry(), overlay())[0];
  const resolved = resolveRequest({
    board, catalog: cat, selected: ['Ghost@9.9'],
  });
  assert.deepEqual(resolved.libraries, []);
  assert.equal(resolved.missing.length, 1);
  assert.match(resolved.missing[0].reason, /not in the packed catalog/);
});

test('an uploaded ZIP shadows the catalog row and duplicate versions are refused', () => {
  const cat = createCatalog(catalog());
  const board = listBoards(registry(), overlay())[0];
  const resolved = resolveRequest({
    board, catalog: cat, tabs: [{ source: '#include <Wire.h>' }],
    uploads: [{ name: 'Wire', version: '9.9', sha256: SHA('1') }],
  });
  assert.equal(resolved.libraries.some((l) => l.name === 'Wire'), false);
  assert.equal(resolved.uploads[0].key, `zip:sha256:${SHA('1')}`);

  assert.throws(
    () => normalizeUploads([
      { name: 'Wire', version: '1.0', sha256: SHA('1') },
      { name: 'Wire', version: '2.0', sha256: SHA('2') },
    ]),
    (err) => err.code === 'E_DUPLICATE_LIBRARY_NAME',
  );
});

// ---- createEngine ----------------------------------------------------------

test('createEngine exposes boards, catalog and resolve', () => {
  const engine = createEngine({
    registry: registry(), overlay: overlay(), catalog: catalog(),
  });
  assert.equal(engine.boards().length, 2);
  assert.equal(engine.board(FQBN).label, 'Arduino Uno');
  assert.equal(engine.board('nope'), null);
  assert.equal(engine.libraries.list({ fqbn: FQBN }).length, 2);
  assert.equal(engine.libraries.rowsFor(FQBN).length, 2);
  assert.equal(engine.policy.defaultMode, 'auto');

  const resolved = engine.resolve({ fqbn: FQBN, selected: ['Servo@1.3.0'] });
  assert.equal(resolved.libraries.some((l) => l.name === 'Servo'), true);
});

test('compile without a host refuses by name, never fabricates an artifact', async () => {
  const engine = createEngine({
    registry: registry(), overlay: overlay(), catalog: catalog(),
  });
  await assert.rejects(
    () => engine.compile({ fqbn: FQBN, tabs: [{ name: 'main.ino', source: 'void setup(){}' }] }),
    (err) => err.code === 'E_NO_COMPILE_HOST',
  );
});

test('compile delegates the resolved request to the host', async () => {
  let seen = null;
  const engine = createEngine({
    registry: registry(), overlay: overlay(), catalog: catalog(),
    host: {
      async compile(request) {
        seen = request;
        return { ok: true, artifact: { name: 'uno.hex', bytes: 1 } };
      },
    },
  });
  const result = await engine.compile({
    fqbn: FQBN, tabs: [{ name: 'main.ino', source: '#include <Wire.h>' }],
  });
  assert.equal(result.ok, true);
  assert.equal(seen.fqbn, FQBN);
  assert.equal(seen.board.slug, 'arduino-avr-uno');
  assert.deepEqual(seen.libraries.map((l) => l.name), ['Wire']);
});

test('compile refuses an unknown board and an empty host result', async () => {
  const engine = createEngine({
    registry: registry(), overlay: overlay(), catalog: catalog(),
    host: { async compile() { return null; } },
  });
  await assert.rejects(
    () => engine.compile({ fqbn: 'nope:nope:nope' }),
    (err) => err.code === 'E_UNKNOWN_BOARD',
  );
  await assert.rejects(
    () => engine.compile({ fqbn: FQBN }),
    (err) => err.code === 'E_COMPILE_HOST_EMPTY',
  );
});
