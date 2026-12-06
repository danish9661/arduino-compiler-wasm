#!/usr/bin/env node
// Deterministic, offline ESP32-classic (Xtensa LX6) build harness.
//
// Reproduces the browser's classic SSD1306 build with the SAME hash-pinned
// clang.wasm, the SAME plan.json argv, the SAME library/auxiliary packs and the
// SAME VFS layout as web/full-worker.js. It is used by
// packs/test-esp32-classic-prune.mjs to prove a pruned core pack produces the
// exact reference ELF (which the ESP app image embeds as its SHA256, so an ELF
// hash match is also a firmware-byte match).
//
//   node packs/esp32-classic-build.mjs [--core <pack.tar.br>] [--out <dir>]
//
// Everything consumed here is read-only. No web/upstream file is edited.

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WASIHost, createWasiImports, WasiExitError } from '../web/wasi.js';
import { preprocess } from '../web/preprocess.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const CLASSIC = Object.freeze({
  fqbn: 'esp32:esp32:esp32',
  wasm: path.join(ROOT, 'toolchain/clang-v3/clang.wasm'),
  wasmSha256: '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  fullPack: path.join(ROOT, 'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br'),
  expectedElfBytes: 13006844,
  expectedElfSha256: 'b3dfdb0ac3a10ab216306e409438a836dbf2ae2712ef2c95fcd6258b470c9b42',
  expectedObjBytes: 18208,
  expectedObjSha256: 'f7f6f410ac0b7669f626fecc19bae6231d357d1f9aaadd4df01f3c8da8fba644',
  libs: [
    ['SPI', 'dist/packs/libs/esp32/esp32-esp32-esp32/SPI/3.3.10/cb661e7bf54c/pack.tar.br'],
    ['Wire', 'dist/packs/libs/esp32/esp32-esp32-esp32/Wire/3.3.10/cb661e7bf54c/pack.tar.br'],
    ['Adafruit GFX Library', 'dist/packs/libs/esp32/esp32-esp32-esp32/Adafruit_GFX_Library/2.0.0/cb661e7bf54c/pack.tar.br'],
    ['Adafruit SSD1306', 'dist/packs/libs/esp32/esp32-esp32-esp32/Adafruit_SSD1306/2.5.18/cb661e7bf54c/pack.tar.br'],
    ['Adafruit BusIO', 'dist/packs/libs/esp32/esp32-esp32-esp32/Adafruit_BusIO/1.17.4/cb661e7bf54c/pack.tar.br'],
  ],
  aux: [
    ['x32-sysroot', 'web/assets/esp32/x32-sysroot.tar.br'],
    ['classic-overlay', 'web/assets/esp32/classic-overlay.tar.br'],
    ['ledc-overlay', 'web/assets/esp32/esp32-ledc-overlay.tar.br'],
  ],
});

export const CLASSIC_CANARY = `#include <Arduino.h>

const int LED_PIN = 2;

void setup();
void loop();
void blinkOnce(int pin, int ms);

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  blinkOnce(LED_PIN, 100);
  Serial.println("M0_ESP32_CANARY");
  delay(900);
}

void blinkOnce(int pin, int ms) {
  digitalWrite(pin, HIGH);
  delay(ms);
  digitalWrite(pin, LOW);
  delay(ms);
}`;

export const CLASSIC_SKETCH = `#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 display_1(128, 64, &Wire, -1);
void setup() {
  display_1.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  display_1.clearDisplay();
  display_1.setTextSize(2);
  display_1.setTextColor(SSD1306_WHITE);
  display_1.setCursor(8, 24);
  display_1.println("Hello!");
  display_1.display();
}
void loop() {
  display_1.clearDisplay();
  display_1.setTextSize(1);
  display_1.setCursor(0, 0);
  display_1.println("SSD1306 OLED");
  display_1.setTextSize(2);
  display_1.setCursor(20, 30);
  display_1.print(millis() / 1000);
  display_1.println(" s");
  display_1.display();
  delay(1000);
}`;

export const CLASSIC_BLE_LIBS = [
  ['BLE', 'dist/packs/libs/esp32/esp32-esp32-esp32/BLE/3.3.10/cb661e7bf54c/pack.tar.br'],
];

export const CLASSIC_BLE_SKETCH = `#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
void setup() {
  BLEDevice::init("wasm-ble");
  BLEServer* server = BLEDevice::createServer();
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->start();
  (void)server;
}
void loop() {}`;

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();

export function parseTar(bytes) {
  const files = new Map();
  const dec = new TextDecoder('latin1');
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100);
    const prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') {
      files.set(prefix ? `${prefix}/${name}` : name, bytes.subarray(off + 512, off + 512 + size));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

export function readBrotliPack(file) {
  // Node's zlib is used only by this offline harness; the browser path is in
  // web/toolchain.js.
  return parseTar(zlib.brotliDecompressSync(fs.readFileSync(file)));
}
export function readGzipPack(file) {
  return parseTar(zlib.gunzipSync(fs.readFileSync(file)));
}

function runTool(module, files, tool, args, out) {
  const host = new WASIHost({
    args: [tool, ...args], env: {}, files,
    preopens: ['/', '/usr', '/usr/include', '/project', '/build', '/inc', '/sysroot', '/lnk', '/obj'],
  });
  const inst = new WebAssembly.Instance(module, createWasiImports(host));
  host.attach(inst);
  let exit = 0;
  let trapped = false;
  try { inst.exports._start(); } catch (e) {
    if (e instanceof WasiExitError) exit = e.code;
    else { trapped = true; }
  }
  return {
    exit, trapped, stdout: host.output.stdout, stderr: host.output.stderr,
    bytes: out ? files.get(out) : null,
  };
}

function remap(tok, idfPrefix) {
  if (tok === idfPrefix) return '/inc/idf/';
  if (tok.startsWith(idfPrefix)) return '/inc/idf/' + tok.slice(idfPrefix.length);
  if (tok.startsWith('-I/tmp/')) return '-I/project';
  if (tok.includes('/qio_qspi/include')) return '-I/inc/qio';
  if (tok.includes('/cores/esp32')) return '-I/inc/core';
  if (tok.includes('/variants/')) return '-I/inc/variant';
  return tok;
}

const DRIVER_ONLY = new Set([
  '-nostartfiles', '-fno-rtti', '-fno-lto', '-Wno-frame-address', '--cref',
  '--no-warn-rwx-segments', '--warn-common', '-EL', '-mlongcalls',
  '-mdisable-hardware-atomics', '-mfix-esp32-psram-cache-issue',
  '-mfix-esp32-psram-cache-strategy=memw',
]);

/**
 * Build the classic SSD1306 reference firmware with one core pack.
 * @param {object} opts
 * @param {string} [opts.corePack] full or pruned pack.tar.br
 * @param {string} [opts.outDir]   directory for map/deps/why/elf/object
 * @param {boolean} [opts.writeArtifacts]
 */
export async function runClassicBuild({ corePack = CLASSIC.fullPack, outDir = null,
  writeArtifacts = false, sketch = CLASSIC_SKETCH, libs = CLASSIC.libs } = {}) {
  const wasm = fs.readFileSync(CLASSIC.wasm);
  if (sha256(wasm) !== CLASSIC.wasmSha256) throw new Error('clang.wasm hash mismatch');
  const module = await WebAssembly.compile(wasm);

  const core = readBrotliPack(corePack);
  const plan = JSON.parse(new TextDecoder().decode(core.get('plan.json')));
  const target = plan.targets[CLASSIC.fqbn];
  if (!target) throw new Error(`pack has no targets[${CLASSIC.fqbn}]`);

  const files = new Map();
  for (const [p, b] of readGzipPack(path.join(ROOT, 'toolchain/clang-v3/include.tgz'))) files.set('/' + p, b);
  for (const [p, b] of core) files.set('/' + p, b);
  const libObjects = [];
  const libDirs = [];
  for (const [, rel] of libs) {
    const pack = readBrotliPack(path.join(ROOT, rel));
    for (const [p, b] of pack) {
      files.set('/' + p, b);
      if (p.startsWith('obj/') && /\.o$/i.test(p)) libObjects.push('/' + p);
      if (p.startsWith('include/') && /\.(h|hpp|hh)$/i.test(p)) {
        const d = '/' + p.slice(0, p.lastIndexOf('/'));
        if (!libDirs.includes(d)) libDirs.push(d);
      }
    }
  }
  for (const [, rel] of CLASSIC.aux) {
    for (const [p, b] of readBrotliPack(path.join(ROOT, rel))) files.set('/' + p, b);
  }

  const src = preprocess([{ name: 'sketch.ino', source: sketch }]).source;
  files.set('/build/sketch.cpp', enc.encode(src));
  const ipIdx = target.includes.indexOf('-iprefix');
  const idfPrefix = ipIdx >= 0 ? target.includes[ipIdx + 1] : null;
  const argv = [
    '-target', 'xtensa-esp-elf', '-fintegrated-as', '-nostdinc++',
    '--sysroot=/sysroot/xtensa-esp-elf',
    '-isystem', '/sysroot/xtensa-esp-elf/include/c++/14.2.0',
    '-isystem', '/sysroot/xtensa-esp-elf/include/c++/14.2.0/xtensa-esp-elf',
    '-isystem', '/sysroot/lib/gcc/xtensa-esp-elf/14.2.0/include',
    '-isystem', '/sysroot/lib/gcc/xtensa-esp-elf/14.2.0/include-fixed',
  ];
  for (const tok of target.compile.argv) {
    if (tok === '{{IN}}') argv.push('/build/sketch.cpp');
    else if (tok === '{{OUT}}') argv.push('/build/sketch.o');
    else if (tok === '{{INCLUDES}}') argv.push(...target.includes.map((t) => remap(t, idfPrefix)));
    else argv.push(remap(tok, idfPrefix));
  }
  argv.push(...libDirs.map((d) => '-I' + d));

  // Dependency-only pass with the same argv and VFS. This is the header
  // reachability source for the pruner; it writes no object.
  const depArgv = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '-c') continue;
    if (argv[i] === '-o') { i++; continue; }
    depArgv.push(argv[i]);
  }
  depArgv.push('-M', '-MF', '/build/sketch.d');
  const dep = runTool(module, files, 'clang', depArgv, null);
  if (dep.exit !== 0 || dep.trapped) {
    throw new Error(`dependency pass failed (${dep.exit}): ${dep.stderr.slice(-2000)}`);
  }

  const c = runTool(module, files, 'clang', argv, '/build/sketch.o');
  if (c.exit !== 0 || c.trapped) throw new Error(`compile failed (${c.exit}): ${c.stderr.slice(-4000)}`);

  const linkLibs = target.libs
    .map((t) => `/lnk/lib${t.slice(2)}.a`)
    .filter((p) => files.has(p));
  const la = target.link.argv;
  const linkArgv = [];
  for (let i = 0; i < la.length; i++) {
    const tok = la[i];
    if (DRIVER_ONLY.has(tok) || tok.startsWith('-fno-builtin-') || tok.startsWith('-L')
      || tok === '-o' || tok.startsWith('-march=')) continue;
    if (tok === '-T') { linkArgv.push('-T', '/lnk/' + la[++i]); continue; }
    if (tok === '{{OBJS}}') { linkArgv.push('/build/sketch.o', '/obj/core.a', ...libObjects); continue; }
    if (tok === '{{LIBS}}') { linkArgv.push(...linkLibs); continue; }
    if (tok === '{{OUT}}') { linkArgv.push('-o', '/build/app.elf'); continue; }
    linkArgv.push(tok);
  }
  linkArgv.push('-Map=/build/app.map', '--why-extract=/build/why.txt');

  const l = runTool(module, files, 'ld.lld', linkArgv, '/build/app.elf');
  if (l.exit !== 0 || l.trapped) {
    // Keep the real map/why/deps for diagnostics even when the link fails;
    // an overflow is only actionable with the section attribution.
    if (writeArtifacts && outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'app.map.failed'), files.get('/build/app.map') ?? Buffer.alloc(0));
      fs.writeFileSync(path.join(outDir, 'why.failed.txt'), files.get('/build/why.txt') ?? Buffer.alloc(0));
      fs.writeFileSync(path.join(outDir, 'sketch.failed.d'), files.get('/build/sketch.d') ?? Buffer.alloc(0));
      fs.writeFileSync(path.join(outDir, 'link.failed.txt'), linkArgv.join('\n') + '\n');
    }
    throw new Error(`link failed (${l.exit}): ${l.stderr.slice(-6000)}`);
  }

  const elf = l.bytes;
  const obj = c.bytes;
  const map = files.get('/build/app.map') ?? Buffer.alloc(0);
  const deps = files.get('/build/sketch.d') ?? Buffer.alloc(0);
  const why = files.get('/build/why.txt') ?? Buffer.alloc(0);
  if (writeArtifacts && outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'app.elf'), elf);
    fs.writeFileSync(path.join(outDir, 'sketch.o'), obj);
    fs.writeFileSync(path.join(outDir, 'app.map'), map);
    fs.writeFileSync(path.join(outDir, 'sketch.d'), deps);
    fs.writeFileSync(path.join(outDir, 'why.txt'), why);
  }
  return {
    elf, obj, map: Buffer.from(map), deps: Buffer.from(deps), why: Buffer.from(why),
    elfBytes: elf.length, elfSha256: sha256(elf),
    objBytes: obj.length, objSha256: sha256(obj),
    compileArgv: argv, linkArgv,
  };
}

async function cli() {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  const corePack = path.resolve(arg('core', CLASSIC.fullPack));
  const outDir = path.resolve(arg('out', path.join(ROOT, 'eval/esp32/classic-build')));
  const r = await runClassicBuild({ corePack, outDir, writeArtifacts: true });
  console.log(`core ${corePack}`);
  console.log(`ELF ${r.elfBytes} B sha256=${r.elfSha256}`);
  console.log(`obj ${r.objBytes} B sha256=${r.objSha256}`);
  console.log(`match ${r.elfSha256 === CLASSIC.expectedElfSha256}`);
  if (r.elfSha256 !== CLASSIC.expectedElfSha256) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  cli().catch((e) => { console.error(e.stack || e); process.exit(1); });
}
