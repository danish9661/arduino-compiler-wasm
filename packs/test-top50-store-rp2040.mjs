#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Validation for the rp2040 top-50 library store.
// Checks the exact 50-name ranking, honest status derivation, and that every
// `packed` row's sha256/bytes match a REAL, offline-verified pack on disk.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPackFile } from './pack-format.mjs';
import { loadTop50, top50Rows, list, verify, STATUS, DEFAULT_STORE, resolveTop50Path } from './rp2040-library-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Evidence was COLLECTED into the main lane; resolve it there by default.
const MAIN_ROOT = process.env.RP2040_MAIN_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
function takeArg(name) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  if (i + 1 >= argv.length) throw new Error(`${name} requires a path`);
  return argv[i + 1];
}
const TOP50 = resolveTop50Path(takeArg('--top50'));
const reportArg = takeArg('--report');
const REPORT = reportArg ? path.resolve(reportArg) : path.join(MAIN_ROOT, 'eval/m0/rp2040/top-50-store.json');
const EXPECTED = `EEPROM;HID;SoftwareSerial;SPI;Wire;Servo;LiquidCrystal;Stepper;SD;FastLED;Adafruit NeoPixel;Adafruit GFX Library;Adafruit SSD1306;Adafruit BusIO;Adafruit Unified Sensor;DHT sensor library;ArduinoJson;PubSubClient;IRremote;U8glib;U8g2;NeoPixelBus by Makuna;Adafruit BME280 Library;Adafruit BMP280 Library;Adafruit SHT31 Library;Adafruit MCP9808 Library;Adafruit ADS1X15;Adafruit Motor Shield V2;Adafruit Wave Shield;CapacitiveSensor;TimerOne;TimerThree;EnableInterrupt;NewPing;OneWire;DallasTemperature;RTClib;Time;ArduinoHttpClient;WiFiNINA;WiFiEsp;Adafruit ILI9341;Adafruit ST7735 and ST7789 Library;Adafruit RGB LCD Shield Library;Adafruit PN532 Library;Adafruit VS1053 Library;SparkFun BME280;Sensirion SHT31;Arduino Modbus;Arduino MQTT`.split(';');

let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.stack}`); process.exitCode = 1; }
}
const fresh = top50Rows({ root: DEFAULT_STORE, top50: TOP50 });

test('top-50 file has exactly the 50 required names in the required order', () => {
  const data = loadTop50(TOP50);
  assert.equal(data.path, TOP50);
  assert.equal(data.libraries.length, 50);
  assert.deepEqual(data.libraries.map(r => r.name), EXPECTED);
  assert.deepEqual(data.libraries.map(r => r.rank), Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(new Set(data.libraries.map(r => r.name)).size, 50);
});

test('derived rows are 50, ordered, and use only the three honest statuses', () => {
  assert.equal(fresh.rows.length, 50);
  assert.deepEqual(fresh.rows.map(r => r.name), EXPECTED);
  for (const r of fresh.rows) assert.ok(STATUS.includes(r.status), `${r.name}: ${r.status}`);
  assert.equal(Object.values(fresh.counts).reduce((a, b) => a + b, 0), 50);
  assert.deepEqual(fresh.counts, fresh.rows.reduce((o, r) => { o[r.status] = (o[r.status] || 0) + 1; return o; }, {}));
});

test('every packed row hashes a REAL verified rp2040 pack with the core flagsHash', () => {
  const packed = fresh.rows.filter(r => r.status === 'packed');
  assert.ok(packed.length >= 1, 'at least the real Wire pack must be packed');
  for (const row of packed) {
    const e = row.evidence;
    assert.ok(fs.existsSync(e.pack), `${row.name}: missing ${e.pack}`);
    const bytes = fs.readFileSync(e.pack);
    assert.match(e.sha256, /^[0-9a-f]{64}$/);
    assert.equal(e.sha256, crypto.createHash('sha256').update(bytes).digest('hex'), `${row.name}: sha256 is not the file's real hash`);
    assert.equal(e.bytes, bytes.length, `${row.name}: byte count mismatch`);
    assert.equal(e.flagsHash, fresh.flagsHash, `${row.name}: flagsHash mismatch`);
    const v = verifyPackFile(e.pack, { expectedFlagsHash: fresh.flagsHash });
    assert.equal(v.ok, true, `${row.name}: ${v.errors.join('; ')}`);
    assert.equal(v.meta.name, row.name, `${row.name}: pack name mismatch`);
    assert.equal(v.meta.kind, 'lib');
    const stored = list({ root: DEFAULT_STORE }).find(s => s.sha256 === e.sha256);
    assert.ok(stored, `${row.name}: pack not prewarmed into the store`);
    assert.equal(stored.verified, true);
  }
});

test('non-packed rows never claim a pack or a hash', () => {
  for (const row of fresh.rows.filter(r => r.status !== 'packed')) {
    assert.equal(row.evidence.pack, undefined);
    assert.equal(row.evidence.sha256, undefined);
    if (row.status === 'installable-not-packed') {
      assert.ok(['library-manager-index', 'installed-core', 'installed-user'].includes(row.evidence.source),
        `${row.name}: missing installability source`);
    } else {
      assert.ok(row.evidence.reason, `${row.name}: missing not-applicable reason`);
    }
  }
});

test('offline store verify passes and prewarmed entries match packed rows', () => {
  const v = verify({ root: DEFAULT_STORE });
  assert.equal(v.ok, true, v.errors.join('; '));
  const packedRows = fresh.rows.filter(r => r.status === 'packed').length;
  assert.ok(v.count >= packedRows, `store has ${v.count} entries, expected at least ${packedRows} packed rows (extra packs from big firmware are allowed)`);
});

test('committed report matches a fresh derivation', () => {
  assert.ok(fs.existsSync(REPORT), `missing ${REPORT}`);
  const saved = JSON.parse(fs.readFileSync(REPORT, 'utf8'));
  assert.deepEqual(saved.counts, fresh.counts);
  assert.deepEqual(saved.rows.map(r => [r.rank, r.name, r.status]),
    fresh.rows.map(r => [r.rank, r.name, r.status]));
  assert.equal(saved.flagsHash, fresh.flagsHash);
  assert.equal(saved.store.verified, true);
});

console.log(`\n${passed} tests passed; top50=${TOP50}; counts=${JSON.stringify(fresh.counts)} (no L2, no fabricated packs)`);
if (process.exitCode) process.exit(process.exitCode);
