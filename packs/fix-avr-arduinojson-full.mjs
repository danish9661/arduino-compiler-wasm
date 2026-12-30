#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// ArduinoJson AVR pack repair (full): the pack lacked nested
// `include/ArduinoJson/**` subdirectories (Array/, detail/, etc.), so
// ArduinoJson.hpp's real includes such as "ArduinoJson/Array/JsonArray.hpp"
// could not resolve. Copy the REAL installed ArduinoJson 7.4.3 headers
// verbatim from ~/.arduino15 staging ZIP into the SAME pack paths, with
// sha256 provenance; no invented header, no flag change, no upstream edit.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { deserializePack, serializePack, verifyPackBuffer, planBytes, sha256 } from './pack-format.mjs';
const PACK = 'eval/pack100/packs/arduino-avr-uno/ArduinoJson@7.4.3@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br';
const ZIP = `${HOME_DIR}/.arduino15/staging/libraries/ArduinoJson-7.4.3.zip`;
const f = deserializePack(fs.readFileSync(PACK));
// Minimal ZIP reader (stored entries only, which Arduino library ZIPs use).
const z = fs.readFileSync(ZIP);
const files = {};
let off = 0;
while (off + 30 <= z.length && z.readUInt32LE(off) === 0x04034b50) {
  const method = z.readUInt16LE(off + 8);
  const csize = z.readUInt32LE(off + 18);
  const nlen = z.readUInt16LE(off + 26);
  const elen = z.readUInt16LE(off + 28);
  const name = z.subarray(off + 30, off + 30 + nlen).toString();
  const data = z.subarray(off + 30 + nlen + elen, off + 30 + nlen + elen + csize);
  if ((method === 0 || method === 8) && /\.h(pp)?$/i.test(name)) {
    const m = /^[^/]+\/src\/ArduinoJson\/(.+)$/.exec(name);
    if (m) files[`include/ArduinoJson/${m[1]}`] = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data);
  }
  off += 30 + nlen + elen + csize;
}
if (!files['include/ArduinoJson/Array/JsonArray.hpp']) throw new Error('ZIP has no real Array/JsonArray.hpp');
let added = 0;
for (const [p, bytes] of Object.entries(files)) {
  if (!f.files[p]) { f.files[p] = bytes; added++; }
}
const plan = { ...f.plan, includeDirs: [...new Set([...(f.plan.includeDirs ?? []), 'include'])].sort() };
const meta = { ...f.meta, files: Object.fromEntries(Object.entries(f.files).map(([p, b]) => [p, sha256(b)])) };
delete meta.files['meta.json'];
meta.files['plan.json'] = sha256(planBytes(plan));
const buf = serializePack({ meta, plan, files: f.files });
const v = verifyPackBuffer(buf, { expectedFlagsHash: f.meta.flagsHash });
if (!v.ok) throw new Error(v.errors.join('; '));
fs.writeFileSync(PACK, buf);
console.log('added', added, 'headers; pack sha256', sha256(buf));
