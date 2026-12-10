#!/usr/bin/env node
// PACKSPEC §5.5 browser smoke: real browser compiles for the repacked
// surfaces — WiFi (esp32 + rpipicow), Preferences (esp32), Servo
// (rpipicow), HTTPClient (esp32 + rpipicow), and a link-level proof that
// the formerly-missing IDF archives (libusb/libesp_hid) now resolve on
// esp32s3. BLE on esp32s3 is covered by web/test-ble-extension.mjs.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const REPORT = path.join(WEB, 'PACKSPEC-SMOKE-REPORT.json');
const freePort = () => new Promise((r, j) => {
  const s = net.createServer(); s.on('error', j);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)],
  { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', d => { serverLog += d.toString(); });
server.stderr.on('data', d => { serverLog += d.toString(); });

async function waitHealth() {
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(`server exited ${server.exitCode}`);
    try { const r = await fetch(BASE + 'api/health'); if (r.ok && (await r.json()).ok) return; } catch { /* not up */ }
    await sleep(250);
  }
  throw new Error('dev server did not become healthy');
}
async function runBuild(page) {
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (;;) {
    const s = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      r: window.__fullLastResult,
    }));
    if (s.n > before && !s.busy && s.r) return s.r;
    await sleep(250);
  }
}
async function selectBoard(page, fqbn) {
  await page.selectOption('#fqbn', fqbn);
  await page.waitForFunction((f) => window.__fullSelectedFqbn === f
    && (window.__fullLibraryRows?.length ?? 0) > 0, fqbn, { timeout: 120000 });
  await sleep(600);
}
async function selectLibs(page, patterns) {
  await page.locator('[data-testid="lib-row"] input:checked').evaluateAll((els) => els.forEach((e) => {
    if (!e.disabled) { e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true })); }
  }));
  const found = await page.evaluate((pats) => {
    const rows = [...document.querySelectorAll('[data-testid="lib-row"]')];
    const out = [];
    for (const pat of pats) {
      const re = new RegExp(pat);
      const row = rows.find((r) => re.test(r.querySelector('.nm')?.textContent ?? ''));
      if (!row) { out.push(`${pat}:NOTFOUND`); continue; }
      const box = row.querySelector('input');
      if (box.disabled) { out.push(`${pat}:DISABLED`); continue; }
      box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true }));
      out.push(`${pat}:ok`);
    }
    return out;
  }, patterns);
  return found;
}
const CASES = [
  { id: 'esp32-wifi', fqbn: 'esp32:esp32:esp32', libs: ['^\\d+\\. WiFi@3\\.3\\.10'],
    source: '#include <WiFi.h>\nvoid setup(){ WiFi.mode(WIFI_STA); WiFi.begin("ssid","pass"); }\nvoid loop(){}\n' },
  { id: 'esp32-preferences', fqbn: 'esp32:esp32:esp32', libs: ['^\\d+\\. Preferences@'],
    source: '#include <Preferences.h>\nPreferences prefs;\nvoid setup(){ prefs.begin("smoke", false); prefs.putString("k","v"); prefs.getString("k"); prefs.end(); }\nvoid loop(){}\n' },
  { id: 'esp32-httpclient', fqbn: 'esp32:esp32:esp32', libs: ['^\\d+\\. WiFi@3\\.3\\.10', '^\\d+\\. HTTPClient@', '^\\d+\\. NetworkClientSecure@'],
    source: '#include <NetworkClientSecure.h>\n#include <WiFi.h>\n#include <HTTPClient.h>\nvoid setup(){ WiFi.begin("ssid","pass"); HTTPClient http; http.begin("http://example.com"); http.GET(); http.end(); }\nvoid loop(){}\n' },
  { id: 'esp32s3-idf-archives', fqbn: 'esp32:esp32:esp32s3', libs: [],
    source: '#include <Arduino.h>\nextern "C" void usb_new_phy();\nextern "C" void esp_hid_parse_report_map();\nstatic void (*const probe_usb)() = usb_new_phy;\nstatic void (*const probe_hid)() = esp_hid_parse_report_map;\nvoid setup(){ (void)probe_usb; (void)probe_hid; }\nvoid loop(){}\n' },
  { id: 'esp32s3-nimble', fqbn: 'esp32:esp32:esp32s3', libs: ['^\\d+\\. NimBLE-Arduino@'],
    source: '#include <NimBLEDevice.h>\nvoid setup(){ NimBLEDevice::init("smoke"); NimBLEServer* s = NimBLEDevice::createServer(); s->createService("180d"); }\nvoid loop(){}\n' },
  { id: 'rpipicow-servo', fqbn: 'rp2040:rp2040:rpipicow', libs: ['^\\d+\\. Servo@'],
    source: '#include <Servo.h>\nServo servo;\nvoid setup(){ servo.attach(0); servo.write(90); }\nvoid loop(){}\n' },
  { id: 'rpipicow-wifi', fqbn: 'rp2040:rp2040:rpipicow', libs: ['^\\d+\\. WiFi@6\\.0\\.0'],
    source: '#include <WiFi.h>\nvoid setup(){ WiFi.begin("ssid","pass"); WiFi.scanNetworks(); }\nvoid loop(){}\n' },
  { id: 'rpipicow-httpclient', fqbn: 'rp2040:rp2040:rpipicow', libs: ['^\\d+\\. WiFi@6\\.0\\.0', '^\\d+\\. HTTPClient@'],
    source: '#include <WiFi.h>\n#include <HTTPClient.h>\nvoid setup(){ WiFi.begin("ssid","pass"); HTTPClient http; http.begin("http://example.com"); http.GET(); http.end(); }\nvoid loop(){}\n' },
];

let browser;
try {
  await waitHealth();
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 940 } })).newPage();
  const consoleErrors = [], pageErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15 && window.__fullSelectedLibs !== null,
    null, { timeout: 120000 });
  for (const c of CASES) {
    await selectBoard(page, c.fqbn);
    const found = c.libs.length ? await selectLibs(page, c.libs) : ['no-lib-selection'];
    const libsOk = found.every(f => f.endsWith(':ok') || f === 'no-lib-selection');
    await page.evaluate((source) => window.__fullSetTabs([{ name: 'sketch.ino', source }], 'sketch.ino'), c.source);
    const res = await runBuild(page);
    const failStep = (res.steps ?? []).filter(s => s.exit !== 0 || s.trapped).pop();
    const errLines = String(failStep?.stderr ?? '').split('\n').filter(l => /error:/.test(l)).slice(0, 3).join(' | ');
    check(`${c.id}: browser compile ok`, res.ok === true && libsOk,
      `ok=${res.ok} libs=[${found.join(',')}] err=${res.error?.message ?? res.error?.step ?? ''} sha=${res.artifact?.sha256?.slice(0, 12) ?? ''}${failStep ? ` step=${failStep.name} errors=${errLines.slice(0, 500)}` : ''}`);
  }
  check('no browser console/page errors', consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${consoleErrors.length} page=${pageErrors.length}`);
  await browser.close();
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-500)}`);
  if (browser) await browser.close().catch(() => {});
}
const pass = checks.filter(c => c.ok).length;
fs.writeFileSync(REPORT, JSON.stringify({ schema: 1, pass, failed: checks.length - pass, checks }, null, 2) + '\n');
console.log(`\n${pass}/${checks.length} passed; report ${REPORT}`);
server.kill('SIGTERM');
process.exit(pass === checks.length ? 0 : 1);
