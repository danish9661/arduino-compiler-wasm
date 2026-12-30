#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// STM32 top-50 library store — offline, immutable, honest.
//
//   node packs/stm32-library-store.mjs build     # real GCC-built packs + catalogue + doc
//   node packs/stm32-library-store.mjs list      # 50 rows, no network
//   node packs/stm32-library-store.mjs verify    # hashes/flagsHash/pack integrity
//   node packs/stm32-library-store.mjs stats     # status counts
//
// Every `packed` row is backed by a REAL pack.tar.br built from unmodified
// installed library sources and the object files arduino-cli's pinned GCC
// produced for the STM32F411RE reference build. Nothing is fabricated: a
// library that cannot be compiled for this family is recorded with its real
// failure note as `installable-not-packed`, never as a pack.
//
// No runtime server, no source edits, no hand-added ABI flags: flagsHash is
// computed from the harvested argv of the reference compile_commands.json.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  sha256, flagsHash, abiFlagsFrom, serializePack, planBytes, fileHashes,
  verifyPackFile,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CATALOG = path.join(ROOT, 'data/top-50-libraries.json');
// Collection renames this lane's outputs: data/top-50-libraries.json ->
// data/top-50-libraries.stm32.json (the base file is owned by the AVR lane) and
// dist/libs/ -> dist/stm32-libs/. Accept both layouts so the same module also
// verifies the collected tree. Writes stay lane-local; collection does the rename.
const CATALOG_COLLECTED = path.join(ROOT, 'data/top-50-libraries.stm32.json');
function hasSchema(f) {
  if (!fs.existsSync(f)) return false;
  try {
    const c = JSON.parse(fs.readFileSync(f, 'utf8'));
    return c && c.schema === 1 && Array.isArray(c.rows);
  } catch { return false; }
}
function catalogFile() {
  return hasSchema(CATALOG) ? CATALOG : (hasSchema(CATALOG_COLLECTED) ? CATALOG_COLLECTED : CATALOG);
}
export const DOC = path.join(ROOT, 'docs/stm32-top50-store.md');
export const PACK_ROOT = path.join(ROOT, 'dist/libs/stm32');
const WORK = path.join(ROOT, 'dist/.stm32-top50-work');

const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';
const CORE_VERSION = '2.12.0';
const ARDUINO_CLI = `${HOME_DIR}/bin/arduino-cli`;
const CORE_LIBS = `${HOME_DIR}/.arduino15/packages/STMicroelectronics/hardware/stm32/2.12.0/libraries`;
const USER_LIBS = `${HOME_DIR}/Arduino/libraries`;
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];

// The exact 50 names, in the order given by the user. Do not reorder or edit.
export const REQUIRED_50 = [
  'EEPROM', 'HID', 'SoftwareSerial', 'SPI', 'Wire', 'Servo', 'LiquidCrystal',
  'Stepper', 'SD', 'FastLED', 'Adafruit NeoPixel', 'Adafruit GFX Library',
  'Adafruit SSD1306', 'Adafruit BusIO', 'Adafruit Unified Sensor',
  'DHT sensor library', 'ArduinoJson', 'PubSubClient', 'IRremote', 'U8glib',
  'U8g2', 'NeoPixelBus by Makuna', 'Adafruit BME280 Library',
  'Adafruit BMP280 Library', 'Adafruit SHT31 Library',
  'Adafruit MCP9808 Library', 'Adafruit ADS1X15', 'Adafruit Motor Shield V2',
  'Adafruit Wave Shield', 'CapacitiveSensor', 'TimerOne', 'TimerThree',
  'EnableInterrupt', 'NewPing', 'OneWire', 'DallasTemperature', 'RTClib',
  'Time', 'ArduinoHttpClient', 'WiFiNINA', 'WiFiEsp', 'Adafruit ILI9341',
  'Adafruit ST7735 and ST7789 Library', 'Adafruit RGB LCD Shield Library',
  'Adafruit PN532 Library', 'Adafruit VS1053 Library', 'SparkFun BME280',
  'Sensirion SHT31', 'Arduino Modbus', 'Arduino MQTT',
];

// Names whose hardware/protocol is absent from this STM32F4 board/family.
// Each reason is recorded in the catalogue row, not asserted silently.
const NOT_APPLICABLE = {
  'HID': 'AVR USB HID library; STM32 HID lives in the core USBDevice library, not this AVR library.',
  'WiFiNINA': 'Requires an NINA WiFi module/shield; NUCLEO_F411RE has no such radio.',
  'WiFiEsp': 'Requires an ESP8266 WiFi shield; NUCLEO_F411RE has no such radio.',
  'Adafruit Motor Shield V2': 'Requires the Adafruit Motor Shield V2 hardware; not present on this board.',
  'Adafruit Wave Shield': 'Requires the Adafruit Wave Shield (AVR-oriented audio hardware).',
  'Adafruit VS1053 Library': 'Requires a VS1053 audio breakout; not present on this board.',
  'Adafruit RGB LCD Shield Library': 'Requires the Adafruit RGB LCD Shield hardware.',
};

// Installed libraries we actually attempt to build into packs. `header` is
// the real include name used to make arduino-cli compile the library.
const CANDIDATES = [
  { name: 'Wire', header: 'Wire.h' },
  { name: 'SPI', header: 'SPI.h' },
  { name: 'EEPROM', header: 'EEPROM.h' },
  { name: 'Servo', header: 'Servo.h' },
  { name: 'SoftwareSerial', header: 'SoftwareSerial.h' },
  { name: 'Adafruit NeoPixel', header: 'Adafruit_NeoPixel.h' },
  { name: 'Adafruit Unified Sensor', header: 'Adafruit_Sensor.h' },
  { name: 'Adafruit BusIO', header: 'Adafruit_I2CDevice.h' },
  { name: 'Adafruit GFX Library', header: 'Adafruit_GFX.h' },
  { name: 'Adafruit SSD1306', header: 'Adafruit_SSD1306.h' },
  { name: 'Adafruit ILI9341', header: 'Adafruit_ILI9341.h' },
  { name: 'Adafruit ST7735 and ST7789 Library', header: 'Adafruit_ST7735.h' },
  { name: 'Adafruit BMP280 Library', header: 'Adafruit_BMP280.h' },
  { name: 'DHT sensor library', header: 'DHT.h' },
  { name: 'PubSubClient', header: 'PubSubClient.h' },
  { name: 'RTClib', header: 'RTClib.h' },
  { name: 'IRremote', header: 'IRremote.hpp' },
  { name: 'SD', header: 'SD.h' },
];

export class LibraryNotFound extends Error {
  constructor(name, detail) {
    super(`library not found: ${name} (${detail})`);
    this.name = 'LibraryNotFound';
  }
}
export class StoreError extends Error {
  constructor(msg) { super(msg); this.name = 'StoreError'; }
}

const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
function props(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w.]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}
function walk(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const go = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'examples' || e.name === 'fontconvert') continue;
        go(p);
      } else if (!exts || exts.some(x => e.name.toLowerCase().endsWith(x))) out.push(p);
    }
  };
  go(dir);
  return out.sort();
}

/** Discover installed libraries by library.properties name (core + user). */
function installedLibraries() {
  const found = new Map();
  for (const root of [CORE_LIBS, USER_LIBS]) {
    if (!fs.existsSync(root)) continue;
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const dir = path.join(root, e.name);
      const p = props(path.join(dir, 'library.properties'));
      if (!p.name) continue;
      // Core-bundled libraries win over a same-named user copy (core is first).
      if (found.has(norm(p.name))) continue;
      found.set(norm(p.name), {
        name: p.name, dir, version: p.version || '0.0.0',
        architectures: p.architectures || '*',
        sourceRoot: fs.existsSync(path.join(dir, 'src')) ? path.join(dir, 'src') : dir,
      });
    }
  }
  return found;
}

function catalogRows() {
  const file = catalogFile();
  if (!fs.existsSync(file)) throw new StoreError(`catalogue missing: ${file}`);
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (c.schema !== 1 || !Array.isArray(c.rows)) throw new StoreError(`bad catalogue schema: ${file}`);
  // Normalise pack paths to whichever layout actually exists on disk: lane-local
  // dist/libs/<...> or collected dist/stm32-libs/<...>.
  return c.rows.map(r => {
    if (!r.pack || typeof r.pack.path !== 'string') return r;
    if (fs.existsSync(path.resolve(ROOT, r.pack.path))) return r;
    const m = r.pack.path.match(/^dist\/libs\/(.*)$/);
    if (m) {
      const collected = 'dist/stm32-libs/' + m[1];
      if (fs.existsSync(path.resolve(ROOT, collected))) {
        return { ...r, pack: { ...r.pack, path: collected } };
      }
    }
    return r;
  });
}

export function list() { return catalogRows().map(r => ({ ...r })); }

export function stats() {
  const rows = catalogRows();
  const byStatus = Object.fromEntries(STATUSES.map(s => [s, rows.filter(r => r.status === s).length]));
  return { total: rows.length, byStatus, allFlagsHash: [...new Set(rows.filter(r => r.pack).map(r => r.pack.flagsHash))] };
}

/** Fully offline verification of all 50 rows and every packed pack. */
export function verify() {
  const errors = [];
  const rows = catalogRows();
  if (rows.length !== 50) errors.push(`expected 50 rows, got ${rows.length}`);
  const names = rows.map(r => r.name);
  if (new Set(names).size !== names.length) errors.push('duplicate library names in catalogue');
  const want = new Set(REQUIRED_50);
  for (const n of REQUIRED_50) if (!names.includes(n)) errors.push(`missing required name: ${n}`);
  for (const n of names) if (!want.has(n)) errors.push(`unexpected name: ${n}`);
  const hashes = [];
  for (const r of rows) {
    if (!STATUSES.includes(r.status)) { errors.push(`${r.name}: bad status ${r.status}`); continue; }
    if (r.status === 'packed') {
      if (!r.pack) { errors.push(`${r.name}: packed row without pack evidence`); continue; }
      const p = path.resolve(ROOT, r.pack.path);
      if (!fs.existsSync(p)) { errors.push(`${r.name}: missing pack ${p}`); continue; }
      const bytes = fs.readFileSync(p);
      if (bytes.length !== r.pack.bytes) errors.push(`${r.name}: byte count ${bytes.length} != ${r.pack.bytes}`);
      if (sha256(bytes) !== r.pack.sha256) errors.push(`${r.name}: sha256 mismatch`);
      if (!/^[0-9a-f]{64}$/.test(r.pack.flagsHash || '')) errors.push(`${r.name}: bad flagsHash`);
      const v = verifyPackFile(p, { expectedFlagsHash: r.pack.flagsHash });
      if (!v.ok) errors.push(`${r.name}: pack verify: ${v.errors.join('; ')}`);
      if (v.ok && (v.meta.name !== r.name || v.meta.family !== 'stm32')) errors.push(`${r.name}: pack meta identity mismatch`);
      hashes.push(r.pack.flagsHash);
    } else if (r.pack) {
      errors.push(`${r.name}: non-packed row claims a pack`);
    }
  }
  if (new Set(hashes).size > 1) errors.push('packed rows do not share one flagsHash');
  return { ok: errors.length === 0, errors, count: rows.length,
    byStatus: Object.fromEntries(STATUSES.map(s => [s, rows.filter(r => r.status === s).length])) };
}

/** Resolve a real, verified pack; named error for every other case. */
export function resolve(name) {
  const row = catalogRows().find(r => r.name === name);
  if (!row) throw new LibraryNotFound(name, 'not in the top-50 catalogue');
  if (row.status !== 'packed') throw new LibraryNotFound(name, `status=${row.status}: ${row.note}`);
  const p = path.resolve(ROOT, row.pack.path);
  if (!fs.existsSync(p)) throw new StoreError(`${name}: pack missing ${p}`);
  const v = verifyPackFile(p, { expectedFlagsHash: row.pack.flagsHash });
  if (!v.ok) throw new StoreError(`${name}: pack verification failed: ${v.errors.join('; ')}`);
  return { source: 'store', name, packPath: p, sha256: row.pack.sha256, bytes: row.pack.bytes, flagsHash: row.pack.flagsHash };
}

// ---- real pack builder (CI/developer only; never called at runtime) --------
function harvest(argv) {
  const abiFlags = abiFlagsFrom(argv);
  const defines = argv.filter(a => a.startsWith('-D'));
  const includes = argv.filter(a => a.startsWith('-I'));
  return { abiFlags, defines, includes, fh: flagsHash({ flags: abiFlags, defines }) };
}

function buildOne(target, installed, harvested) {
  const lib = installed.get(norm(target.name));
  if (!lib) throw new Error(`library not installed: ${target.name}`);
  if (!fs.existsSync(path.join(lib.sourceRoot, target.header))) {
    throw new Error(`header ${target.header} not found in ${lib.sourceRoot}`);
  }
  const key = norm(target.name);
  const sketchDir = path.join(WORK, 'sketches', key);
  const refDir = path.join(WORK, 'refs', key);
  fs.rmSync(sketchDir, { recursive: true, force: true });
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.rmSync(refDir, { recursive: true, force: true });
  // arduino-cli requires the main .ino file to match its containing folder name.
  fs.writeFileSync(path.join(sketchDir, `${key}.ino`),
    `// Real-pack canary for ${target.name} (unmodified installed library).\n` +
    `#include <Arduino.h>\n#include <${target.header}>\n` +
    `void setup() {}\nvoid loop() {}\n`);
  const r = spawnSync(ARDUINO_CLI, ['compile', '--fqbn', FQBN, '--verbose', '--build-path', refDir, sketchDir],
    { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`arduino-cli compile failed (${r.status}): ${(r.stderr || r.stdout || '').slice(-600)}`);

  const ccPath = path.join(refDir, 'compile_commands.json');
  if (!fs.existsSync(ccPath)) throw new Error('compile_commands.json missing');
  const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
  const srcRoot = fs.realpathSync(lib.sourceRoot);
  const entries = cc.filter(e => {
    const f = fs.existsSync(e.file) ? fs.realpathSync(e.file) : e.file;
    return f.startsWith(srcRoot + path.sep);
  });
  // A header-only library legitimately has no compiled objects. Anything with
  // .cpp/.c sources but no compile entry is a detection/build failure, not a pack.
  const hasTranslationUnits = walk(lib.sourceRoot, ['.cpp', '.c', '.cc']).length > 0;
  if (!entries.length && hasTranslationUnits) {
    throw new Error(`no compile entry inside ${lib.sourceRoot} (library has translation units)`);
  }

  const files = {};
  const sourceHashes = {};
  let objects = 0;
  for (const e of entries) {
    const oi = e.arguments.indexOf('-o');
    if (oi < 0 || !e.arguments[oi + 1]) throw new Error(`no -o in compile entry for ${e.file}`);
    const obj = e.arguments[oi + 1];
    if (!fs.existsSync(obj)) throw new Error(`GCC object missing: ${obj}`);
    const rel = path.relative(srcRoot, fs.realpathSync(e.file)).split(path.sep).join('/') + '.o';
    const buf = fs.readFileSync(obj);
    files[`obj/${target.name}/${rel}`] = buf;
    sourceHashes[path.relative(srcRoot, fs.realpathSync(e.file)).split(path.sep).join('/')] = sha256(buf);
    objects++;
  }
  const headers = walk(lib.sourceRoot, ['.h', '.hpp']);
  for (const h of headers) {
    const rel = path.relative(lib.sourceRoot, h).split(path.sep).join('/');
    const buf = fs.readFileSync(h);
    files[`include/${target.name}/${rel}`] = buf;
    sourceHashes[rel] = sha256(buf);
  }
  const propsFile = path.join(lib.dir, 'library.properties');
  if (fs.existsSync(propsFile)) files['library.properties'] = fs.readFileSync(propsFile);
  const lic = ['LICENSE', 'LICENSE.txt', 'license.txt', 'COPYING'].map(n => path.join(lib.dir, n)).find(p => fs.existsSync(p));
  if (lic) files['LICENSE'] = fs.readFileSync(lic);

  const plan = {
    schema: 1, kind: 'lib', name: target.name, version: lib.version, family: 'stm32',
    fqbn: FQBN, coreVersion: CORE_VERSION, flagsHash: harvested.fh,
    abiFlags: harvested.abiFlags, defines: harvested.defines, includes: harvested.includes,
    source: entries.map(e => path.relative(srcRoot, fs.realpathSync(e.file)).split(path.sep).join('/')),
    steps: [{ id: 'lib-compile', tool: 'arm-none-eabi-g++',
      argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] }],
    notes: ['Objects built by the pinned GCC via arduino-cli for NUCLEO_F411RE; headers copied verbatim from the installed library.',
      'ABI flags and defines harvested from compile_commands.json, never hand-added.'],
  };
  const meta = {
    schema: 1, kind: 'lib', name: target.name, version: lib.version, family: 'stm32',
    fqbn: FQBN, coreVersion: CORE_VERSION, flagsHash: harvested.fh,
    arduinoCliVersion: '1.5.1', builtAt: '1970-01-01T00:00:00.000Z',
    architectures: lib.architectures, license: lic ? 'see LICENSE member' : 'unspecified',
    sourceHashes, counts: { headers: headers.length, objects },
    files: fileHashes({ ...files, 'plan.json': planBytes(plan) }),
  };
  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const dir = path.join(PACK_ROOT, key, lib.version, harvested.fh.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  const packPath = path.join(dir, 'pack.tar.br');
  fs.writeFileSync(packPath, buf);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  const v = verifyPackFile(packPath, { expectedFlagsHash: harvested.fh });
  if (!v.ok) throw new Error(`refusing to publish unverified pack: ${v.errors.join('; ')}`);
  return { pack: {
    path: path.relative(ROOT, packPath), sha256: sha256(buf), bytes: buf.length,
    flagsHash: harvested.fh, objects, headers: headers.length,
    version: lib.version, architectures: lib.architectures,
  }, source: lib.dir.replace(ROOT, '<repo>').replace(`${HOME_DIR}`, '<home>'),
    note: objects === 0
      ? `Header-only library pack: ${headers.length} header(s), no compiled objects by design; flags harvested from compile_commands.json.`
      : `Real GCC-built pack: ${objects} object(s), ${headers.length} header(s); flags harvested from compile_commands.json.` };
}

function rowFor(name, result) {
  if (result.pack) return { rank: REQUIRED_50.indexOf(name) + 1, name, status: 'packed', ...result };
  return { rank: REQUIRED_50.indexOf(name) + 1, name, status: result.status || 'installable-not-packed',
    pack: null, source: result.source || null, note: result.note };
}

function docFor(rows) {
  const v = verify();
  const packedCount = rows.filter(r => r.status === 'packed').length;
  const fh = [...new Set(rows.filter(r => r.pack).map(r => r.pack.flagsHash))][0] || 'none';
  const table = rows.map(r => {
    const ev = r.pack
      ? `\`${r.pack.path}\` · ${r.pack.bytes} B · \`${r.pack.sha256}\` · ${r.pack.objects} obj / ${r.pack.headers} hdr`
      : (r.note || '—');
    return `| ${r.rank} | ${r.name} | \`${r.status}\` | ${ev} |`;
  }).join('\n');
  return `# STM32 top-50 library store (offline, immutable)

This store covers the **50 most-used Arduino libraries**. It is a developer/CI
on-disk store: no runtime server, no network during a build, no source edits.
\`packs/stm32-library-store.mjs\` is the implementation; \`data/top-50-libraries.json\`
is the catalogue; every \`packed\` row is backed by a real \`pack.tar.br\` built
from **unmodified installed library sources** and GCC-built objects produced by
\`arduino-cli\` for \`NUCLEO_F411RE\` (STM32 core 2.12.0).

## Honest status vocabulary

- \`packed\` — a real, verified pack exists. Its sha256/bytes/flagsHash are in the
  catalogue and re-verified offline by \`node packs/stm32-library-store.mjs verify\`.
- \`installable-not-packed\` — installable/available (Library Manager or the
  installed core) but **no pack was built** here. Either it was not attempted in
  this slice or its real arduino-cli build failed; the row's note says which.
  It is never silently treated as available at build time.
- \`not-applicable-to-family\` — hardware/protocol or architecture is absent from
  this STM32F4 board/family (reason in the row).

**No L2 claim:** these are build/integrity artifacts only. No board execution,
serial trace, or family \`ready\` flag is implied.

## Summary

- Rows: **${rows.length}** (verification: ${v.ok ? 'PASS' : 'FAIL — ' + v.errors.join('; ')})
- Packed: **${packedCount}**; installable-not-packed: **${rows.filter(r => r.status === 'installable-not-packed').length}**;
  not-applicable-to-family: **${rows.filter(r => r.status === 'not-applicable-to-family').length}**
- Shared harvested flagsHash: \`${fh}\` (from \`compile_commands.json\`, no hand-added ABI flags)

## All 50 rows

| # | Library | Status | Evidence |
|---:|---|---|---|
${table}

## Verified pack layout

\`\`\`
dist/libs/stm32/<name>/<version>/<flagsHash[:8]>/pack.tar.br
  meta.json, plan.json, include/<name>/**, obj/<name>/**, library.properties, LICENSE
\`\`\`

\`verify()\` recomputes every sha256, re-verifies each pack with its expected
\`flagsHash\`, rejects a mismatched pack identity, refuses a non-packed row that
claims a pack, and requires the 50 names to match the required set exactly.
A tampered pack fails with a named error; it is never silently used.

## Commands

\`\`\`sh
node packs/stm32-library-store.mjs build    # rebuild real packs + catalogue + this doc
node packs/stm32-library-store.mjs list
node packs/stm32-library-store.mjs verify   # non-zero on any mismatch
node packs/stm32-library-store.mjs stats
node --test packs/test-stm32-library-store.mjs
\`\`\`
`;
}

export function buildAll() {
  fs.mkdirSync(WORK, { recursive: true });
  const installed = installedLibraries();
  // Harvest ABI flags/defines from the already-built multilib reference compile.
  const ccPath = path.join(ROOT, 'eval/m0/stm32/multilib/build/reference/compile_commands.json');
  if (!fs.existsSync(ccPath)) throw new StoreError(`harvest source missing: ${ccPath} (run the multilib harness first)`);
  const cc = JSON.parse(fs.readFileSync(ccPath, 'utf8'));
  const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
  if (!sketchEntry) throw new StoreError('sketch entry missing from harvest compile_commands.json');
  const harvested = harvest(sketchEntry.arguments);
  console.log(`harvested flagsHash ${harvested.fh} from ${ccPath}`);

  const results = new Map();
  for (const target of CANDIDATES) {
    try {
      const r = buildOne(target, installed, harvested);
      results.set(target.name, r);
      console.log(`  PACKED    ${target.name} -> ${r.pack.path} (${r.pack.bytes} B, ${r.pack.objects} obj)`);
    } catch (e) {
      const lib = installed.get(norm(target.name));
      results.set(target.name, {
        status: 'installable-not-packed', source: lib ? lib.dir : null,
        note: `Installed but not packed: real arduino-cli build/pack failed — ${String(e.message).slice(0, 300)}`,
      });
      console.log(`  NOT PACKED ${target.name}: ${String(e.message).slice(0, 160)}`);
    }
  }
  const rows = REQUIRED_50.map(name => {
    if (results.has(name)) return rowFor(name, results.get(name));
    if (NOT_APPLICABLE[name]) return rowFor(name, { status: 'not-applicable-to-family', note: NOT_APPLICABLE[name] });
    return rowFor(name, { note: 'Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here.' });
  });
  fs.mkdirSync(path.dirname(CATALOG), { recursive: true });
  fs.writeFileSync(CATALOG, JSON.stringify({ schema: 1, generatedAt: new Date().toISOString(),
    family: 'stm32', fqbn: FQBN, coreVersion: CORE_VERSION,
    source: 'data/top-50-libraries.json — honest statuses; packed rows are real verified packs', rows }, null, 2) + '\n');
  fs.writeFileSync(DOC, docFor(rows));
  const v = verify();
  console.log(`catalogue: ${CATALOG} (${rows.length} rows; verify ${v.ok ? 'PASS' : 'FAIL'})`);
  if (!v.ok) throw new StoreError(v.errors.join('; '));
  return rows;
}

const cmd = process.argv[2];
if (process.argv[1] && path.basename(process.argv[1]) === 'stm32-library-store.mjs') {
  if (cmd === 'build') buildAll();
  else if (cmd === 'list') console.log(JSON.stringify(list(), null, 2));
  else if (cmd === 'verify') {
    const r = verify();
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'stats') console.log(JSON.stringify(stats(), null, 2));
  else { console.error('usage: node packs/stm32-library-store.mjs build|list|verify|stats'); process.exit(2); }
}
