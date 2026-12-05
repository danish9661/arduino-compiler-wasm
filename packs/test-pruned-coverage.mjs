#!/usr/bin/env node
// Registry-driven pruned-pack coverage guard (no browser).
//
// The canonical FQBN registry is the source of truth: every FQBN that ships a
// core pack MUST also ship exactly one pruned pack, and that pruned pack MUST
// be the one derived from the exact core bytes the registry publishes. A board
// can never silently lose its pruned coverage, and there is no exclusion list:
// the integration target cannot use the full-pack fallback, so a missing pruned
// pack is a hard failure here, not a note.
//
//   node packs/test-pruned-coverage.mjs
//
// Input-integrity only: no engine run, no L2, no ready claim.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { deserializePack } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const runtime = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/board-runtime.json'), 'utf8'));
const packFiles = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/pack-files.json'), 'utf8')).files;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let checks = 0;
let failures = 0;
function check(ok, name, detail = '') {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const boards = new Map(runtime.boards.map((b) => [b.fqbn, b]));
const registryFqbns = registry.fqbns.map((b) => b.fqbn);
const withCore = registry.fqbns.filter((b) => b.corePack);

check(registryFqbns.length === 14, 'registry lists 14 FQBNs', String(registryFqbns.length));
check(runtime.boards.length === registryFqbns.length,
  'board-runtime covers every registry FQBN',
  `${runtime.boards.length}/${registryFqbns.length}`);
check(withCore.length === registryFqbns.length,
  'every registry FQBN publishes a core pack',
  `${withCore.length}/${registryFqbns.length}`);

let covered = 0;
for (const entry of withCore) {
  const fqbn = entry.fqbn;
  const board = boards.get(fqbn);
  const label = fqbn;
  if (!board) {
    check(false, `${label} has a board-runtime entry`);
    continue;
  }
  const packs = board.packs ?? [];
  const core = packs.filter((p) => p.kind !== 'pruned');
  const pruned = packs.filter((p) => p.kind === 'pruned');

  check(core.length === 1, `${label} has exactly one core pack`, `${core.length}`);
  check(pruned.length === 1, `${label} has exactly one pruned pack`, `${pruned.length}`);
  if (core.length !== 1 || pruned.length !== 1) continue;

  const c = core[0];
  const p = pruned[0];
  check(c.sha256 === entry.corePack.sha256 && c.bytes === entry.corePack.bytes,
    `${label} core entry matches the registry core bytes`,
    `${c.bytes} B · ${String(c.sha256).slice(0, 12)}…`);

  const coreFile = path.join(ROOT, c.path);
  const prunedFile = path.join(ROOT, p.path);
  check(fs.existsSync(coreFile) && fs.existsSync(prunedFile),
    `${label} core + pruned files exist`);
  if (!fs.existsSync(coreFile) || !fs.existsSync(prunedFile)) continue;

  const coreBuf = fs.readFileSync(coreFile);
  const prunedBuf = fs.readFileSync(prunedFile);
  check(sha256(coreBuf) === entry.corePack.sha256,
    `${label} core file sha256 matches the registry`);
  check(p.bytes === prunedBuf.length && p.sha256 === sha256(prunedBuf),
    `${label} pruned entry matches the pruned file bytes`,
    `${prunedBuf.length} B · ${sha256(prunedBuf).slice(0, 12)}…`);
  check(prunedBuf.length < coreBuf.length,
    `${label} pruned pack is smaller than the core pack`,
    `${coreBuf.length} → ${prunedBuf.length} B`);

  const { meta } = deserializePack(prunedBuf);
  check(meta.kind === 'core',
    `${label} pruned meta.kind stays core`, String(meta.kind));
  check(meta.prunedFqbn === fqbn && meta.prunedFromSha256 === entry.corePack.sha256,
    `${label} pruned provenance points at this exact core`,
    `${String(meta.prunedFromSha256).slice(0, 12)}… · ${meta.prunedFqbn}`);
  check(Number.isInteger(meta.omitted?.headerCount) && meta.omitted.headerCount > 0,
    `${label} pruned pack records omitted headers`,
    String(meta.omitted?.headerCount));
  check(typeof meta.omitted?.warning === 'string' && meta.omitted.warning.length > 0,
    `${label} pruned pack records the loud-failure policy`);

  const coreRoute = packFiles[c.key];
  const prunedRoute = packFiles[p.key];
  check(!!coreRoute && coreRoute.file === c.path && coreRoute.bytes === c.bytes
    && coreRoute.sha256 === c.sha256,
    `${label} core pack has a matching pack-files route`, coreRoute?.file ?? 'missing');
  check(!!prunedRoute && prunedRoute.file === p.path && prunedRoute.bytes === p.bytes
    && prunedRoute.sha256 === p.sha256,
    `${label} pruned pack has a matching pack-files route`, prunedRoute?.file ?? 'missing');

  covered++;
}

check(covered === withCore.length,
  'every board with a core pack ships a proven pruned pack (no exclusions)',
  `${covered}/${withCore.length}`);
check(registryFqbns.every((fqbn) => boards.get(fqbn)?.packs?.some((p) => p.kind === 'pruned')),
  'registry FQBNs all resolve to a pruned pack');

console.log(`\n${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
