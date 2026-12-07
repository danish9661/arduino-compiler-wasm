#!/usr/bin/env node
// Playwright test for the Pages pack-size policy in the UI.
//
// The Pages deployment omits a few large full core packs (web/pages-unpublished.json)
// and publishes /pack-availability.json. This test serves that file by request
// interception (the dev server intentionally has no availability file), then
// asserts the UI pins an affected board to strict and leaves the other boards
// on the normal pruned→full policy. No build is run: the compile paths for both
// policies are covered by test-pruned-only-all.mjs and test-pruned-fallback.mjs.
//
//   node web/test-pack-availability.mjs
//
// UI policy only: no engine run, no L2, no ready claim.

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/usr/bin/google-chrome';
const SHOT = '/tmp/opencode/pack-availability.png';
const policy = JSON.parse(fs.readFileSync(path.join(WEB, 'pages-unpublished.json'), 'utf8'));
const runtime = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitHealth(child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}`);
    try {
      const r = await fetch(BASE + 'api/health');
      const j = await r.json();
      if (r.ok && j.ok) return j;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('dev server did not become healthy');
}

const affected = runtime.boards.find((b) => b.board === 'pico2-riscv');
const affectedCore = affected.packs.find((p) => p.kind !== 'pruned');
const availability = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  source: 'web/pages-unpublished.json',
  reason: policy.reason,
  unpublished: [affectedCore, ...runtime.boards
    .filter((b) => b.board !== 'pico2-riscv' && policy.keys.includes(b.packs.find((p) => p.kind !== 'pruned')?.key))
    .map((b) => b.packs.find((p) => p.kind !== 'pruned'))]
    .map((p) => ({ key: p.key, fqbn: p.fqbn, bytes: p.bytes, sha256: p.sha256, reason: policy.reason })),
};

const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser;
const consoleErrors = [];
const pageErrors = [];
try {
  await waitHealth(server);
  browser = await chromium.launch({
    executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await (await browser.newContext({ viewport: { width: 1360, height: 960 } })).newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.route('**/pack-availability.json', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(availability),
  }));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15
    && window.__fullSelectedLibs !== null, null, { timeout: 60000 });

  check('availability file is applied to the board list',
    (await page.evaluate(() => window.__fullPackAvailability?.unpublished?.length)) === policy.keys.length,
    `${policy.keys.length} unpublished full pack(s)`);

  // ---- affected board: strict is forced, and the UI says why ----------------
  await page.selectOption('#fqbn', affected.fqbn);
  await page.waitForFunction((f) => window.__fullSelectedFqbn === f, affected.fqbn, { timeout: 60000 });
  await sleep(300);
  const strictBoard = await page.evaluate((fqbn) => {
    const b = window.__fullBoards.find((x) => x.fqbn === fqbn);
    const core = b.packs.find((p) => p.kind !== 'pruned');
    return {
      disabled: document.getElementById('strict-packs').disabled,
      checked: document.getElementById('strict-packs').checked,
      badge: document.getElementById('pack-policy').textContent,
      policy: window.__fullPackPolicy,
      coreKey: core.key,
      corePublished: core.published,
      corePath: document.getElementById('d-core').textContent,
    };
  }, affected.fqbn);

  check('affected board pins the strict toggle on and disables it',
    strictBoard.checked === true && strictBoard.disabled === true,
    `checked=${strictBoard.checked} disabled=${strictBoard.disabled}`);
  check('affected board badge names the missing full pack',
    /strict/.test(strictBoard.badge) && /not published/.test(strictBoard.badge),
    strictBoard.badge);
  check('affected board reports effective allowFullFallback:false',
    strictBoard.policy?.effectiveAllowFullFallback === false
    && strictBoard.policy?.fallbackUnavailable?.keys?.length === 1
    && /riscv/.test(strictBoard.policy.fallbackUnavailable.keys[0]),
    JSON.stringify(strictBoard.policy?.fallbackUnavailable?.keys));
  check('affected full pack is marked unpublished, not silently present',
    strictBoard.corePublished === false && /NOT published/.test(strictBoard.corePath),
    strictBoard.corePath);

  // ---- unaffected board: normal fallback policy remains ---------------------
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'arduino:avr:uno', null, { timeout: 60000 });
  await sleep(300);
  const normal = await page.evaluate(() => ({
    disabled: document.getElementById('strict-packs').disabled,
    checked: document.getElementById('strict-packs').checked,
    badge: document.getElementById('pack-policy').textContent,
    policy: window.__fullPackPolicy,
  }));
  check('unaffected board keeps the pruned→full fallback policy',
    normal.disabled === false && normal.checked === false
    && normal.policy?.effectiveAllowFullFallback === true
    && !/not published/.test(normal.badge),
    `${normal.badge} · disabled=${normal.disabled}`);

  // ---- no availability file: every pack is assumed published ----------------
  const page2 = await (await browser.newContext({ viewport: { width: 1360, height: 960 } })).newPage();
  await page2.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page2.waitForFunction(() => window.__fullBoards?.length === 15
    && window.__fullSelectedLibs !== null, null, { timeout: 60000 });
  const none = await page2.evaluate(() => ({
    availability: window.__fullPackAvailability,
    unavailable: window.__fullBoards.filter((b) => b.fallbackUnavailable).length,
  }));
  // The dev server serves an explicit empty unpublished list (not a 404);
  // a missing file (null) means the same. Either way nothing may be pinned.
  check('missing/empty availability means every referenced pack is published',
    (none.availability === null || (none.availability.unpublished?.length ?? 0) === 0)
      && none.unavailable === 0,
    `boards pinned: ${none.unavailable}`);

  await page.screenshot({ path: SHOT, fullPage: true });
  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${consoleErrors.length} page=${pageErrors.length}`);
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
