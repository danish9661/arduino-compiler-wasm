#!/usr/bin/env node
// PACKSPEC §1.5: the canonical top-100 "WiFi 1.2.7" rows on ESP32 and RP2040
// pack the WiFiNINA SPI-shield driver (library.properties name=WiFi, no
// mode()/WIFI_STA API), shadowing the real core-bundled WiFi packed as
// extension rows. Mark the canonical rows not-applicable-to-family with a
// named reason so resolution falls through to the real core WiFi:
//   - ESP32 x4:        ext WiFi 3.3.10 (packed)
//   - RP2040 W x2:     ext WiFi 6.0.0 (packed, CYW43)
//   - RP2040 riscv:    ext WiFi 1.0.0 (packed core build)
//   - RP2040 pico/pico2: no CYW43 hardware; ext WiFi already named
//     not-applicable, and the separate canonical WiFiNINA row remains the
//     SPI-shield library.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];
const recount = (rows) => { const o = Object.fromEntries(STATUSES.map(s => [s, 0])); for (const r of rows) o[r.status] = (o[r.status] ?? 0) + 1; return o; };
const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');

const reg = readJSON(path.join(ROOT, 'data/fqbns.json'));
let changed = 0;
for (const b of reg.fqbns) {
  if (!['esp32', 'rp2040'].includes(b.family)) continue;
  const mfPath = path.join(ROOT, b.libraryManifest);
  const mf = readJSON(mfPath);
  const extWiFi = (mf.extensions || []).find(r => r.name === 'WiFi');
  const row = mf.rows.find(r => r.name === 'WiFi');
  // Packed 1.2.7 (ESP32, pico, pico2) or repair-demoted installable rows
  // whose collision reason names the WiFi 1.2.7 NINA pack (W boards, riscv).
  const isImpostor = row && ((row.status === 'packed' && String(row.pack?.version) === '1.2.7')
    || (row.status === 'installable-not-packed' && /WiFi.*1\.2\.7|header collision/.test(row.reason || '') && /WiFi/.test(row.name)));
  if (!isImpostor) continue;
  const extDesc = extWiFi?.status === 'packed'
    ? `the packed core-bundled WiFi extension row (WiFi ${extWiFi.pack.version})`
    : `<no packed core WiFi on this board>`;
  row.status = 'not-applicable-to-family';
  row.pack = null;
  row.reason = `Canonical WiFi 1.2.7 packs the WiFiNINA SPI-shield driver (name=WiFi, no mode()/WIFI_STA API), not this board's native WiFi. Marked not-applicable-to-family so resolution falls through to ${extDesc}. The WiFiNINA canonical row remains available for SPI-shield boards.`;
  mf.counts = recount(mf.rows);
  writeJSON(mfPath, mf);
  b.libraryManifestCounts = mf.counts;
  changed++;
  console.log(`${b.fqbn}: canonical WiFi 1.2.7 -> not-applicable-to-family (ext: ${extWiFi?.status}/${extWiFi?.pack?.version})`);
}
reg.totalPackedRows = 0;
reg.totalExtensionRows = 0;
for (const e of reg.fqbns) {
  const mf = readJSON(path.join(ROOT, e.libraryManifest));
  reg.totalPackedRows += recount(mf.rows).packed;
  reg.totalExtensionRows += (mf.extensions || []).length;
  e.libraryManifestExtensionCounts = recount(mf.extensions || []);
  e.libraryManifestTotalRows = mf.rows.length + (mf.extensions || []).length;
}
writeJSON(path.join(ROOT, 'data/fqbns.json'), reg);
console.log(`done: ${changed} rows marked; totalPackedRows=${reg.totalPackedRows} totalExtensionRows=${reg.totalExtensionRows}`);
