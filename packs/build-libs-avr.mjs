#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Build immutable packs for the five libraries bundled with arduino:avr@1.8.8.
// Headers/sources are copied BYTE-FOR-BYTE from upstream; objects are the real
// GCC-built objects from a canary compile. No library source is ever edited.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  PACK_SCHEMA, sha256, planBytes, serializePack, fileHashes, verifyPackBuffer, deserializePack,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const GCCH = `${HOME_DIR}/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7`;
const CORE = `${HOME_DIR}/.arduino15/packages/arduino/hardware/avr/1.8.8`;
const OBJCOPY = '/usr/bin/llvm-objcopy';
const DEFAULT_LIBS = ['EEPROM', 'HID', 'SoftwareSerial', 'SPI', 'Wire'];
function parseArgs(argv) {
  const o = { all: false, only: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--all') o.all = true;
    else if (argv[i] === '--only') o.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return o;
}
const args = parseArgs(process.argv.slice(2));
const WORK = path.join(ROOT, 'dist/.avr-lib-work');
const OUT = path.join(ROOT, 'dist/packs');
const FQBN = 'arduino:avr:uno';

// The corresponding Uno CORE pack is the authority for flagsHash/abiFlags/defines.
const coreRoot = path.join(OUT, 'cores/avr/1.8.8/arduino-avr-uno');
const coreHashes = fs.readdirSync(coreRoot).filter((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
if (!coreHashes.length) throw new Error('no Uno core pack — build it first with build-cores-avr.mjs');
const core = deserializePack(fs.readFileSync(path.join(coreRoot, coreHashes[0], 'pack.tar.br')));
const coreFlagsHash = core.meta.flagsHash;

fs.rmSync(WORK, { recursive: true, force: true });
fs.mkdirSync(WORK, { recursive: true });
const epoch = Number.parseInt(process.env.SOURCE_DATE_EPOCH ?? '0', 10);
const builtAt = new Date(epoch * 1000).toISOString();

// Harvest the exact -fno-lto properties recorded in the core pack provenance.
const props = [];
for (let i = 0; i < core.meta.cliArgs.length; i++) {
  if (core.meta.cliArgs[i] === '--build-property') props.push(['--build-property', core.meta.cliArgs[++i]]);
}
const cliVersion = execVersion();
function execVersion() {
  const r = spawnSync(CLI, ['version'], { encoding: 'utf8' });
  return r.stdout.split('\n')[0];
}

// --all iterates the catalog; --only is an override used by the skip-path test.
let names = DEFAULT_LIBS;
if (args.all) {
  const catPath = path.join(OUT, 'catalog.json');
  if (!fs.existsSync(catPath)) throw new Error('--all needs dist/packs/catalog.json');
  names = JSON.parse(fs.readFileSync(catPath, 'utf8')).libraries.map((l) => l.name);
}
if (args.only) names = args.only;

const results = [];
function buildOne(lib) {
  const libDir = path.join(CORE, 'libraries', lib);
  const srcDir = path.join(libDir, 'src');
  if (!fs.existsSync(srcDir)) throw new Error(`[${lib}] no src/ tree — refusing to guess headers`);
  const propsFile = path.join(libDir, 'library.properties');
  const metaProps = {};
  for (const line of fs.readFileSync(propsFile, 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) metaProps[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const version = metaProps.version || '1.8.8';
  const sketch = path.join(ROOT, 'eval/m0/avr/probe-libs', lib, `${lib}.ino`);
  const logicalSketch = `eval/m0/avr/probe-libs/${lib}/${lib}.ino`;
  if (!fs.existsSync(sketch)) throw new Error(`[${lib}] no canary sketch at ${sketch}`);

  // 1. Real GCC canary build (unmodified library source, core -fno-lto flags).
  const buildDir = path.join(WORK, lib, 'gcc');
  fs.mkdirSync(buildDir, { recursive: true });
  const gccArgs = ['compile', '-b', FQBN, sketch, '--build-path', buildDir, ...props.flat()];
  const gcc = spawnSync(CLI, gccArgs, { encoding: 'utf8' });
  if (gcc.status !== 0)
    throw new Error(`[${lib}] GCC canary build failed: ${(gcc.stderr || '').split('\n').slice(0, 4).join(' | ')}`);

  const files = {};
  // 2. Headers/sources: verbatim copies, preserving relative layout.
  const walk = (dir, packPrefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, packPrefix);
      else if (e.isFile()) files[`${packPrefix}/${path.relative(dir, p).replaceAll(path.sep, '/')}`] = fs.readFileSync(p);
    }
  };
  walk(srcDir, `include/${lib}`);
  files['library.properties'] = fs.readFileSync(propsFile);

  // 3. Real GCC objects from this canary, debug stripped (plan §5.4).
  const objRoot = path.join(buildDir, 'libraries', lib);
  const objects = [];
  if (fs.existsSync(objRoot)) {
    const collect = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) collect(p);
        else if (e.isFile() && e.name.endsWith('.o')) {
          const rel = path.relative(objRoot, p).replaceAll(path.sep, '/');
          const dst = path.join(WORK, lib, 'obj', rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          const s = spawnSync(OBJCOPY, ['--strip-debug', p, dst], { encoding: 'utf8' });
          if (s.status !== 0) throw new Error(`[${lib}] strip failed for ${rel}: ${s.stderr}`);
          files[`obj/${lib}/${rel}`] = fs.readFileSync(dst);
          objects.push(`obj/${lib}/${rel}`);
        }
      }
    };
    collect(objRoot);
  }

  const plan = {
    schema: PACK_SCHEMA, kind: 'lib', family: 'avr', fqbn: FQBN, coreVersion: '1.8.8',
    name: lib, version, flagsHash: coreFlagsHash,
    abiFlags: core.plan.abiFlags, defines: core.plan.defines,
    includeDirs: [`include/${lib}`],
    artifacts: { headers: `include/${lib}`, objects, canary: 'canary.json' },
    steps: [
      { id: 'sketch', tool: 'clang', argv: ['-target', 'avr', '-mmcu=atmega328p', '-c', '{{IN}}', '-o', '{{OUT}}', ...core.plan.abiFlags, '{{DEFINES}}', '{{INCLUDES}}'] },
    ],
    notes: [
      'Headers/sources copied byte-for-byte from arduino:avr@1.8.8; no upstream edit.',
      'Objects are the real GCC-built canary objects, debug stripped.',
      `flagsHash is the corresponding Uno core pack hash: ${coreFlagsHash}.`,
      'Link step comes from the core pack plan; library objects are added before obj/core.a.',
    ],
  };
  files['canary.json'] = JSON.stringify({
    schema: 1, sketch: logicalSketch, fqbn: FQBN,
    gccBuildExit: gcc.status, objectCount: objects.length,
    headerOnly: objects.length === 0,
    sourceSha256: Object.fromEntries(Object.keys(files).filter((k) => k.startsWith(`include/${lib}/`))
      .map((k) => [k, sha256(files[k])])),
  }, null, 2) + '\n';
  files['NOTICE'] = [
    `Library pack ${lib} ${version} for arduino:avr@1.8.8 / ${FQBN}.`,
    'Sources and headers: verbatim upstream copies (Arduino AVR Boards, LGPL-2.1).',
    'Objects: GCC 7.3.0 canary build with the Uno core pack flags, debug stripped.',
    `flagsHash inherited from core pack: ${coreFlagsHash}. No source was edited.`,
    '',
  ].join('\n');

  const meta = {
    schema: PACK_SCHEMA, kind: 'lib', name: lib, version, family: 'avr', fqbn: FQBN,
    coreVersion: '1.8.8', flagsHash: coreFlagsHash,
    arduinoCliVersion: cliVersion, sourceDateEpoch: epoch, builtAt,
    libraryProperties: metaProps,
    files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
  };
  const buf = serializePack({ meta, plan, files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: coreFlagsHash });
  if (!v.ok) throw new Error(`[${lib}] refusing to publish: ${v.errors.join('; ')}`);
  const slug = lib.toLowerCase();
  const packPath = path.join(OUT, 'libs', slug, version, 'avr', coreFlagsHash, 'pack.tar.br');
  fs.mkdirSync(path.dirname(packPath), { recursive: true });
  fs.writeFileSync(packPath, buf);
  const result = {
    library: lib, version, packPath: path.relative(ROOT, packPath), bytes: buf.length,
    sha256: sha256(buf), flagsHash: coreFlagsHash, files: v.stats.files,
    objects, headerOnly: objects.length === 0, verified: v.ok,
  };
  results.push(result);
  console.log(`${lib.padEnd(15)} v${version} objects=${objects.length} bytes=${buf.length} sha=${result.sha256.slice(0, 16)}…`);
  return result;
}

for (const lib of names) {
  const srcDir = path.join(CORE, 'libraries', lib, 'src');
  if (!fs.existsSync(srcDir)) {
    console.log(`SKIP ${lib}: not installed in arduino:avr@1.8.8 (no src/ tree at ${path.relative(ROOT, srcDir)}); no pack written and no flags guessed`);
    continue;
  }
  const sketch = path.join(ROOT, 'eval/m0/avr/probe-libs', lib, `${lib}.ino`);
  if (!fs.existsSync(sketch)) {
    console.log(`SKIP ${lib}: no canary sketch at ${path.relative(ROOT, sketch)}; no pack written and no flags guessed`);
    continue;
  }
  buildOne(lib);
}
// --only is a diagnostic override: never clobber the real manifest with a partial run.
if (!args.only) {
  fs.writeFileSync(path.join(OUT, 'lib.manifest.json'), JSON.stringify({
    schema: 1, coreFlagsHash, builtAt, libraries: results,
  }, null, 2) + '\n');
  console.log(`wrote ${results.length} library packs; flagsHash ${coreFlagsHash}`);
}
