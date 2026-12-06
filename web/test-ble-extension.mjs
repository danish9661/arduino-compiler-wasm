#!/usr/bin/env node
// The official ESP32 BLE library (`BLE`, header BLEDevice.h) as a real
// extension pack: manifest shape + real strict-mode firmware builds.
//
// The Pages deployment does not publish the four ESP32 full core packs, so the
// official BLE library must build in strict pruned mode on those boards. This
// test selects the real `BLE` row in the UI, builds a BLEDevice/BLEServer
// sketch on all four ESP32 boards with `?strictPacks=1`, and requires:
//   - no fallback, exactly one pruned core pack and zero full core packs,
//   - exactly one request for the board's BLE library pack,
//   - a real ELF with the family's machine on C3/C6 (RISC-V),
//   - on the two Xtensa boards, a real link that fails only on the documented
//     ld.lld limitation: classic overflows IRAM, S3 hits an
//     `R_XTENSA_SLOT0_OP out of range` relocation. The same full-pack content
//     fails identically, so the strict build must report that link error (never
//     a pack omission, undefined symbol or fallback) — proving the pruned pack
//     is complete.
//   - no `BLE` row on a non-ESP32 board.
//
//   node web/test-ble-extension.mjs
//   ONLY=c6 node web/test-ble-extension.mjs
//
// Compile artifacts only: no engine run, no L2, no ready claim.

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(WEB);
const CHROME = '/usr/bin/google-chrome';
const SHOT = '/tmp/opencode/ble-extension.png';
const REGISTRY = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const ESP32_SLUGS = [
  'esp32-esp32-esp32', 'esp32-esp32-esp32c3', 'esp32-esp32-esp32s3', 'esp32-esp32-esp32c6',
];

const SOURCE = `#include <BLEDevice.h>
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
void loop() {}
`;

const BOARDS = [
  { id: 'c6', fqbn: 'esp32:esp32:esp32c6', slug: 'esp32-esp32-esp32c6', machine: 243, expect: 'link' },
  { id: 'c3', fqbn: 'esp32:esp32:esp32c3', slug: 'esp32-esp32-esp32c3', machine: 243, expect: 'link' },
  { id: 's3', fqbn: 'esp32:esp32:esp32s3', slug: 'esp32-esp32-esp32s3', machine: 94, expect: 'xtensa-reloc' },
  // Classic Bluedroid BLE compiles, but ld.lld does not do GNU ld's Xtensa
  // literal-pool relaxation, so the linked image overflows IRAM. The same
  // sketch overflows with the full core pack; strict mode must reach that real
  // error instead of an omission error.
  { id: 'classic', fqbn: 'esp32:esp32:esp32', slug: 'esp32-esp32-esp32', machine: 94, expect: 'iram-overflow' },
].filter((b) => !process.env.ONLY || b.id === process.env.ONLY);

// ---- offline manifest shape ------------------------------------------------
let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

for (const slug of ESP32_SLUGS) {
  const file = path.join(ROOT, 'data/fqbns', slug, 'libraries.json');
  const m = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ble = (m.extensions ?? []).find((r) => r.name === 'BLE');
  check(`${slug}: official BLE extension is present`,
    !!ble && ble.extension === true,
    ble ? `status=${ble.status}` : 'missing');
  if (!ble) continue;
  check(`${slug}: official BLE extension is packed from a verified pack`,
    ble.status === 'packed' && ble.pack?.verified === true
    && ble.pack?.header === 'BLEDevice.h'
    && ble.pack?.version === '3.3.10'
    && ble.evidence?.source === 'installed-core',
    ble.status === 'packed'
      ? `${ble.pack.header} · ${ble.pack.bytes} B · ${ble.pack.sha256.slice(0, 12)}…`
      : ble.reason);
  if (ble.status === 'packed') {
    const p = path.join(ROOT, ble.pack.path);
    check(`${slug}: BLE pack file exists at the manifest path`, fs.existsSync(p), ble.pack.path);
  }
}
// Re-hash every BLE pack from disk; the manifest number is not trusted.
for (const slug of ESP32_SLUGS) {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns', slug, 'libraries.json'), 'utf8'));
  const ble = (m.extensions ?? []).find((r) => r.name === 'BLE');
  if (ble?.status === 'packed') {
    const crypto = await import('node:crypto');
    const b = fs.readFileSync(path.join(ROOT, ble.pack.path));
    const sha = crypto.createHash('sha256').update(b).digest('hex');
    check(`${slug}: BLE pack sha256 re-checked from disk`,
      b.length === ble.pack.bytes && sha === ble.pack.sha256,
      `${b.length} B · ${sha.slice(0, 12)}…`);
  }
}
check('canonical 100 rows are unchanged on every ESP32 board',
  ESP32_SLUGS.every((slug) => {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns', slug, 'libraries.json'), 'utf8'));
    return m.rows.length === 100 && m.count === 100;
  }));

// ---- real strict-mode builds ----------------------------------------------
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth(child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}`);
    try {
      const r = await fetch(BASE + 'api/health');
      const j = await r.json();
      if (r.ok && j.ok) return j;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('dev server did not become healthy');
}

async function runBuild(page) {
  const started = Date.now();
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.waitForFunction(() => !document.getElementById('build-firmware').disabled,
    null, { timeout: 60000 });
  await page.click('#build-firmware');
  for (let i = 0; i < 3000; i++) {
    const st = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (st.n > before && !st.busy && st.result) return { result: st.result, wallMs: Date.now() - started };
    await sleep(200);
  }
  throw new Error('build did not finish');
}

const runtime = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser, page;
const consoleErrors = [];
const pageErrors = [];
const packRequests = [];
const notFound = [];
const watchPage = (pg) => {
  pg.on('response', (r) => { if (r.status() === 404) notFound.push(r.url().replace(BASE, '')); });
};
try {
  await waitHealth(server);
  browser = await chromium.launch({
    executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  page = await (await browser.newContext({ viewport: { width: 1360, height: 960 } })).newPage();
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/packs/core/') || url.includes('/packs/main/')) packRequests.push(decodeURIComponent(url));
  });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  watchPage(page);
  page.on('pageerror', (e) => pageErrors.push(e.message));

  for (const b of BOARDS) {
    console.log(`\n## ${b.fqbn} · strict`);
    const rt = runtime.boards.find((x) => x.fqbn === b.fqbn);
    const core = rt.packs.find((p) => p.kind !== 'pruned');
    const pruned = rt.packs.find((p) => p.kind === 'pruned');
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns', b.slug, 'libraries.json'), 'utf8'));
    const blePack = manifest.extensions.find((r) => r.name === 'BLE').pack;

    const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
    const p = await context.newPage();
    p.on('request', (req) => {
      const url = req.url();
      if (url.includes('/packs/core/') || url.includes('/packs/main/')) packRequests.push(decodeURIComponent(url));
    });
    p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    watchPage(p);
    p.on('pageerror', (e) => pageErrors.push(e.message));
    await p.goto(`${BASE}?strictPacks=1`, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => window.__fullBoards?.length === 14 && window.__fullSelectedLibs !== null,
      null, { timeout: 60000 });
    await p.selectOption('#fqbn', b.fqbn);
    await p.waitForFunction((f) => window.__fullSelectedFqbn === f, b.fqbn, { timeout: 60000 });
    await p.waitForFunction(() => Array.isArray(window.__fullLibraryRows) && window.__fullLibraryRows.length >= 103,
      null, { timeout: 60000 });
    // Uncheck any demo/previous selection, then select exactly the official BLE row.
    await p.locator('[data-testid="lib-row"] input:checked').evaluateAll((els) => els.forEach((e) => {
      if (!e.disabled) { e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true })); }
    }));
    const selected = await p.evaluate(() => {
      const row = [...document.querySelectorAll('[data-testid="lib-row"]')]
        .find((r) => /^\d+\. BLE@/.test(r.querySelector('.nm')?.textContent ?? ''));
      if (!row) return false;
      const box = row.querySelector('input');
      box.checked = true;
      box.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    });
    check(`${b.id}: official BLE row is selectable`, selected === true);
    await p.evaluate(async (source) => window.__fullSetTabs([{ name: 'sketch.ino', source }], 'sketch.ino'), SOURCE);
    await sleep(300);

    const before = packRequests.length;
    const { result, wallMs } = await runBuild(p);
    const reqs = packRequests.slice(before);
    const hit = (pack) => reqs.filter((u) => u.includes(`/packs/core/${pack.key}/`)
      || u.includes(pack.path.replace(/\.tar\.(br|gz)$/, ''))).length;
    const bleHits = reqs.filter((u) => u.includes(blePack.path.replace(/\.tar\.(br|gz)$/, ''))).length;

    check(`${b.id}: strict BLE build never fetched the full core pack`,
      hit(core) === 0,
      `full=${hit(core)}`);
    check(`${b.id}: strict BLE build fetched the pruned core exactly once`,
      hit(pruned) === 1,
      `pruned=${hit(pruned)}`);
    check(`${b.id}: strict BLE build fetched the official BLE pack exactly once`,
      bleHits === 1 && reqs.length > 0,
      `ble=${bleHits} · ${reqs.map((u) => u.replace(BASE, '')).slice(0, 4).join(', ')}`);
    check(`${b.id}: strict BLE build reported no fallback`,
      !result.fallback && result.strictPacks === true,
      `strictPacks=${result.strictPacks} fallback=${result.fallback ? 'yes' : 'no'}`);

    if (b.expect === 'link') {
      check(`${b.id}: strict BLE build succeeds`,
        result.ok === true,
        `${wallMs} ms · ${result.error?.message?.slice(0, 120) ?? 'ok'}`);
      check(`${b.id}: strict BLE build produced a real ELF`,
        result.artifact?.magic === '7f454c46' && result.artifact?.size > 1000
        && result.artifact?.machine === b.machine,
        `${result.artifact?.size} B · sha ${result.artifact?.sha256?.slice(0, 16)}… · machine ${result.artifact?.machine}`);
    } else {
      const text = `${result.error?.message ?? ''}\n${result.error?.stderr ?? ''}`;
      const expected = b.expect === 'iram-overflow'
        ? {
          name: 'ld.lld IRAM overflow',
          re: /IRAM0 segment data does not fit|overflowed by \d+ bytes/i,
          detail: text.split('\n').find((l) => /overflowed by/i.test(l)) ?? text.slice(0, 160),
        }
        : {
          name: 'ld.lld Xtensa relocation range',
          re: /relocation R_XTENSA_SLOT0_OP out of range/i,
          detail: text.split('\n').find((l) => /out of range/i.test(l)) ?? text.slice(0, 160),
        };
      check(`${b.id}: strict BLE build reaches the real ${expected.name}`, result.ok === false && expected.re.test(text),
        expected.detail.trim().slice(0, 220));
      check(`${b.id}: strict BLE failure is not a pack omission`,
        !result.omission,
        JSON.stringify(result.omission ?? null).slice(0, 160));
      check(`${b.id}: strict BLE failure names no omitted/undefined symbol`,
        !/undefined reference|undefined symbol|OmittedPackFile|no such file|cannot find|file not found/i.test(text),
        text.split('\n').filter((l) => /undefined|omitted|no such file|cannot find|file not found/i.test(l)).slice(0, 2).join(' | ') || 'none');
      check(`${b.id}: strict BLE build produced no ELF artifact`,
        !result.artifact,
        result.artifact ? `${result.artifact.size} B` : 'none');
    }
    if (!result.ok) {
      console.log(`  error: ${result.error?.message ?? ''}`);
      console.log(`  stderr: ${(result.error?.stderr ?? '').split('\n').slice(0, 8).join('\n          ')}`);
      console.log(`  omission: ${JSON.stringify(result.omission ?? null)}`);
    }
    await context.close();
  }

  // BLE is an ESP32-only extension: a non-ESP32 board must not advertise it.
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 14 && window.__fullSelectedLibs !== null,
    null, { timeout: 60000 });
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'arduino:avr:uno', null, { timeout: 60000 });
  await sleep(300);
  const avrBle = await page.evaluate(() => (window.__fullLibraryRows ?? []).some((r) => r.name === 'BLE'));
  check('non-ESP32 board does not advertise the BLE extension', avrBle === false);

  await page.screenshot({ path: SHOT, fullPage: true });
  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${consoleErrors.length} page=${pageErrors.length}${notFound.length ? ` · 404: ${[...new Set(notFound)].slice(0, 6).join(', ')}` : ''}`);
  if (consoleErrors.length) console.log(consoleErrors.slice(0, 5).join('\n'));
  if (pageErrors.length) console.log(pageErrors.slice(0, 5).join('\n'));
} catch (e) {
  failures++;
  console.error('ERROR', e);
  console.error(serverLog.slice(-3000));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill('SIGTERM');
}

console.log(`\n${failures ? 'FAILURES' : 'ALL PASS'} — ${SHOT}`);
process.exit(failures ? 1 : 0);
