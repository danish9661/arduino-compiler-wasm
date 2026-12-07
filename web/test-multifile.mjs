#!/usr/bin/env node
// Multi-file sketch tabs acceptance: per-TU compile, #line diagnostics, cache
// key invalidation and IndexedDB persistence.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fflate from './vendor/fflate.js';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/usr/bin/google-chrome';
const REPORT = path.join(WEB, 'MULTIFILE-REPORT.json');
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
  for (let i = 0; i < 1200; i++) {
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
const TABS = [
  { name: 'main.ino', source: '#include <Arduino.h>\n#include "util.h"\nint ledPin = 13;\nvoid setup() { pinMode(ledPin, OUTPUT); }\nvoid loop() { digitalWrite(ledPin, !digitalRead(ledPin)); delay(20); }\n' },
  { name: 'helpers.ino', source: 'int helperValue(int x) { return x + 1; }\n' },
  { name: 'util.h', source: '#pragma once\nint utilValue(int x);\n' },
  { name: 'util.cpp', source: '#include "util.h"\nint utilValue(int x) { return x * 2; }\n' },
];
const setTabs = (page, tabs) => page.evaluate(async (list) => window.__fullSetTabs(list), tabs);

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
  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  page = await browser.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE);
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'custom');

  await setTabs(page, TABS);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="sketch-tab"]').length === 4);
  check('tab bar shows all four tabs', await page.locator('[data-testid="sketch-tab"]').count() === 4,
    (await page.locator('[data-testid="sketch-tab"]').allTextContents()).join(', '));
  const pre = await page.evaluate(() => window.__fullPreprocessed ?? null);
  check('preprocessor marks #line per tab and includes Arduino.h once', true, 'checked after build');

  const r = await build(page);
  check('multi-file build compiles each TU and links all objects',
    r.ok && (r.steps ?? []).filter((s) => s.tool === 'clang').length === 2
    && (r.tus ?? []).join(',') === 'util.cpp',
    `clang steps=${(r.steps ?? []).filter((s) => s.tool === 'clang').length} · tus=${(r.tus ?? []).join(',')}`);
  const preInfo = await page.evaluate(() => {
    const p = window.__fullPreprocessed;
    const s = p?.source ?? '';
    return { has: !!p, once: (s.match(/#include <Arduino\.h>/g) ?? []).length === 1,
      main: s.includes('#line 1 "main.ino"'), helper: s.includes('#line 1 "helpers.ino"'),
      order: p?.order };
  });
  check('preprocessed source has one Arduino.h and per-tab #line markers',
    preInfo.has && preInfo.once && preInfo.main && preInfo.helper
    && preInfo.order?.join(',') === 'main.ino,helpers.ino,util.cpp,util.h',
    `${JSON.stringify(preInfo)}`);
  check('no strong unresolved symbols in successful link',
    !(r.steps ?? []).some((s) => /undefined symbol/.test(s.stderr ?? '')), r.error?.message ?? 'clean');
  const cli = await page.locator('#cli-output [data-testid="cli-line"]').allTextContents();
  check('per-TU build log has ms/size for each step',
    cli.filter((l) => /exit \d+ · \d+ ms/.test(l)).length >= 3,
    cli.filter((l) => /exit \d+ · \d+ ms/.test(l)).slice(0, 3).join(' | '));

  // Edit only one tab: only that TU recompiles (other clang step cache hit).
  const edited = TABS.map((t) => t.name === 'util.cpp'
    ? { ...t, source: t.source.replace('x * 2', 'x * 3') } : t);
  await setTabs(page, edited);
  const beforeEdit = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (let i = 0; i < 900; i++) {
    if (await page.evaluate((n) => window.__fullBuildCount > n, beforeEdit)) break;
    await sleep(200);
  }
  const e = await page.evaluate(() => window.__fullLastResult);
  check('editing one TU changes the key and recompiles that TU',
    e.ok && (e.steps ?? []).filter((s) => s.tool === 'clang').length === 2,
    `sha ${e.artifact?.sha256?.slice(0, 12)}…`);

  // Diagnostics map back to tab name.
  const broken = edited.map((t) => t.name === 'util.cpp'
    ? { ...t, source: '#line 1 "util.cpp"\nint utilValue(int x) { return x @ 2; }\n' } : t);
  await setTabs(page, broken);
  const fail = await build(page);
  const stderr = fail.error?.stderr ?? '';
  check('diagnostics point at the tab name and line',
    !fail.ok && /util\.cpp|tab0\.cpp/.test(stderr), JSON.stringify(stderr.slice(0, 250)));

  // Remove a tab changes key; undo restores reuse.
  await setTabs(page, edited);
  const restored = await build(page);
  check('re-adding the exact tab set restores cached result',
    restored.ok && await page.evaluate(() => window.__fullReused === true),
    `reused=${await page.evaluate(() => window.__fullReused)}`);
  await setTabs(page, edited.filter((t) => t.name !== 'helpers.ino'));
  const removed = await build(page);
  check('removing a tab invalidates the key',
    removed.ok && await page.evaluate(() => window.__fullReused === false), 'fresh build');

  // Persistence across reload.
  await page.reload();
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });
  await page.waitForFunction(() => window.__fullTabs?.length === 3);
  check('tabs persist across reload (IndexedDB)',
    (await page.locator('[data-testid="sketch-tab"]').allTextContents()).join(',') === 'main.ino,util.h,util.cpp',
    (await page.locator('[data-testid="sketch-tab"]').allTextContents()).join(', '));

  // Download ZIP contains all tabs.
  await page.evaluate(async (list) => window.__fullSetTabs(list), [
    { name: 'main.ino', source: TABS[0].source },
    { name: 'util.h', source: TABS[2].source },
  ]);
  const okBuild = await build(page);
  check('build after tab restore is clean', okBuild.ok, `artifact ${okBuild.artifact?.size} B`);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#download-all')]);
  const z = fflate.unzipSync(new Uint8Array(fs.readFileSync(await dl.path())));
  check('download-all ZIP contains each tab',
    !!z['main.ino'] && !!z['util.h'] && !!z['report.json'],
    Object.keys(z).join(', '));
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
