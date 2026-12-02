#!/usr/bin/env node
// Deterministic repair for the four RP2040 core header-overlay packs: earlier
// overlay runs stored a stale sha256 of meta.json INSIDE meta.files. meta.json
// is self-referential, so no stored hash can be correct — the verifier derives
// it from canonical meta bytes. Remove the stale entry and re-serialize with
// the canonical pack serializer; verify offline afterwards.
//
//   node packs/repair-rp2040-meta-selfhash.mjs <root>   # root = main or worktree
// No network, no source edits, no ABI/plan changes.

import fs from 'node:fs';
import path from 'node:path';
import {
  sha256, serializePack, deserializePack, verifyPackBuffer,
} from './pack-format.mjs';

const ROOT = path.resolve(process.argv[2] || '.');
const PACKS = {
  pico: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br',
  'pico-w': 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipicow/eda4c591/pack.tar.br',
  pico2: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277/pack.tar.br',
  'pico2-rv32': 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico2-arch-riscv/4eb5501e/pack.tar.br',
};

const result = {};
for (const [board, rel] of Object.entries(PACKS)) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) { console.error(`skip ${board}: missing ${file}`); continue; }
  const f = deserializePack(fs.readFileSync(file));
  const hadEntry = Object.hasOwn(f.meta.files ?? {}, 'meta.json');
  if (!hadEntry) {
    result[board] = { bytes: fs.statSync(file).size, sha256: sha256(fs.readFileSync(file)), changed: false };
    console.log(`${board}: no stale self-hash entry; unchanged`);
    continue;
  }
  delete f.meta.files['meta.json'];
  const buf = serializePack({ meta: f.meta, plan: f.plan, files: f.files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: f.meta.flagsHash });
  if (!v.ok) throw new Error(`${board}: repaired pack failed verification: ${v.errors.join('; ')}`);
  fs.writeFileSync(file, buf);
  result[board] = { bytes: buf.length, sha256: sha256(buf), changed: true };
  console.log(`${board}: repaired ${buf.length} B sha256 ${result[board].sha256}`);
}
console.log(JSON.stringify(result, null, 2));
