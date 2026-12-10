#!/usr/bin/env node
// After packs/bake-esp32-idf-libs.mjs changes the ESP32 full core packs:
//   * bump each pruned delta's meta.prunedFromSha256 to the new full sha;
//   * record whole-archive omissions in meta.omitted.archiveMembers (every
//     member of every lnk/*.a present in the full pack but absent from the
//     pruned mounted view), which packs/build-family-layers.mjs validates
//     against its ar-derived multiset.
// Pruned files themselves are unchanged (header-only pruning). Idempotent.
//
//   node packs/bump-esp32-pruned-from.mjs
import fs from 'node:fs';
import path from 'node:path';
import { deserializePack, serializePack, verifyPackBuffer, loadLayeredPackFile, sha256 } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// GNU ar member listing (same algorithm as packs/build-family-layers.mjs).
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

const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const runtime = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/board-runtime.json'), 'utf8'));
for (const b of reg.fqbns.filter(x => x.family === 'esp32')) {
  const board = runtime.boards.find(x => x.fqbn === b.fqbn);
  const prunedEntry = board?.packs?.find(p => p.kind === 'pruned');
  if (!prunedEntry) throw new Error(`${b.fqbn}: no pruned entry in board-runtime`);
  const prunedPath = path.join(ROOT, prunedEntry.path);
  const pack = deserializePack(fs.readFileSync(prunedPath));
  const full = deserializePack(fs.readFileSync(path.join(ROOT, b.corePack.path)));
  const prunedMounted = loadLayeredPackFile(prunedPath).files;
  const desired = [];
  for (const arc of Object.keys(full.files).sort()) {
    if (!arc.endsWith('.a')) continue;
    const fm = arMembers(full.files[arc]);
    if (!(arc in prunedMounted)) {
      for (const m of fm) desired.push({ archive: arc, member: m });
      continue;
    }
    const counts = new Map();
    for (const m of arMembers(prunedMounted[arc])) counts.set(m, (counts.get(m) ?? 0) + 1);
    for (const m of fm) {
      const c = counts.get(m) ?? 0;
      if (c > 0) counts.set(m, c - 1); else desired.push({ archive: arc, member: m });
    }
  }
  const cur = pack.meta.omitted?.archiveMembers ?? [];
  const sameMembers = JSON.stringify([...cur].sort((x, y) => (x.archive + x.member).localeCompare(y.archive + y.member)))
    === JSON.stringify([...desired].sort((x, y) => (x.archive + x.member).localeCompare(y.archive + y.member)));
  if (pack.meta.prunedFromSha256 === b.corePack.sha256 && sameMembers) {
    console.log(`${b.fqbn}: already bumped (${desired.length} omitted members)`);
    continue;
  }
  const meta = structuredClone(pack.meta);
  meta.prunedFromSha256 = b.corePack.sha256;
  meta.omitted = { ...(meta.omitted ?? {}), archiveMembers: desired, archiveMemberCount: desired.length };
  const buf = serializePack({ meta, plan: pack.plan, files: pack.files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: pack.meta.flagsHash });
  if (!v.ok) throw new Error(`${b.fqbn}: pruned verify failed: ${v.errors.join('; ')}`);
  fs.writeFileSync(prunedPath, buf);
  console.log(`${b.fqbn}: pruned delta -> ${sha256(buf).slice(0, 12)} (prunedFrom ${pack.meta.prunedFromSha256.slice(0, 12)} -> ${b.corePack.sha256.slice(0, 12)}, omitted archiveMembers ${cur.length} -> ${desired.length})`);
}
