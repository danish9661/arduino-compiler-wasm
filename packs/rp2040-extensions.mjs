#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Official arduino-pico core-bundled wireless and HID extension libraries:
//   - WiFi (6.0.0, WiFi.h) on Pico W & Pico 2W
//   - BLE (6.0.0, BLE.h) on Pico W & Pico 2W
//   - KeyboardBLE (6.0.0, KeyboardBLE.h) on Pico W & Pico 2W
//   - MouseBLE (6.0.0, MouseBLE.h) on Pico W & Pico 2W
//   - Keyboard (6.0.0, Keyboard.h) on all 5 RP2040 boards
//   - Mouse (6.0.0, Mouse.h) on all 5 RP2040 boards
//
// Builds from unmodified core-bundled library sources using arduino-cli,
// inherits each board's exact core pack flagsHash, strips debug info with the
// board's objcopy, verifies with verifyPackBuffer, and records results under
// `extensions` in data/fqbns/<slug>/libraries.json without altering the
// canonical 100 rows.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PACK_SCHEMA, sha256, canonicalJSON, planBytes, serializePack,
  fileHashes, verifyPackBuffer, deserializePack, flagsHash as flagsHashOf,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.HOME ?? `${HOME_DIR}`;
const CLI = path.join(HOME, 'bin/arduino-cli');
const CORE_ROOT = path.join(HOME, '.arduino15/packages/rp2040/hardware/rp2040/6.0.0');
const ARM_OBJCOPY = path.join(HOME, '.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-objcopy');
const RV_OBJCOPY = path.join(HOME, '.arduino15/packages/rp2040/tools/pqt-gcc-riscv/5.0.0-9576866/bin/riscv32-unknown-elf-objcopy');
const REGISTRY = path.join(ROOT, 'data/fqbns.json');
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];

const BOARDS = [
  { slug: 'rp2040-rp2040-rpipico', fqbn: 'rp2040:rp2040:rpipico', short: '608479fd', objcopy: ARM_OBJCOPY },
  { slug: 'rp2040-rp2040-rpipicow', fqbn: 'rp2040:rp2040:rpipicow', cliFqbn: 'rp2040:rp2040:rpipicow:ipbtstack=ipv4btcble', short: '390fb53f', objcopy: ARM_OBJCOPY },
  { slug: 'rp2040-rp2040-rpipico2', fqbn: 'rp2040:rp2040:rpipico2', short: 'b29d7277', objcopy: ARM_OBJCOPY },
  { slug: 'rp2040-rp2040-rpipico2w', fqbn: 'rp2040:rp2040:rpipico2w', cliFqbn: 'rp2040:rp2040:rpipico2w:ipbtstack=ipv4btcble', short: 'a3dbce9e', objcopy: ARM_OBJCOPY },
  { slug: 'rp2040-rp2040-rpipico2-arch-riscv', fqbn: 'rp2040:rp2040:rpipico2:arch=riscv', short: '4eb5501e', objcopy: RV_OBJCOPY },
];

const LIBS = [
  {
    name: 'WiFi',
    version: '6.0.0',
    header: 'WiFi.h',
    boards: ['rp2040-rp2040-rpipicow', 'rp2040-rp2040-rpipico2w'],
    deps: ['LittleFS', 'lwIP_CYW43', 'lwIP_Ethernet', 'MD5Builder', 'PicoOTA', 'SPI', 'Updater'],
    reason: 'Official arduino-pico CYW43 WiFi library bundled with the RP2040 core (libraries/WiFi, with lwIP_CYW43/LittleFS/Updater dependencies).',
  },
  {
    name: 'BLE',
    version: '6.0.0',
    header: 'BLE.h',
    boards: ['rp2040-rp2040-rpipicow', 'rp2040-rp2040-rpipico2w'],
    deps: [],
    reason: 'Official arduino-pico Bluetooth Low Energy library bundled with the RP2040 core (libraries/BLE, built with ipbtstack=ipv4btcble).',
  },
  {
    name: 'KeyboardBLE',
    version: '6.0.0',
    header: 'KeyboardBLE.h',
    boards: ['rp2040-rp2040-rpipicow', 'rp2040-rp2040-rpipico2w'],
    deps: ['HID_Bluetooth', 'HID_Keyboard', 'Keyboard', 'tusb-hid'],
    reason: 'Official arduino-pico BLE HID Keyboard library bundled with the RP2040 core (libraries/KeyboardBLE, built with ipbtstack=ipv4btcble).',
  },
  {
    name: 'MouseBLE',
    version: '6.0.0',
    header: 'MouseBLE.h',
    boards: ['rp2040-rp2040-rpipicow', 'rp2040-rp2040-rpipico2w'],
    deps: ['HID_Bluetooth', 'HID_Mouse'],
    reason: 'Official arduino-pico BLE HID Mouse library bundled with the RP2040 core (libraries/MouseBLE, built with ipbtstack=ipv4btcble).',
  },
  {
    name: 'Keyboard',
    version: '6.0.0',
    header: 'Keyboard.h',
    boards: null,
    deps: ['HID_Keyboard', 'tusb-hid'],
    reason: 'Official arduino-pico USB HID Keyboard library bundled with the RP2040 core (libraries/Keyboard, with HID_Keyboard and tusb-hid).',
  },
  {
    name: 'Mouse',
    version: '6.0.0',
    header: 'Mouse.h',
    boards: null,
    deps: ['HID_Mouse', 'tusb-hid'],
    reason: 'Official arduino-pico USB HID Mouse library bundled with the RP2040 core (libraries/Mouse, with HID_Mouse and tusb-hid).',
  },
];

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };
const recount = (rows) => {
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
};

function allFiles(dir, prefix, out = {}) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) allFiles(p, `${prefix}/${e.name}`, out);
    else if (e.isFile()) out[`${prefix}/${e.name}`] = fs.readFileSync(p);
  }
  return out;
}

function buildLibPack(board, lib) {
  const corePackPath = path.join(ROOT, 'dist/packs/cores/rp2040/6.0.0', board.slug, board.short, 'pack.tar.br');
  const core = deserializePack(fs.readFileSync(corePackPath));
  const flagsHash = core.meta.flagsHash;

  const libSlug = lib.name.replace(/[^A-Za-z0-9]+/g, '_');
  const workDir = path.join(ROOT, 'scratch/rp-ext-build', board.slug, libSlug);
  const canaryDir = path.join(ROOT, 'scratch/rp-ext-canary', board.slug, libSlug);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.rmSync(canaryDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(canaryDir, { recursive: true });

  const sketch = path.join(canaryDir, `${libSlug}.ino`);
  fs.writeFileSync(sketch, `#include <${lib.header}>\nvoid setup() {}\nvoid loop() {}\n`);
  const r = spawnSync(CLI, ['compile', '-b', board.cliFqbn ?? board.fqbn, sketch, '--build-path', workDir, '--warnings', 'none'], {
    encoding: 'utf8',
    timeout: 420000,
  });
  if (r.status !== 0) {
    throw new Error(`${board.fqbn}/${lib.name}: arduino-cli compile failed: ${String(r.stderr || r.stdout).slice(-400)}`);
  }

  const files = {};
  for (const unit of [lib.name, ...lib.deps]) {
    const dir = path.join(CORE_ROOT, 'libraries', unit);
    if (!fs.existsSync(dir)) throw new Error(`${board.fqbn}/${lib.name}: missing core library ${dir}`);
    const src = fs.existsSync(path.join(dir, 'src')) ? path.join(dir, 'src') : dir;
    Object.assign(files, allFiles(src, `include/${unit}`));
    if (fs.existsSync(path.join(dir, 'library.properties'))) {
      files[`include/${unit}/library.properties`] = fs.readFileSync(path.join(dir, 'library.properties'));
    }
  }
  const mainDir = path.join(CORE_ROOT, 'libraries', lib.name);
  if (fs.existsSync(path.join(mainDir, 'library.properties'))) {
    files['library.properties'] = fs.readFileSync(path.join(mainDir, 'library.properties'));
  }

  const objects = [];
  for (const unit of [lib.name, ...lib.deps]) {
    const objRoot = path.join(workDir, 'libraries', unit);
    if (!fs.existsSync(objRoot)) continue;
    const walkObj = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walkObj(p);
        else if (e.isFile() && e.name.endsWith('.o')) {
          const stripped = path.join(workDir, `${unit}.stripped.o`);
          const s = spawnSync(board.objcopy, ['--strip-debug', p, stripped], { encoding: 'utf8', timeout: 60000 });
          if (s.status !== 0) throw new Error(`objcopy failed for ${p}: ${s.stderr}`);
          const rel = path.relative(objRoot, p).replaceAll(path.sep, '/');
          const key = `obj/${unit}/${rel}`;
          files[key] = fs.readFileSync(stripped);
          objects.push(key);
        }
      }
    };
    walkObj(objRoot);
  }
  if (!objects.length) throw new Error(`${board.fqbn}/${lib.name}: zero compiled objects`);

  const srcKeys = Object.keys(files).filter((k) => k.startsWith('include/')).sort();
  const sourceHashes = Object.fromEntries(srcKeys.map((k) => [k, sha256(files[k])]));
  const sourceSha256 = sha256(canonicalJSON(sourceHashes));

  const plan = {
    schema: PACK_SCHEMA,
    kind: 'lib',
    name: lib.name,
    version: lib.version,
    family: 'rp2040',
    fqbn: board.fqbn,
    coreVersion: '6.0.0',
    flagsHash,
    abiFlags: core.plan.abiFlags ?? [],
    defines: core.plan.defines ?? [],
    includes: [...new Set(srcKeys.map((k) => k.slice(0, k.lastIndexOf('/'))))].sort(),
    includeDirs: [...new Set(srcKeys.map((k) => k.slice(0, k.lastIndexOf('/'))))].sort(),
    artifacts: { objects: objects.sort() },
    objects: objects.sort(),
    header: lib.header,
  };
  const planB = planBytes(plan);
  const meta = {
    schema: PACK_SCHEMA,
    kind: 'lib',
    name: lib.name,
    version: lib.version,
    family: 'rp2040',
    fqbn: board.fqbn,
    coreVersion: '6.0.0',
    flagsHash,
    sourceSha256,
    builtAt: '1970-01-01T00:00:00.000Z',
    files: fileHashes({ ...files, 'plan.json': planB }),
  };

  const buf = serializePack({ meta, plan, files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: flagsHash });
  if (!v.ok) throw new Error(`${board.fqbn}/${lib.name}: pack verification failed: ${v.errors.join('; ')}`);

  const repoPath = `dist/packs/libs/rp2040/${board.slug}/${libSlug}/${lib.version}/${flagsHash.slice(0, 12)}/pack.tar.br`;
  const outPath = path.join(ROOT, repoPath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);

  const sourceFiles = Object.fromEntries(srcKeys.map((k) => [k, meta.files[k]]));
  return {
    path: repoPath,
    repoPath,
    sha256: sha256(buf),
    bytes: buf.length,
    version: lib.version,
    flagsHash,
    verified: true,
    fqbn: board.fqbn,
    coreVersion: '6.0.0',
    sourceSha256,
    sourceFiles,
    objects: objects.length,
    header: lib.header,
  };
}

for (const board of BOARDS) {
  const mfPath = path.join(ROOT, 'data/fqbns', board.slug, 'libraries.json');
  const mf = readJSON(mfPath);
  const extras = [];
  for (const lib of LIBS) {
    const allowed = !lib.boards || lib.boards.includes(board.slug);
    const evidence = { source: 'installed-core', version: lib.version, coreVersion: '6.0.0', header: lib.header };
    if (!allowed) {
      extras.push({
        rank: 0,
        name: lib.name,
        status: 'not-applicable-to-family',
        pack: null,
        reason: `${lib.reason} Not applicable to ${board.fqbn} (no CYW43 WiFi hardware).`,
        evidence,
        extension: true,
      });
      continue;
    }
    const pack = buildLibPack(board, lib);
    console.log(`${board.fqbn.padEnd(36)} ${lib.name.padEnd(10)} PACKED ${pack.bytes} B (${pack.objects} objs)`);
    extras.push({
      rank: 0,
      name: lib.name,
      status: 'packed',
      pack,
      reason: lib.reason,
      evidence,
      extension: true,
    });
  }
  extras.sort((a, b) => a.name.localeCompare(b.name));
  extras.forEach((r, i) => { r.rank = 101 + i; });
  mf.extensions = extras;
  mf.extensionCount = extras.length;
  mf.extensionCounts = recount(extras);
  writeJSON(mfPath, mf);
}

const reg = readJSON(REGISTRY);
reg.totalExtensionRows = 0;
for (const entry of reg.fqbns ?? []) {
  const mf = readJSON(path.join(ROOT, entry.libraryManifest));
  const exts = mf.extensions ?? [];
  if (exts.length) {
    entry.libraryManifestExtensionCounts = recount(exts);
    entry.libraryManifestTotalRows = mf.rows.length + exts.length;
    reg.totalExtensionRows += exts.length;
  }
}
writeJSON(REGISTRY, reg);
console.log(`Updated registry totalExtensionRows=${reg.totalExtensionRows}`);
