#!/usr/bin/env node
// PACKSPEC §5.1 disposition for packed rows that ship compilable sources
// but zero objects and cannot be harvested under the board's core flags:
//   * ESP32 WiFi101 (x4): genuine compile failure on arduino-esp32 3.3.10
//     (close() declaration conflicts with the bundled newlib headers).
//   * RP2040 Adafruit_TinyUSB_Arduino ext (x5): requires the
//     usbstack=tinyusb board option; the core packs' flagsHash is harvested
//     with the default picosdk USB stack, so objects built under the
//     TinyUSB option would not match the declared ABI flags.
// Both become installable-not-packed with the exact named reason.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];
const recount = (rows) => { const o = Object.fromEntries(STATUSES.map(s => [s, 0])); for (const r of rows) o[r.status] = (o[r.status] ?? 0) + 1; return o; };
const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');

const JOBS = [
  { family: 'esp32', name: 'WiFi101', section: 'rows',
    reason: 'Named build failure: WiFi101 does not compile for this board with arduino-esp32 3.3.10 headers (close() declaration conflicts with <unistd.h> from the bundled newlib); the previous pack shipped sources with zero objects and could not link.' },
  { family: 'rp2040', name: 'Adafruit_TinyUSB_Arduino', section: 'extensions',
    reason: 'Named build failure: Adafruit_TinyUSB_Arduino requires the usbstack=tinyusb board option (#error "TinyUSB is not selected" under the default stack); the core pack flagsHash is harvested with the default picosdk USB stack, so TinyUSB-option objects would not match the declared ABI flags. The previous pack shipped sources with zero objects.' },
];
const reg = readJSON(path.join(ROOT, 'data/fqbns.json'));
let changed = 0;
for (const b of reg.fqbns) {
  const job = JOBS.find(j => j.family === b.family);
  if (!job) continue;
  const mfPath = path.join(ROOT, b.libraryManifest);
  const mf = readJSON(mfPath);
  let dirty = false;
  for (const r of mf[job.section] || []) {
    if (r.name !== job.name || r.status !== 'packed') continue;
    const objs = r.pack?.objects ?? r.pack?.objectCount;
    if (objs !== 0) continue;
    r.status = 'installable-not-packed';
    r.pack = null;
    r.reason = job.reason;
    dirty = true; changed++;
    console.log(`${b.fqbn} ${job.name}: packed(obj0) -> installable-not-packed`);
  }
  if (dirty) { mf.counts = recount(mf.rows); mf.extensionCounts = recount(mf.extensions || []); writeJSON(mfPath, mf); }
}
reg.totalPackedRows = 0; reg.totalExtensionRows = 0;
for (const e of reg.fqbns) {
  const mf = readJSON(path.join(ROOT, e.libraryManifest));
  reg.totalPackedRows += recount(mf.rows).packed;
  reg.totalExtensionRows += (mf.extensions || []).length;
  e.libraryManifestCounts = recount(mf.rows);
  e.libraryManifestExtensionCounts = recount(mf.extensions || []);
  e.libraryManifestTotalRows = mf.rows.length + (mf.extensions || []).length;
}
writeJSON(path.join(ROOT, 'data/fqbns.json'), reg);
console.log(`done: ${changed} rows marked; totalPackedRows=${reg.totalPackedRows}`);
