#!/usr/bin/env node
// Exact published-size model for the Pages site, pack transcoding included.
//
// GitHub Pages caps a published site at 1 GB and the workflow refuses >1000 MB.
// Static Pages sends no Content-Encoding, so every `.tar.br` is republished as
// a raw `.tar.gz`; brotli size is therefore NOT the download size. This script
// mirrors the workflow's file set and computes the gzip size of every pack
// (streaming, so a 300 MB tar never sits in memory), then compares the total
// with the workflow's ceiling.
//
//   node web/site-size.mjs            # human summary, exit 1 if over the cap
//   CEILING_MB=1200 node web/site-size.mjs
//
// Sizes only: no engine run, no L2, no ready claim.

import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(WEB);
const CEILING_MB = Number(process.env.CEILING_MB ?? 1000);
const REPORT = process.env.OUT ?? path.join(WEB, 'SITE-SIZE.json');

const exists = (p) => fs.existsSync(p);
const rel = (p) => path.relative(ROOT, p);
const walk = (dir, out = []) => {
  if (!exists(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out); }
    else out.push(p);
  }
  return out;
};

/** Every published file, keyed by its destination path in site/. */
const files = new Map();
function add(src, dest, bytes) {
  const size = bytes ?? fs.statSync(src).size;
  files.set(dest, { src, size });
}
function addTree(srcDir, destPrefix, skip = () => false) {
  for (const p of walk(srcDir)) {
    const relp = path.relative(srcDir, p);
    if (skip(relp, p)) continue;
    add(p, path.join(destPrefix, relp));
  }
}

// ---- web UI -----------------------------------------------------------------
// site/assets/esp32 is dropped by the workflow (duplicate of /packs/esp32).
addTree(path.join(ROOT, 'web'), 'web', (relp) => relp.startsWith('node_modules') || relp.startsWith('assets/esp32'));
// The workflow also mirrors the ESP32 aux packs under /packs/esp32 (the same
// bytes as web/assets/esp32, published twice).
addTree(path.join(WEB, 'assets/esp32'), 'packs/esp32');
// ---- engine modules ---------------------------------------------------------
addTree(path.join(ROOT, 'src/engine'), 'src/engine');
// ---- docs + evidence --------------------------------------------------------
addTree(path.join(ROOT, 'docs'), 'docs');
for (const f of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  add(path.join(ROOT, f), f);
}
for (const f of fs.readdirSync(path.join(ROOT, 'eval/m0'))) {
  if (/\.(json|md)$/.test(f)) add(path.join(ROOT, 'eval/m0', f), `eval/m0/${f}`);
}
addTree(path.join(ROOT, 'eval/report'), 'eval/report');
// AVR U8g2 packs omitted on Pages only (same policy as ESP32 U8g2 below):
// the 2026-12-09 relayout restored their full nested trees (+~9 MB over the
// 1000 MB guard); dev server and CDN sync still serve them.
addTree(path.join(ROOT, 'eval/pack100'), 'packs/main/eval/pack100',
  (relp) => /^packs\/arduino-avr-[^/]+\/U8g2@/.test(relp));
// ---- registry + engine data -------------------------------------------------
add(path.join(ROOT, 'data/fqbns.json'), 'fqbns.json');
addTree(path.join(ROOT, 'data/fqbns'), 'data/fqbns');
add(path.join(ROOT, 'data/core-libraries.json'), 'data/core-libraries.json');
add(path.join(ROOT, 'libraries/index.json'), 'libraries/index.json');

// ---- dist (same trims as .github/workflows/pages.yml) -----------------------
const DIST = path.join(ROOT, 'dist');
const dropped = [
  'packs/pruned',
  '.avr-pack-work',
  '.golden-ref',
  'packs/.work',
  'packs/cores/esp32/3.3.10/esp32-esp32-esp32/5f781b8360a3',
  'packs/cores/esp32/3.3.10/esp32-esp32-esp32c3/5f781b8360a3',
  'packs/cores/stm32/2.12.0/STMicroelectronics-stm32-Nucleo_144-pnum=NUCLEO_F429ZI/815cf0e8cd58',
  'packs/cores/stm32/2.12.0/STMicroelectronics-stm32-Nucleo_64-pnum=NUCLEO_F401RE/76f1d1c5f585',
  'gcc-fallback',
  // ESP32 U8g2 library packs omitted on Pages only (1000 MB guard; see
  // .github/workflows/pages.yml). Dev server + CDN still serve them.
  'packs/libs/esp32/esp32-esp32-esp32/U8g2/2.36.19/cb661e7bf54c',
  'packs/libs/esp32/esp32-esp32-esp32s3/U8g2/2.36.19/cb661e7bf54c',
  'packs/libs/esp32/esp32-esp32-esp32c3/U8g2/2.36.19/cb661e7bf54c',
  'packs/libs/esp32/esp32-esp32-esp32c6/U8g2/2.36.19/cb661e7bf54c',
  // Dec-12 add-board batch Pages-only omissions (mirror pages.yml): STM32
  // U8g2 x7, RP2040 lvgl x4, ESP32 FastLED x4. Dev server still serves them.
  'packs100/stm32/stm32-disco-disco-f407vg/u8g2',
  'packs100/stm32/stm32-genf1-bluepill-f103c8/u8g2',
  'packs100/stm32/stm32-genf4-blackpill-f401ce/u8g2',
  'packs100/stm32/stm32-genf4-blackpill-f411ce/u8g2',
  'packs100/stm32/stm32-genf4-generic-f407vetx/u8g2',
  'packs100/stm32/stm32-nucleo144-nucleo-f429zi/u8g2',
  'packs100/stm32/stm32-nucleo64-nucleo-f411re/u8g2',
  'pack100/rp2040-rp2040-rpipico/lvgl',
  'pack100/rp2040-rp2040-rpipicow/lvgl',
  'pack100/rp2040-rp2040-rpipico2/lvgl',
  'pack100/rp2040-rp2040-rpipico2w/lvgl',
  'packs/libs/esp32/esp32-esp32-esp32/FastLED',
  'packs/libs/esp32/esp32-esp32-esp32s3/FastLED',
  'packs/libs/esp32/esp32-esp32-esp32c3/FastLED',
  'packs/libs/esp32/esp32-esp32-esp32c6/FastLED',
];
// Dec-15 68-board Pages-only omissions (mirror .github/workflows/pages.yml
// glob trims). The 51-board STM32 lane + ESP32-H2/P4 pushed the published
// model past ~1900 MB; the biggest duplicated library packs are omitted on
// Pages only and fail by name there. Dev server + repo still serve them, and
// the manifests keep their packed rows (repo paths unchanged). A second tier
// (same patterns below) omits the next-largest duplicated groups (STM32 tail
// libs, RP2040 IRremote/SdFat/..., ESP32 TM1637/MQTT/Adafruit sensors) after
// the H2/P4 pruned packs were archive-thinned; measured by web/site-size.mjs.
// Dec-20: C5/S31 add two more ESP32 boards; the ESP32 glob also omits the
// next-largest duplicated library packs (BearSSL/NimBLE/GFX/SdFat/WiFi*/
// IoTCloud/BLE/TinyGSM/MCP9808/IRremote/AsyncMqtt/WebSockets/Ethernet).
const droppedPatterns = [
  /^packs100\/stm32\/[^/]+\/(u8g2|tftespi|fastled|arduinobearssl|wifi|adafruitgfxlibrary|sdfat|irremote|neopixelbusbymakuna|tinygsm|ws2812fx|adafruitgpslibrary|wifiesp|ethernet|arduinoeccx08|arduinohttpclient|websockets|adafruitfonalibrary|wifimanager|accelstepper|arduinomqttclient|adafruitdotstar|adafruitbme680library)\//,
  /^pack100\/rp2040-[^/]+\/(U8g2|FastLED|EnableInterrupt|lvgl|IRremote|SdFat|NeoPixelBus_by_Makuna|TinyGSM|WS2812FX|ThingSpeak)\//,
  /^pack100\/arduino-renesas-[^/]+\/(U8g2|FastLED)\//,
  /^packs\/libs\/esp32\/[^/]+\/(U8g2|FastLED|TFT_eSPI|Adafruit_BNO055|TM1637|Adafruit_MQTT_Library|Adafruit_BME680_Library|Adafruit_BMP280_Library|Adafruit_BME280_Library|Adafruit_SHT31_Library|Adafruit_LIS3DH|Adafruit_MPU6050|Adafruit_APDS9960_Library|ArduinoBearSSL|NimBLE_Arduino|Adafruit_GFX_Library|SdFat|WiFiManager|ArduinoIoTCloud|ArduinoBLE|TinyGSM|Adafruit_MCP9808_Library|IRremote|AsyncMqttClient|WebSockets|Ethernet)\//,
  /^library-store\/U8g2@/,
];
// Full core packs the Pages deployment deliberately does not publish. This is
// the same checked-in policy pages.yml applies, so the dry run can never claim
// a packed file the deployed site omits (or vice versa).
const unpubPolicy = JSON.parse(fs.readFileSync(path.join(WEB, 'pages-unpublished.json'), 'utf8'));
const runtimeAll = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
const runtimeByKey = new Map();
for (const b of runtimeAll.boards ?? []) for (const p of b.packs ?? []) runtimeByKey.set(p.key, p);
// Several boards share one core key with distinct pack files (stm32-f1 x4,
// disco-f407vg x3): the policy drops EVERY file whose runtime pack carries a
// listed key, not just the last one registered under that key.
const unpublishedPacks = [];
{
  const seenPaths = new Set();
  for (const key of unpubPolicy.keys ?? []) {
    const p = runtimeByKey.get(key);
    if (!p) throw new Error(`pages-unpublished: ${key} is not in board-runtime.json`);
    if (p.kind === 'pruned') throw new Error(`pages-unpublished: refusing to drop pruned pack ${key}`);
    if (p.path?.includes('packs/family/')) throw new Error(`pages-unpublished: refusing to drop family layer ${key}`);
    for (const b of runtimeAll.boards ?? []) {
      for (const pack of b.packs ?? []) {
        if (pack.key !== key || seenPaths.has(pack.path)) continue;
        seenPaths.add(pack.path);
        unpublishedPacks.push(pack);
      }
    }
  }
}
const unpublishedRepoPaths = new Set(unpublishedPacks.map((p) => p.path));
const isDropped = (relp) => dropped.some((d) => relp === d || relp.startsWith(`${d}/`))
  || droppedPatterns.some((r) => r.test(relp));
const isStoreTar = (relp) => relp.startsWith('library-store/') && relp.endsWith('.tar.br');
for (const p of walk(DIST)) {
  const relp = path.relative(DIST, p);
  if (isDropped(relp) || isStoreTar(relp)) continue;
  if (unpublishedRepoPaths.has(path.relative(ROOT, p))) continue;
  add(p, `packs/main/dist/${relp}`);
}
// library-store tarballs are published once at /packs/lib/<key>/
// (the AVR U8g2 store pack follows the AVR U8g2 Pages omission above).
for (const key of fs.readdirSync(path.join(DIST, 'library-store'))) {
  if (key.startsWith('U8g2@')) continue;
  const p = path.join(DIST, 'library-store', key, 'pack.tar.br');
  if (exists(p)) add(p, `packs/lib/${key}/pack.tar.br`);
}
// pruned packs are copied from board-runtime to /packs/core/<key>/
const runtime = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
for (const b of runtime.boards) {
  for (const p of b.packs ?? []) {
    if (p.kind === 'pruned' && p.path) add(path.join(ROOT, p.path), `packs/core/${p.key}/pack.tar.br`);
  }
}
// GCC fallback catalog + packs
const gccCatalog = path.join(DIST, 'gcc-fallback/catalog.json');
if (exists(gccCatalog)) {
  add(gccCatalog, 'gcc-fallback/catalog.json');
  const catalog = JSON.parse(fs.readFileSync(gccCatalog, 'utf8'));
  for (const [key, entry] of Object.entries(catalog.entries ?? {})) {
    add(path.join(ROOT, entry.packPath), `gcc-fallback/pack/${key}/pack.tar.br`);
  }
}
// ESP32 filesystem evidence bins
const fsSpec = JSON.parse(fs.readFileSync(path.join(WEB, 'esp32-fs.json'), 'utf8'));
for (const entry of fsSpec.entries ?? []) {
  add(path.join(ROOT, 'web', entry.image.file), `esp32-fs/image/${entry.scheme}.bin`);
  add(path.join(ROOT, 'web', entry.partitionTable.file), `esp32-fs/partition-table/${entry.scheme}.bin`);
}
// toolchain: pinned reference bytes + licence set
const toolchain = JSON.parse(fs.readFileSync(path.join(ROOT, 'toolchain/reference-cache.json'), 'utf8'));
for (const f of toolchain.files) add(null, `toolchain/clang-v3/${f.name}`, f.bytes);
for (const f of ['LICENSE-LLVM.txt', 'LICENSE-MIT-clang-headers.txt', 'LICENSE-wasi-libc.txt', 'ATTRIBUTION-clang-wasm.md']) {
  const p = path.join(ROOT, 'toolchain', f);
  if (exists(p)) add(p, `toolchain/clang-v3/${f}`);
}

// ---- size every entry; transcode every .tar.br with streaming gzip ----------
function gzipSize(file) {
  let n = 0;
  const sink = new Writable({
    write(chunk, _enc, cb) { n += chunk.length; cb(); },
  });
  return pipeline(fs.createReadStream(file), zlib.createBrotliDecompress(), zlib.createGzip({ level: 6 }), sink)
    .then(() => n);
}

let brotliBytes = 0;
let gzipBytes = 0;
let failed = 0;
const packs = [];
let done = 0;
for (const [dest, f] of [...files.entries()]) {
  if (!dest.endsWith('.tar.br')) continue;
  done++;
  if (done % 50 === 0) console.log(`  ${done} packs sized…`);
  try {
    const gz = await gzipSize(f.src);
    brotliBytes += f.size;
    gzipBytes += gz;
    files.set(dest, { ...f, size: gz });
    packs.push({ dest, brotli: f.size, gzip: gz });
  } catch (e) {
    failed++;
    console.error(`FAIL  ${rel(f.src)}: ${e.message}`);
  }
}

let total = 0;
let fileCount = 0;
let blockBytes = 0;
const dirs = new Set();
for (const [dest, f] of files) {
  total += f.size;
  fileCount++;
  blockBytes += Math.ceil(f.size / 4096) * 4096;
  let d = path.posix.dirname(dest);
  while (d && d !== '.' && !dirs.has(d)) { dirs.add(d); d = path.posix.dirname(d); }
}

// Measure what the Pages policy saves, so the number is auditable rather than
// an estimate. These files stay in the repo and on the dev server.
const unpublished = [];
for (const p of unpublishedPacks) {
  const gz = await gzipSize(path.join(ROOT, p.path));
  unpublished.push({ key: p.key, fqbn: p.fqbn, bytes: p.bytes, gzip: gz });
}
// du -sm counts 4 KiB blocks per file and per directory; this is the workflow's
// metric. It deliberately rounds up, so the gate is conservative.
blockBytes += dirs.size * 4096;
const totalMiB = total / (1024 * 1024);
const duMB = Math.ceil(blockBytes / (1024 * 1024));

const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  test: 'web/site-size.mjs',
  ceilingMB: CEILING_MB,
  fileBytes: total,
  files: fileCount,
  directories: dirs.size,
  duEstimateMB: duMB,
  packBytes: { brotli: brotliBytes, gzip: gzipBytes, packs: packs.length },
  unpublished: {
    source: 'web/pages-unpublished.json',
    reason: unpubPolicy.reason,
    packs: unpublished,
    gzipBytes: unpublished.reduce((n, p) => n + p.gzip, 0),
  },
  overByMB: Math.max(0, duMB - CEILING_MB),
  largestPacks: packs.sort((a, b) => b.gzip - a.gzip).slice(0, 12),
  failures: failed,
};
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2) + '\n');

console.log(`\nfile data ${total.toLocaleString()} B · ${fileCount} files`);
console.log(`packs ${packs.length}: ${(brotliBytes / 1048576).toFixed(1)} MiB brotli → ${(gzipBytes / 1048576).toFixed(1)} MiB gzip`);
console.log(`site ~${duMB} MB (du estimate) vs ${CEILING_MB} MB ceiling`);
console.log(`unpublished by policy: ${unpublished.length} full core packs, ${(unpublished.reduce((n, p) => n + p.gzip, 0) / 1048576).toFixed(1)} MiB gzip not published`);
for (const p of report.largestPacks.slice(0, 6)) {
  console.log(`  ${(p.gzip / 1048576).toFixed(1).padStart(6)} MB gzip  ${p.dest}`);
}
console.log(`report ${REPORT}`);
if (duMB > CEILING_MB) {
  console.error(`\nOVER by ~${report.overByMB} MB`);
  process.exit(1);
}
