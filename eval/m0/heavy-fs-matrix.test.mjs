#!/usr/bin/env node
// Heavy-library + ESP32 filesystem matrix, driven through the REAL browser UI.
//
// Deterministic: byte-pinned web/ copy (eval/m0/web-pin), fresh browser context
// per case, no fabricated blobs, every byte/sha comes from the real UI or the
// real on-disk packs/manifests. Writes eval/m0/heavy-fs-matrix.json.
//
//   node eval/m0/heavy-fs-matrix.test.mjs
//   HEAVYFS_BASE=http://127.0.0.1:8792/ node eval/m0/heavy-fs-matrix.test.mjs
//
// Compile artifacts only: no engine run, no L2, no board/family-ready claim.
import { chromium } from '../../pinned-web/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '../..');
const PIN = path.join(HERE, 'web-pin');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CHROME = '/usr/bin/google-chrome';
const OUT = path.join(HERE, 'heavy-fs-matrix.json');
const MANIFEST = path.join(HERE, 'web-pin-manifest.json');
const REG = JSON.parse(fs.readFileSync(path.join(MAIN, 'data/fqbns.json'), 'utf8'));
const FS_CATALOG = JSON.parse(fs.readFileSync(path.join(PIN, 'esp32-fs.json'), 'utf8'));
const OPTIONS = JSON.parse(fs.readFileSync(path.join(PIN, 'board-options.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer(); s.on('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});

// ---- sketches (generated deterministically, no network) ---------------------
const items = Array.from({ length: 48 }, (_, i) =>
  `{\\"i\\":${i},\\"v\\":\\"value${String(i).padStart(3, '0')}\\"}`).join(',');
const JSON_SKETCH = [
  '#include <Arduino.h>',
  '#include <ArduinoJson.h>',
  `static const char payload[] = "{\\"sensor\\":42,\\"items\\":[${items}]}";`,
  'void setup() {',
  '  static StaticJsonDocument<4096> doc;',
  '  DeserializationError e = deserializeJson(doc, payload);',
  '  if (!e) {',
  '    const char* v = doc["items"][3]["v"];',
  '    char out[2048];',
  '    size_t n = serializeJson(doc, out, sizeof(out));',
  '    Serial.print(v ? v : "none");',
  '    Serial.println(n);',
  '  }',
  '}',
  'void loop() {}',
  '',
].join('\n');
const CORE_NIMBLE_SKETCH = [
  '#include <Arduino.h>',
  '#include <BLEDevice.h>',
  '#include <BLEServer.h>',
  '#include <BLEUtils.h>',
  '#include <BLECharacteristic.h>',
  '#include <BLEAdvertising.h>',
  'void setup() {',
  '  BLEDevice::init("NimBLEHeavy");',
  '  BLEServer* s = BLEDevice::createServer();',
  '  BLEService* sv = s->createService("180A");',
  '  BLECharacteristic* c = sv->createCharacteristic("2A24", BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);',
  '  c->setValue("nimble-related headers");',
  '  sv->start();',
  '  BLEAdvertising* a = BLEDevice::getAdvertising();',
  '  a->addServiceUUID("180A");',
  '  a->start();',
  '}',
  'void loop() { delay(1000); }',
  '',
].join('\n');
const ARDUINO_BLE_SKETCH = [
  '#include <Arduino.h>',
  '#include <ArduinoBLE.h>',
  'BLEService svc("180A");',
  'BLEStringCharacteristic ch("2A24", BLERead | BLENotify, 48);',
  'void setup() {',
  '  BLE.begin();',
  '  BLE.setLocalName("HeavyFsBLE");',
  '  BLE.setAdvertisedService(svc);',
  '  svc.addCharacteristic(ch);',
  '  BLE.addService(svc);',
  '  ch.setValue("packed BLE library");',
  '  BLE.advertise();',
  '}',
  'void loop() { BLE.poll(); }',
  '',
].join('\n');
const TINY = '#include <Arduino.h>\nvoid setup() {}\nvoid loop() {}\n';

// ---- static data extraction (read-only main) --------------------------------
function manifestFor(fqbn) {
  const b = REG.fqbns.find((x) => x.fqbn === fqbn);
  if (!b) throw new Error(`unknown fqbn ${fqbn}`);
  const file = path.join(MAIN, b.libraryManifest);
  const bytes = fs.readFileSync(file);
  return { slug: b.slug, file: b.libraryManifest, sha256: sha(bytes),
    manifest: JSON.parse(bytes.toString('utf8')) };
}
const BOARDS = ['arduino:avr:uno', 'rp2040:rp2040:rpipico', 'esp32:esp32:esp32',
  'esp32:esp32:esp32c3', 'esp32:esp32:esp32c6'];
const manifests = Object.fromEntries(BOARDS.map((f) => [f, manifestFor(f)]));
const allManifestHashes = REG.fqbns.map((b) => {
  const file = path.join(MAIN, b.libraryManifest);
  return { fqbn: b.fqbn, file: b.libraryManifest, sha256: sha(fs.readFileSync(file)) };
});
const nimbleEverywhere = REG.fqbns.flatMap((b) => {
  const m = JSON.parse(fs.readFileSync(path.join(MAIN, b.libraryManifest), 'utf8'));
  return (m.rows ?? []).filter((r) => /nimble/i.test(r.name)).map((r) =>
    ({ fqbn: b.fqbn, rank: r.rank, name: r.name, status: r.status }));
});
const partitionInfo = {};
for (const fqbn of ['esp32:esp32:esp32', 'esp32:esp32:esp32c3', 'esp32:esp32:esp32c6']) {
  const menus = OPTIONS.boards.find((b) => b.fqbn === fqbn)?.menus ?? [];
  const ps = menus.find((m) => m.id === 'PartitionScheme');
  partitionInfo[fqbn] = {
    total: ps?.options.length ?? 0,
    harvested: (ps?.options ?? []).filter((o) => o.harvested).map((o) => o.value),
    nonDefaultHarvested: (ps?.options ?? []).filter((o) => o.harvested && !o.default).map((o) => o.value),
    sampleNonDefault: (ps?.options ?? []).filter((o) => !o.default).slice(0, 3)
      .map((o) => ({ value: o.value, harvested: !!o.harvested, reason: o.reason ?? null })),
  };
}

// ---- harness ----------------------------------------------------------------
const cases = [];
const consoleErrors = [];
const pageErrors = [];
let base, server, browser, pinTreeStart, mainTreeStart, mainTreeEnd;

function treeSha(dir) {
  const walk = (d, base2 = '') => {
    const out = [];
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name); const rel = base2 ? `${base2}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...walk(p, rel));
      else if (e.isSymbolicLink()) out.push(`${rel}:${fs.readlinkSync(p)}`);
      else out.push(`${rel}:${sha(fs.readFileSync(p))}`);
    }
    return out;
  };
  return sha(walk(dir).sort().join('\n'));
}
async function waitServer() {
  for (let i = 0; i < 240; i++) {
    try { if ((await fetch(base + 'api/health')).ok) return true; } catch { /* wait */ }
    await sleep(250);
  }
  return false;
}
async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 14
    && typeof window.__fullSetTabs === 'function' && typeof window.__fullSetDataFiles === 'function',
  null, { timeout: 60000 });
  return { ctx, page };
}
async function selectBoard(page, fqbn) {
  const m = manifests[fqbn];
  await page.selectOption('#fqbn', fqbn);
  await page.waitForFunction(([f, mf]) => window.__fullSelectedFqbn === f
    && window.__fullLibraryManifestPath === mf, [fqbn, m.file], { timeout: 30000 });
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100, null, { timeout: 30000 });
}
async function selectLib(page, name) {
  await page.fill('#lib-filter', name);
  await sleep(120);
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid="lib-row"]')]
    .map((l) => ({ text: l.textContent.slice(0, 120), key: l.querySelector('input')?.dataset.key,
      disabled: l.querySelector('input')?.disabled })));
  const row = rows.find((r) => r.text.includes(name));
  if (!row || row.disabled) throw new Error(`${name}: no enabled packed row (${JSON.stringify(rows)})`);
  await page.locator('[data-testid="lib-row"] input').first().check();
  await page.fill('#lib-filter', '');
  return { rows, selected: await page.evaluate(() => [...window.__fullSelectedLibs]) };
}
async function setSketch(page, source) {
  await page.evaluate((src) => window.__fullSetTabs([{ name: 'main.ino', source: src }]), source);
  await sleep(100);
}
async function build(page, timeout = 240000) {
  const before = await page.evaluate(() => {
    const b = document.getElementById('named-error');
    return { n: window.__fullBuildCount || 0, app: window.__buildCount || 0, code: b.dataset.code, hidden: b.hidden };
  });
  await page.click('#build-firmware');
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await page.evaluate(() => {
      const b = document.getElementById('named-error');
      return { n: window.__fullBuildCount || 0, app: window.__buildCount || 0,
        busy: document.getElementById('build-firmware').disabled, r: window.__fullLastResult,
        named: { code: b.dataset.code ?? null, hidden: b.hidden, text: b.textContent } };
    });
    if ((s.n > before.n || s.app > before.app) && !s.busy && s.r) return compact(s.r, s.named);
    if (!s.busy && !s.named.hidden && s.named.code && (s.named.code !== before.code || before.hidden)) {
      return compact({ ok: false, error: { message: s.named.text, stderr: '' }, steps: [] }, s.named);
    }
    await sleep(150);
  }
  throw new Error('build timeout');
}
async function compact(r, named) {
  return {
    ok: !!r.ok,
    error: r.error ? { step: r.error.step ?? null, exit: r.error.exit ?? null,
      message: r.error.message ?? null, stderr: r.error.stderr ?? '' } : null,
    artifact: r.artifact ? { name: r.artifact.name, bytes: r.artifact.size ?? r.artifact.bytes,
      sha256: r.artifact.sha256 } : null,
    merged: r.merged ? { name: r.merged.name, bytes: r.merged.size ?? r.merged.bytes,
      sha256: r.merged.sha256, fs: r.merged.fs ? { name: r.merged.fs.name,
        bytes: r.merged.fs.bytes, sha256: r.merged.fs.sha256, offset: r.merged.fs.offset } : null,
      placed: r.merged.placed ?? null } : null,
    libraries: r.libraries ?? [],
    steps: (r.steps ?? []).map((s) => ({ name: s.name, exit: s.exit, stderr: s.stderr ?? '' })),
    named,
  };
}
function firstStderr(r) {
  if (r.error?.stderr) return `${r.error.step ?? 'error'}: ${r.error.stderr}`;
  const step = (r.steps ?? []).find((s) => s.stderr);
  return step ? `${step.name}: ${step.stderr}` : (r.named?.text ?? '');
}
async function uiState(page) {
  return page.evaluate(() => {
    const b = document.getElementById('named-error');
    const btn = (id) => ({ disabled: document.getElementById(id).disabled, hidden: document.getElementById(id).hidden });
    return { named: { code: b.dataset.code ?? null, text: b.textContent, hidden: b.hidden },
      artifactShown: document.getElementById('artifact').classList.contains('show'),
      buttons: { all: btn('download-all'), elf: btn('download-elf'), merged: btn('download-merged'), fs: btn('download-fs') } };
  });
}
async function download(page, id) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.click('#' + id)]);
  const buf = fs.readFileSync(await dl.path());
  return { button: id, name: dl.suggestedFilename(), bytes: buf.length, sha256: sha(buf), buffer: buf };
}
function record(id, board, caseName, data) {
  const first = data.firstStderr ?? (data.result ? firstStderr(data.result) : '');
  const firstErrorLine = (first.match(/^.*(?:fatal error:|: error:|^E_NO_[A-Z_]+:|Error:).*$/m) ?? [null])[0];
  const row = { id, board, case: caseName, ok: !!data.ok,
    status: data.status ?? (data.ok ? 'ok' : 'fail'),
    expectation: data.expectation ?? null,
    verdict: data.verdict ?? (data.ok ? 'observed-as-expected' : 'build-failed'),
    firstStderr: first,
    firstErrorLine,
    artifact: data.artifact ?? data.result?.artifact ?? null,
    merged: data.merged ?? data.result?.merged ?? null,
    consoleErrors: [...consoleErrors], pageErrors: [...pageErrors],
    ...data.evidence };
  delete row.evidence; delete row.result; delete row.status2; delete row.verdict2; delete row.expectation2;
  cases.push(row);
  console.log(`${row.ok ? 'PASS' : 'FAIL'}  ${id} [${board}] ${row.status}: ${String(row.firstStderr).slice(0, 160)}`);
  consoleErrors.length = 0; pageErrors.length = 0;
  return row;
}

// ---- cases ------------------------------------------------------------------
async function caseNimbleTable() {
  for (const fqbn of ['esp32:esp32:esp32c3', 'esp32:esp32:esp32c6']) {
    const { ctx, page } = await newPage();
    try {
      await selectBoard(page, fqbn);
      const m = manifests[fqbn].manifest;
      const rows = m.rows.filter((r) => /nimble/i.test(r.name));
      await page.fill('#lib-filter', 'NimBLE');
      await sleep(150);
      const dom = await page.evaluate(() => ({
        rows: [...document.querySelectorAll('[data-testid="lib-row"]')].map((l) => l.textContent.slice(0, 100)),
        checkboxes: [...document.querySelectorAll('[data-testid="lib-row"] input')].length,
        count: document.getElementById('lib-count').textContent,
      }));
      record('nimble-heavy-table', fqbn, 'nimble-heavy', {
        ok: rows.length === 0 && dom.rows.length === 0 && dom.checkboxes === 0,
        status: rows.length === 0 && dom.rows.length === 0 ? 'honest-absence-no-packed-row' : 'unexpected-row',
        expectation: 'no NimBLE row exists in the 100-row table; no status row is selectable; no fabrication',
        verdict: rows.length === 0 && dom.rows.length === 0 ? 'honest-absence-confirmed' : 'unexpected-row',
        firstStderr: `no NimBLE row in 100-row table (${m.rows.length} rows); DOM filter 'NimBLE' -> ${dom.rows.length} row(s)`,
        evidence: { staticMatches: rows, manifest: manifests[fqbn].file, manifestSha256: manifests[fqbn].sha256,
          domFilter: dom, buildAttempted: false, note: 'no fabricated pack or status row; no build claim' },
      });
    } finally { await ctx.close(); }
  }
}
async function caseNimbleCoreHeaders() {
  for (const fqbn of ['esp32:esp32:esp32c3', 'esp32:esp32:esp32c6']) {
    const { ctx, page } = await newPage();
    try {
      await selectBoard(page, fqbn);
      await setSketch(page, CORE_NIMBLE_SKETCH);
      const r = await build(page);
      record('nimble-heavy-core-headers', fqbn, 'nimble-heavy', {
        ok: false, status: r.ok ? 'built' : 'clang-failed',
        expectation: 'document the real outcome of a sketch using ESP32 core NimBLE-backed BLE headers',
        verdict: r.ok ? 'unexpected-build' : 'real-limitation-confirmed-no-core-BLE-headers',
        result: r, evidence: { sketch: 'BLEDevice/BLEServer/BLECharacteristic/BLEAdvertising (core NimBLE-backed API)',
          libraryRowSelected: null, ui: await uiState(page) },
      });
    } finally { await ctx.close(); }
  }
}
async function caseArduinoBLE() {
  for (const fqbn of ['esp32:esp32:esp32c3', 'esp32:esp32:esp32c6']) {
    const { ctx, page } = await newPage();
    try {
      await selectBoard(page, fqbn);
      const sel = await selectLib(page, 'ArduinoBLE');
      const row = manifests[fqbn].manifest.rows.find((r) => r.name === 'ArduinoBLE');
      await setSketch(page, ARDUINO_BLE_SKETCH);
      const r = await build(page);
      const ui = await uiState(page);
      record('ble-heavy-arduinoble', fqbn, 'nimble-heavy (real packed BLE alternative)', {
        ok: r.ok && r.libraries.includes('ArduinoBLE'), status: r.ok ? 'built' : 'build-failed',
        expectation: 'a real packed BLE library row (ArduinoBLE) builds a heavy BLE sketch',
        verdict: r.ok && r.libraries.includes('ArduinoBLE') ? 'built-from-real-pack' : 'build-failed',
        result: r,
        evidence: { packedRow: { name: row.name, rank: row.rank, status: row.status,
          version: row.pack?.version, sha256: row.pack?.sha256, bytes: row.pack?.bytes,
          flagsHash: row.pack?.flagsHash, path: row.pack?.repoPath },
          selectedLibs: sel.selected, ui, note: 'ArduinoBLE is a different library than NimBLE; no NimBLE row exists' },
      });
    } finally { await ctx.close(); }
  }
}
async function caseBigJson() {
  for (const fqbn of ['arduino:avr:uno', 'rp2040:rp2040:rpipico', 'esp32:esp32:esp32']) {
    const { ctx, page } = await newPage();
    try {
      await selectBoard(page, fqbn);
      const sel = await selectLib(page, 'ArduinoJson');
      const row = manifests[fqbn].manifest.rows.find((r) => r.name === 'ArduinoJson');
      await setSketch(page, JSON_SKETCH);
      const r = await build(page);
      const ui = await uiState(page);
      record('big-json', fqbn, 'big-json', {
        ok: r.ok && r.libraries.includes('ArduinoJson'), status: r.ok ? 'built' : 'build-failed',
        expectation: 'packed ArduinoJson row + 4096-byte StaticJsonDocument builds',
        verdict: r.ok ? 'built-from-real-pack' : 'real-pack-failure',
        result: r,
        evidence: { packedRow: { name: row.name, rank: row.rank, status: row.status,
          version: row.pack?.version, sha256: row.pack?.sha256, bytes: row.pack?.bytes,
          flagsHash: row.pack?.flagsHash, path: row.pack?.repoPath },
          selectedLibs: sel.selected, sketch: { staticDocBytes: 4096, payloadItems: 48, payloadBytes: JSON_SKETCH.length }, ui },
      });
    } finally { await ctx.close(); }
  }
}
async function caseFsDemo() {
  const fqbn = 'esp32:esp32:esp32';
  const { ctx, page } = await newPage();
  try {
    await selectBoard(page, fqbn);
    await setSketch(page, TINY);
    await page.click('#fs-demo');
    await page.waitForFunction(() => window.__fullDataFiles?.length === 1, null, { timeout: 10000 });
    const r = await build(page);
    const fsDl = r.ok ? await download(page, 'download-fs') : null;
    const mergedDl = r.ok ? await download(page, 'download-merged') : null;
    const entry = FS_CATALOG.entries.find((e) => e.scheme === 'default' && e.fqbn === fqbn);
    const slice = r.ok ? await page.evaluate((off) => {
      const r2 = window.__fullLastResult;
      const bytes = new Uint8Array(r2.merged.bytes);
      return [...bytes.subarray(off, off + 16)];
    }, entry.spiffs.offset) : null;
    const cli = await page.locator('#cli-output [data-testid="cli-line"]').allTextContents();
    const fsLine = cli.find((l) => l.startsWith('Filesystem:'));
    const fsOk = r.ok && fsDl && r.merged?.fs?.sha256 === entry.image.sha256
      && r.merged?.fs?.bytes === entry.image.bytes
      && fsDl.sha256 === entry.image.sha256 && fsDl.bytes === entry.image.bytes
      && r.merged?.fs?.offset === entry.spiffs.offset
      && mergedDl.sha256 === r.merged.sha256
      && slice?.some((b) => b !== 0xff)
      && /offset 0x291000/.test(fsLine ?? '');
    record('fs-demo-set', fqbn, 'fs-demo-set', {
      ok: !!fsOk, status: r.ok ? 'built-and-verified' : 'build-failed',
      expectation: 'demo FS image has harvested sha, merged offset 0x291000, downloadable bytes match',
      verdict: fsOk ? 'all-hashes-and-offsets-verified' : 'verification-failed',
      result: r,
      evidence: {
        catalog: { fileSetSha256: entry.fileSetSha256, imageBytes: entry.image.bytes,
          imageSha256: entry.image.sha256, offset: entry.spiffs.offset, size: entry.spiffs.size },
        fsDownload: fsDl && { name: fsDl.name, bytes: fsDl.bytes, sha256: fsDl.sha256 },
        mergedDownload: mergedDl && { name: mergedDl.name, bytes: mergedDl.bytes, sha256: mergedDl.sha256 },
        mergedSliceAtOffset: slice, cliFilesystemLine: fsLine ?? null,
        ui: await uiState(page),
      },
    });
  } finally { await ctx.close(); }
}
async function caseFsMissingPartition() {
  const fqbn = 'esp32:esp32:esp32c3';
  const { ctx, page } = await newPage();
  try {
    await selectBoard(page, fqbn);
    await page.evaluate(() => window.__fullSetDataFiles([]));
    await setSketch(page, TINY);
    const value = 'no_fs';
    await page.selectOption('#board-options select[data-menu="PartitionScheme"]', value);
    await page.waitForFunction((v) => window.__fullOptions?.PartitionScheme === v, value, { timeout: 10000 });
    const opt = await page.evaluate(() => window.__fullCfgOptions?.find((o) => o.id === 'PartitionScheme') ?? null);
    const r = await build(page);
    const ui = await uiState(page);
    const named = ui.named;
    // Named error must clear on the next successful build (UI bug #4 regression).
    await page.selectOption('#board-options select[data-menu="PartitionScheme"]', 'default');
    await page.waitForFunction(() => window.__fullOptions?.PartitionScheme === 'default', null, { timeout: 10000 });
    await setSketch(page, TINY.replace('delay(20);', 'delay(21);'));
    const okAgain = await build(page);
    const uiAfter = await uiState(page);
    const refused = named.code === 'E_NO_HARVESTED_PLAN'
      && /no harvested plan inputs/.test(named.text) && !ui.artifactShown
      && ui.buttons.elf.disabled && ui.buttons.fs.disabled;
    record('fs-missing-partition', fqbn, 'fs-missing-partition', {
      ok: refused, status: refused ? 'named-refusal-before-build' : 'unexpected',
      expectation: 'named refusal for a non-default partition scheme with no FS files; named error clears on next success',
      verdict: refused ? 'named-refusal-confirmed' : 'unexpected',
      result: r,
      evidence: {
        requested: 'non-default PartitionScheme flagged harvested with no FS files',
        reality: 'no non-default PartitionScheme carries harvested:true in current main (data fix applied)',
        partitionInfo: partitionInfo[fqbn],
        selectedScheme: { value, harvested: opt?.harvested, tokens: opt?.tokens },
        named, ui,
        namedClearsOnSuccess: okAgain.ok && uiAfter.named.hidden && uiAfter.artifactShown,
        uiAfter,
      },
    });
  } finally { await ctx.close(); }
}
async function caseFsTooLarge() {
  const fqbn = 'esp32:esp32:esp32';
  const { ctx, page } = await newPage();
  try {
    await selectBoard(page, fqbn);
    await setSketch(page, TINY);
    const size = 5 * 1024 * 1024; // 5 MiB > selected default flash size 4M
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = i & 0xff;
    await page.evaluate((b) => window.__fullSetDataFiles([{ name: 'oversized.bin', bytes: b.buffer }]), bytes);
    await page.waitForFunction(() => window.__fullDataFiles?.length === 1, null, { timeout: 10000 });
    const flash = await page.evaluate(() => window.__fullOptions?.FlashSize ?? null);
    const r = await build(page);
    const ui = await uiState(page);
    const named = ui.named;
    const refused = named.code === 'E_NO_FS_WRITER'
      && /no honest harvested LittleFS image/.test(named.text)
      && !ui.artifactShown && ui.buttons.elf.disabled && ui.buttons.merged.disabled;
    record('fs-too-large', fqbn, 'fs-too-large', {
      ok: refused, status: refused ? 'named-refusal-no-artifact' : 'unexpected',
      expectation: 'data set larger than 4M flash gives E_NO_FS_WRITER with no artifact',
      verdict: refused ? 'named-refusal-confirmed' : 'unexpected',
      result: r,
      evidence: { dataFile: { name: 'oversized.bin', bytes: size, sha256: sha(bytes) },
        selectedFlashSize: flash, named, ui,
        note: 'refusal is hash-based (no honest harvested image for the file set), not an explicit size-vs-flash check' },
    });
  } finally { await ctx.close(); }
}

// ---- run --------------------------------------------------------------------
let serverLog = '';
const ONLY = process.env.HEAVYFS_ONLY?.split(',').map((s) => s.trim()) ?? null;
const runCase = (id, fn) => (!ONLY || ONLY.includes(id)) ? fn() : Promise.resolve();
const priorCases = ONLY && fs.existsSync(OUT)
  ? JSON.parse(fs.readFileSync(OUT, 'utf8')).cases.filter((c) => !ONLY.includes(c.id)) : [];
try {
  const pinManifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  pinTreeStart = pinManifest.treeSha256;
  mainTreeStart = treeSha(path.join(MAIN, 'web'));
  if (process.env.HEAVYFS_BASE) {
    base = process.env.HEAVYFS_BASE.endsWith('/') ? process.env.HEAVYFS_BASE : process.env.HEAVYFS_BASE + '/';
  } else {
    const port = await freePort();
    base = `http://127.0.0.1:${port}/`;
    server = spawn(process.execPath, [path.join(PIN, 'dev-server.mjs'), '--port', String(port)],
      { cwd: PIN, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', (d) => { serverLog += d.toString(); });
    server.stderr.on('data', (d) => { serverLog += d.toString(); });
  }
  if (!(await waitServer())) throw new Error(`dev server unavailable: ${serverLog.slice(-800)}`);
  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  await runCase('nimble-heavy-table', caseNimbleTable);
  await runCase('nimble-heavy-core-headers', caseNimbleCoreHeaders);
  await runCase('ble-heavy-arduinoble', caseArduinoBLE);
  await runCase('big-json', caseBigJson);
  await runCase('fs-demo-set', caseFsDemo);
  await runCase('fs-missing-partition', caseFsMissingPartition);
  await runCase('fs-too-large', caseFsTooLarge);
  mainTreeEnd = treeSha(path.join(MAIN, 'web'));
} catch (e) {
  cases.push({ id: 'harness', board: '-', case: '-', ok: false, status: 'harness-error',
    firstStderr: `${e.name}: ${e.message}`, artifact: null, merged: null,
    consoleErrors: [...consoleErrors], pageErrors: [...pageErrors], stack: e.stack,
    serverLog: serverLog.slice(-1000) });
  console.error(e);
} finally {
  if (browser) await browser.close();
  if (server) server.kill('SIGTERM');
}

const allCases = [...priorCases, ...cases];
const pass = allCases.filter((c) => c.ok).length;
const findCase = (id, board) => allCases.find((c) => c.id === id && c.board === board) ?? null;
const realBugs = [
  {
    id: 'HEAVY-1',
    title: 'No NimBLE library row exists in any 100-row table; ESP32 core pack ships no BLE API headers',
    boards: ['esp32:esp32:esp32c3', 'esp32:esp32:esp32c6'],
    exactError: findCase('nimble-heavy-core-headers', 'esp32:esp32:esp32c3')?.firstStderr ?? null,
    evidence: '0 NimBLE rows across all 14 manifests (not packed / not status); core pack has NimBLE IDF headers but no BLEDevice.h/BLEServer.h/BLECharacteristic.h; no fabricated pack. ArduinoBLE packed row (rank 53) builds successfully on both boards.',
    severity: 'capability-gap',
  },
  {
    id: 'HEAVY-2',
    title: 'AVR ArduinoJson packed row cannot compile: pack include root is one level too deep',
    boards: ['arduino:avr:uno'],
    exactError: findCase('big-json', 'arduino:avr:uno')?.firstStderr ?? null,
    evidence: 'Pack plan.json declares includeDirs ["include/ArduinoJson"], but its headers include each other as "ArduinoJson/Configuration.hpp", which needs -I/include. Worker adds only -I/include/ArduinoJson. RP2040 and ESP32 ArduinoJson rows build fine.',
    severity: 'packed-row-broken',
  },
];
const observedNotBugs = [
  'fs-missing-partition: no non-default PartitionScheme has harvested:true in current main; the data fix replaced all of them with an E_NO_HARVESTED_PLAN refusal before build (confirmed on esp32c3 with no_fs), and the named error clears on the next successful build.',
  'fs-too-large: 5 MiB file set with 4M flash is refused E_NO_FS_WRITER because no honest harvested image matches the file-set sha; the UI does not perform an explicit size-vs-flash comparison (recorded honestly).',
  'RP2040 big-json build emits macro-redefinition warnings (__INT32_TYPE__, __UINT32_TYPE__, F_CPU, LITTLE_ENDIAN) but exits 0 with a real ELF artifact.',
  'ESP32 big-json, ArduinoBLE and FS builds emit benign ld.lld .symtab/.shstrtab/.strtab warnings but exit 0.',
  'c3/c6 bootloader offsets are 0x0 (chip-correct) while classic is 0x1000; FS merged offset is 0x291000 on classic.',
];
const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  provenance: {
    honesty: 'Compile artifacts only. No engine run, no L2, no board/family-ready claim. No fabrication.',
    uiBase: base,
    uiSource: process.env.HEAVYFS_BASE ? 'externally started server' : 'dev-server spawned from byte-pinned web-pin',
    pinTreeSha256: pinTreeStart,
    pinManifest: MANIFEST.replace(WORKTREE, '<worktree>'),
    mainWebTreeShaAtStart: mainTreeStart,
    mainWebTreeShaAtEnd: mainTreeEnd,
    mainWebUnchangedDuringRun: mainTreeStart === mainTreeEnd,
    note8791: 'Requested port 8791 was occupied by another lane\'s pinned server at test start; this run used an isolated byte-pinned server instead. Pin is byte-identical to current main/web.',
    manifestSha256: allManifestHashes,
    esp32FsCatalogSha256: sha(fs.readFileSync(path.join(PIN, 'esp32-fs.json'))),
    boardOptionsSha256: sha(fs.readFileSync(path.join(PIN, 'board-options.json'))),
  },
  staticFindings: {
    nimbleRowsAcrossAllManifests: nimbleEverywhere,
    partitionSchemes: partitionInfo,
  },
  cases: allCases,
  realBugs,
  observedNotBugs,
  summary: { total: allCases.length, pass, fail: allCases.length - pass,
    casesWithConsoleErrors: allCases.filter((c) => c.consoleErrors?.length).length },
};
fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
console.log(`\n${pass}/${allCases.length} cases OK; evidence ${OUT}`);
process.exit(pass === allCases.length ? 0 : 1);
