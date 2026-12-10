#!/usr/bin/env node
// Family-header dedup, Phase 1 (RP2040): split the 4 M33 RP2040 board packs
// (full + pruned) into one shared family layer per kind-scope plus per-board
// deltas. See docs/family-header-dedup-plan.md §5/§7.
//
// Phase 2a (ESP32 pruned only): --esp32-pruned splits the 4 ESP32 *pruned*
// packs into one family layer (identical-in-all) + one arch subfamily layer
// per predefined pair (xtensa: esp32/esp32s3, riscv32: esp32c3/esp32c6,
// pair-identical minus family) + per-board deltas with layers
// [family, subfamily:<group>]. ESP32 FULL packs stay whole and unpublished
// in this pass — they are read only as the mounted view for recomputing the
// pruned `omitted` manifest, never layered or rewritten here.
//
//   node packs/build-family-layers.mjs                 # RP2040 scratch proof (writes under --out)
//   node packs/build-family-layers.mjs --write         # also write real dist packs
//   node packs/build-family-layers.mjs --write --write-manifests
//   node packs/build-family-layers.mjs --esp32-pruned [--out <dir>]          # ESP32 pruned scratch proof
//   node packs/build-family-layers.mjs --esp32-pruned --write [--write-manifests]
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
  mountLayeredFiles, loadLayeredPackFile,
  fileHashes, planBytes, flagsHash, sha256, canonicalJSON,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const WRITE_MANIFESTS = args.includes('--write-manifests');
const ESP32_PRUNED = args.includes('--esp32-pruned') || args.includes('--esp32');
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

// ---- ESP32 pruned Phase 2a (--esp32-pruned) --------------------------------
// Predefined groups (design doc §5.4): xtensa pair classic/S3, riscv32 pair
// C3/C6. Family layer = identical-in-all across the 4 pruned packs (excl.
// meta/plan); subfamily layer = pair-identical minus family. Full ESP32 packs
// are mounted (loadLayeredPackFile handles whole or layered) only to recompute
// the pruned `omitted` manifest and to pin prunedFromSha256 — they stay whole
// and unpublished in this pass and are never rewritten here.
const ESP_BOARDS = [
  { short: 'esp32', fqbn: 'esp32:esp32:esp32', group: 'xtensa' },
  { short: 'esp32s3', fqbn: 'esp32:esp32:esp32s3', group: 'xtensa' },
  { short: 'esp32c3', fqbn: 'esp32:esp32:esp32c3', group: 'riscv32' },
  { short: 'esp32c6', fqbn: 'esp32:esp32:esp32c6', group: 'riscv32' },
];
const ESP_PAIRS = [
  { group: 'xtensa', role: 'subfamily:xtensa', members: ['esp32', 'esp32s3'] },
  { group: 'riscv32', role: 'subfamily:riscv32', members: ['esp32c3', 'esp32c6'] },
];

function espKey8(paths, hashes) {
  return sha256(Buffer.from(canonicalJSON(paths.map((p) => [p, hashes[p]])))).slice(0, 8);
}

// GNU ar member listing (for validating copied omitted.archiveMembers).
function arMembers(data) {
  if (data.subarray(0, 8).toString('utf8') !== '!<arch>\n') throw new Error('not an ar archive');
  const out = []; let table = Buffer.alloc(0); let off = 8;
  while (off + 60 <= data.length) {
    const hdr = data.subarray(off, off + 60).toString('utf8');
    const rawName = hdr.slice(0, 16).trim();
    const size = parseInt(hdr.slice(48, 58).trim(), 10) || 0;
    const body = data.subarray(off + 60, off + 60 + size);
    if (rawName === '//') table = Buffer.from(body);
    else if (rawName === '/' || rawName === '__.SYMDEF' || rawName.startsWith('__.SYMDEF')) { /* symbol table: skip */ }
    else if (/^\/\d+$/.test(rawName)) {
      const idx = parseInt(rawName.slice(1), 10);
      let end = table.indexOf(0x0a, idx); if (end < 0) end = table.length;
      let name = table.subarray(idx, end).toString('utf8');
      if (name.endsWith('/')) name = name.slice(0, -1);
      out.push(name);
    } else out.push(rawName.endsWith('/') ? rawName.slice(0, -1) : rawName);
    off += 60 + size + (size & 1);
  }
  return out;
}
function derivedArchiveMembers(fullFiles, prunedFiles) {
  const derived = [];
  for (const arc of Object.keys(fullFiles).sort()) {
    if (!arc.endsWith('.a')) continue;
    // Whole-archive omission (PACKSPEC §2.3.2: archives baked into the full
    // pack after the pruned packs were cut): every member is omitted.
    if (!(arc in prunedFiles)) {
      for (const m of arMembers(fullFiles[arc])) derived.push({ archive: arc, member: m });
      continue;
    }
    const fm = arMembers(fullFiles[arc]); const pm = arMembers(prunedFiles[arc]);
    const counts = new Map();
    for (const m of pm) counts.set(m, (counts.get(m) ?? 0) + 1);
    for (const m of fm) {
      const c = counts.get(m) ?? 0;
      if (c > 0) counts.set(m, c - 1); else derived.push({ archive: arc, member: m });
    }
  }
  return derived;
}
const multisetEqual = (a, b) => {
  const ser = (arr) => arr.map((e) => `${e.archive}\u0000${e.member}`).sort().join('\u0001');
  return ser(a) === ser(b);
};

// Serialize at production q11/lgwin24. In scratch mode, reuse an existing OUT
// pack only if it verifies and its meta/plan/file-hashes exactly match what
// this run would emit (brotli q11 on ~100 MB tars is slow; this makes a
// proof rerun against /tmp/opencode/esp-dedup-proof/out cheap and exact).
function serializeEspPack(repoPath, meta, plan, files, label) {
  if (!WRITE) {
    const dest = path.join(OUT, repoPath);
    if (fs.existsSync(dest)) {
      try {
        const buf = fs.readFileSync(dest);
        const v = verifyPackBuffer(buf);
        const got = deserializePack(buf);
        const wantHashes = { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) };
        if (v.ok && canonicalJSON(got.meta) === canonicalJSON(meta)
          && planBytes(got.plan).equals(planBytes(plan))
          && canonicalJSON({ ...got.meta.files }) === canonicalJSON(wantHashes)) {
          console.log(`reuse ${label}: ${dest} (${buf.length} B, exact meta/plan/files match)`);
          return buf;
        }
        console.log(`stale scratch pack at ${dest} for ${label}; re-serializing`);
      } catch (e) { console.log(`unusable scratch pack at ${dest} (${e.message}); re-serializing`); }
    }
    const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    return buf;
  }
  return serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
}

function runEsp32Pruned() {
  const loaded = ESP_BOARDS.map((spec) => {
    const board = runtime.boards.find((b) => b.fqbn === spec.fqbn);
    if (!board) throw new Error(`no board-runtime entry for ${spec.fqbn}`);
    const prunedEntry = board.packs?.find((p) => p.kind === 'pruned');
    const coreEntry = board.packs?.find((p) => p.kind === 'core');
    if (!prunedEntry || !coreEntry) throw new Error(`${spec.fqbn}: need both pruned and core packs in board-runtime`);
    const loadEntry = (entry, label) => {
      const filePath = path.join(ROOT, entry.path);
      const raw = fs.readFileSync(filePath);
      if (raw.length !== entry.bytes) throw new Error(`${label}: bytes ${raw.length} != board-runtime ${entry.bytes}`);
      if (sha256(raw) !== entry.sha256) throw new Error(`${label}: sha256 != board-runtime pin`);
      const pack = loadLayeredPackFile(filePath); // mounted view (whole until layered)
      return { entry, buf: raw, meta: pack.meta, plan: pack.plan, files: pack.files, hashes: fileHashes(pack.files) };
    };
    const pruned = loadEntry(prunedEntry, `${spec.fqbn} pruned`);
    const core = loadEntry(coreEntry, `${spec.fqbn} core (full, mounted view only)`);
    if (!planBytes(pruned.plan).equals(pruned.files['plan.json'])) {
      throw new Error(`${spec.fqbn}: pruned plan.json not canonical planBytes — refusing to re-serialize`);
    }
    if (pruned.meta.prunedFromSha256 !== coreEntry.sha256) {
      throw new Error(`${spec.fqbn}: prunedFromSha256 != core entry sha256 (full pack container)`);
    }
    const m = /\/packs\/pruned\/esp32\/([^/]+)\//.exec(prunedEntry.path);
    if (!m) throw new Error(`${spec.fqbn}: cannot parse core version from pruned path ${prunedEntry.path}`);
    return { ...spec, pruned, core, version: m[1] };
  });
  const versions = [...new Set(loaded.map((l) => l.version))];
  if (versions.length !== 1) throw new Error(`ESP32 pruned versions differ: ${versions.join(', ')}`);
  const version = versions[0];
  const byShort = Object.fromEntries(loaded.map((l) => [l.short, l]));

  // Family layer: identical-in-all across the 4 pruned packs (excl. meta/plan).
  const first = loaded[0].pruned;
  const familyPaths = Object.keys(first.hashes)
    .filter((p) => p !== 'meta.json' && p !== 'plan.json')
    .filter((p) => loaded.every((l) => l.pruned.hashes[p] === first.hashes[p]))
    .sort();
  const familySet = new Set(familyPaths);
  const familyFiles = {};
  for (const p of familyPaths) familyFiles[p] = first.files[p];
  const familyKey = `esp32-family-pruned-${espKey8(familyPaths, first.hashes)}`;
  const familyRepoPath = `dist/packs/family/esp32/${version}/${familyKey}/pack.tar.br`;
  const familyPlan = { schema: 1, kind: 'family', abiFlags: [], defines: [], flagsHash: EMPTY_FLAGS, steps: [] };
  const familyMeta = {
    schema: 1, kind: 'family', family: 'esp32', scope: 'pruned', key: familyKey,
    files: { ...fileHashes(familyFiles), 'plan.json': sha256(planBytes(familyPlan)) }, flagsHash: EMPTY_FLAGS,
  };
  const familyBuf = serializeEspPack(familyRepoPath, familyMeta, familyPlan, familyFiles, 'esp32 family layer');
  const familyRef = { role: 'family', key: familyKey, repoPath: familyRepoPath, sha256: sha256(familyBuf), bytes: familyBuf.length };
  if (!verifyPackBuffer(familyBuf).ok) throw new Error('esp32 family layer does not verify');
  console.log(`[esp32-pruned] family layer ${familyKey}: ${familyPaths.length} members, ${familyBuf.length} B`);

  // Subfamily layers: pair-identical minus family (family wins/disjoint).
  const subLayers = [];
  for (const pair of ESP_PAIRS) {
    const [a, b] = pair.members.map((s) => byShort[s].pruned);
    const paths = Object.keys(a.hashes)
      .filter((p) => p !== 'meta.json' && p !== 'plan.json' && !familySet.has(p))
      .filter((p) => b.hashes[p] === a.hashes[p])
      .sort();
    const files = {};
    for (const p of paths) files[p] = a.files[p];
    const key = `esp32-sub-${pair.group}-pruned-${espKey8(paths, a.hashes)}`;
    const repoPath = `dist/packs/family/esp32/${version}/${key}/pack.tar.br`;
    const plan = { schema: 1, kind: 'subfamily', abiFlags: [], defines: [], flagsHash: EMPTY_FLAGS, steps: [] };
    const meta = {
      schema: 1, kind: 'subfamily', family: 'esp32', scope: 'pruned', subfamily: pair.group, key,
      files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) }, flagsHash: EMPTY_FLAGS,
    };
    const buf = serializeEspPack(repoPath, meta, plan, files, `esp32 subfamily ${pair.role}`);
    const ref = { role: pair.role, key, repoPath, sha256: sha256(buf), bytes: buf.length };
    if (!verifyPackBuffer(buf).ok) throw new Error(`esp32 subfamily ${pair.role} does not verify`);
    for (const p of paths) if (familySet.has(p)) throw new Error(`path in both family and ${pair.role}: ${p}`);
    subLayers.push({ ...pair, ref, buf, paths, files });
    console.log(`[esp32-pruned] subfamily ${pair.role} ${key}: ${paths.length} members, ${buf.length} B`);
  }

  // Per-board deltas + proofs (all in memory before any real write).
  const bufByRepoPath = new Map([[familyRef.repoPath, familyBuf], ...subLayers.map((s) => [s.ref.repoPath, s.buf])]);
  const espResults = {
    version, archiveMembersMode: 'copied-verbatim+ar-derived-multiset-validated',
    fullPacks: 'unchanged whole packs (read-only mounted view for omitted/prunedFromSha256); NOT layered in this pass',
    family: { ...familyRef, members: familyPaths.length },
    subfamilies: subLayers.map((s) => ({ ...s.ref, group: s.group, members: s.paths.length })),
    boards: {},
  };
  const pendingWrites = subLayers.map((s) => ({ repoPath: s.ref.repoPath, buf: s.buf }));
  pendingWrites.push({ repoPath: familyRef.repoPath, buf: familyBuf });

  for (const l of loaded) {
    const sub = subLayers.find((s) => s.group === l.group);
    if (!sub) throw new Error(`${l.fqbn}: no subfamily for group ${l.group}`);
    const src = l.pruned;
    for (const p of familyPaths) if (src.hashes[p] !== first.hashes[p]) throw new Error(`${l.fqbn}: family path hash mismatch ${p}`);
    for (const p of sub.paths) if (src.hashes[p] !== byShort[sub.members[0]].pruned.hashes[p]) throw new Error(`${l.fqbn}: subfamily path hash mismatch ${p}`);
    const deltaFiles = {};
    for (const [p, bytes] of Object.entries(src.files)) {
      if (p === 'meta.json' || p === 'plan.json' || familySet.has(p) || sub.paths.includes(p)) continue;
      deltaFiles[p] = bytes;
    }
    // omitted recomputed against the mounted FULL view. archiveMembers are
    // COPIED verbatim from the original omitted (order preserved) and
    // validated against an ar multiset derivation — fail if they disagree.
    const mountedFull = new Set(Object.keys(l.core.files).filter((p) => p !== 'meta.json'));
    const mountedPruned = new Set([...familyPaths, ...sub.paths, ...Object.keys(deltaFiles), 'plan.json']);
    const headers = [...mountedFull].filter((p) => p.startsWith('inc/') && !mountedPruned.has(p)).sort();
    const objects = [...mountedFull].filter((p) => p.startsWith('obj/') && !mountedPruned.has(p)).sort();
    const origOmitted = src.meta.omitted ?? {};
    // Whole archives may be omitted only when every member is named in
    // omitted.archiveMembers (coverage added by bump-esp32-pruned-from.mjs).
    const coveredArchives = new Set((origOmitted.archiveMembers ?? []).map((e) => e.archive));
    const otherOmitted = [...mountedFull].filter((p) => !mountedPruned.has(p) && !p.startsWith('inc/') && !p.startsWith('obj/')
      && !(p.endsWith('.a') && coveredArchives.has(p))).sort();
    if (otherOmitted.length) throw new Error(`${l.fqbn}: whole paths omitted vs full outside inc//obj/ (no omitted coverage): ${otherOmitted.slice(0, 3).join(', ')}`);
    if (JSON.stringify(headers) !== JSON.stringify(origOmitted.headers ?? [])) {
      throw new Error(`${l.fqbn}: recomputed omitted.headers != original omitted.headers`);
    }
    if (JSON.stringify(objects) !== JSON.stringify(origOmitted.objects ?? [])) {
      throw new Error(`${l.fqbn}: recomputed omitted.objects != original omitted.objects`);
    }
    const derivedAM = derivedArchiveMembers(l.core.files, src.files);
    if (!multisetEqual(derivedAM, origOmitted.archiveMembers ?? [])) {
      throw new Error(`${l.fqbn}: ar-derived archiveMembers multiset != original omitted.archiveMembers (refusing to copy)`);
    }
    const meta = {
      ...src.meta,
      schema: 2,
      layers: [familyRef, sub.ref],
      files: { ...fileHashes(deltaFiles), 'plan.json': sha256(planBytes(src.plan)) },
      omitted: {
        ...origOmitted,
        headers, headerCount: headers.length,
        objects, objectCount: objects.length,
        archiveMembers: origOmitted.archiveMembers ?? [],
        archiveMemberCount: (origOmitted.archiveMembers ?? []).length,
      },
      prunedFromSha256: l.core.entry.sha256, // full pack container sha (full unchanged)
    };
    const deltaBuf = serializeEspPack(src.entry.path, meta, src.plan, deltaFiles, `${l.short} delta`);
    const dv = verifyPackBuffer(deltaBuf);
    if (!dv.ok) throw new Error(`delta does not verify for ${l.fqbn}: ${dv.errors.join('; ')}`);
    const proof = verifyLayeredPack(deltaBuf, [familyBuf, sub.buf], { sourceFiles: src.files });
    if (!proof.ok) throw new Error(`layered proof failed for ${l.fqbn}: ${proof.errors.join('; ')}`);
    bufByRepoPath.set(src.entry.path, deltaBuf);
    const merged = mountLayeredFiles(deserializePack(deltaBuf), (repoPath) => bufByRepoPath.get(repoPath) ?? null);
    const wantPaths = Object.keys(src.files).filter((p) => p !== 'meta.json').sort();
    if (JSON.stringify(Object.keys(merged).sort()) !== JSON.stringify(wantPaths)
      || !wantPaths.every((p) => sha256(merged[p]) === src.hashes[p])) {
      throw new Error(`${l.fqbn}: mountLayeredFiles union != source pruned pack`);
    }
    const deltaSha = sha256(deltaBuf);
    espResults.boards[l.fqbn] = {
      short: l.short, group: l.group, repoPath: src.entry.path, sha256: deltaSha, bytes: deltaBuf.length,
      originalBytes: src.entry.bytes, originalSha256: src.entry.sha256,
      deltaMembers: Object.keys(deltaFiles).length,
      familyMembersMounted: familyPaths.length, subfamilyMembersMounted: sub.paths.length,
      layers: [familyRef, sub.ref],
      omittedHeaders: headers.length, omittedObjects: objects.length,
      omittedArchiveMembersCopied: (origOmitted.archiveMembers ?? []).length,
      omittedArchiveMembersDerivedValidated: derivedAM.length,
      prunedFromSha256: meta.prunedFromSha256,
      proof: 'verifyLayeredPack+verifyPackBuffer+mountLayeredFiles PASS',
    };
    pendingWrites.push({ repoPath: src.entry.path, buf: deltaBuf });
    console.log(`[esp32-pruned] ${l.fqbn}: delta ${deltaBuf.length} B (was ${src.entry.bytes} B), mounted-proof OK`);
  }

  if (WRITE) {
    for (const w of pendingWrites) {
      const dest = path.join(ROOT, w.repoPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, w.buf);
    }
    console.log(`[esp32-pruned] wrote ${pendingWrites.length} packs (3 layers + 4 deltas)`);
  }

  // Capture before the manifest step below mutates entry.bytes in place.
  const originalPrunedTotal = loaded.reduce((n, l) => n + l.pruned.entry.bytes, 0);

  if (WRITE_MANIFESTS) {
    if (!WRITE) throw new Error('--write-manifests implies --write (packs must be written first)');
    // ESP32 pruned-only pass: update ONLY the pruned entries in
    // web/board-runtime.json. data/fqbns.json corePack (full) is untouched,
    // and library manifests are owned by another lane — never touched here.
    for (const l of loaded) {
      const rec = espResults.boards[l.fqbn];
      const rt = runtime.boards.find((x) => x.fqbn === l.fqbn);
      const entry = rt.packs.find((p) => p.kind === 'pruned');
      entry.sha256 = rec.sha256;
      entry.bytes = rec.bytes;
      entry.layers = rec.layers;
    }
    fs.writeFileSync(path.join(ROOT, 'web/board-runtime.json'), JSON.stringify(runtime, null, 2) + '\n');
    console.log('manifests updated: web/board-runtime.json pruned entries only (data/fqbns.json untouched)');
  }

  const before = originalPrunedTotal;
  const after = pendingWrites.reduce((n, w) => n + w.buf.length, 0);
  console.log(`\nESP32 pruned packs (.tar.br): ${before} B -> ${after} B (layers incl.) saving ${before - after} B (${(100 * (1 - after / before)).toFixed(1)}%)`);
  console.log(JSON.stringify(espResults, null, 2));
  return espResults;
}

if (ESP32_PRUNED) {
  runEsp32Pruned();
  process.exit(0);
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
