#!/usr/bin/env node
// Family-header dedup, Phase 1 (RP2040): split the 4 M33 RP2040 board packs
// (full + pruned) into one shared family layer per kind-scope plus per-board
// deltas Parker. See docs/family-header-dedup-plan.md §5/§7.
//
//   node packs/build-family-layers.mjs                 # scratch proof only (writes under --out)
//   node packs/build-family-layers.mjs --write         # also write real dist packs
//   node packs/build-family-layers.mjs --write --write-manifests
//
// Identity contract (enforced before anything is published):
//   mounted union (family + delta) is member-for-member byte-identical to the
//   pre-dedup pack (same path set, same sha256 per path, plan.json identical),
//   path sets are disjoint, and every emitted pack passes verifyPackBuffer.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  deserializePack, serializePack, verifyPackBuffer, verifyLayeredPack,
  fileHashes, planBytes, flagsHash, sha256, canonicalJSON,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const WRITE_MANIFESTS = args.includes('--write-manifests');
const outIdx = args.indexOf('--out');
const OUT = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : '/tmp/opencode/family-layers-out';

const EMPTY_FLAGS = flagsHash({ flags: [], defines: [] });
const FQBN_PREFIX = 'rp2040:rp2040:rpipico';

const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const runtime = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/board-runtime.json'), 'utf8'));
const boards = registry.fqbns.filter((b) => b.family === 'rp2040'
  && b.fqbn.startsWith(FQBN_PREFIX) && !b.fqbn.includes('arch=riscv'));
if (boards.length !== 4) throw new Error(`expected 4 ARM RP2040 boards, got ${boards.length}: ${boards.map((b) => b.fqbn).join(', ')}`);

function loadPackFile(repoPath) {
  const buf = fs.readFileSync(path.join(ROOT, repoPath));
  const { meta, plan, files } = deserializePack(buf);
  return { buf, meta, plan, files };
}

function prunedEntryFor(fqbn) {
  const board = runtime.boards.find((b) => b.fqbn === fqbn);
  const entry = board?.packs?.find((p) => p.kind === 'pruned');
  if (!entry) throw new Error(`no pruned pack in board-runtime for ${fqbn}`);
  return entry;
}

const results = { layers: {}, boards: {} };
const fullDeltaSha = new Map();

for (const kind of ['full', 'pruned']) {
  const loaded = boards.map((b) => {
    const repoPath = kind === 'full' ? b.corePack.repoPath : prunedEntryFor(b.fqbn).path;
    const pack = loadPackFile(repoPath);
    return { fqbn: b.fqbn, repoPath, ...pack, hashes: fileHashes(pack.files) };
  });

  // Identical-in-all members (excluding meta/plan): same path, same bytes.
  const first = loaded[0];
  const common = Object.keys(first.hashes)
    .filter((p) => p !== 'meta.json' && p !== 'plan.json')
    .filter((p) => loaded.every((l) => l.hashes[p] === first.hashes[p]))
    .sort();
  const familyFiles = {};
  for (const p of common) familyFiles[p] = first.files[p];

  const key8 = sha256(Buffer.from(canonicalJSON(common.map((p) => [p, first.hashes[p]])))).slice(0, 8);
  const layerKey = `rp2040-family-${kind}-${key8}`;
  const layerRelPath = `dist/packs/family/rp2040/6.0.0/${layerKey}/pack.tar.br`;
  const layerPlan = { schema: 1, kind: 'family', abiFlags: [], defines: [], flagsHash: EMPTY_FLAGS, steps: [] };
  const layerMeta = {
    schema: 1, kind: 'family', family: 'rp2040', scope: kind, key: layerKey,
    files: { ...fileHashes(familyFiles), 'plan.json': sha256(planBytes(layerPlan)) }, flagsHash: EMPTY_FLAGS,
  };
  const layerBuf = serializePack({ meta: layerMeta, plan: layerPlan, files: familyFiles, quality: 11, lgwin: 24 });
  const layerRef = { role: 'family', key: layerKey, repoPath: layerRelPath, sha256: sha256(layerBuf), bytes: layerBuf.length };
  const lv = verifyPackBuffer(layerBuf);
  if (!lv.ok) throw new Error(`family layer (${kind}) does not verify: ${lv.errors.join('; ')}`);
  results.layers[kind] = { ...layerRef, members: common.length };
  console.log(`[${kind}] family layer ${layerKey}: ${common.length} members, ${layerBuf.length} B (was split across 4 packs)`);

  for (const l of loaded) {
    if (!planBytes(l.plan).equals(l.files['plan.json'])) {
      throw new Error(`${l.fqbn} (${kind}): plan.json bytes are not canonical planBytes — refusing to re-serialize`);
    }
    const deltaFiles = {};
    for (const [p, bytes] of Object.entries(l.files)) {
      if (p === 'meta.json' || p === 'plan.json' || common.includes(p)) continue;
      deltaFiles[p] = bytes;
    }
    const meta = {
      ...l.meta,
      schema: 2,
      layers: [layerRef],
      files: { ...fileHashes(deltaFiles), 'plan.json': sha256(planBytes(l.plan)) },
    };
    if (kind === 'pruned') {
      const full = loadedFullByFqbn.get(l.fqbn);
      const sameArchive = (p) => full.hashes[p] === l.hashes[p];
      for (const p of Object.keys(l.hashes)) {
        if (p.endsWith('.a') && !sameArchive(p)) {
          throw new Error(`${l.fqbn}: pruned archive ${p} differs from full — archive-member omission needs Phase 3 tooling`);
        }
      }
      const mountedFull = new Set(Object.keys(full.files).filter((p) => p !== 'meta.json'));
      const mountedPruned = new Set([...common, ...Object.keys(deltaFiles), 'plan.json']);
      const headers = [...mountedFull].filter((p) => p.startsWith('include/') && !mountedPruned.has(p)).sort();
      const objects = [...mountedFull].filter((p) => p.startsWith('obj/') && !mountedPruned.has(p)).sort();
      meta.omitted = {
        ...(l.meta.omitted ?? {}),
        headers, headerCount: headers.length,
        objects, objectCount: objects.length,
        archiveMembers: [], archiveMemberCount: 0,
      };
      meta.prunedFromSha256 = fullDeltaSha.get(l.fqbn);
    }
    const deltaBuf = serializePack({ meta, plan: l.plan, files: deltaFiles, quality: 11, lgwin: 24 });
    const proof = verifyLayeredPack(deltaBuf, [layerBuf], { sourceFiles: l.files });
    if (!proof.ok) throw new Error(`layered proof failed for ${l.fqbn} (${kind}): ${proof.errors.join('; ')}`);
    const dv = verifyPackBuffer(deltaBuf);
    if (!dv.ok) throw new Error(`delta does not verify for ${l.fqbn} (${kind}): ${dv.errors.join('; ')}`);
    const deltaSha = sha256(deltaBuf);
    if (kind === 'full') fullDeltaSha.set(l.fqbn, deltaSha);
    results.boards[l.fqbn] ??= {};
    results.boards[l.fqbn][kind] = {
      repoPath: l.repoPath, sha256: deltaSha, bytes: deltaBuf.length,
      originalBytes: l.buf.length, deltaMembers: Object.keys(deltaFiles).length,
    };
    console.log(`[${kind}] ${l.fqbn}: delta ${deltaBuf.length} B (was ${l.buf.length} B), mounted-proof OK`);

    const outPath = WRITE
      ? path.join(ROOT, l.repoPath)
      : path.join(OUT, kind, l.repoPath.split('/').pop() === 'pack.tar.br' ? `${l.fqbn.replaceAll(':', '_')}-${kind}.tar.br` : l.repoPath);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, deltaBuf);
    if (WRITE && kind === 'full') {
      // kept for --write-manifests below via results
    }
    l.deltaBuf = deltaBuf;
    l.layerBufRef = layerRef;
  }
  // write layer pack (scratch mirror or real dist path)
  const layerOut = WRITE ? path.join(ROOT, layerRelPath) : path.join(OUT, 'family', layerRelPath.slice('dist/packs/family/'.length));
  fs.mkdirSync(path.dirname(layerOut), { recursive: true });
  fs.writeFileSync(layerOut, layerBuf);
  // stash for pruned omitted computation
  var loadedFullByFqbn = kind === 'full' ? new Map(loaded.map((l) => [l.fqbn, l])) : loadedFullByFqbn;
}

if (WRITE_MANIFESTS) {
  if (!WRITE) throw new Error('--write-manifests implies --write (packs must be written first)');
  for (const b of boards) {
    const full = results.boards[b.fqbn].full;
    b.corePack.sha256 = full.sha256;
    b.corePack.bytes = full.bytes;
    b.corePack.layers = [results.layers.full];
    const rt = runtime.boards.find((x) => x.fqbn === b.fqbn);
    for (const p of rt.packs) {
      const rec = results.boards[b.fqbn][p.kind === 'pruned' ? 'pruned' : 'full'];
      p.sha256 = rec.sha256;
      p.bytes = rec.bytes;
      p.layers = [results.layers[p.kind === 'pruned' ? 'pruned' : 'full']];
    }
  }
  fs.writeFileSync(path.join(ROOT, 'data/fqbns.json'), JSON.stringify(registry, null, 2) + '\n');
  fs.writeFileSync(path.join(ROOT, 'web/board-runtime.json'), JSON.stringify(runtime, null, 2) + '\n');
  console.log('manifests updated: data/fqbns.json + web/board-runtime.json');
}

const before = Object.values(results.boards).reduce((n, b) => n + b.full.originalBytes + b.pruned.originalBytes, 0);
const afterDist = Object.values(results.boards).reduce((n, b) => n + b.full.bytes + b.pruned.bytes, 0)
  + results.layers.full.bytes + results.layers.pruned.bytes;
console.log(`\nRP2040 core packs (.tar.br): ${before} B -> ${afterDist} B (layers incl.) saving ${before - afterDist} B (${(100 * (1 - afterDist / before)).toFixed(1)}%)`);
console.log(JSON.stringify(results, null, 2));
