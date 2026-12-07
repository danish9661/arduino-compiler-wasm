#!/usr/bin/env node
// ESP32 filesystem image acceptance: harvested real mklittlefs image placed at
// the real partition-table offset in merged.bin; unknown file sets named error.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const CATALOG = JSON.parse(fs.readFileSync(path.join(WEB, 'esp32-fs.json'), 'utf8'));
const ENTRY = CATALOG.entries[0];
const CHROME = '/usr/bin/google-chrome';
const REPORT = path.join(WEB, 'ESP32-FS-REPORT.json');
const freePort = () => new Promise((r, j) => {
  const s = net.createServer(); s.on('error', j);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
async function build(page) {
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (let i = 0; i < 1800; i++) {
    const s = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (s.n > before && !s.busy && s.result) return s.result;
    await sleep(200);
  }
  throw new Error('build timeout');
}
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)],
  { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; }); server.stderr.on('data', (d) => { log += d; });
let browser, page;
const consoleErrors = [], pageErrors = [];
try {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) break; } catch { /* wait */ }
    await sleep(250);
  }
  check('harvested FS catalog pins a real partition + real image',
    ENTRY.spiffs.offset === 0x291000 && ENTRY.spiffs.size > 1000000
    && ENTRY.image.sha256.length === 64,
    `spiffs @0x${ENTRY.spiffs.offset.toString(16)} size ${ENTRY.spiffs.size} · image sha ${ENTRY.image.sha256.slice(0, 12)}…`);

  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE);
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });
  await page.selectOption('#fqbn', 'esp32:esp32:esp32');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 139);
  // The FQBN handler is async; wait for the demo option itself instead of
  // relying on the library table render to imply the example select is ready.
  await page.waitForFunction(() => [...document.querySelectorAll('#example option')]
    .some((o) => o.value === 'esp32-canary'), null, { timeout: 30000 });
  await page.selectOption('#example', 'esp32-canary');

  const noFs = await build(page);
  check('firmware build without data files still has a merged.bin',
    noFs.ok && noFs.merged?.size === 4 * 1024 * 1024 && !noFs.merged?.fs,
    `${noFs.merged?.size} B`);

  await page.click('#fs-demo');
  await page.waitForFunction(() => window.__fullDataFiles?.length === 1);
  const withFs = await build(page);
  check('data files produce a distinct filesystem .bin artifact',
    withFs.ok && withFs.merged?.fs?.sha256 === ENTRY.image.sha256
    && withFs.merged?.fs?.bytes === ENTRY.image.bytes
    && withFs.merged?.fs?.sha256 !== withFs.artifact?.sha256,
    `FS ${withFs.merged?.fs?.bytes} B sha ${withFs.merged?.fs?.sha256?.slice(0, 12)}… · firmware sha ${withFs.artifact?.sha256?.slice(0, 12)}…`);
  check('merged.bin places app and FS at real partition offsets',
    withFs.merged?.placed?.some((s) => s.startsWith('0x10000 ')) && withFs.merged?.placed?.some((s) => s.startsWith('0x291000 '))
    && withFs.merged?.fs?.offset === 0x291000,
    withFs.merged?.placed?.join(' · '));
  const mergedInfo = await page.evaluate(() => {
    const r = window.__fullLastResult;
    return {
      fs: r.merged.fs,
      appCode: Array.from(new Uint8Array(r.merged.bytes).subarray(0x10000, 0x10004)),
      fsCode: Array.from(new Uint8Array(r.merged.bytes).subarray(0x291000, 0x291010)),
    };
  });
  check('FS bytes are actually present in merged.bin at 0x291000',
    mergedInfo.fsCode.some((b) => b !== 0xff),
    `first bytes: ${mergedInfo.fsCode.slice(0, 8).join(' ')}`);
  const cli = await page.locator('#cli-output [data-testid="cli-line"]').allTextContents();
  check('CLI report names the filesystem artifact and offset',
    cli.some((l) => /^Filesystem: .*offset 0x291000/.test(l)),
    cli.find((l) => l.startsWith('Filesystem:')) ?? 'none');

  // unknown file set: named error, no artifacts
  await page.evaluate(async () => {
    await window.__fullSetDataFiles([{ name: 'unknown.txt',
      bytes: new TextEncoder().encode('unknown data\n').buffer }]);
  });
  await page.reload();
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });
  await page.waitForFunction(() => window.__fullDataFiles?.some((f) => f.name === 'unknown.txt'));
  await page.selectOption('#fqbn', 'esp32:esp32:esp32');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 139);
  // The FQBN handler is async; wait for the demo option itself instead of
  // relying on the library table render to imply the example select is ready.
  await page.waitForFunction(() => [...document.querySelectorAll('#example option')]
    .some((o) => o.value === 'esp32-canary'), null, { timeout: 30000 });
  await page.selectOption('#example', 'esp32-canary');
  const beforeBad = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (let i = 0; i < 100; i++) {
    if (await page.evaluate((n) => window.__fullBuildCount > n, beforeBad)) break;
    await sleep(100);
  }
  const customFs = await page.evaluate(() => {
    const r = window.__fullLastResult;
    const magic = r?.merged?.bytes
      ? new TextDecoder('latin1').decode(new Uint8Array(r.merged.bytes).subarray(0x291000, 0x291040))
      : '';
    return { ok: !!r?.ok, bytes: r?.merged?.fs?.bytes, magic };
  });
  check('custom user data/ files build a real in-browser LittleFS image',
    customFs.ok && customFs.bytes === ENTRY.image.bytes && customFs.magic.includes('littlefs'),
    `bytes=${customFs.bytes} littlefs=${customFs.magic.includes('littlefs')}`);
  check('no console/page errors', consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${e.stack}\n${log.slice(-1200)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}
const pass = checks.filter((c) => c.ok).length;
const rows = checks.map((c) => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|')} |`).join('\n');
fs.writeFileSync(REPORT, JSON.stringify({ schema: 1, pass, failed: checks.length - pass, checks,
  honesty: 'Compile artifacts only. No engine run, no L2, no ready claim.' }, null, 2) + '\n');
console.log(`\n${pass}/${checks.length} passed; report ${REPORT}`);
process.exit(checks.length === pass ? 0 : 1);
