#!/usr/bin/env node
// AUTHORING-TIME tool (not runtime): resolves real public commits via the
// GitHub API, fetches unmodified source from raw.githubusercontent.com, and
// publishes pinned sha256 values + local fixtures for offline tests.
// No runtime server, no auth token, no library/core source edits.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  resolveRefToSha, listTreePaths, sha256Hex, computeTreeSha256, parseLibraryProperties,
} from '../src/compile/library-github.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '..');
const PINS = path.join(WORKTREE, 'src/compile/library-github.manifest.json');
const FIXTURES = path.join(WORKTREE, 'test/fixtures/github');
const REPORT = path.join(WORKTREE, 'packs/github-authoring-report.json');

const REPOS = [
  { owner: 'adafruit', repo: 'Adafruit_SSD1306', ref: 'master' },
  { owner: 'adafruit', repo: 'Adafruit-GFX-Library', ref: 'master' },
  { owner: 'adafruit', repo: 'Adafruit_BusIO', ref: 'master' },
];
const SOURCE_EXT = /\.(?:c|cc|cpp|cxx|h|hpp|hh|hxx|S|ino)$/i;

function relevant(p) {
  if (p === 'library.properties' || /^license(?:\.txt|\.md)?$/i.test(p)) return true;
  if (p.startsWith('.') || p.startsWith('examples/') || p.startsWith('fontconvert/') || p.startsWith('tests/') || p.startsWith('scripts/')) return false;
  const top = p.split('/')[0];
  if (top !== 'src' && top !== 'utility' && p.includes('/')) return false;
  return SOURCE_EXT.test(p);
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

async function get(url, as = 'text') {
  const res = await fetch(url, { method: 'GET', credentials: 'omit', cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
  return as === 'bytes' ? new Uint8Array(await res.arrayBuffer()) : res.text();
}

const report = { generatedAt: new Date().toISOString(), pins: [], archiveProbe: null, failures: [] };
const pins = [];
for (const spec of REPOS) {
  // One-time authoring resolution; the build manifest stores only the SHA.
  const sha = await resolveRefToSha({ owner: spec.owner, repo: spec.repo, ref: spec.ref });
  const treePaths = await listTreePaths({ owner: spec.owner, repo: spec.repo, sha });
  const paths = treePaths.filter(relevant).sort();
  const records = await mapLimit(paths, 8, async (p) => {
    const url = `https://raw.githubusercontent.com/${spec.owner}/${spec.repo}/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`;
    const bytes = await get(url, 'bytes');
    return { path: p, url, bytes, sha256: await sha256Hex(bytes) };
  });
  const props = parseLibraryProperties(new TextDecoder().decode(records.find((r) => r.path === 'library.properties').bytes));
  const treeSha256 = await computeTreeSha256(new Map(records.map((r) => [r.path, r.sha256])));
  const pin = {
    owner: spec.owner, repo: spec.repo, sha, resolvedFromRef: `${spec.repo}:${spec.ref}`,
    name: props.name, version: props.version, arch: props.arch, depends: props.depends,
    treeSha256, files: Object.fromEntries(records.map((r) => [r.path, r.sha256])),
  };
  pins.push(pin);

  const dir = path.join(FIXTURES, `${spec.owner}-${spec.repo}-${sha}`);
  for (const r of records) {
    const target = path.join(dir, r.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, r.bytes);
  }
  const bytes = records.reduce((n, r) => n + r.bytes.length, 0);
  report.pins.push({ ...pin, fileCount: records.length, bytes, apiTreeEntries: treePaths.length });
  console.log(`${pin.name}@${pin.version} ${idText(spec, sha)} files=${records.length} bytes=${bytes} tree=${treeSha256}`);
}

function idText(spec, sha) { return `github:${spec.owner}/${spec.repo}@${sha}`; }

// Document (do not rely on) the tarball endpoint: verify byte stability of the
// raw archive sha256. Browser CORS is measured separately in the browser test.
try {
  const first = await get(`https://codeload.github.com/${REPOS[0].owner}/${REPOS[0].repo}/tar.gz/${report.pins[0].sha}`, 'bytes');
  const second = await get(`https://codeload.github.com/${REPOS[0].owner}/${REPOS[0].repo}/tar.gz/${report.pins[0].sha}`, 'bytes');
  const h1 = crypto.createHash('sha256').update(first).digest('hex');
  const h2 = crypto.createHash('sha256').update(second).digest('hex');
  report.archiveProbe = {
    url: `https://codeload.github.com/${REPOS[0].owner}/${REPOS[0].repo}/tar.gz/${report.pins[0].sha}`,
    bytes: first.length, sha256First: h1, sha256Second: h2,
    byteStable: h1 === h2, note: 'CORS is checked in a real browser; this probe is Node-only.',
  };
} catch (err) {
  report.failures.push(`archive probe: ${err.message}`);
}

const manifest = {
  schema: 1,
  algorithm: 'sha256(sorted(path + "\\n" + sha256(fileBytes) + "\\n")) over files in this pin',
  sourceEndpoint: 'https://raw.githubusercontent.com (Access-Control-Allow-Origin: *)',
  note: 'Authoring-time pins from the GitHub API. Builds use only these immutable SHAs; no ref/tag resolution at build time.',
  pins,
};
fs.mkdirSync(path.dirname(PINS), { recursive: true });
fs.writeFileSync(PINS, JSON.stringify(manifest, null, 2) + '\n');
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
console.log(`wrote ${path.relative(WORKTREE, PINS)} and ${path.relative(WORKTREE, REPORT)}`);
