#!/usr/bin/env node
// Uno R4 (renesas_uno) browser smoke: blink builds for Minima and Uno R4
// WiFi through the generic planBuild path (family 'renesas').
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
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
const BLINK = '#include <Arduino.h>\nvoid setup(){pinMode(LED_BUILTIN,OUTPUT);}\nvoid loop(){digitalWrite(LED_BUILTIN,!digitalRead(LED_BUILTIN));delay(500);}\n';
let browser;
try {
  await waitHealth();
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 940 } })).newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window.__fullBoards ?? []).some(b => b.fqbn === 'arduino:renesas_uno:minima'),
    null, { timeout: 240000 });
  for (const fqbn of ['arduino:renesas_uno:minima', 'arduino:renesas_uno:unor4wifi']) {
    let selected = false;
    for (let attempt = 1; attempt <= 3 && !selected; attempt++) {
      await page.selectOption('#fqbn', fqbn).catch(() => {});
      try {
        await page.waitForFunction((f) => window.__fullSelectedFqbn === f, fqbn, { timeout: 180000 });
        selected = true;
      } catch (e) { if (attempt === 3) throw e; await sleep(2000); }
    }
    await page.waitForFunction(() => (window.__fullLibraryRows?.length ?? 0) > 0, null, { timeout: 240000 });
    await sleep(600);
    await page.evaluate((src) => window.__fullSetTabs([{ name: 'sketch.ino', source: src }], 'sketch.ino'), BLINK);
    const res = await runBuild(page);
    const failStep = (res.steps ?? []).filter(s => s.exit !== 0 || s.trapped).pop();
    const errLines = String(failStep?.stderr ?? '').split('\n').filter(l => /error:/.test(l)).slice(0, 2).join(' | ');
    check(`${fqbn}: blink builds in browser`, res.ok === true,
      `ok=${res.ok} err=${res.error?.message ?? ''} ${errLines.slice(0, 300)} art=${res.artifact?.name ?? res.packaged?.name ?? ''}`);
  }
  // WiFiS3 library sketch on the wireless board (ext pack, 8 objects).
  await page.selectOption('#fqbn', 'arduino:renesas_uno:unor4wifi');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'arduino:renesas_uno:unor4wifi', null, { timeout: 180000 });
  await page.waitForFunction(() => (window.__fullLibraryRows?.length ?? 0) > 0, null, { timeout: 180000 });
  await sleep(600);
  const wifiSel = await page.evaluate(() => {
    const row = [...document.querySelectorAll('[data-testid="lib-row"]')]
      .find((r) => /^\d+\. WiFiS3@/.test(r.querySelector('.nm')?.textContent ?? ''));
    if (!row) return 'NOTFOUND';
    const box = row.querySelector('input');
    if (box.disabled) return 'DISABLED';
    box.checked = true; box.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  });
  await page.evaluate((src) => window.__fullSetTabs([{ name: 'sketch.ino', source: src }], 'sketch.ino'),
    '#include <WiFiS3.h>\nvoid setup(){ WiFi.begin("ssid","pass"); }\nvoid loop(){}\n');
  const rw = await runBuild(page);
  check('arduino:renesas_uno:unor4wifi: WiFiS3 sketch builds in browser', rw.ok === true && wifiSel === 'ok',
    `sel=${wifiSel} ok=${rw.ok} err=${rw.error?.message ?? ''}`);
  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));
  await browser.close();
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${String(e.stack||'').split('\n').slice(0,5).join(' | ')}\n${serverLog.slice(-400)}`);
  if (browser) await browser.close().catch(() => {});
}
const pass = checks.filter(c => c.ok).length;
console.log(`\n${pass}/${checks.length} passed`);
server.kill('SIGTERM');
process.exit(pass === checks.length ? 0 : 1);
