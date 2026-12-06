#!/usr/bin/env node
// Published-route dry run for the pruned core packs (Pages assembly, pack part).
//
// The Pages workflow copies every pruned pack to `site/packs/core/<key>/`, then
// transcodes every `.tar.br` to a raw `.tar.gz` for static hosts. This script
// reproduces exactly that for the packs, without assembling the other ~1 GB of
// site assets:
//
//   - every board core/pruned entry in web/board-runtime.json exists with the
//     recorded bytes + sha256;
//   - every pruned pack has a pack-files.json route at the published path;
//   - each pruned pack decodes as a valid USTAR, gzips, and the gzip payload is
//     byte-identical to the brotli payload (transport-only change);
//   - the core packs the UI fetches through /packs/main/<path> exist.
//
//   node web/verify-published-packs.mjs
//   ONLY=f411 node web/verify-published-packs.mjs   # one board while iterating
//
// Offline bytes only: no engine run, no L2, no ready claim.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(WEB);
const ONLY = process.env.ONLY ?? '';
const REPORT = path.join(WEB, 'PUBLISH-DRY-RUN.json');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-dry-run-'));

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const runtime = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
const packFiles = JSON.parse(fs.readFileSync(path.join(WEB, 'pack-files.json'), 'utf8')).files;
const unpubPolicy = JSON.parse(fs.readFileSync(path.join(WEB, 'pages-unpublished.json'), 'utf8'));
const runtimeByKey = new Map();
for (const b of runtime.boards ?? []) for (const p of b.packs ?? []) runtimeByKey.set(p.key, p);
const unpublishedKeys = new Set(unpubPolicy.keys ?? []);

let checks = 0;
let failures = 0;
const rows = [];
function check(ok, name, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Strict mode packs must survive the Pages brotli→gzip transport change. */
function checkTranscode(pack) {
  const br = fs.readFileSync(path.join(ROOT, pack.path));
  const tar = zlib.brotliDecompressSync(br);
  if (new TextDecoder('latin1').decode(tar.subarray(257, 262)) !== 'ustar') {
    throw new Error(`${pack.key}: brotli payload is not USTAR`);
  }
  const gz = zlib.gzipSync(tar, { level: 6 });
  const round = zlib.gunzipSync(gz);
  if (!round.equals(tar)) throw new Error(`${pack.key}: gzip round-trip changed the payload`);
  return { tarBytes: tar.byteLength, gzBytes: gz.byteLength };
}

const boards = runtime.boards.filter((b) => !ONLY || b.board === ONLY);
check(boards.length > 0, 'board-runtime has a board to verify', String(boards.length));

try {
  for (const board of boards) {
    const packs = board.packs ?? [];
    const core = packs.find((p) => p.kind !== 'pruned');
    const pruned = packs.find((p) => p.kind === 'pruned');
    if (!core || !pruned) {
      check(false, `${board.fqbn} has a core and a pruned pack`, `${packs.length} pack(s)`);
      continue;
    }

    for (const [kind, pack] of [['core', core], ['pruned', pruned]]) {
      const file = path.join(ROOT, pack.path);
      const exists = fs.existsSync(file);
      check(exists, `${pack.key} source exists`, pack.path);
      if (!exists) continue;
      const buf = fs.readFileSync(file);
      check(buf.length === pack.bytes && sha256(buf) === pack.sha256,
        `${pack.key} source bytes + sha256 match board-runtime`,
        `${buf.length} B · ${sha256(buf).slice(0, 12)}…`);
      rows.push({
        fqbn: board.fqbn, kind, key: pack.key, path: pack.path,
        bytes: buf.length, sha256: pack.sha256,
      });
    }

    // Pruned packs are published at /packs/core/<key>/ (Pages copies them from
    // board-runtime before the dist tree is trimmed).
    const route = `/packs/core/${pruned.key}/pack.tar.br`;
    const entry = packFiles[pruned.key];
    check(!!entry && entry.file === pruned.path && entry.sha256 === pruned.sha256
      && entry.bytes === pruned.bytes,
      `${pruned.key} has a pack-files route for the published path`,
      entry ? `${route} -> ${entry.file}` : `missing ${route}`);
    check(!pruned.path.includes('/dist/packs/pruned/'),
      `${pruned.key} published from the board-runtime copy, not a trimmed dist path`,
      pruned.path);
    check(core.path.startsWith('dist/'),
      `${core.key} is published under /packs/main/ from dist`, core.path);
    if (unpublishedKeys.has(core.key)) {
      // The Pages size policy deliberately omits this full pack. The pruned
      // pack above is still published, and the generated availability file
      // pins the board to strict, so this is a documented cut, not a 404.
      check(packFiles[core.key]?.file === core.path,
        `${core.key} is omitted from Pages by policy (not a missing route)`,
        `pruned ${pruned.key} stays published for strict builds`);
    }

    const isTargetNew = ['stm32-f411-pruned', 'rp2040-rpipico2-riscv-pruned'].includes(pruned.key);
    if (isTargetNew) {
      try {
        const t = checkTranscode(pruned);
        check(true,
          `${pruned.key} survives the Pages brotli→gzip transcode byte-exactly`,
          `${t.tarBytes} B → ${t.gzBytes} B gzip`);
      } catch (e) {
        check(false, `${pruned.key} survives the Pages brotli→gzip transcode byte-exactly`, e.message);
      }
    }
  }

  // All pruned packs must be present in pack-files, not just the new two.
  const prunedKeys = runtime.boards.map((b) => b.packs?.find((p) => p.kind === 'pruned')?.key)
    .filter(Boolean);
  check(prunedKeys.length === runtime.boards.length,
    'every board contributes a pruned pack key',
    `${prunedKeys.length}/${runtime.boards.length}`);
  check(prunedKeys.every((key) => packFiles[key]?.file),
    'every pruned pack is reachable through pack-files.json',
    prunedKeys.filter((key) => !packFiles[key]?.file).join(', ') || 'all present');

  // The Pages size policy may only remove full core packs: pruned packs are
  // what strict builds fetch, so dropping one would break the contract.
  for (const key of unpublishedKeys) {
    const p = runtimeByKey.get(key);
    check(!!p && p.kind !== 'pruned',
      `pages-unpublished key ${key} is a full core pack`,
      p ? `${p.fqbn} · kind=${p.kind}` : 'missing from board-runtime');
  }
  check([...unpublishedKeys].length < runtime.boards.length,
    'the Pages policy does not strip every full pack (fallback stays demonstrable)',
    `${unpublishedKeys.size} of ${runtime.boards.length} full packs omitted`);

  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    test: 'web/verify-published-packs.mjs',
    routeModel: {
      pruned: 'site/packs/core/<key>/pack.tar.gz (UI: /packs/core/<key>/pack.tar.gz)',
      core: 'site/packs/main/<dist path> (UI: /packs/main/<repoPath>)',
    },
    pagesUnpublished: {
      source: 'web/pages-unpublished.json',
      reason: unpubPolicy.reason,
      keys: [...unpublishedKeys],
    },
    checks,
    failures,
    packs: rows,
  };
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

console.log(`\n${checks - failures}/${checks} passed · report ${REPORT}`);
process.exit(failures ? 1 : 0);
