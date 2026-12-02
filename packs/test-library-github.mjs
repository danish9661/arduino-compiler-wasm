#!/usr/bin/env node
// Node-runnable tests for src/compile/library-github.ts (offline fixtures).
// No network, no runtime server, no library/core source edits.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  LibraryGithubError, parseGithubEntry, getPin, sha256Hex, computeTreeSha256,
  fetchPinnedFiles, parseLibraryProperties, resolveGithubLibrary, resolveLibraryGraph,
  buildIncludeOrder, orderLibraries, resolveRefToSha, listTreePaths,
} from '../src/compile/library-github.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(WORKTREE, 'src/compile/library-github.manifest.json'), 'utf8'));
const pins = manifest.pins;
const FIXTURES = path.join(WORKTREE, 'test/fixtures/github');
const pinByRepo = Object.fromEntries(pins.map((p) => [p.repo, p]));
const ssd = pinByRepo.Adafruit_SSD1306;
const gfx = pinByRepo['Adafruit-GFX-Library'];
const bus = pinByRepo.Adafruit_BusIO;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
async function expectError(name, code, fn, substring) {
  try { await fn(); check(name, false, 'expected a named error, none thrown'); }
  catch (e) {
    const ok = e instanceof LibraryGithubError && e.code === code && (!substring || String(e.message).includes(substring));
    check(name, ok, `${e.name}:${e.code || ''} ${String(e.message).split('\n')[0].slice(0, 170)}`);
  }
}

/** Fixture-backed fetch with the exact browser request shape and URL log. */
function fixtureFetch(options = {}) {
  const log = [];
  return {
    log,
    fetch: async (url, init) => {
      log.push({ url, mode: init?.mode, credentials: init?.credentials, redirect: init?.redirect });
      if (init?.mode !== 'cors' || init?.credentials !== 'omit') throw new Error('fetch must use mode:cors + credentials:omit');
      if (options.corsFailure) throw new TypeError('Failed to fetch');
      const u = new URL(url);
      if (u.origin !== 'https://raw.githubusercontent.com') throw new Error(`unexpected origin ${u.origin}`);
      const m = /^\/([^/]+)\/([^/]+)\/([0-9a-f]{40})\/(.+)$/.exec(u.pathname);
      if (!m) throw new Error(`unexpected URL ${url}`);
      const file = path.join(FIXTURES, `${m[1]}-${m[2]}-${m[3]}`, ...m[4].split('/').map(decodeURIComponent));
      if (!fs.existsSync(file)) return { ok: false, status: 404, statusText: 'Not Found', arrayBuffer: async () => new ArrayBuffer(0) };
      const bytes = fs.readFileSync(file);
      return { ok: true, status: 200, statusText: 'OK',
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    },
  };
}

// 1. Manifest parsing: full SHA only, never a floating ref.
const parsed = parseGithubEntry(`github:${ssd.owner}/${ssd.repo}@${ssd.sha}#sha256=${ssd.treeSha256}`);
check('parse pinned entry + inline sha256', parsed.owner === ssd.owner && parsed.sha === ssd.sha && parsed.sha256 === ssd.treeSha256);
expectError('floating tag rejected', 'GITHUB_REF_NOT_PINNED',
  () => parseGithubEntry(`github:${ssd.owner}/${ssd.repo}@master`), 'floating ref is forbidden');
expectError('short SHA rejected', 'GITHUB_REF_NOT_PINNED',
  () => parseGithubEntry(`github:${ssd.owner}/${ssd.repo}@67dee7c`), '40-char commit SHA');
expectError('inline sha256 mismatch rejected', 'GITHUB_PIN_SHA_MISMATCH',
  () => getPin(pins, { owner: ssd.owner, repo: ssd.repo, sha: ssd.sha, sha256: '0'.repeat(64) }), 'manifest sha256');

// 2. Pin integrity.
expectError('missing published pin is named', 'GITHUB_PIN_MISSING',
  () => getPin(pins, { owner: 'someone', repo: 'else', sha: 'a'.repeat(40), sha256: null }), 'no published sha256');
expectError('unsafe pin path rejected', 'GITHUB_PIN_INVALID',
  () => getPin([{ ...ssd, files: { '../evil.h': 'a'.repeat(64) } }], { owner: ssd.owner, repo: ssd.repo, sha: ssd.sha, sha256: null }), 'unsafe path');

// 3. Fetch + verify from fixtures.
const f1 = fixtureFetch();
const files = await fetchPinnedFiles({ owner: ssd.owner, repo: ssd.repo, sha: ssd.sha, pin: ssd, fetchImpl: f1.fetch });
check('fetchPinnedFiles file count/bytes', files.size === Object.keys(ssd.files).length && files.has('Adafruit_SSD1306.cpp'), `${files.size} files`);
check('raw URL is exact + CORS-shaped request',
  f1.log.length === files.size && f1.log.every((r) => r.url.startsWith('https://raw.githubusercontent.com/adafruit/Adafruit_SSD1306/' + ssd.sha + '/') && r.redirect === 'error'),
  f1.log[0]?.url);
check('canonical tree sha256 recomputes', (await computeTreeSha256(files)) === ssd.treeSha256, ssd.treeSha256);

// 4. Hash failures and transport failures are named with owner/repo/sha.
const badFilePin = { ...ssd, files: { ...ssd.files, 'Adafruit_SSD1306.cpp': '0'.repeat(64) } };
await expectError('per-file sha256 mismatch named', 'GITHUB_SHA256_MISMATCH',
  () => fetchPinnedFiles({ owner: ssd.owner, repo: ssd.repo, sha: ssd.sha, pin: badFilePin, fetchImpl: fixtureFetch().fetch }),
  'Adafruit_SSD1306.cpp');
await expectError('tree sha256 mismatch named', 'GITHUB_TREE_SHA256_MISMATCH',
  () => fetchPinnedFiles({ owner: ssd.owner, repo: ssd.repo, sha: ssd.sha, pin: { ...ssd, treeSha256: 'f'.repeat(64) }, fetchImpl: fixtureFetch().fetch }),
  'tree sha256 mismatch');
await expectError('HTTP 404 named with status', 'GITHUB_HTTP',
  () => fetchPinnedFiles({ owner: ssd.owner, repo: ssd.repo, sha: 'b'.repeat(40), pin: ssd, fetchImpl: fixtureFetch().fetch }),
  'HTTP 404');
await expectError('CORS failure named with reason', 'GITHUB_CORS_OR_NETWORK',
  () => fetchPinnedFiles({ owner: ssd.owner, repo: ssd.repo, sha: ssd.sha, pin: ssd, fetchImpl: fixtureFetch({ corsFailure: true }).fetch }),
  'CORS/network failure');

// 5. library.properties + architecture filter.
const props = parseLibraryProperties('name=Test\r\nversion=1.2.3\narchitectures=avr,stm32\ndepends=Wire, SPI\n');
check('parse library.properties', props.name === 'Test' && props.version === '1.2.3' && props.arch.join(',') === 'avr,stm32' && props.depends.join(',') === 'Wire,SPI');
// Synthetic unit-only fixture (NOT a published pin): exercise the arch filter
// with a library.properties that declares architectures=avr.
const archDir = path.join(os.tmpdir(), 'github-tier-arch-fixture', 'test-arch-only', 'c'.repeat(40));
fs.mkdirSync(archDir, { recursive: true });
const archProps = new TextEncoder().encode('name=ArchOnly\nversion=1.0\narchitectures=avr\n');
const archHeader = new TextEncoder().encode('#pragma once\n');
fs.writeFileSync(path.join(archDir, 'library.properties'), archProps);
fs.writeFileSync(path.join(archDir, 'ArchOnly.h'), archHeader);
const archPin = {
  owner: 'test', repo: 'arch-only', sha: 'c'.repeat(40), name: 'ArchOnly', version: '1.0',
  arch: ['avr'], depends: [], files: { 'library.properties': await sha256Hex(archProps), 'ArchOnly.h': await sha256Hex(archHeader) },
  treeSha256: await computeTreeSha256(new Map([['library.properties', await sha256Hex(archProps)], ['ArchOnly.h', await sha256Hex(archHeader)]])),
};
const archFetch = async (url) => {
  const mm = new URL(url).pathname.split('/');
  const bytes = fs.readFileSync(path.join(archDir, mm.at(-1)));
  return { ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
};
const one = await resolveGithubLibrary({ entry: `github:${ssd.owner}/${ssd.repo}@${ssd.sha}`, pins, arch: 'avr', fetchImpl: fixtureFetch().fetch });
check('resolve SSD1306 properties', one.name === ssd.name && one.version === ssd.version && one.depends[0] === 'Adafruit GFX Library', `${one.name}@${one.version} depends=${one.depends.join(',')}`);
check('file map returned for compiler', one.files instanceof Map && one.files.size === 5 && one.sourcePaths.length === 3 && one.includeDirs.join(',') === '.', `${one.files.size} files, ${one.sourcePaths.length} sources, includeDirs=${one.includeDirs.join(',')}`);
check('returned map recomputes published tree hash', (await computeTreeSha256(one.files)) === one.treeSha256);
check('manifest rewrite is SHA + tree hash', one.manifestRewrite === `github:${ssd.owner}/${ssd.repo}@${ssd.sha}#sha256=${ssd.treeSha256}`);
await expectError('arch mismatch named', 'GITHUB_ARCH_MISMATCH',
  () => resolveGithubLibrary({ entry: `github:test/arch-only@${'c'.repeat(40)}`, pins: [archPin], arch: 'stm32', fetchImpl: archFetch }), 'architecture mismatch');
check('arch-exact library accepted for its arch',
  (await resolveGithubLibrary({ entry: `github:test/arch-only@${'c'.repeat(40)}`, pins: [archPin], arch: 'avr', fetchImpl: archFetch })).arch.join(',') === 'avr');
const badProps = new TextEncoder().encode('version=1.0\narchitectures=*\n');
const badPropsPin = {
  ...archPin, repo: 'bad-properties', sha: 'e'.repeat(40),
  files: { 'library.properties': await sha256Hex(badProps) },
  treeSha256: await computeTreeSha256(new Map([['library.properties', await sha256Hex(badProps)]])),
};
await expectError('malformed library.properties named with owner/repo/sha', 'GITHUB_LIBRARY_PROPERTIES_INVALID',
  () => resolveGithubLibrary({ entry: `github:test/bad-properties@${'e'.repeat(40)}`, pins: [badPropsPin], arch: 'avr',
    fetchImpl: async () => ({ ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => badProps.buffer.slice(badProps.byteOffset, badProps.byteOffset + badProps.byteLength) }) }),
  'github:test/bad-properties@');
await expectError('pin content mismatch named', 'GITHUB_PIN_CONTENT_MISMATCH',
  () => resolveGithubLibrary({ entry: `github:${ssd.owner}/${ssd.repo}@${ssd.sha}`, pins: [{ ...ssd, name: 'Wrong Name' }], fetchImpl: fixtureFetch().fetch }), 'pin says');

// 6. Tier integration: catalog/local-store → GitHub → zip; depends BFS.
// Adapter over the existing catalog/local-store resolver contract.
const catalogRows = new Map([
  ['EEPROM@2.0', { name: 'EEPROM', version: '2.0', arch: ['avr'], depends: [], source: 'local-store' }],
  ['ArchLib@1.0', { name: 'ArchLib', version: '1.0', arch: ['avr'], depends: [], source: 'catalog' }],
]);
const catalogResolver = async (name, version, arch) => {
  const row = catalogRows.get(`${name}@${version}`);
  if (!row || !row.arch.includes(arch)) return null;
  return row;
};
const graphManifest = [
  `github:${ssd.owner}/${ssd.repo}@${ssd.sha}`,
  'EEPROM@2.0',
].join('\n');
const graph = await resolveLibraryGraph({ manifest: graphManifest, arch: 'avr', pins, catalogResolver, fetchImpl: fixtureFetch().fetch });
check('depends BFS across GitHub + catalog tiers', graph.order.join(',') === 'Adafruit SSD1306,EEPROM,Adafruit GFX Library,Adafruit BusIO', graph.order.join(','));
check('BFS depth order (roots first, then deps)', graph.order.indexOf('Adafruit SSD1306') < graph.order.indexOf('Adafruit GFX Library')
  && graph.order.indexOf('Adafruit GFX Library') < graph.order.indexOf('Adafruit BusIO'));
check('one version per name + tier order',
  graph.libraries.find((l) => l.name === 'EEPROM').kind === 'catalog' && new Set(graph.order).size === graph.order.length);
check('manifest rewritten to immutable SHAs', graph.manifestRewrites.length === 3 && graph.manifestRewrites.every((s) => /#sha256=[0-9a-f]{64}$/.test(s)), graph.manifestRewrites.length + ' rewrites');
check('include order: sketch → core → variant → libs',
  graph.includeDirs.slice(0, 3).join(',') === 'sketch,core,variant'
  && graph.includeDirs.includes(`github:${ssd.owner}/${ssd.repo}@${ssd.sha}`)
  && graph.includeDirs.indexOf(`github:${ssd.owner}/${ssd.repo}@${ssd.sha}`) < graph.includeDirs.length,
  graph.includeDirs.slice(0, 6).join(' | '));
check('arch-exact catalog library before wildcard GitHub libs',
  graph.includeDirs[3] === 'EEPROM' && graph.includeDirs.indexOf('EEPROM') < graph.includeDirs.findIndex((d) => d.startsWith('github:')));
const exactFirst = orderLibraries([
  { name: 'ZWild', arch: ['*'] }, { name: 'AExact', arch: ['avr'] },
], 'avr');
check('arch-matching library before alphabetical wildcard', exactFirst[0].name === 'AExact');
const inc = buildIncludeOrder({ libraries: [{ name: 'L', arch: ['*'], root: 'github:o/r@' + 'a'.repeat(40), includeDirs: ['src', '.', 'utility'] }] });
check('legacy utility include dir appended', inc.at(-1).endsWith('/utility') && inc.includes('github:o/r@' + 'a'.repeat(40) + '/src'));

// A shared catalog dependency (no pin) must not look like a version conflict.
const sharedRows = new Map([
  ['X@1.0', { name: 'X', version: '1.0', arch: ['avr'], depends: ['Shared'] }],
  ['Y@1.0', { name: 'Y', version: '1.0', arch: ['avr'], depends: ['Shared'] }],
  ['Shared@3.2', { name: 'Shared', version: '3.2', arch: ['avr'], depends: [] }],
]);
const sharedGraph = await resolveLibraryGraph({ manifest: 'X@1.0\nY@1.0', arch: 'avr', pins,
  catalogResolver: async (n, v, a) => sharedRows.get(`${n}@${v ?? '3.2'}`) || null, fetchImpl: fixtureFetch().fetch });
check('shared catalog dependency deduped, not a false conflict', sharedGraph.order.join(',') === 'X,Y,Shared', sharedGraph.order.join(','));

await expectError('two versions for one name rejected', 'LIBRARY_DUPLICATE_VERSION',
  () => resolveLibraryGraph({ manifest: 'EEPROM@2.0\nEEPROM@1.0', pins, catalogResolver, fetchImpl: fixtureFetch().fetch }), 'EEPROM');
await expectError('dependency cycle detected', 'LIBRARY_DEPENDENCY_CYCLE',
  () => resolveLibraryGraph({ manifest: 'A@1.0', pins,
    catalogResolver: async (n, v, a) => ({ name: n, version: v, arch: [a], depends: n === 'A' ? ['B'] : ['A'] }),
    fetchImpl: fixtureFetch().fetch }), 'dependency cycle');
await expectError('missing in all four tiers is named', 'LIBRARY_NOT_FOUND_IN_ANY_TIER',
  () => resolveLibraryGraph({ manifest: 'NoSuch@9.9', pins, catalogResolver, fetchImpl: fixtureFetch().fetch }), 'catalog, local store, GitHub pin or zip');
await expectError('zip without resolver is named', 'LIBRARY_ZIP_RESOLVER_MISSING',
  () => resolveLibraryGraph({ manifest: 'zip:sha256:' + 'a'.repeat(64), pins, catalogResolver, fetchImpl: fixtureFetch().fetch }), 'zip tier resolver');
await expectError('empty manifest rejected', 'LIBRARY_MANIFEST_EMPTY',
  () => resolveLibraryGraph({ manifest: '# only a comment', pins, catalogResolver }), 'empty library manifest');

// 7. Authoring helpers (API is CORS-enabled; build path does not call them).
const refCalls = [];
const apiFetch = async (url) => { refCalls.push(url); return { ok: true, status: 200,
  json: async () => ({ sha: ssd.sha, tree: [], truncated: false }) }; };
check('ref → SHA via API', (await resolveRefToSha({ owner: ssd.owner, repo: ssd.repo, ref: 'master', fetchImpl: apiFetch })) === ssd.sha
  && refCalls[0] === `https://api.github.com/repos/adafruit/Adafruit_SSD1306/commits/master`, refCalls[0]);
check('tree listing via API', (await listTreePaths({ owner: ssd.owner, repo: ssd.repo, sha: ssd.sha, fetchImpl: apiFetch })).length === 0
  && refCalls[1].includes('/git/trees/' + ssd.sha + '?recursive=1'));

// Real digests used by the browser test (independent of the Node authoring script).
const realBytes = fs.readFileSync(path.join(FIXTURES, `adafruit-Adafruit_SSD1306-${ssd.sha}`, 'library.properties'));
check('published per-file sha256 matches fixture bytes', (await sha256Hex(new Uint8Array(realBytes))) === ssd.files['library.properties']);

const failed = results.filter((r) => !r.ok).length;
const report = {
  schema: 1, module: 'src/compile/library-github.ts', mode: 'offline-fixtures',
  generatedAt: new Date().toISOString(), cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  pins: pins.map((p) => ({ owner: p.owner, repo: p.repo, sha: p.sha, name: p.name, version: p.version,
    depends: p.depends, files: Object.keys(p.files).length, treeSha256: p.treeSha256 })),
  note: 'No L2 claim; no ready flag; no runtime server. Browser CORS evidence is in docs/github-tier.md.',
  results,
};
fs.writeFileSync(path.join(HERE, 'github-tier-node-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`\n${report.passed}/${report.cases} passed; wrote packs/github-tier-node-report.json`);
process.exit(failed ? 1 : 0);
