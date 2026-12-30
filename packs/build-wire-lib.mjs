#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Build a REAL GCC-built Wire library pack from unmodified core sources.
// Source: rp2040:rp2040@6.0.0 libraries/Wire (header) + the Wire.cpp.o that
// arduino-cli produced in the bigfirmware reference build.
// Serializer: packs/pack-format.mjs (canonical JSON + sha256 per file).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, flagsHash, serializePack, fileHashes, planBytes, deserializePack } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE = `${HOME_DIR}/.arduino15/packages/rp2040/hardware/rp2040/6.0.0`;
const WIRE = path.join(CORE, 'libraries/Wire');
const OBJ = path.join(ROOT, 'eval/m0/rp2040/bigfirmware/build/reference/libraries/Wire/Wire.cpp.o');
const CORE_PACK = path.join(ROOT, 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br');
const OUT_DIR = path.join(ROOT, 'dist/libs/wire/1.0/rp2040');

function props(file) {
  const out = {};
  for (const l of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = l.match(/^([A-Za-z][\w.]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}
function build() {
  if (!fs.existsSync(OBJ)) throw new Error(`GCC Wire object missing: ${OBJ}`);
  const p = props(path.join(WIRE, 'library.properties'));
  if (p.name !== 'Wire') throw new Error(`unexpected library name: ${p.name}`);
  const corePlan = deserializePack(fs.readFileSync(CORE_PACK)).plan;
  const fh = flagsHash({ flags: corePlan.abiFlags || [], defines: corePlan.defines || [] });
  const header = path.join(WIRE, 'src/Wire.h');
  const sourceSha = sha256(fs.readFileSync(header));
  const objectSha = sha256(fs.readFileSync(OBJ));
  const files = {
    'include/Wire/Wire.h': fs.readFileSync(header),
    'obj/Wire/Wire.cpp.o': fs.readFileSync(OBJ),
  };
  const license = fs.existsSync(path.join(WIRE, 'LICENSE')) ? fs.readFileSync(path.join(WIRE, 'LICENSE')) : null;
  if (license) files['LICENSE'] = license;
  const plan = {
    schema: 1, kind: 'lib', name: p.name, version: p.version, family: 'rp2040',
    fqbn: 'rp2040:rp2040:rpipico', coreVersion: '6.0.0', flagsHash: fh,
    abiFlags: corePlan.abiFlags, defines: corePlan.defines,
    source: ['src/Wire.h', 'src/Wire.cpp'],
    includes: corePlan.includes,
    steps: [{ id: 'lib-compile', tool: 'arm-none-eabi-g++', argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] }],
    notes: ['Object built by the pinned GCC via arduino-cli; header copied verbatim from the installed core.'],
  };
  const meta = {
    schema: 1, kind: 'lib', name: p.name, version: p.version, family: 'rp2040',
    fqbn: 'rp2040:rp2040:rpipico', coreVersion: '6.0.0', flagsHash: fh,
    arduinoCliVersion: '1.5.1', builtAt: process.env.SOURCE_DATE_EPOCH
      ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString() : '1970-01-01T00:00:00.000Z',
    architectures: p.architectures, license: license ? 'see LICENSE member' : 'unspecified',
    sourceHashes: { 'src/Wire.h': sourceSha, 'Wire.cpp.o': objectSha },
    counts: { headers: 1, objects: 1 },
    files: fileHashes({ ...files, 'plan.json': planBytes(plan) }),
  };
  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const dir = path.join(OUT_DIR, fh.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pack.tar.br'), buf);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  console.log(`Wire@${p.version} rp2040 flagsHash=${fh} bytes=${buf.length} sha256=${sha256(buf)} -> ${dir}`);
  return { dir, buf, meta, plan };
}
if (process.argv[1] && path.basename(process.argv[1]) === 'build-wire-lib.mjs') build();
export { build as buildWireLib };
