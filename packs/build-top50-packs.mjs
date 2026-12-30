#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Build REAL library packs for the 50-most-used store. Inputs: unmodified libraries
// installed by arduino-cli (bundled AVR core libs + user libs + libs installed here);
// GCC canary objects with the Uno core pack's -fno-lto properties; headers copied
// byte-for-byte. No upstream source edit, no hand-added ABI flag, no fabricated hash.
// Every non-packed row gets a named, honest reason from the actual attempt.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  PACK_SCHEMA, sha256, planBytes, serializePack, fileHashes, verifyPackBuffer, deserializePack,
} from './pack-format.mjs';
import {
  ROOT, MAIN_ROOT, STORE_DIR, TOP50_NAMES, TOP50_CLASSES,
  prewarmFromCatalog, putPack, recordTop50, loadStore,
} from './library-store.mjs';

const CLI = `${HOME_DIR}/bin/arduino-cli`;
const GCCH = `${HOME_DIR}/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7`;
const AVR_READELF = path.join(GCCH, 'bin/avr-readelf');
const AVR_SIZE = path.join(GCCH, 'bin/avr-size');
const OBJCOPY = '/usr/bin/llvm-objcopy';
const CORE = `${HOME_DIR}/.arduino15/packages/arduino/hardware/avr/1.8.8`;
const INDEX = `${HOME_DIR}/.arduino15/library_index.json`;
const FQBN = 'arduino:avr:uno';
const WORK = path.join(ROOT, 'dist/.top50-work');
const LOG = path.join(ROOT, 'data/top50-build-log.json');
const CANARIES = path.join(ROOT, 'data/canaries');

function parseArgs(argv) {
  const o = { only: null, noInstall: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') o.only = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (argv[i] === '--no-install') o.noInstall = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return o;
}
const args = parseArgs(process.argv.slice(2));
const names = JSON.parse(fs.readFileSync(TOP50_NAMES, 'utf8'));
const todo = args.only ? names.filter((n) => args.only.includes(n)) : names;

// Authority for flagsHash/ABI/defines/link recipe: the corresponding Uno core pack.
const coreRoot = path.join(MAIN_ROOT, 'dist/packs/cores/avr/1.8.8/arduino-avr-uno');
const coreHash = fs.readdirSync(coreRoot).find((h) => fs.existsSync(path.join(coreRoot, h, 'pack.tar.br')));
const coreBuf = fs.readFileSync(path.join(coreRoot, coreHash, 'pack.tar.br'));
const core = deserializePack(coreBuf);
const flagsHash = core.meta.flagsHash;
const coreProps = [];
for (let i = 0; i < core.meta.cliArgs.length; i++)
  if (core.meta.cliArgs[i] === '--build-property') coreProps.push(['--build-property', core.meta.cliArgs[++i]]);
const cliVersion = spawnSync(CLI, ['version'], { encoding: 'utf8' }).stdout.split('\n')[0];

const index = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
function versionCompare(a, b) {
  const pa = String(a).split(/[.\-+]/).map(Number), pb = String(b).split(/[.\-+]/).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return 0;
}
function lmCandidates(name) {
  const rows = index.libraries.filter((l) => l.name === name);
  rows.sort((a, b) => versionCompare(a.version, b.version));
  return rows;
}
function installed() {
  const r = spawnSync(CLI, ['lib', 'list', '--format', 'json'], { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`arduino-cli lib list failed: ${r.stderr}`);
  return new Map(JSON.parse(r.stdout).installed_libraries.map((l) => [l.library.name, l.library]));
}
function properties(dir) {
  const p = path.join(dir, 'library.properties');
  const props = {};
  if (fs.existsSync(p)) for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) props[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return props;
}
function walk(dir, prefix, files, filter) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, prefix, files, filter);
    else if (e.isFile() && filter(e.name)) files[`${prefix}/${path.relative(dir, p).replaceAll(path.sep, '/')}`] = fs.readFileSync(p);
  }
}
const isSource = (n) => /\.(h|hpp|hh|hxx|c|cc|cpp|S|s)$/i.test(n);

const log = { schema: 1, family: 'avr', fqbn: FQBN, coreFlagsHash: flagsHash, attempts: [] };
const classes = fs.existsSync(TOP50_CLASSES) ? JSON.parse(fs.readFileSync(TOP50_CLASSES, 'utf8')) : {};
function persist() {
  fs.writeFileSync(LOG, JSON.stringify(log, null, 2) + '\n');
  fs.writeFileSync(TOP50_CLASSES, JSON.stringify(classes, null, 2) + '\n');
}
function nonPacked(name, status, reason, extra = {}) {
  classes[name] = { status, reason, ...extra };
  log.attempts.push({ name, status, reason, ...extra });
  console.log(`${name.padEnd(38)} ${status}: ${reason}`);
  persist();
}

fs.rmSync(WORK, { recursive: true, force: true }); // local draft work only; store is immutable
fs.mkdirSync(WORK, { recursive: true });
fs.mkdirSync(CANARIES, { recursive: true });
// The five bundled libraries already have real published packs; copy (never re-mint).
prewarmFromCatalog();
for (const n of names.filter((n) => ['EEPROM', 'HID', 'SoftwareSerial', 'SPI', 'Wire'].includes(n))) {
  const fromStore = Object.values(loadStore().entries).find((e) => e.name === n && e.family === 'avr');
  classes[n] = { status: 'packed', reason: 'real GCC-built pack from arduino:avr@1.8.8 bundled library, copied from main dist/library-store', version: fromStore.version };
  log.attempts.push({ name: n, status: 'packed', reason: classes[n].reason });
}
persist();

const libs = installed();
for (const name of todo) {
  if (['EEPROM', 'HID', 'SoftwareSerial', 'SPI', 'Wire'].includes(name)) continue;
  let lib = libs.get(name);
  const lm = lmCandidates(name);
  const best = lm[0];
  const bestArch = best?.architectures || [];
  // Uno is architecture `avr`; `megaavr` (ATmega4809) is a different family and does
  // not qualify. Check the installed copy too, so an AVR-compatible older install
  // can still be packed even when the newest release dropped avr.
  const avrArch = bestArch.includes('avr') || bestArch.includes('*');
  const installedArch = lib?.architectures || [];
  const installedAvr = installedArch.includes('avr') || installedArch.includes('*');
  if (best && !avrArch && !installedAvr) {
    nonPacked(name, 'not-applicable-to-family',
      `latest Library Manager release ${best.version} declares architectures [${bestArch.join(', ')}]; no avr target in this release`,
      { version: best.version, architectures: bestArch });
    continue;
  }

  if (!lib) {
    if (!best) {
      nonPacked(name, 'installable-not-packed',
        `no exact Library Manager entry named "${name}"; no source was invented or substituted under a different name`,
        { version: null, architectures: [] });
      continue;
    }
    if (args.noInstall) {
      nonPacked(name, 'installable-not-packed',
        `Library Manager has ${name}@${best.version} with avr support but --no-install was set; no pack built`,
        { version: best.version, architectures: bestArch });
      continue;
    }
    const ins = spawnSync(CLI, ['lib', 'install', `${name}@${best.version}`], { encoding: 'utf8', timeout: 300000 });
    if (ins.status !== 0) {
      nonPacked(name, 'installable-not-packed',
        `arduino-cli lib install ${name}@${best.version} failed: ${(ins.stderr || ins.stdout || '').split('\n').filter(Boolean).slice(-2).join(' | ')}`,
        { version: best.version, architectures: bestArch });
      continue;
    }
    lib = installed().get(name);
  }
  if (!lib) {
    nonPacked(name, 'installable-not-packed', `library install completed but arduino-cli lib list has no row for ${name}`, { version: best?.version ?? null });
    continue;
  }

  const dir = lib.install_dir;
  const props = properties(dir);
  const version = props.version || lib.version || best?.version || '0.0.0';
  const sourceDir = fs.existsSync(path.join(dir, 'src')) ? path.join(dir, 'src') : dir;
  const headers = (lib.provides_includes || []).filter((h) => /\.h(pp|xx)?$/i.test(h));
  const slug = name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const canaryDir = path.join(CANARIES, slug);
  fs.mkdirSync(canaryDir, { recursive: true });
  // arduino-cli compiles every .ino in a sketch folder: stale canaries would collide.
  for (const f of fs.readdirSync(canaryDir)) if (f.endsWith('.ino')) fs.rmSync(path.join(canaryDir, f));
  const candidates = headers.length ? headers : [name.replace(/[^A-Za-z0-9]/g, '') + '.h'];
  let built = null, lastError = '';
  for (let hi = 0; hi < Math.min(candidates.length, 6); hi++) {
    const header = candidates[hi];
    const sketch = path.join(canaryDir, `${slug}.ino`);
    fs.writeFileSync(sketch, `#include <${header}>\nvoid setup() {}\nvoid loop() {}\n`);
    const buildDir = path.join(WORK, slug, `gcc${hi}`);
    fs.mkdirSync(buildDir, { recursive: true });
    const gccArgs = ['compile', '-b', FQBN, sketch, '--build-path', buildDir, ...coreProps.flat()];
    const gcc = spawnSync(CLI, gccArgs, { encoding: 'utf8', timeout: 600000 });
    if (gcc.status === 0) { built = { buildDir, sketch, header, gccArgs }; break; }
    lastError = (gcc.stderr || gcc.stdout || '').split('\n').filter(Boolean).slice(0, 4).join(' | ');
  }
  if (!built) {
    nonPacked(name, 'installable-not-packed',
      `installed ${name}@${version} but no canary header compiled with the Uno core pack flags (${candidates.slice(0, 6).join(', ')}): ${lastError.slice(0, 500)}`,
      { version, architectures: lib.architectures || bestArch });
    continue;
  }

  // Copy headers/sources verbatim; collect only this library's real GCC objects.
  const files = {};
  walk(sourceDir, `include/${name}`, files, isSource);
  if (fs.existsSync(path.join(dir, 'library.properties'))) files['library.properties'] = fs.readFileSync(path.join(dir, 'library.properties'));
  const objRootGuess = path.join(built.buildDir, 'libraries', path.basename(dir));
  let objRoot = fs.existsSync(objRootGuess) ? objRootGuess : null;
  if (!objRoot) {
    const root = path.join(built.buildDir, 'libraries');
    if (fs.existsSync(root)) {
      const hit = fs.readdirSync(root).find((d) => d.replace(/[^A-Za-z0-9]/g, '').toLowerCase() === slug.toLowerCase());
      if (hit) objRoot = path.join(root, hit);
    }
  }
  const objects = [];
  if (objRoot && fs.existsSync(objRoot)) {
    const collect = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) collect(p);
        else if (e.isFile() && e.name.endsWith('.o')) {
          // Only genuine AVR objects belong in an AVR pack: libraries often ship
          // objects for every architecture in one source tree.
          const eh = spawnSync(AVR_READELF, ['-h', p], { encoding: 'utf8' });
          if (eh.status !== 0 || !/Atmel AVR/i.test(eh.stdout || '')) continue;
          // Foreign-architecture variants are compiled as empty stubs by arduino-cli.
          // Keep only objects with real AVR code/data; this drops the per-platform
          // copies (esp32, mbed, samd, RP2, …) that cannot be linked into an AVR ELF.
          const sz = spawnSync(AVR_SIZE, ['-A', p], { encoding: 'utf8' });
          const used = (sz.stdout || '').split('\n').reduce((n, l) => {
            const m = l.match(/^\.(?:text|data|bss)\S*\s+(\d+)/);
            return n + (m ? +m[1] : 0);
          }, 0) > 0;
          if (!used) continue;
          const rel = path.relative(objRoot, p).replaceAll(path.sep, '/');
          const dst = path.join(WORK, slug, 'obj', rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          const s = spawnSync(OBJCOPY, ['--strip-debug', p, dst], { encoding: 'utf8' });
          if (s.status !== 0) throw new Error(`[${name}] strip failed for ${rel}: ${s.stderr}`);
          files[`obj/${name}/${rel}`] = fs.readFileSync(dst);
          objects.push(`obj/${name}/${rel}`);
        }
      }
    };
    collect(objRoot);
  }

  const plan = {
    schema: PACK_SCHEMA, kind: 'lib', family: 'avr', fqbn: FQBN, coreVersion: '1.8.8',
    name, version, flagsHash,
    abiFlags: core.plan.abiFlags, defines: core.plan.defines,
    includeDirs: [`include/${name}`],
    artifacts: { headers: `include/${name}`, objects, canary: 'canary.json' },
    steps: [
      { id: 'sketch', tool: 'clang', argv: ['-target', 'avr', '-mmcu=atmega328p', '-c', '{{IN}}', '-o', '{{OUT}}', ...core.plan.abiFlags, '{{DEFINES}}', '{{INCLUDES}}'] },
    ],
    notes: [
      'Headers/sources copied byte-for-byte from the arduino-cli installed library; no upstream edit.',
      'Objects are real GCC canary objects with the Uno core pack -fno-lto properties, debug stripped.',
      `flagsHash inherited from the Uno core pack: ${flagsHash}.`,
      'Link step comes from the core pack plan; library objects are added before obj/core.a.',
    ],
  };
  files['canary.json'] = JSON.stringify({
    schema: 1, sketch: path.relative(ROOT, built.sketch), fqbn: FQBN, header: built.header,
    gccBuildExit: 0, objectCount: objects.length, headerOnly: objects.length === 0,
    sourceSha256: Object.fromEntries(Object.keys(files).filter((k) => k.startsWith(`include/${name}/`))
      .map((k) => [k, sha256(files[k])])),
  }, null, 2) + '\n';
  files['NOTICE'] = [
    `Library pack ${name} ${version} for arduino:avr@1.8.8 / ${FQBN}.`,
    'Sources and headers: verbatim copies of the arduino-cli installed library.',
    'Objects: GCC 7.3.0 canary build with the Uno core pack flags, debug stripped.',
    `flagsHash inherited from core pack: ${flagsHash}. No source was edited.`,
    '',
  ].join('\n');
  const meta = {
    schema: PACK_SCHEMA, kind: 'lib', name, version, family: 'avr', fqbn: FQBN,
    coreVersion: '1.8.8', flagsHash, arduinoCliVersion: cliVersion,
    builtAt: new Date(0).toISOString(), libraryProperties: props,
    files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
  };
  const buf = serializePack({ meta, plan, files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: flagsHash });
  if (!v.ok) throw new Error(`[${name}] refusing to publish: ${v.errors.join('; ')}`);
  const out = path.join(WORK, slug, 'pack.tar.br');
  fs.writeFileSync(out, buf);
  const stored = putPack({ packPath: out, name, version, family: 'avr', flagsHash });
  classes[name] = {
    status: 'packed', version, reason: `real GCC canary pack built from installed ${name}@${version} (header ${built.header}, ${objects.length} objects)`,
    path: stored.entry.path, bytes: stored.entry.bytes, sha256: stored.entry.sha256,
  };
  log.attempts.push({ name, status: 'packed', version, objects: objects.length, bytes: stored.entry.bytes, sha256: stored.entry.sha256 });
  console.log(`${name.padEnd(38)} packed v${version} objects=${objects.length} bytes=${stored.entry.bytes}`);
  persist();
}
persist();
if (!args.only) {
  const report = recordTop50();
  console.log(`top50 ledger: ${report.rows.length} rows ${JSON.stringify(report.counts)}`);
}
