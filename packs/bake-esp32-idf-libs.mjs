#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// PACKSPEC §2.3.2: bake every plan-referenced IDF archive into the ESP32 full
// core packs' lnk/ tree. Missing = unique `-l<name>` in the board target's
// harvested link libs with no lnk/lib<name>.a in the pack. Bytes are copied
// verbatim from the installed arduino-esp32 tools packages
// (~/.arduino15/packages/esp32/tools/<chip>-libs/3.3.10/lib). flagsHash is
// untouched (ABI flags/defines unchanged); only meta.files + registry
// sha256/bytes change. Pruned packs keep their files; their
// meta.prunedFromSha256 is bumped by packs/bump-esp32-pruned-from.mjs.
//
//   node packs/bake-esp32-idf-libs.mjs [--board esp32s3]
import fs from 'node:fs';
import path from 'node:path';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, fileHashes, sha256 } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TOOLS = `${HOME_DIR}/.arduino15/packages/esp32/tools`;
const CHIP = { 'esp32:esp32:esp32': 'esp32', 'esp32:esp32:esp32s3': 'esp32s3', 'esp32:esp32:esp32c3': 'esp32c3', 'esp32:esp32:esp32c6': 'esp32c6', 'esp32:esp32:esp32h2': 'esp32h2', 'esp32:esp32:esp32p4': 'esp32p4' };
const onlyIdx = process.argv.indexOf('--board');
const ONLY = onlyIdx >= 0 ? process.argv[onlyIdx + 1] : null;

const regPath = path.join(ROOT, 'data/fqbns.json');
const reg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
for (const b of reg.fqbns.filter(x => x.family === 'esp32' && (!ONLY || x.fqbn === ONLY))) {
  const packPath = path.join(ROOT, b.corePack.path);
  const pack = deserializePack(fs.readFileSync(packPath));
  const target = pack.plan.targets?.[b.fqbn];
  if (!target) throw new Error(`${b.fqbn}: no plan target`);
  const present = new Set(Object.keys(pack.files).filter(p => p.startsWith('lnk/')).map(p => p.slice(4)));
  const missing = [...new Set(target.libs.map(t => `lib${t.slice(2)}.a`).filter(f => !present.has(f)))].sort();
  const libDir = path.join(TOOLS, `${CHIP[b.fqbn]}-libs/3.3.10/lib`);
  const files = { ...pack.files };
  let addedBytes = 0;
  for (const f of missing) {
    const src = path.join(libDir, f);
    if (!fs.existsSync(src)) throw new Error(`${b.fqbn}: ${src} missing on disk`);
    files[`lnk/${f}`] = fs.readFileSync(src);
    addedBytes += files[`lnk/${f}`].length;
  }
  const meta = { ...structuredClone(pack.meta), files: { ...fileHashes(files), 'plan.json': sha256(planBytes(pack.plan)) } };
  delete meta.files['meta.json'];
  const buf = serializePack({ meta, plan: pack.plan, files, quality: 11, lgwin: 24 });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: pack.meta.flagsHash });
  if (!v.ok) throw new Error(`${b.fqbn}: verify failed: ${v.errors.join('; ')}`);
  fs.writeFileSync(packPath, buf);
  b.corePack.sha256 = sha256(buf);
  b.corePack.bytes = buf.length;
  console.log(`${b.fqbn}: added ${missing.length} archives (${addedBytes} raw B) -> ${buf.length} B sha=${b.corePack.sha256.slice(0, 12)}`);
}
fs.writeFileSync(regPath, JSON.stringify(reg, null, 2) + '\n');
console.log('registry updated');
