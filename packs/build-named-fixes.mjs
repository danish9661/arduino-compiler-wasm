#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Real fixes for the FIXABLE named failures in the pack100 manifests.
//
// Rules honoured:
//  * library source is installed by arduino-cli (pinned version) and copied verbatim;
//    no upstream source or ABI flag is edited/invented;
//  * the canary is a real arduino-cli compile for the exact FQBN, using a documented
//    header/config from the library's own examples (never a library-source patch);
//  * flagsHash/abiFlags/defines are inherited from that FQBN's real core pack in main;
//  * packs use main's canonical serializer and are verified before being written;
//  * bytes/sha256 in the worktree manifests are recomputed from the written file.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MAIN_ROOT = `${HOME_DIR}/Pictures/wasm-compiler`;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const OBJCOPY = '/usr/bin/llvm-objcopy';
const USER = path.join(ROOT, 'scratch');
const ENV = { ...process.env, ARDUINO_DIRECTORIES_USER: USER };
const pf = await import(pathToFileURL(path.join(MAIN_ROOT, 'packs/pack-format.mjs')).href);
const { PACK_SCHEMA, sha256, canonicalJSON, planBytes, serializePack, fileHashes, verifyPackBuffer, deserializePack, flagsHash: flagsHashOf } = pf;

// FQBN -> real core pack in read-only main.
const CORE = {
  'arduino-avr-uno': { fqbn: 'arduino:avr:uno', family: 'avr', coreVersion: '1.8.8', hash: 'c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03', path: 'dist/packs/cores/avr/1.8.8/arduino-avr-uno/c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br' },
  'arduino-avr-nano-cpu-atmega328old': { fqbn: 'arduino:avr:nano:cpu=atmega328old', family: 'avr', coreVersion: '1.8.8', hash: '7ea73029e8b29ab6a38e3c0608f7a51585aad666e8c7c371c792ec30724510e8', path: 'dist/packs/cores/avr/1.8.8/arduino-avr-nano-cpu-atmega328old/7ea73029e8b29ab6a38e3c0608f7a51585aad666e8c7c371c792ec30724510e8/pack.tar.br' },
  'arduino-avr-mega-cpu-atmega2560': { fqbn: 'arduino:avr:mega:cpu=atmega2560', family: 'avr', coreVersion: '1.8.8', hash: '1f9bcfad6ab7c543a0926243b096e95e7530884d7dde172ecf13834564d47110', path: 'dist/packs/cores/avr/1.8.8/arduino-avr-mega-cpu-atmega2560/1f9bcfad6ab7c543a0926243b096e95e7530884d7dde172ecf13834564d47110/pack.tar.br' },
  'arduino-avr-leonardo': { fqbn: 'arduino:avr:leonardo', family: 'avr', coreVersion: '1.8.8', hash: '5556439be5b84f94857f6704d230021112903aea80b952d995288f21f0bdb284', path: 'dist/packs/cores/avr/1.8.8/arduino-avr-leonardo/5556439be5b84f94857f6704d230021112903aea80b952d995288f21f0bdb284/pack.tar.br' },
  'stm32-genf1-bluepill-f103c8': { fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', family: 'stm32', coreVersion: '2.12.0', hash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377', path: 'dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-GenF1-pnum=BLUEPILL_F103C8/5509950b606e/pack.tar.br' },
  'stm32-nucleo64-nucleo-f411re': { fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE', family: 'stm32', coreVersion: '2.12.0', hash: '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7', path: null },
};

// The 18 rows whose real cause is fixable and whose fix canary compiled (see
// scratch/probe/*.json + eval ledger). Each `prelude` is taken from the library's
// own documented examples; library source itself is never edited.
const FIXES = [
  { slug: 'arduino-avr-uno', rank: 10, name: 'FastLED', version: '3.9.0', install: 'FastLED@3.9.0', header: 'FastLED.h', prelude: '', kind: 'wrong pinned version (3.10.10 fails on AVR 16-bit int; 3.9.0 is the LM version that compiles)' },
  { slug: 'arduino-avr-nano-cpu-atmega328old', rank: 10, name: 'FastLED', version: '3.9.0', install: 'FastLED@3.9.0', header: 'FastLED.h', prelude: '', kind: 'wrong pinned version (3.10.10 fails on AVR 16-bit int; 3.9.0 is the LM version that compiles)' },
  { slug: 'arduino-avr-mega-cpu-atmega2560', rank: 10, name: 'FastLED', version: '3.9.0', install: 'FastLED@3.9.0', header: 'FastLED.h', prelude: '', kind: 'wrong pinned version (3.10.10 fails on AVR 16-bit int; 3.9.0 is the LM version that compiles)' },
  { slug: 'arduino-avr-leonardo', rank: 10, name: 'FastLED', version: '3.9.0', install: 'FastLED@3.9.0', header: 'FastLED.h', prelude: '', kind: 'wrong pinned version (3.10.10 fails on AVR 16-bit int; 3.9.0 is the LM version that compiles)' },
  ...['arduino-avr-uno', 'arduino-avr-nano-cpu-atmega328old', 'arduino-avr-mega-cpu-atmega2560', 'arduino-avr-leonardo'].map(slug => ({
    slug, rank: 58, name: 'TinyGSM', version: '0.13.0-rc.1', install: 'TinyGSM@0.13.0-rc.1', header: 'TinyGsmClient.h',
    prelude: '#define TINY_GSM_MODEM_SIM800\n',
    kind: 'missing define/config harvested from the library example examples/WebClient/WebClient.ino (TINY_GSM_MODEM_SIM800)',
  })),
  ...['arduino-avr-uno', 'arduino-avr-nano-cpu-atmega328old', 'arduino-avr-mega-cpu-atmega2560', 'arduino-avr-leonardo'].map(slug => ({
    slug, rank: 62, name: 'WebSockets', version: '1.3.0', install: 'WebSockets@1.3.0', header: 'WebSockets.h',
    prelude: '', extraInstall: 'Ethernet@2.0.2',
    kind: 'wrong pinned version (2.7.2 explicitly rejects AVR; LM 1.3.0 + documented Ethernet dependency compiles)',
  })),
  ...['stm32-genf1-bluepill-f103c8', 'stm32-nucleo64-nucleo-f411re'].map(slug => ({
    slug, rank: 17, name: 'ArduinoJson', version: '7.4.3', install: 'ArduinoJson@7.4.3', header: 'ArduinoJson.h', prelude: '',
    kind: 'missing config harvested from a documented example: the public header is ArduinoJson.h, not Configuration.hpp',
  })),
  ...['stm32-genf1-bluepill-f103c8', 'stm32-nucleo64-nucleo-f411re'].map(slug => ({
    slug, rank: 76, name: 'SdFat', version: '2.3.0', install: 'SdFat@2.3.0', header: 'SdFat.h', prelude: '',
    kind: 'wrong pinned version (2.3.1 has no Library Manager entry; correct pin 2.3.0 compiles)',
  })),
  ...['stm32-genf1-bluepill-f103c8', 'stm32-nucleo64-nucleo-f411re'].map(slug => ({
    slug, rank: 90, name: 'Streaming', version: '6.3.0', install: 'Streaming@6.3.0', header: 'Streaming.h', prelude: '',
    kind: 'missing config harvested from a documented example: the library header is Streaming.h, not Arduino.h',
  })),
];

function tail(r, n = 5) { return String(r.stderr || r.stdout || '').split('\n').filter(Boolean).slice(-n).join(' | '); }
function readJSON(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function writeJSON(p, v) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); }
function properties(dir) {
  const props = {};
  const p = path.join(dir, 'library.properties');
  if (fs.existsSync(p)) for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const j = line.indexOf('='); if (j > 0) props[line.slice(0, j).trim()] = line.slice(j + 1).trim();
  }
  return props;
}
function allFiles(dir, prefix, out = {}) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) allFiles(p, `${prefix}/${e.name}`, out);
    else if (e.isFile()) out[`${prefix}/${e.name}`] = fs.readFileSync(p);
  }
  return out;
}
function installedDir(name) {
  const r = spawnSync(CLI, ['lib', 'list', '--format', 'json'], { encoding: 'utf8', env: ENV, timeout: 120000 });
  if (r.status !== 0) throw new Error('lib list failed: ' + tail(r));
  const j = JSON.parse(r.stdout.replace(/^[^{]*/, ''));
  return (j.installed_libraries || []).map(l => l.library).find(l => l.name === name)?.install_dir || null;
}
function corePlan(cfg) {
  if (!cfg.path) {
    // The F411 library-store flagsHash is documented in main (docs/pack100-stm.md);
    // its abiFlags/defines are harvested from the real F411 harvest plan there.
    const candidate = path.join(MAIN_ROOT, 'eval/m0/stm32/biglibs/build/harvest/plan.json');
    if (fs.existsSync(candidate)) {
      const p = readJSON(candidate);
      if (flagsHashOf({ flags: p.abiFlags || [], defines: p.defines || [] }) === cfg.hash) return p;
    }
    throw new Error(`no real core pack/plan for F411 hash ${cfg.hash}`);
  }
  const pack = path.join(MAIN_ROOT, cfg.path);
  const unpacked = deserializePack(fs.readFileSync(pack));
  const check = verifyPackBuffer(fs.readFileSync(pack), { expectedFlagsHash: cfg.hash });
  if (!check.ok) throw new Error(`core pack invalid for ${cfg.fqbn}: ${check.errors.join('; ')}`);
  return unpacked.plan;
}

const cliVersion = spawnSync(CLI, ['version'], { encoding: 'utf8' }).stdout.split('\n')[0];
const ledgerPath = path.join(ROOT, 'dist/named-fixes/build-ledger.json');
const ledger = fs.existsSync(ledgerPath) ? readJSON(ledgerPath) : { schema: 1, banner: 'Real fixes for FIXABLE named pack100 failures; no L1/L2/ready claim', cliVersion, entries: {} };
ledger.cliVersion = cliVersion;
let built = 0;
for (const f of FIXES) {
  const cfg = CORE[f.slug];
  const mfPath = path.join(ROOT, 'data/fqbns', f.slug, 'libraries.json');
  const mf = readJSON(mfPath);
  const flagsHash = mf.coreFlagsHash || cfg.hash;
  if (flagsHash !== cfg.hash) throw new Error(`manifest/core hash mismatch for ${f.slug}`);
  const row = mf.rows.find(r => r.rank === f.rank && r.name === f.name);
  if (!row) throw new Error(`row not found: ${f.slug} #${f.rank} ${f.name}`);
  if (row.status !== 'installable-not-packed') { console.log(`SKIP ${f.slug} #${f.rank} ${f.name}: already ${row.status}`); continue; }
  const core = corePlan(cfg);

  // Pin/install (idempotent; real arduino-cli install into worktree scratch).
  const r = spawnSync(CLI, ['lib', 'install', f.install], { encoding: 'utf8', env: ENV, timeout: 600000 });
  if (r.status !== 0) throw new Error(`install ${f.install} failed: ${tail(r)}`);
  if (f.extraInstall) {
    const d = spawnSync(CLI, ['lib', 'install', f.extraInstall], { encoding: 'utf8', env: ENV, timeout: 600000 });
    if (d.status !== 0) throw new Error(`install dependency ${f.extraInstall} failed: ${tail(d)}`);
  }
  const dir = installedDir(f.name.replace(/@.*$/, ''));
  if (!dir || !fs.existsSync(dir)) throw new Error(`no install dir for ${f.name}`);
  const props = properties(dir);

  // Real canary: documented prelude + public header, exact FQBN, no source edits.
  const libSlug = f.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').toLowerCase();
  const canaryDir = path.join(USER, 'named', f.slug, libSlug, 'sketch');
  const buildDir = path.join(USER, 'named', f.slug, libSlug, 'build');
  fs.rmSync(path.dirname(canaryDir), { recursive: true, force: true });
  fs.mkdirSync(canaryDir, { recursive: true }); fs.mkdirSync(buildDir, { recursive: true });
  const sketch = path.join(canaryDir, 'sketch.ino');
  const sketchText = `${f.prelude}#include <${f.header}>\nvoid setup() {}\nvoid loop() {}\n`;
  fs.writeFileSync(sketch, sketchText);
  const cr = spawnSync(CLI, ['compile', '-b', cfg.fqbn, sketch, '--build-path', buildDir, '--warnings', 'none'],
    { encoding: 'utf8', env: ENV, timeout: 480000 });
  if (cr.status !== 0) throw new Error(`canary failed for ${f.slug} #${f.rank} ${f.name}: ${tail(cr)}`);

  // Verbatim source + only this library's real GCC objects (debug stripped).
  const sourceDir = fs.existsSync(path.join(dir, 'src')) ? path.join(dir, 'src') : dir;
  const files = allFiles(sourceDir, `include/${f.name}`);
  if (fs.existsSync(path.join(dir, 'library.properties'))) files['library.properties'] = fs.readFileSync(path.join(dir, 'library.properties'));
  const srcKeys = Object.keys(files).filter(k => k.startsWith(`include/${f.name}/`)).sort();
  const sourceHashes = Object.fromEntries(srcKeys.map(k => [k, sha256(files[k])]));
  const sourceSha256 = sha256(canonicalJSON(sourceHashes));
  const objRoot = path.join(buildDir, 'libraries', path.basename(dir));
  const objects = [];
  if (fs.existsSync(objRoot)) {
    const collect = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) collect(p);
        else if (e.isFile() && e.name.endsWith('.o')) {
          const stripped = path.join(USER, 'named', `${libSlug}.${e.name}.stripped.o`);
          const s = spawnSync(OBJCOPY, ['--strip-debug', p, stripped], { encoding: 'utf8', timeout: 120000 });
          if (s.status !== 0) throw new Error(`llvm-objcopy failed for ${p}: ${tail(s)}`);
          const dst = `obj/${libSlug}/${path.relative(objRoot, p).replaceAll(path.sep, '/')}`;
          files[dst] = fs.readFileSync(stripped); objects.push(dst);
        }
      }
    };
    collect(objRoot);
  }
  files['canary.json'] = JSON.stringify({
    schema: 1, fqbn: cfg.fqbn, name: f.name, version: props.version || f.version,
    header: f.header, sketch: sketchText, prelude: f.prelude, gccBuildExit: 0,
    objectCount: objects.length, sourceSha256, sourceFiles: sourceHashes, objects,
  }, null, 2) + '\n';
  files['NOTICE'] = [
    `Library pack ${f.name} ${props.version || f.version} for ${cfg.fqbn}.`,
    `Real fix for named failure: ${f.kind}.`,
    'Library source copied byte-for-byte from the arduino-cli pinned install; no upstream source edited.',
    `Objects from a real arduino-cli GCC canary (${f.header}), debug stripped; no ABI flag added by hand.`,
    `flagsHash inherited unchanged from the ${cfg.fqbn} core pack: ${flagsHash}.`,
    '',
  ].join('\n');
  const plan = {
    schema: PACK_SCHEMA, kind: 'lib', family: cfg.family, fqbn: cfg.fqbn,
    coreVersion: cfg.coreVersion, name: f.name, version: props.version || f.version, flagsHash,
    abiFlags: core.abiFlags, defines: core.defines,
    ...(core.abiDefines === undefined ? {} : { abiDefines: core.abiDefines }),
    includeDirs: [`include/${f.name}`],
    artifacts: { headers: `include/${f.name}`, objects, canary: 'canary.json' },
    steps: [{ id: 'canary', tool: 'clang', argv: ['-c', '{{IN}}', '-o', '{{OUT}}', ...core.abiFlags, '{{DEFINES}}', '{{INCLUDES}}'] }],
    notes: [
      `Real fix: ${f.kind}`,
      `flagsHash inherited from the real ${cfg.fqbn} core pack (${flagsHash}); no hand-added ABI flags.`,
      'Unmodified upstream library sources copied byte-for-byte from the arduino-cli install.',
    ],
  };
  const meta = {
    schema: PACK_SCHEMA, kind: 'lib', name: f.name, version: props.version || f.version,
    family: cfg.family, fqbn: cfg.fqbn, coreVersion: cfg.coreVersion, flagsHash,
    arduinoCliVersion: cliVersion, builtAt: new Date(0).toISOString(), libraryProperties: props,
    sourceSha256, fixKind: f.kind, pinnedInstall: f.install,
    files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
  };
  const buf = serializePack({ meta, plan, files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: flagsHash });
  if (!v.ok) throw new Error(`refusing to publish unverified pack for ${f.name}: ${v.errors.join('; ')}`);
  const outDir = path.join(ROOT, 'dist/named-fixes', f.slug, f.name, props.version || f.version, flagsHash.slice(0, 12));
  fs.mkdirSync(outDir, { recursive: true });
  const packPath = path.join(outDir, 'pack.tar.br');
  fs.writeFileSync(packPath, buf);
  const bytes = fs.statSync(packPath).size;
  const sha = sha256(fs.readFileSync(packPath));
  // Update the worktree copy of the manifest; real bytes/hash from disk.
  const repoPath = path.relative(ROOT, packPath).replaceAll(path.sep, '/');
  row.status = 'packed';
  row.version = f.version;
  row.pack = {
    path: packPath, repoPath, sha256: sha, bytes, version: props.version || f.version,
    flagsHash, verified: true, fqbn: cfg.fqbn, coreVersion: cfg.coreVersion,
    sourceSha256, sourceHashKind: 'installed-source-tree', sourceArtifact: `${f.name}@${props.version || f.version}`,
    objects: objects.length, header: f.header, fixKind: f.kind, pinnedInstall: f.install,
  };
  row.reason = `Real fix (${f.kind}): unmodified ${f.name}@${props.version || f.version} installed by arduino-cli, real ${cfg.fqbn} canary compiled from documented ${f.header} include, canonical pack verified offline; bytes/sha256 recomputed from the written pack. Filesystem/ABI evidence only; no L1/L2/ready claim.`;
  delete row.failure;
  mf.counts = {
    packed: mf.rows.filter(r => r.status === 'packed').length,
    'installable-not-packed': mf.rows.filter(r => r.status === 'installable-not-packed').length,
    'not-applicable-to-family': mf.rows.filter(r => r.status === 'not-applicable-to-family').length,
  };
  writeJSON(mfPath, mf);
  ledger.entries[`${f.slug}#${f.rank}:${f.name}`] = {
    slug: f.slug, fqbn: cfg.fqbn, rank: f.rank, name: f.name, fixKind: f.kind,
    pinnedInstall: f.install, installedVersion: props.version || f.version, header: f.header,
    prelude: f.prelude, flagsHash, objects: objects.length, bytes, sha256: sha,
    repoPath, sourceSha256,
  };
  writeJSON(ledgerPath, ledger);
  built++;
  console.log(`PACKED ${f.slug} #${f.rank} ${f.name}@${props.version || f.version} objects=${objects.length} bytes=${bytes}`);
}
console.log(`build-named-fixes: ${built}/${FIXES.length} real packs written and verified`);
