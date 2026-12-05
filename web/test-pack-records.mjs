#!/usr/bin/env node
// Pack-record integrity guard (no browser).
//
// Every core/pruned pack a board can load must match the bytes, sha256 and
// file path recorded in web/board-runtime.json, and the matching
// web/pack-files.json route must agree. Pruned packs must stay meta.kind=core
// (identify them by directory + prunedFromSha256/prunedFqbn), record what they
// omitted, and be smaller than the full pack they came from.
//
//   node web/test-pack-records.mjs
//
// This is an input-integrity check only: no engine run, no L2, no ready claim.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifyPackBuffer, deserializePack } from '../packs/pack-format.mjs';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const runtime = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
const packFiles = JSON.parse(fs.readFileSync(path.join(WEB, 'pack-files.json'), 'utf8')).files;

let checks = 0;
let failures = 0;
function check(ok, name, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

for (const board of runtime.boards) {
  const packs = board.packs ?? [];
  if (!packs.length) continue;
  const full = packs.filter((p) => p.kind !== 'pruned');
  const pruned = packs.filter((p) => p.kind === 'pruned');

  for (const p of packs) {
    const label = `${board.fqbn} · ${p.key}`;
    if (!fs.existsSync(p.path)) {
      check(false, `${label} file exists`, p.path);
      continue;
    }
    const buf = fs.readFileSync(p.path);
    const sha = sha256(buf);
    check(buf.length === p.bytes && sha === p.sha256,
      `${label} matches recorded bytes + sha256`,
      `${buf.length} B · ${sha.slice(0, 16)}…`);

    const verified = verifyPackBuffer(buf, { expectedFlagsHash: p.flagsHash });
    check(verified.ok, `${label} is a valid pack archive`,
      verified.ok ? `${verified.stats.files} files · flags ${String(verified.stats.flagsHash).slice(0, 12)}…`
        : verified.errors.slice(0, 2).join(' | '));

    const route = packFiles[p.key];
    check(!!route && route.file === p.path && route.bytes === p.bytes && route.sha256 === p.sha256,
      `${label} has a matching pack-files route`,
      route ? route.file : 'missing route');
  }

  for (const p of pruned) {
    const label = `${board.fqbn} · ${p.key}`;
    const { meta } = deserializePack(fs.readFileSync(p.path));
    const fullPack = full.find((f) => f.fqbn === board.fqbn && f.kind !== 'pruned') ?? full[0];
    const omitted = meta.omitted ?? {};
    check(meta.kind === 'core',
      `${label} keeps meta.kind=core (pruned is identified by provenance)`, meta.kind);
    check(!!meta.prunedFromSha256 && meta.prunedFqbn === board.fqbn,
      `${label} records prunedFromSha256 + prunedFqbn`,
      `${String(meta.prunedFromSha256).slice(0, 12)}… · ${meta.prunedFqbn}`);
    check(!fullPack || meta.prunedFromSha256 === fullPack.sha256,
      `${label} prunedFromSha256 equals its full pack sha256`,
      fullPack ? String(fullPack.sha256).slice(0, 12) + '…' : 'no full pack on this board');
    check(Number.isInteger(omitted.headerCount) && omitted.headerCount > 0 && omitted.warning,
      `${label} records omitted headers + loud-failure policy`,
      `${omitted.headerCount ?? '?'} headers · ${String(omitted.policy ?? '').slice(0, 40)}`);
    check(!fullPack || p.bytes < fullPack.bytes,
      `${label} is smaller than the full pack`,
      fullPack ? `${fullPack.bytes} → ${p.bytes}` : 'n/a');
  }
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
