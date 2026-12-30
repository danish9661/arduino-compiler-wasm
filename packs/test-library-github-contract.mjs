#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Integration proof for the existing catalog/local-store resolver contract.
// Imports MAIN (read-only) files; edits nothing outside this worktree.
// Tier order: catalog → local store → GitHub-SHA → ZIP (other lane).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveLibraryGraph } from '../src/compile/library-github.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '..');
const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const readOnly = ['packs/library-resolve.mjs', 'packs/library-store.mjs', 'docs/avr-library-tiers.md'];
const before = Object.fromEntries(readOnly.map((f) => [f,
  crypto.createHash('sha256').update(fs.readFileSync(path.join(MAIN, f))).digest('hex')]));

const mainResolve = await import(pathToFileURL(path.join(MAIN, 'packs/library-resolve.mjs')).href);
const mainStore = await import(pathToFileURL(path.join(MAIN, 'packs/library-store.mjs')).href);
const manifest = JSON.parse(fs.readFileSync(path.join(WORKTREE, 'src/compile/library-github.manifest.json'), 'utf8'));
const pins = manifest.pins;
const ssd = pins.find((p) => p.repo === 'Adafruit_SSD1306');
const FIXTURES = path.join(WORKTREE, 'test/fixtures/github');
const fixtureFetch = async (url) => {
  const m = /^\/([^/]+)\/([^/]+)\/([0-9a-f]{40})\/(.+)$/.exec(new URL(url).pathname);
  const b = fs.readFileSync(path.join(FIXTURES, `${m[1]}-${m[2]}-${m[3]}`, ...m[4].split('/')));
  return { ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
};

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
const expectError = async (name, fn, substring) => {
  try { await fn(); check(name, false, 'expected a named error, none thrown'); }
  catch (e) { check(name, String(e.message).includes(substring), String(e.message).slice(0, 170)); }
};

// Tier 1 (catalog) still works in MAIN, unmodified.
const catalogPath = path.join(MAIN, 'dist/packs/catalog.json');
const catalogResult = mainResolve.resolveLibraries({ manifest: 'EEPROM@2.0', catalogPath });
check('MAIN catalog resolver unchanged: EEPROM@2.0', catalogResult.order.join(',') === 'EEPROM');

// Tier 2 (local store, prebuilt pack) still works in MAIN, unmodified.
const storeResult = mainResolve.resolveLibraries({ manifest: 'Servo@1.3.0', catalogPath, storeDir: mainStore.STORE_DIR });
check('MAIN local-store resolver unchanged: Servo@1.3.0', storeResult.order.join(',') === 'Servo', storeResult.order.join(','));

// MAIN's GitHub tier is still a named stub: our adapter must intercept it.
await expectError('MAIN GitHub entry is still a named stub',
  () => mainResolve.resolveLibraries({ manifest: `github:${ssd.owner}/${ssd.repo}@${ssd.sha}`, catalogPath }),
  'GitHub-SHA tier is a named stub');

// Adapter over the exact catalog/local-store contract: per-row lookup.
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const catalogResolver = async (name, version, arch) => {
  const row = catalog.libraries.find((l) => l.name === name && l.version === version);
  if (row) return row;
  const found = mainStore.findInStore({ name, version, family: arch, flagsHash: catalog.coreFlagsHash });
  if (!found) return null;
  return { name, version, arch: [arch], depends: [], includeDirs: ['.'], source: 'local-store' };
};
check('adapter finds a store-only row', !!(await catalogResolver('Servo', '1.3.0', 'avr')));

// Combined manifest: catalog pack + local-store pack + GitHub-SHA graph.
const combined = await resolveLibraryGraph({
  manifest: ['EEPROM@2.0', 'Servo@1.3.0', `github:${ssd.owner}/${ssd.repo}@${ssd.sha}`].join('\n'),
  arch: 'avr', pins, catalogResolver, fetchImpl: fixtureFetch,
});
check('catalog → local-store → GitHub in one graph',
  combined.order.join(',') === 'EEPROM,Servo,Adafruit SSD1306,Adafruit GFX Library,Adafruit BusIO', combined.order.join(','));
check('tier labels preserved',
  combined.libraries.filter((l) => l.kind === 'catalog').length === 2
  && combined.libraries.filter((l) => l.kind === 'github').length === 3);

// One version per name ACROSS tiers (store has SSD1306 2.5.17, pin has 2.5.18).
await expectError('cross-tier duplicate version rejected',
  () => resolveLibraryGraph({ manifest: ['Adafruit SSD1306@2.5.17', `github:${ssd.owner}/${ssd.repo}@${ssd.sha}`].join('\n'),
    arch: 'avr', pins, catalogResolver, fetchImpl: fixtureFetch }), 'two versions requested for Adafruit SSD1306');

// A GitHub entry with no published pin is a named failure, not a silent skip.
const ghNoPin = `github:someone/unpublished@${'d'.repeat(40)}`;
const caught = await resolveLibraryGraph({ manifest: ghNoPin, arch: 'avr', pins, catalogResolver, fetchImpl: fixtureFetch })
  .then(() => null, (e) => e);
check('unpinned GitHub entry named with owner/repo/sha',
  !!caught && caught.code === 'GITHUB_PIN_MISSING' && caught.message.includes(ghNoPin), caught?.message);

// No MAIN file was edited.
const after = Object.fromEntries(readOnly.map((f) => [f,
  crypto.createHash('sha256').update(fs.readFileSync(path.join(MAIN, f))).digest('hex')]));
const unchanged = readOnly.every((f) => before[f] === after[f]);
check('read-only MAIN files unchanged (sha256)', unchanged, JSON.stringify(after));

const failed = results.filter((r) => !r.ok).length;
const report = {
  schema: 1, worktree: WORKTREE, mainReadPath: MAIN, generatedAt: new Date().toISOString(),
  cases: results.length, passed: results.length - failed, failed, verdict: failed ? 'fail' : 'pass',
  tierOrder: ['catalog', 'local-store', 'github-sha', 'zip (other lane)'],
  combinedOrder: combined.order, readOnlySha256: after, results,
  note: 'No main-lane, core, library source, plan.md or agent.md edits. No L2 claim; ready stays false.',
};
fs.writeFileSync(path.join(HERE, 'github-tier-contract-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`\n${report.passed}/${report.cases} passed; wrote packs/github-tier-contract-report.json`);
process.exit(failed ? 1 : 0);
