#!/usr/bin/env node
// Re-serialize every AVR pack100 pack at production brotli q11/lgwin24
// (the relayout pass used the serializer default q5, inflating the
// published set). Contents/meta/plan are unchanged; only compression
// bytes (and therefore pack sha256/bytes in the manifests) change.
import fs from 'node:fs';
import path from 'node:path';
import { deserializePack, serializePack, verifyPackBuffer, sha256 } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
let n = 0, saved = 0;
for (const b of reg.fqbns.filter(x => x.family === 'avr')) {
  const mfPath = path.join(ROOT, b.libraryManifest);
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  let dirty = false;
  for (const r of mf.rows) {
    if (r.status !== 'packed' || !r.pack) continue;
    const repoPath = r.pack.repoPath || r.pack.path;
    const abs = path.isAbsolute(repoPath) ? repoPath : path.join(ROOT, repoPath);
    const pack = deserializePack(fs.readFileSync(abs));
    const files = { ...pack.files };
    delete files['meta.json']; delete files['plan.json'];
    const buf = serializePack({ meta: pack.meta, plan: pack.plan, files, quality: 11, lgwin: 24 });
    const before = fs.statSync(abs).size;
    if (buf.length >= before) continue;
    const v = verifyPackBuffer(buf, { expectedFlagsHash: pack.meta.flagsHash });
    if (!v.ok) throw new Error(`${b.slug} ${r.name}: verify failed: ${v.errors.join('; ')}`);
    fs.writeFileSync(abs, buf);
    r.pack = { ...r.pack, sha256: sha256(buf), bytes: buf.length };
    saved += before - buf.length; n++; dirty = true;
  }
  if (dirty) fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2) + '\n');
}
console.log(`re-serialized ${n} packs at q11, saved ${saved} B`);
