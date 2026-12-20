#!/usr/bin/env node
// Generate the browser-facing, evidence-backed manifests for the full UI.
// EVERY entry is derived from files that exist in main: dist/packs core/pruned
// packs (meta.json + plan.json inside the brotli tar), dist/library-store,
// data/top-50-libraries*.json, the installed real cores' boards.txt and the
// eval/m0 reference logs. Nothing here invents an FQBN or a hash.
//
//   node web/build-manifests.mjs
//
// Outputs (in this folder): board-runtime.json (UI overlay), pack-files.json,
// demos.js. The board registry + 100-row library manifests are READ from main
// data/fqbns.json and data/fqbns/<slug>/libraries.json, never regenerated here.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
// Source of truth is the READ-ONLY main checkout, never this worktree.
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const DIST = path.join(MAIN, 'dist');
const DATA = path.join(MAIN, 'data');
const EVAL = path.join(MAIN, 'eval');

function fail(msg) { throw new Error(`build-manifests: ${msg}`); }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }
function walk(dir, test) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p, test) : (test(p) ? [p] : []);
  });
}
function readPack(file) {
  const tar = zlib.brotliDecompressSync(fs.readFileSync(file));
  const files = new Map();
  let off = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => h.subarray(a, b).toString('latin1').replace(/\0.*$/, '');
    const name = str(0, 100);
    const prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') {
      files.set(prefix ? `${prefix}/${name}` : name, tar.subarray(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  const json = (name) => JSON.parse(new TextDecoder().decode(files.get(name)));
  return { files, meta: json('meta.json'), plan: json('plan.json') };
}
function rel(file) { return path.relative(MAIN, file).split(path.sep).join('/'); }

// ---- real core packs -------------------------------------------------------
const coreFiles = walk(path.join(DIST, 'packs/cores'), (f) => f.endsWith('pack.tar.br'));
const prunedFiles = walk(path.join(DIST, 'packs/pruned'), (f) => f.endsWith('pack.tar.br')
  && !f.includes('/supplement/'));
const packsByFqbn = new Map();
const packFiles = {};
function addPack(file, kind, key, fqbnOverride) {
  const raw = fs.readFileSync(file);
  const { meta, plan } = readPack(file);
  const fqbn = fqbnOverride ?? plan.fqbn ?? meta.fqbn;
  if (!fqbn) return null; // e.g. the older 5f781b ESP32 plan has no fqbn: skip it
  // A pruned pack is only valid for the exact full pack it was derived from.
  // Refuse to publish a stale pruned pack after a core rebuild instead of
  // silently serving members from an older toolchain.
  if (kind === 'pruned' && meta.prunedFromSha256) {
    const core = packsByFqbn.get(fqbn)?.core;
    if (!core) {
      fail(`${rel(file)}: pruned pack for ${fqbn} has no core pack to prune from`);
    }
    if (meta.prunedFromSha256 !== core.sha256) {
      fail(`${rel(file)}: prunedFromSha256 ${meta.prunedFromSha256} != core ${core.key} sha256 ${core.sha256}; re-run the pruner`);
    }
  }
  const spec = {
    key, kind, fqbn, family: plan.family ?? meta.family,
    path: rel(file), bytes: raw.length, sha256: sha256(raw),
    flagsHash: meta.flagsHash ?? plan.flagsHash,
    target: plan.target ?? null, mcu: plan.mcu ?? null,
    url: `/packs/core/${key}/pack.tar.br`,
    coreVersion: plan.coreVersion ?? meta.coreVersion ?? null,
    // Family-header dedup: layered deltas carry their layers in meta.json;
    // pass them through so the browser merges family+delta at fetch time.
    ...(Array.isArray(meta.layers) && meta.layers.length ? { layers: meta.layers } : {}),
  };
  packFiles[key] = { file: rel(file), bytes: raw.length, sha256: spec.sha256, name: fqbn };
  if (!packsByFqbn.has(fqbn)) packsByFqbn.set(fqbn, { core: null, pruned: null });
  packsByFqbn.get(fqbn)[kind] = spec;
  return spec;
}

// AVR / RP2040 / STM32 core packs: plan.fqbn is authoritative. Every STM32
// board needs its own key (the old single `stm32-f1` key silently collided for
// Nucleo-64/144 packs and made the pruned pack land on the wrong board).
function coreKeyForDir(dir) {
  // GenF1/Disco keys must be unique per board: several boards share the
  // family (F103C8/CB x4, Disco x3) and a shared key collides in pack-files
  // and at the published /packs/core/<key>/ route.
  const genf1 = /GenF1-pnum=([A-Za-z0-9_]+)/.exec(dir);
  if (genf1) return `stm32-f1-${genf1[1].toLowerCase()}`;
  if (dir.endsWith('NUCLEO_F411RE')) return 'stm32-f411';
  if (dir.endsWith('NUCLEO_F401RE')) return 'stm32-f401re';
  if (dir.endsWith('NUCLEO_F429ZI')) return 'stm32-f429zi';
  const discop = /Disco-pnum=([A-Za-z0-9_]+)/.exec(dir);
  if (discop) return `disco-${discop[1].toLowerCase()}`;
  const genf4 = /GenF4-pnum=([A-Za-z0-9_]+)/.exec(dir);
  if (genf4) return `stm32-${genf4[1].toLowerCase()}`;
  if (dir.startsWith('arduino-avr-')) {
    return `avr-${dir.slice('arduino-avr-'.length).replace(/-cpu-.*$/, '')}`;
  }
  if (dir.startsWith('esp32-esp32-')) return dir;
  return dir.replace(/^rp2040-rp2040-rpipico2-arch-riscv$/, 'rp2040-rpipico2-riscv')
    .replace(/^rp2040-rp2040-/, 'rp2040-');
}
for (const f of coreFiles) {
  if (f.includes('/esp32/')) continue;
  const parts = rel(f).split('/');
  const dir = parts[parts.length - 3];
  addPack(f, 'core', coreKeyForDir(dir));
}
// ESP32 core packs: fqbn comes from the directory name (the pack plan carries a
// targets[] map, not a single fqbn). The cb661e flagsHash is the one the worker
// already verifies for classic/c3; s3/c6 use the same plan family.
for (const f of coreFiles.filter((f) => f.includes('/esp32/'))) {
  const parts = rel(f).split('/');
  const dir = parts[parts.length - 3];
  const board = dir.replace(/^esp32-esp32-/, '');
  const flags = parts[parts.length - 2].slice(0, 12);
  // Only the cb661e variant has the GCC-only flags removed from its plan
  // (see web/toolchain.js / ESP32-BROWSER.md); the 5f781b variant is not used.
  // h2/p4 packs (build-core-esp32.mjs) carry their own flagsHash dirs.
  if ((flags === 'cb661e7bf54c' || board === 'esp32h2' || board === 'esp32p4'
    || board === 'esp32c5' || board === 'esp32s31') && board) {
    addPack(f, 'core', `esp32-${board}`, `esp32:esp32:${board}`);
  }
}
for (const f of prunedFiles) {
  const parts = rel(f).split('/');
  const dir = parts[parts.length - 3];
  addPack(f, 'pruned', `${coreKeyForDir(dir)}-pruned`);
}

// ---- real library packs ----------------------------------------------------
const libraryEntries = new Map();
function addLibraryPack(file, family, flagsHash, name, version, source) {
  if (!fs.existsSync(file)) return;
  const raw = fs.readFileSync(file);
  const { plan } = readPack(file);
  const key = `${name}@${version}@${family}@${flagsHash}`;
  const spec = {
    name, version, family, flagsHash, key,
    path: rel(file), bytes: raw.length, sha256: sha256(raw),
    url: `/packs/lib/${encodeURIComponent(key)}/pack.tar.br`,
    objects: plan.artifacts?.objects ?? [], includeDirs: plan.includeDirs ?? [],
    source,
  };
  const prev = libraryEntries.get(key);
  if (!prev || source !== 'store.json') libraryEntries.set(key, spec);
  packFiles[key] = { file: rel(file), bytes: raw.length, sha256: spec.sha256, name };
}
const store = JSON.parse(fs.readFileSync(path.join(DIST, 'library-store/store.json'), 'utf8'));
for (const [key, e] of Object.entries(store.entries)) {
  const [name, version, family, flagsHash] = key.split('@');
  addLibraryPack(path.join(MAIN, e.path), family, flagsHash, name, version, 'store.json');
}
// rp2040 store (path-based, not key-based)
const rpStore = path.join(DIST, 'library-store/rp2040');
const rpFlags = '608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035';
for (const f of walk(rpStore, (f) => f.endsWith('pack.tar.br'))) {
  const p = rel(f).split('/');
  const name = p[p.length - 4];
  const version = p[p.length - 3];
  addLibraryPack(f, 'rp2040', rpFlags, name, version, 'library-store/rp2040');
}
// STM32 F411 library pack store (real GCC-built objects, flagsHash 7cea0993).
const stmFlags = '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7';
for (const f of walk(path.join(DIST, 'stm32-libs'), (f) => f.endsWith('pack.tar.br'))) {
  const p = rel(f).split('/');
  const name = p[p.length - 4];
  const version = p[p.length - 3];
  const { meta } = readPack(f);
  addLibraryPack(f, 'stm32', meta.flagsHash ?? stmFlags, name, version, 'stm32-libs');
}
// Ensure every packed row in data/fqbns.json manifests (including rebuilt RP2040
// flagsHashes like 390fb53f / a3dbce9e and extension packs) is indexed.
const fqbnRegForLibs = JSON.parse(fs.readFileSync(path.join(DATA, 'fqbns.json'), 'utf8'));
for (const b of fqbnRegForLibs.fqbns ?? []) {
  const mfPath = path.join(MAIN, b.libraryManifest);
  if (!fs.existsSync(mfPath)) continue;
  const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  for (const row of [...(mf.rows ?? []), ...(mf.extensions ?? [])]) {
    if (row.status !== 'packed' || !row.pack?.path || !row.pack?.flagsHash) continue;
    const key = `${row.name}@${row.pack.version}@${b.family}@${row.pack.flagsHash}`;
    if (!libraryEntries.has(key)) {
      addLibraryPack(path.join(MAIN, row.pack.path), b.family, row.pack.flagsHash, row.name, row.pack.version, 'fqbn-manifest');
    }
  }
}

// ---- top-50 catalog names (evidence of "known library", never a fake pack) --
const catalogNames = new Set();
const catalog = JSON.parse(fs.readFileSync(path.join(DIST, 'packs/catalog.json'), 'utf8'));
for (const l of catalog.libraries ?? []) {
  catalogNames.add(`${l.name}@${l.version}`);
}
const topNames = new Set();
for (const f of [
  path.join(DATA, 'top-50-libraries.json'),
  path.join(DATA, 'top-50-libraries.rp2040.json'),
  path.join(DATA, 'top-50-libraries.stm32.json'),
]) {
  if (!fs.existsSync(f)) continue;
  const data = JSON.parse(fs.readFileSync(f, 'utf8'));
  const list = Array.isArray(data) ? data : (data.libraries ?? data.top50 ?? []);
  for (const l of list) {
    if (typeof l === 'string') topNames.add(l);
    else if (l && typeof l.name === 'string') topNames.add(`${l.name}@${l.version ?? ''}`);
  }
}

// ---- board limits: only from real boards.txt / reference arduino-cli logs ----
function boardLimits(file, key) {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const get = (k) => {
    const m = new RegExp(`^${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=(\\d+)`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const flash = get(`${key}.menu.flash.4194304_0.upload.maximum_size`)
    ?? get(`${key}.upload.maximum_size`) ?? null;
  const ram = get(`${key}.upload.maximum_data_size`) ?? null;
  return flash ? { flash, ram, source: rel(file) } : null;
}
const avrBoards = boardLimits('/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/boards.txt', '');
const rpBoards = boardLimits('/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0/boards.txt', '');
function logLimits(file, source) {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const flashM = /Sketch uses \d+ bytes \(\d+%\) of program storage space\. Maximum is (\d+) bytes\./.exec(text);
  const ramM = /Global variables use \d+ bytes \(\d+%\) of dynamic memory, leaving \d+ bytes for local variables\. Maximum is (\d+) bytes\./.exec(text);
  if (!flashM || !ramM) return null;
  return { flash: Number(flashM[1]), ram: Number(ramM[1]), source };
}
const limitEvidence = {
  'arduino:avr:uno': logLimits(path.join(MAIN, 'eval/m0/avr/build/sketch/reference.compile.log'), 'eval/m0/avr/build/sketch/reference.compile.log'),
  'rp2040:rp2040:rpipico': logLimits(path.join(MAIN, 'dist/packs/.work/rp2040-rp2040-rpipico/arduino-cli.log'), 'dist/packs/.work/rp2040-rp2040-rpipico/arduino-cli.log'),
  'rp2040:rp2040:rpipicow': logLimits(path.join(MAIN, 'dist/packs/.work/rp2040-rp2040-rpipicow/arduino-cli.log'), 'dist/packs/.work/rp2040-rp2040-rpipicow/arduino-cli.log'),
  'rp2040:rp2040:rpipico2': logLimits(path.join(MAIN, 'dist/packs/.work/rp2040-rp2040-rpipico2/arduino-cli.log'), 'dist/packs/.work/rp2040-rp2040-rpipico2/arduino-cli.log'),
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8': logLimits(path.join(MAIN, 'eval/m0/stm32/f1/build/harvest/reference-compile.log'), 'eval/m0/stm32/f1/build/harvest/reference-compile.log'),
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE': logLimits(path.join(MAIN, 'eval/m0/stm32/bigfirmware/build/harvest/reference-compile.log'), 'eval/m0/stm32/bigfirmware/build/harvest/reference-compile.log'),
  'esp32:esp32:esp32': logLimits(path.join(MAIN, 'eval/m0/esp32/logs/reference-compile-full.stdout'), 'eval/m0/esp32/logs/reference-compile-full.stdout'),
  'esp32:esp32:esp32c3': logLimits(path.join(MAIN, 'eval/m0/esp32/logs/c3-compile-full.stdout'), 'eval/m0/esp32/logs/c3-compile-full.stdout'),
  'esp32:esp32:esp32s3': logLimits(path.join(MAIN, 'eval/m0/esp32/logs/s3-compile-full.stdout'), 'eval/m0/esp32/logs/s3-compile-full.stdout'),
  'esp32:esp32:esp32c6': logLimits(path.join(MAIN, 'eval/m0/esp32/logs/c6-compile-full.stdout'), 'eval/m0/esp32/logs/c6-compile-full.stdout'),
};

// ---- the board list: only FQBNs with real pack or real eval/m0 evidence ----
const AVR = [
  ['arduino:avr:uno', 'Arduino Uno', 'uno', 'big', 'avr-big'],
  ['arduino:avr:nano:cpu=atmega328old', 'Arduino Nano (ATmega328 old bootloader)', 'nano', 'generic-avr', 'avr-canary'],
  ['arduino:avr:mega:cpu=atmega2560', 'Arduino Mega 2560', 'mega', 'generic-avr', 'avr-canary'],
  ['arduino:avr:leonardo', 'Arduino Leonardo', 'leonardo', 'generic-avr', 'avr-canary'],
];
const RP = [
  ['rp2040:rp2040:rpipico', 'Raspberry Pi Pico', 'pico', 'rp2040', 'rp2040-blink'],
  ['rp2040:rp2040:rpipicow', 'Raspberry Pi Pico W', 'picow', 'generic-rp2040', 'rp2040-blink'],
  ['rp2040:rp2040:rpipico2', 'Raspberry Pi Pico 2 (Arm)', 'pico2', 'generic-rp2040', 'rp2040-blink'],
  ['rp2040:rp2040:rpipico2w', 'Raspberry Pi Pico 2 W', 'pico2w', 'generic-rp2040', 'rp2040-blink'],
  ['rp2040:rp2040:rpipico2:arch=riscv', 'Raspberry Pi Pico 2 (RISC-V)', 'pico2-riscv', 'generic-rp2040', 'rp2040-blink'],
];
const STM = [
  ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 'STM32F1 Blue Pill', 'f1', 'stm32', 'stm32-f1'],
  ['STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE', 'STM32F411 Nucleo-64', 'f411', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE', 'STM32F401 Nucleo-64', 'f401re', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG', 'STM32F407VG Discovery', 'disco407', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI', 'STM32F429ZI Nucleo-144', 'f429zi', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE', 'STM32F401CE BlackPill', 'blackpill-f401ce', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE', 'STM32F411CE BlackPill', 'blackpill-f411ce', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX', 'STM32F407VE Generic', 'generic-f407vetx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX', 'STM32F401 Generic', 'generic-f401retx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC', 'STM32F401CC BlackPill', 'blackpill-f401cc', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX', 'STM32F411 Generic', 'generic-f411retx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX', 'STM32F407VG Generic', 'generic-f407vgtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE', 'STM32F407VE BlackIC', 'black-f407ve', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI', 'STM32F429I Discovery', 'disco-f429zi', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX', 'STM32F429 Generic', 'generic-f429zitx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX', 'STM32WB55 Generic', 'generic-wb55ceux', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX', 'STM32WB55CC Generic', 'generic-wb55ccux', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX', 'STM32G474 Generic', 'generic-g474retx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE', 'STM32G474 WeAct', 'weact-g474ce', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX', 'STM32L476 Generic', 'generic-l476rgtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB', 'STM32F103CB Blue Pill', 'bluepill-f103cb', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB', 'STM32F103CB BlackPill', 'blackpill-f103cb', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX', 'STM32F103CB Generic', 'generic-f103cbtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC', 'STM32F303CC BlackPill', 'blackpill-f303cc', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX', 'STM32F303 Generic', 'generic-f303cctx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC', 'STM32F303VC Discovery', 'disco-f303vc', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2', 'STM32H743ZI Nucleo-144', 'nucleo-h743zi2', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI', 'STM32H743ZI Nucleo-144', 'nucleo-h743zi', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX', 'STM32H745 Generic', 'generic-h745zitx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX', 'STM32H745 Generic ZG', 'generic-h745zgtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX', 'STM32F207 Generic', 'generic-f207vgtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI', 'STM32F767ZI Nucleo-144', 'nucleo-f767zi', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH', 'STM32F413ZH Nucleo-144', 'nucleo-f413zh', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC', 'STM32L432KC Nucleo-32', 'nucleo-l432kc', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB', 'STM32G431KB Nucleo-32', 'nucleo-g431kb', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX', 'STM32F405 Generic', 'generic-f405rgtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE', 'STM32WB09KE Nucleo-64', 'nucleo-wb09ke', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX', 'STM32WB05 Generic', 'generic-wb05kzvx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX', 'STM32G491 Generic', 'generic-g491retx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX', 'STM32G431 Generic', 'generic-g431kbtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX', 'STM32F765 Generic', 'generic-f765iitx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX', 'STM32H742 Generic', 'generic-h742iitx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX', 'STM32H750VB WeAct Mini', 'weactminih750vbtx', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q', 'STM32U575ZI Nucleo-144', 'nucleo-u575zi-q', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI', 'STM32H563ZI Nucleo-144', 'nucleo-h563zi', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q', 'STM32L552ZE Nucleo-144', 'nucleo-l552ze-q', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG', 'STM32F756ZG Nucleo-144', 'nucleo-f756zg', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX', 'STM32F042 Generic (CANtact)', 'generic-f042f6px', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB', 'STM32F072 Nucleo-64', 'nucleo-f072rb', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB', 'STM32G071 Nucleo-64', 'nucleo-g071rb', 'stm32', 'stm32-canary'],
  ['STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8', 'STM32F030 Nucleo-64', 'nucleo-f030r8', 'stm32', 'stm32-canary'],
];
const RENESAS = [
  ['arduino:renesas_uno:minima', 'Arduino Uno R4 Minima', 'minima', 'generic-renesas', 'renesas-blink'],
  ['arduino:renesas_uno:unor4wifi', 'Arduino Uno R4 WiFi', 'unor4wifi', 'generic-renesas', 'renesas-blink'],
];
const ESP = [
  ['esp32:esp32:esp32', 'ESP32 (Xtensa classic)', 'classic', 'esp32', 'esp32-canary'],
  ['esp32:esp32:esp32c3', 'ESP32-C3 (RISC-V)', 'c3', 'esp32c3', 'esp32-canary'],
  ['esp32:esp32:esp32s3', 'ESP32-S3 (Xtensa)', 's3', 'esp32-s3', 'esp32-canary'],
  ['esp32:esp32:esp32c6', 'ESP32-C6 (RISC-V)', 'c6', 'esp32-c6', 'esp32-canary'],
  ['esp32:esp32:esp32h2', 'ESP32-H2 (RISC-V)', 'h2', 'esp32-h2', 'esp32-canary'],
  ['esp32:esp32:esp32p4', 'ESP32-P4 (RISC-V)', 'p4', 'esp32-p4', 'esp32-canary'],
  ['esp32:esp32:esp32c5', 'ESP32-C5 (RISC-V)', 'c5', 'esp32-c5', 'esp32-canary'],
  ['esp32:esp32:esp32s31', 'ESP32-S31 (RISC-V)', 's31', 'esp32-s31', 'esp32-canary'],
];

const ESP_ASSETS = (() => {
  const src = fs.readFileSync(path.join(WEB, 'esp32-assets.js'), 'utf8');
  const m = /export const ESP32_ASSETS = Object\.freeze\((\{[\s\S]*\})\);/.exec(src);
  if (!m) fail('cannot read esp32-assets.js');
  // The generated file wraps each URL in assetUrl("..."); the manifest needs the
  // literal route, so unwrap it before parsing the object as JSON.
  return JSON.parse(m[1].replace(/assetUrl\("([^"]*)"\)/g, '"$1"'));
})();
function espAssets(board) {
  const riscv = board === 'c3' || board === 'c6' || board === 'h2' || board === 'p4'
    || board === 'c5' || board === 's31';
  const sysrootKey = board === 's31' ? 'rv32-s31-sysroot' : (riscv ? 'rv32-sysroot' : 'x32-sysroot');
  const out = [{ key: sysrootKey, ...ESP_ASSETS[sysrootKey] }];
  // Board-specific lld overlays and the LEDC (PWM) overlay are part of the
  // shipped building blocks; a regenerated overlay must keep them or PWM builds
  // silently lose their patched archives.
  const lldOverlay = { classic: 'classic-overlay', c3: 'c3-overlay', s3: 's3-overlay' }[board];
  if (lldOverlay) out.push({ key: lldOverlay, ...ESP_ASSETS[lldOverlay] });
  const ledcOverlay = {
    classic: 'esp32-ledc-overlay', c3: 'esp32c3-ledc-overlay',
    s3: 'esp32s3-ledc-overlay', c6: 'esp32c6-ledc-overlay',
  }[board];
  if (ledcOverlay) out.push({ key: 'ledc-overlay', ...ESP_ASSETS[ledcOverlay] });
  return out;
}

const boards = [];
for (const [fqbn, label, board, mode, demo] of [...AVR, ...RP, ...STM, ...ESP, ...RENESAS]) {
  const found = packsByFqbn.get(fqbn) ?? {};
  const core = found.core ?? null;
  const pruned = found.pruned ?? null;
  const family = fqbn.startsWith('STMicroelectronics:stm32:') ? 'stm32'
    : fqbn.startsWith('arduino:renesas_uno:') ? 'renesas'
    : fqbn.startsWith('arduino:') ? 'avr'
      : fqbn.startsWith('rp2040:') ? 'rp2040' : 'esp32';
  const status = core ? 'pack' : 'firmware-only';
  const evidence = [];
  if (core) evidence.push(core.path);
  if (pruned) evidence.push(pruned.path);
  const b = {
    fqbn, label, board, family, mode, demo, status,
    packs: [core, pruned].filter(Boolean),
    flagsHash: (core ?? pruned)?.flagsHash ?? null,
    // A board's libraries are compiled with that board's own core plan, so the
    // library flags hash is the core plan's hash for every family (including
    // each distinct STM32 board, which no longer shares GenF1's hash).
    libraryFlagsHash: (core ?? pruned)?.flagsHash ?? null,
    limits: limitEvidence[fqbn] ?? null,
    evidence,
    note: core
      ? `Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim.${board === 'pico2-riscv' ? ' Wokwi simulates ARM only, so no L2 claim.' : ''}`
      : (fqbn.endsWith('arch=riscv')
        ? 'Real firmware board (rp2040 core boards.txt menu.arch.riscv), but NO core pack was built for the RISC-V toolchain: simulator-only; compile is refused, no artifact.'
        : 'Real firmware board with eval/m0 reference evidence, but NO core pack was built: simulator-only; compile is refused, no artifact.'),
  };
  if (family === 'esp32') {
    b.auxPacks = espAssets(board).map((a) => ({
      key: a.key, url: a.url, bytes: a.bytes, sha256: a.sha256,
      unpackedSha256: a.unpackedSha256, files: a.files,
    }));
    if (board !== 'classic' && board !== 'c3') {
      b.note += ' No board-specific lld overlay was built; a link failure is reported with exact stderr, never hidden.';
    }
    for (const a of b.auxPacks) {
      const file = path.join(WEB, 'assets/esp32', `${a.key}.tar.br`);
      if (fs.existsSync(file)) packFiles[a.key] = { file: rel(file), bytes: a.bytes, sha256: a.sha256, name: a.key };
    }
  }
  boards.push(b);
}
// AVR limits from the installed real core's boards.txt (no invented numbers).
for (const b of boards) {
  if (b.limits) continue;
  if (b.fqbn.startsWith('arduino:avr:')) {
    const key = b.fqbn === 'arduino:avr:uno' ? 'uno'
      : b.fqbn.includes('nano') ? 'nano.menu.cpu.atmega328old'
        : b.fqbn.includes('mega') ? 'mega.menu.cpu.atmega2560' : 'leonardo';
    const file = '/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8/boards.txt';
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      const get = (k) => {
        const m = new RegExp(`^${k.replace(/\./g, '\\.')}=(\\d+)`, 'm').exec(text);
        return m ? Number(m[1]) : null;
      };
      const flash = get(`${key}.upload.maximum_size`);
      const ram = get(key.startsWith('mega') ? 'mega.upload.maximum_data_size' : `${key}.upload.maximum_data_size`);
      if (flash) b.limits = { flash, ram, source: rel(file) };
    }
  }
  if (b.fqbn.startsWith('rp2040:') && b.board === 'pico2-riscv') {
    const file = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0/boards.txt';
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      const m = /^rpipico2\.menu\.flash\.4194304_0\.upload\.maximum_size=(\d+)/m.exec(text);
      const r = /^rpipico2\.upload\.maximum_ramsize=(\d+)/m.exec(text)
        ?? /^rpipico2\.menu\.flash\.4194304_0\.upload\.maximum_ramsize=(\d+)/m.exec(text);
      if (m) b.limits = { flash: Number(m[1]), ram: r ? Number(r[1]) : null, source: rel(file) };
    }
  }
  if (b.fqbn.startsWith('arduino:renesas_uno:')) {
    const file = '/home/danish1075/.arduino15/packages/arduino/hardware/renesas_uno/1.6.0/boards.txt';
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, 'utf8');
      const get = (k) => {
        const m = new RegExp(`^${k.replace(/\./g, '\\.')}=([0-9]+)`, 'm').exec(text);
        return m ? Number(m[1]) : null;
      };
      const flash = get(`${b.board}.upload.maximum_size`);
      const ram = get(`${b.board}.upload.maximum_data_size`);
      if (flash) b.limits = { flash, ram, source: rel(file) };
    }
  }
}

// ---- libraries.json: one row per known library per family/flagsHash --------
const families = [
  { family: 'avr', hash: 'c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03' },
  { family: 'rp2040', hash: rpFlags },
  { family: 'stm32', hash: stmFlags },
  { family: 'stm32', hash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377' },
];
const allNames = new Set([...topNames, ...catalogNames]);
for (const e of libraryEntries.values()) allNames.add(`${e.name}@${e.version}`);
const libraries = [];
for (const { family, hash } of families) {
  const packed = [...libraryEntries.values()].filter((e) => e.family === family && e.flagsHash === hash);
  const packedNames = new Set(packed.map((e) => e.name.toLowerCase()));
  for (const raw of [...allNames].sort()) {
    const at = raw.lastIndexOf('@');
    const name = at >= 0 ? raw.slice(0, at) : raw;
    const version = at >= 0 ? raw.slice(at + 1) : '';
    const hit = packed.find((e) => e.name.toLowerCase() === name.toLowerCase());
    libraries.push({
      key: `${name}@${version}@${family}@${hash}`,
      name, version: hit?.version ?? version, family, flagsHash: hash,
      sha256: hit?.sha256 ?? null, bytes: hit?.bytes ?? null,
      status: hit ? 'packed' : (packedNames.has(name.toLowerCase()) ? 'not-packed' : 'not-applicable'),
      packKey: hit?.key ?? null,
      source: hit?.source ?? (topNames.has(raw) || topNames.has(name) ? 'top-50' : 'catalog'),
    });
  }
}

const manifest = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  provenance: 'Generated from main dist/packs, dist/library-store, data/top-50-libraries*.json, eval/m0 reference logs and the installed real cores. No invented FQBN, pack, version or hash.',
  honesty: 'Compile artifacts only. No engine run, no L2 verification, no family-ready claim.',
  boards,
};
// UI-only overlay (mode/demo/limits/aux packs/pack keys). The authoritative
// board list, core-pack hashes and 100-row library manifests come from main
// data/fqbns.json, served by dev-server.mjs at /fqbns.json.
/** Write a generated JSON file without churning its timestamp when only the
 *  timestamp would change. A second run with identical inputs must be a no-op,
 *  so `generatedAt` describes the last real content change, not the last run. */
function writeStampedJson(file, value) {
  const next = { ...value, generatedAt: new Date().toISOString() };
  if (fs.existsSync(file)) {
    try {
      const prev = JSON.parse(fs.readFileSync(file, 'utf8'));
      const strip = (o) => { const c = { ...o }; delete c.generatedAt; return JSON.stringify(c); };
      if (strip(prev) === strip(next)) next.generatedAt = prev.generatedAt;
    } catch { /* unreadable previous file: write fresh */ }
  }
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
}
writeStampedJson(path.join(WEB, 'board-runtime.json'), manifest);
fs.writeFileSync(path.join(WEB, 'libraries.json'), JSON.stringify({
  schema: 1,
  provenance: manifest.provenance,
  entries: libraries,
}, null, 2) + '\n');
fs.writeFileSync(path.join(WEB, 'pack-files.json'), JSON.stringify({
  schema: 1,
  note: 'Immutable bytes verified by size + sha256 before every fetch. Paths are relative to main.',
  files: packFiles,
}, null, 2) + '\n');

// ---- demos.js: sources copied from real eval/m0 sketches / existing demos ---
function text(file) {
  if (!fs.existsSync(file)) fail(`missing demo source ${rel(file)}`);
  return fs.readFileSync(file, 'utf8');
}
const bigfirmware = text(path.join(WEB, 'bigfirmware.js'));
function exportValue(name) {
  const m = new RegExp(`export const ${name} = \`([\\s\\S]*?)\`;`).exec(bigfirmware);
  if (!m) fail(`missing ${name} in bigfirmware.js`);
  return m[1];
}
const DEMOS = {
  'avr-big': {
    label: 'AVR Uno · big firmware (8 real library packs)',
    source: exportValue('BIG_SKETCH'),
    from: 'web/bigfirmware.js (mirrors eval/m0/avr/biglibs.json canary)',
  },
  'avr-canary': {
    label: 'AVR · Blink + Serial canary',
    // arduino-cli injects Arduino.h into .ino files; the in-page plan-driven
    // compile does not, so the same canary needs that single core header.
    source: '#include <Arduino.h>\n' + text(path.join(EVAL, 'm0/avr/sketch/sketch.ino')),
    from: 'eval/m0/avr/sketch/sketch.ino + core Arduino.h (no upstream edit)',
  },
  'rp2040-blink': {
    label: 'RP2040 · Blink (real core pack)',
    source: exportValue('RP2040_SKETCH'),
    from: 'web/bigfirmware.js (RP2040 core-only blink)',
  },
  'stm32-f1': {
    label: 'STM32F1 Blue Pill · Blink + Serial canary',
    source: exportValue('STM32_SKETCH'),
    from: 'eval/m0/stm32/f1/sketch/sketch.ino',
  },
  'stm32-canary': {
    label: 'STM32F411 · Blink + Serial canary',
    source: text(path.join(EVAL, 'm0/stm32/sketch/sketch.ino')),
    from: 'eval/m0/stm32/sketch/sketch.ino',
  },
  'renesas-blink': {
    label: 'Uno R4 · Blink canary',
    source: '#include <Arduino.h>\nvoid setup(){pinMode(LED_BUILTIN,OUTPUT);}\nvoid loop(){digitalWrite(LED_BUILTIN,!digitalRead(LED_BUILTIN));delay(500);}\n',
    from: 'inline Uno R4 blink (LED_BUILTIN on both variants)',
  },
  'esp32-canary': {
    label: 'ESP32 · self-contained canary',
    source: exportValue('ESP32_SKETCH'),
    from: 'eval/m0/esp32/sketch/sketch.ino',
  },
};
const demoText = `// GENERATED by web/build-manifests.mjs — real canary/biglibs sketches only.\n`
  + `export const DEMOS = ${JSON.stringify(DEMOS, null, 2)};\n`
  + `export const CUSTOM_DEMO = {\n`
  + `  label: 'Custom · editable sketch',\n`
  + `  source: '// The setup function runs once when you press reset or power the board\\nvoid setup() {\\n  // Initialize the built-in LED pin as an output\\n  pinMode(LED_BUILTIN, OUTPUT);\\n}\\n\\n// The loop function runs over and over again forever\\nvoid loop() {\\n  digitalWrite(LED_BUILTIN, HIGH);  // Turn the LED on\\n  delay(1000);                      // Wait for 1000 milliseconds (1 second)\\n  digitalWrite(LED_BUILTIN, LOW);   // Turn the LED off\\n  delay(1000);                      // Wait for 1 second\\n}\\n',\n`
  + `  from: 'user input',\n};\n`;
fs.writeFileSync(path.join(WEB, 'demos.js'), demoText);

console.log(`generated ${boards.length} FQBNs, ${Object.keys(packFiles).length} pack files, ${libraries.length} library rows, ${Object.keys(DEMOS).length} demos`);
for (const b of boards) console.log(`  ${b.status.padEnd(14)} ${b.fqbn} ${b.packs.map(p => `${p.kind}:${p.bytes}B`).join(' ')}`);
