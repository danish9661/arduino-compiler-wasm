#!/usr/bin/env node
// Harvest REAL ESP32 filesystem evidence: the installed core's partition table
// and real mklittlefs images for fixed, well-known file sets. No runtime server,
// no fabricated image bytes. The browser may select a harvested image ONLY for
// a byte-identical file set; anything else is a named error.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ESP = '/home/danish1075/.arduino15/packages/esp32/hardware/esp32/3.3.10';
const MKLITTLEFS = '/home/danish1075/.arduino15/packages/esp32/tools/mklittlefs/4.0.2-db0513a/mklittlefs';
const OUT = path.join(WEB, 'assets/esp32');
fs.mkdirSync(OUT, { recursive: true });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const canonicalJSON = (v) => {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonicalJSON).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',') + '}';
};
function partitions(file) {
  const d = fs.readFileSync(file);
  const out = [];
  for (let o = 0; o + 32 <= d.length; o += 32) {
    const e = d.subarray(o, o + 32);
    if (e[0] !== 0xaa || e[1] !== 0x50) break;
    out.push({
      name: e.subarray(12, 28).toString('latin1').replace(/\0.*$/, '').trim(),
      type: e[2], subtype: e[3],
      offset: e.readUInt32LE(4), size: e.readUInt32LE(8),
    });
  }
  return { bytes: d, table: out };
}
const partFile = path.join(ESP, 'tools/partitions/default.bin');
const { bytes: partBytes, table } = partitions(partFile);
const fsPart = table.find((p) => p.name === 'spiffs');
if (!fsPart) throw new Error('no spiffs partition in real default.bin');
fs.writeFileSync(path.join(OUT, 'esp32-default-partitions.bin'), partBytes);

const fixtureDir = path.join(WEB, 'assets/esp32-fs-fixture');
fs.mkdirSync(fixtureDir, { recursive: true });
fs.writeFileSync(path.join(fixtureDir, 'hello.txt'), 'hello from spiffs\n');
const fileSet = {};
for (const name of fs.readdirSync(fixtureDir)) {
  fileSet[name] = sha(fs.readFileSync(path.join(fixtureDir, name)));
}
const fileSetSha = sha(Buffer.from(canonicalJSON(fileSet), 'utf8'));
const imageFile = path.join(OUT, 'esp32-default-littlefs.bin');
execFileSync(MKLITTLEFS, ['-c', fixtureDir, '-b', '4096', '-p', '256',
  '-s', String(fsPart.size), imageFile], { stdio: 'pipe' });
const image = fs.readFileSync(imageFile);
if (image.length !== fsPart.size) throw new Error('mklittlefs image size != partition size');

const catalog = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  provenance: `Real installed ESP32 core partition table + real mklittlefs ${path.basename(path.dirname(MKLITTLEFS))}. No runtime server; no fabricated bytes. No L2 / ready claim.`,
  honesty: 'An uploaded/edited data file set is served ONLY when its canonical sha256 matches a harvested entry; otherwise the UI raises E_NO_FS_WRITER.',
  entries: [{
    scheme: 'default', fqbn: 'esp32:esp32:esp32',
    partitionTable: { file: 'assets/esp32/esp32-default-partitions.bin', bytes: partBytes.length, sha256: sha(partBytes) },
    spiffs: { offset: fsPart.offset, size: fsPart.size, subtype: fsPart.subtype },
    fileSet, fileSetSha256: fileSetSha,
    image: { file: 'assets/esp32/esp32-default-littlefs.bin', bytes: image.length, sha256: sha(image) },
    tool: { path: MKLITTLEFS, blockSize: 4096, pageSize: 256 },
  }],
};
fs.writeFileSync(path.join(WEB, 'esp32-fs.json'), JSON.stringify(catalog, null, 2) + '\n');
console.log(`harvested default partition: spiffs @0x${fsPart.offset.toString(16)} size ${fsPart.size}`);
console.log(`harvested littlefs image: ${image.length} B sha ${sha(image)}`);
