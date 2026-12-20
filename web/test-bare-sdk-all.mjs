#!/usr/bin/env node
// 70-board bare-SDK regression: compile/link a minimal raw `.c` project
// (no `.ino`, so Arduino.h is not injected) on every FQBN through the real
// browser worker. Pass criteria, all derived from actual build results:
//   - 68 non-Renesas FQBNs produce a real ELF with the expected e_machine,
//   - the 2 Arduino-Renesas boards fail at link with duplicate symbol `main`.
// Compile/link evidence only: no hardware, L2 simulator or ready claim.
//
//   node web/test-bare-sdk-all.mjs
//   FQBNS=arduino:avr:nano:cpu=atmega328old node web/test-bare-sdk-all.mjs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(WEB, '..');
const CHROME = '/usr/bin/google-chrome';
const OUT = process.env.BARE_SDK_OUT || '/tmp/opencode/bare-sdk-results.json';
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const only = process.env.FQBNS ? new Set(process.env.FQBNS.split(',')) : null;
const boards = registry.fqbns.filter((b) => !only || only.has(b.fqbn));
const manifestByFqbn = new Map(registry.fqbns.map((b) => [b.fqbn, b.libraryManifest]));
const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.on('error', rej);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function expectedMachine(fqbn) {
  const board = registry.fqbns.find((b) => b.fqbn === fqbn);
  if (board.family === 'avr') return 83;
  if (board.family === 'stm32' || board.family === 'renesas') return 40;
  if (board.family === 'rp2040') return /arch=riscv/.test(fqbn) ? 243 : 40;
  if (board.family === 'esp32') {
    return /(?:^|:)(?:esp32c3|esp32c6|esp32h2|esp32p4|esp32c5|esp32s31)(?::|$)/.test(fqbn)
      ? 243 : 94;
  }
  return null;
}

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });
let browser;
const results = [];
const consoleErrors = [];
const pageErrors = [];
try {
  for (let i = 0; i < 240; i++) {
    if (server.exitCode !== null) throw new Error(`dev server exited ${server.exitCode}: ${serverLog.slice(-1000)}`);
    try {
      const r = await fetch(`${BASE}api/health`);
      const j = await r.json();
      if (r.ok && j.ok) break;
    } catch { /* wait */ }
    await sleep(250);
  }
  browser = await chromium.launch({
    executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length >= 70, null, { timeout: 60000 });
  for (const b of boards) {
    const tabName = 'main.c';
    const src = b.family === 'esp32'
      ? 'void app_main(void) { for (;;) {} }\n'
      : 'int main(void) { for (;;) {} }\n';
    const t0 = Date.now();
    await page.selectOption('#fqbn', b.fqbn);
    await page.waitForFunction(({ fqbn, manifest }) => (
      window.__fullSelectedFqbn === fqbn
      && window.__fullLibraryManifestPath === manifest
    ), { fqbn: b.fqbn, manifest: manifestByFqbn.get(b.fqbn) }, { timeout: 60000 });
    await page.evaluate(async ({ src, tabName }) => {
      window.__fullSetAllowFullFallback(false);
      await window.__fullSetTabs([{ name: tabName, source: src }], tabName);
    }, { src, tabName });
    await page.waitForFunction(({ tabName }) => window.__fullTabs?.length === 1
      && window.__fullTabs[0].name === tabName, { tabName }, { timeout: 10000 });
    await page.waitForFunction(() => !document.getElementById('build-firmware').disabled,
      null, { timeout: 60000 });
    const before = await page.evaluate(() => window.__fullBuildCount || 0);
    await page.click('#build-firmware');
    let result = null;
    for (let i = 0; i < 2400; i++) {
      const st = await page.evaluate(() => ({
        n: window.__fullBuildCount || 0,
        busy: document.getElementById('build-firmware').disabled,
        result: window.__fullLastResult,
      }));
      if (st.n > before && !st.busy && st.result) { result = st.result; break; }
      await sleep(100);
    }
    const expectedOk = b.family !== 'renesas';
    const machine = expectedMachine(b.fqbn);
    const stderr = result?.error?.stderr ?? '';
    const record = result ? {
      fqbn: b.fqbn,
      family: b.family,
      board: b.board,
      expectedOk,
      expectedMachine: machine,
      ok: result.ok === true,
      error: result.error?.message ?? null,
      stderr: stderr.slice(0, 800),
      elfBytes: result.artifact?.size ?? null,
      machine: result.artifact?.machine ?? null,
      matched: expectedOk
        ? (result.ok === true && result.artifact?.size > 0 && result.artifact?.machine === machine)
        : (result.ok !== true && /duplicate symbol: main/.test(`${result.error?.message ?? ''}\n${stderr}`)),
      fallback: result.fallback ?? null,
      steps: (result.steps ?? []).map((s) => ({ name: s.name, exit: s.exit })),
      ms: Date.now() - t0,
    } : {
      fqbn: b.fqbn, family: b.family, board: b.board,
      expectedOk, expectedMachine: machine, ok: false, matched: false,
      error: 'TIMEOUT', ms: Date.now() - t0,
    };
    results.push(record);
    console.log(`${record.matched ? 'PASS' : 'FAIL'} ${b.fqbn} ok=${record.ok} elf=${record.elfBytes} machine=${record.machine} err=${record.error ?? 'none'} (${record.ms} ms)`);
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  }
} finally {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(results, null, 2));
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const failures = results.filter((r) => !r.matched);
const elfBoards = results.filter((r) => r.ok).length;
const renesas = results.filter((r) => r.family === 'renesas').length;
console.log(`SUMMARY ${results.length} boards: ${elfBoards} real ELFs, ${renesas} expected duplicate-main refusals, ${failures.length} failed; consoleErrors=${consoleErrors.length} pageErrors=${pageErrors.length}`);
if (consoleErrors.length) console.log('consoleErrors', consoleErrors.slice(0, 10));
if (pageErrors.length) console.log('pageErrors', pageErrors.slice(0, 10));
if (failures.length) console.log('failures', failures.map((f) => `${f.fqbn}: ${f.error}`).join('; '));
console.log(`report ${OUT}`);
process.exit(failures.length || pageErrors.length ? 1 : 0);
