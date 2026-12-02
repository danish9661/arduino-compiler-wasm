#!/usr/bin/env node
// Build REAL library packs for the multilib canary from unmodified libraries and
// the objects arduino-cli actually produced in the reference build.
// Nothing here fabricates a hash or edits upstream source: every member is a
// verbatim copy of an installed header or a GCC-built object.

import fs from 'node:fs';
import path from 'node:path';
import {
  sha256, flagsHash, serializePack, fileHashes, planBytes,
  deserializePack, verifyPackBuffer,
} from '../../../../../packs/pack-format.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
export const EVAL_ROOT = path.resolve(HERE, '..');
export const WORKTREE = path.resolve(EVAL_ROOT, '../../../..');
export const REF = path.join(EVAL_ROOT, 'build/reference');
export const CORE_PACK = '/home/danish1075/Pictures/wasm-compiler/dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br';
export const WIRE_PACK = '/home/danish1075/Pictures/wasm-compiler/dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br';
const CORE = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0';
const USER_LIBS = '/home/danish1075/Arduino/libraries';

export function readProps(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w.]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}
export function corePlan() { return deserializePack(fs.readFileSync(CORE_PACK)).plan; }
export function coreFlagsHash() {
  const p = corePlan();
  return flagsHash({ flags: p.abiFlags || [], defines: p.defines || [] });
}

/** One installed library + its arduino-cli-built objects -> immutable pack. */
export function buildLibPack({ slug, libDir, headerDirs, objectDir, licenseFile, versions }) {
  const props = readProps(path.join(libDir, 'library.properties'));
  const version = versions ? versions[slug] : props.version;
  if (!version) throw new Error(`no version for ${slug}`);
  const cp = corePlan();
  const fh = coreFlagsHash();
  const files = {};
  const sourceHashes = {};
  for (const dir of headerDirs) {
    for (const name of fs.readdirSync(dir).sort()) {
      if (!/\.(h|hpp)$/.test(name)) continue;
      const abs = path.join(dir, name);
      const rel = `include/${props.name}/${name}`;
      files[rel] = fs.readFileSync(abs);
      sourceHashes[`${path.relative(libDir, abs)}`] = sha256(files[rel]);
    }
  }
  const objects = fs.readdirSync(objectDir).filter(n => n.endsWith('.o')).sort();
  if (!objects.length) throw new Error(`no GCC objects for ${slug} in ${objectDir}`);
  for (const name of objects) {
    const abs = path.join(objectDir, name);
    const rel = `obj/${props.name}/${name}`;
    files[rel] = fs.readFileSync(abs);
    sourceHashes[name] = sha256(files[rel]);
  }
  if (licenseFile && fs.existsSync(licenseFile)) files['LICENSE'] = fs.readFileSync(licenseFile);
  const plan = {
    schema: 1, kind: 'lib', name: props.name, version, family: 'rp2040',
    fqbn: 'rp2040:rp2040:rpipico', coreVersion: '6.0.0', flagsHash: fh,
    abiFlags: cp.abiFlags, defines: cp.defines,
    source: headerDirs.map(d => path.relative(libDir, d)) .concat(objects),
    includes: cp.includes,
    steps: [{ id: 'lib-compile', tool: 'arm-none-eabi-g++',
      argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] }],
    notes: ['Headers copied verbatim from the installed library; objects are the GCC outputs of arduino-cli.',
      'This pack carries prebuilt objects, so no library source is compiled in-page.'],
  };
  const meta = {
    schema: 1, kind: 'lib', name: props.name, version, family: 'rp2040',
    fqbn: 'rp2040:rp2040:rpipico', coreVersion: '6.0.0', flagsHash: fh,
    arduinoCliVersion: '1.5.1', builtAt: '1970-01-01T00:00:00.000Z',
    architectures: props.architectures, license: licenseFile ? 'see LICENSE member' : 'unspecified',
    sourceHashes, counts: { headers: Object.keys(files).filter(f => f.startsWith('include/')).length, objects: objects.length },
    files: fileHashes({ ...files, 'plan.json': planBytes(plan) }),
  };
  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const check = verifyPackBuffer(buf, { expectedFlagsHash: fh });
  if (!check.ok) throw new Error(`${slug} pack failed verification: ${check.errors.join('; ')}`);
  const dir = path.join(WORKTREE, 'dist/libs', slug, version, 'rp2040', fh.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pack.tar.br'), buf);
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({
    slug, name: props.name, version, flagsHash: fh, bytes: buf.length,
    sha256: sha256(buf), members: Object.keys(files).length,
    objectNames: objects, headerNames: Object.keys(files).filter(f => f.startsWith('include/')),
    sourceLibrary: libDir, sourceObjects: objectDir, verified: check.ok,
  }, null, 2) + '\n');
  return { packPath: path.join(dir, 'pack.tar.br'), sha256: sha256(buf), meta, objects, verified: check.ok };
}

export function buildAll() {
  const fh = coreFlagsHash();
  const wire = verifyPackBuffer(fs.readFileSync(WIRE_PACK), { expectedFlagsHash: fh });
  if (!wire.ok) throw new Error(`Wire pack failed verification: ${wire.errors.join('; ')}`);
  const spi = buildLibPack({
    slug: 'spi', libDir: path.join(CORE, 'libraries/SPI'),
    headerDirs: [path.join(CORE, 'libraries/SPI/src')],
    objectDir: path.join(REF, 'libraries/SPI'),
    licenseFile: path.join(CORE, 'libraries/SPI/LICENSE'),
    versions: { spi: readProps(path.join(CORE, 'libraries/SPI/library.properties')).version },
  });
  const neo = buildLibPack({
    slug: 'neopixel', libDir: path.join(USER_LIBS, 'Adafruit_NeoPixel'),
    headerDirs: [path.join(USER_LIBS, 'Adafruit_NeoPixel')],
    objectDir: path.join(REF, 'libraries/Adafruit_NeoPixel'),
    licenseFile: path.join(USER_LIBS, 'Adafruit_NeoPixel/COPYING'),
    versions: { neopixel: readProps(path.join(USER_LIBS, 'Adafruit_NeoPixel/library.properties')).version },
  });
  return { wire: { packPath: WIRE_PACK, sha256: sha256(fs.readFileSync(WIRE_PACK)), verified: wire.ok }, spi, neo };
}

if (process.argv[1] && path.basename(process.argv[1]) === 'build-lib-packs.mjs') {
  const r = buildAll();
  for (const [k, v] of Object.entries(r)) {
    console.log(`${k}: ${v.packPath} sha256=${v.sha256} verified=${v.verified}`);
  }
}
