#!/usr/bin/env node
// Real omission-triggered fallback in the browser, one representative per
// family: AVR, STM32, RP2040, ESP32 classic.
//
// For each board the sketch includes a header the pruned pack deliberately
// omitted. The first build therefore fails loudly by name, the worker retries
// once with the full core pack and marks fallback:true. The test then removes
// the pruned pack from the board config and rebuilds the SAME sketch from the
// full pack only, and requires the two ELFs to be byte-identical. Finally it
// switches to strict pruned-only (`allowFullFallback:false`) and requires the
// same sketch to fail by name while requesting the full core pack zero times.
//
//   node web/test-pruned-fallback.mjs
//
// Compile artifacts only: no engine run, no L2, no ready claim.

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/usr/bin/google-chrome';
const SHOT = '/tmp/opencode/pruned-fallback.png';
const RUNTIME = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));

/** Count requests for one exact pack, whether the UI used the pack route or the
 *  dist path mirrored under /packs/main/. */
function hitsFor(list, pack) {
  const pathHit = pack.path.replace(/\.tar\.(br|gz)$/, '');
  return list.filter((u) => u.includes(`/packs/core/${pack.key}/`) || u.includes(pathHit)).length;
}

const BOARDS = [
  {
    fqbn: 'arduino:avr:uno', family: 'avr', machine: 83, libraryRows: 100,
    header: 'Client.h', omitted: 'include/core/Client.h', prunedKey: 'avr-uno-pruned',
  },
  {
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', family: 'stm32', machine: 40, libraryRows: 100,
    header: 'dtostrf.h', omitted: 'include/1/dtostrf.h', prunedKey: 'stm32-f1-bluepill_f103c8-pruned',
  },
  {
    fqbn: 'rp2040:rp2040:rpipico', family: 'rp2040', machine: 40, libraryRows: 169,
    header: 'Updater_Signing.h', omitted: 'include/build-core/Updater_Signing.h', prunedKey: 'rp2040-rpipico-pruned',
  },
  {
    fqbn: 'esp32:esp32:esp32', family: 'esp32', machine: 94, libraryRows: 139,
    header: 'esp_app_trace.h', omitted: 'inc/idf/app_trace/include/esp_app_trace.h', prunedKey: 'esp32-esp32-esp32-pruned',
  },
].filter((b) => !process.env.ONLY || b.family === process.env.ONLY);

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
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

async function runBuild(page, n) {
  const started = Date.now();
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (let i = 0; i < 2400; i++) {
    const st = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (st.n > before && !st.busy && st.result) return { result: st.result, wallMs: Date.now() - started };
    await sleep(200);
  }
  throw new Error(`build ${n} did not finish`);
}

const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser, page;
const consoleErrors = [];
const pageErrors = [];
const coreRequests = [];
try {
  await waitHealth(server);
  browser = await chromium.launch({
    executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  page = await (await browser.newContext({ viewport: { width: 1360, height: 960 } })).newPage();
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/packs/core/') || url.includes('/packs/main/')) coreRequests.push(decodeURIComponent(url));
  });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length >= 22, null, { timeout: 60000 });

  for (const b of BOARDS) {
    console.log(`\n## ${b.fqbn}`);
    await page.selectOption('#fqbn', b.fqbn);
    await page.waitForFunction((n) => window.__fullLibraryRows?.length === n, b.libraryRows);
    // A fresh source that needs one header the pruned pack omitted.
    await page.evaluate(({ header }) => window.__fullSetTabs([
      { name: 'sketch.ino', source: `#include <${header}>\nvoid setup() {}\nvoid loop() {}\n` },
    ], 'sketch.ino'), b);
    // Drop any libraries the demo left selected; the sketch needs none.
    await page.locator('[data-testid="lib-row"] input:checked').evaluateAll((els) => els.forEach((e) => {
      e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true }));
    }));
    await page.waitForTimeout(150);

    // 1. Pruned first: fail by name, then retry with the full pack.
    const beforeFallback = coreRequests.length;
    const r1 = await runBuild(page, 1);
    const res1 = r1.result;
    const req1 = coreRequests.slice(beforeFallback);
    const rt = RUNTIME.boards.find((x) => x.fqbn === b.fqbn);
    const corePack = rt.packs.find((p) => p.kind !== 'pruned');
    const prunedPack = rt.packs.find((p) => p.kind === 'pruned');
    const prunedHits = hitsFor(req1, prunedPack);
    const fullHits = hitsFor(req1, corePack);
    check(`${b.family}: omitted header fails the pruned pack and retries the full pack`,
      res1.ok && !!res1.fallback && res1.fallback.from === 'pruned' && res1.fallback.to === 'full'
      && prunedHits === 1 && fullHits === 1,
      `fallback=${JSON.stringify(res1.fallback?.omitted)} · pruned=${prunedHits} full=${fullHits} · ${req1.map((u) => u.replace(BASE, '')).join(', ')}`);
    check(`${b.family}: fallback names the omitted content`,
      (res1.fallback?.named ?? []).includes(b.omitted)
      || (res1.fallback?.reason ?? '').includes(b.header)
      || (res1.fallback?.reason ?? '').includes(b.omitted),
      `${res1.fallback?.named?.join(', ') || res1.fallback?.reason}`);
    check(`${b.family}: retry step is visible in the build log`,
      res1.steps?.[0]?.name === 'pruned core pack omitted content → full-pack retry'
      && res1.targetNote?.includes('rebuilt from the full core pack (fallback)'),
      res1.steps?.[0]?.name);
    check(`${b.family}: fallback build produced a real ELF`,
      res1.artifact?.magic === '7f454c46' && res1.artifact?.size > 1000
      && res1.artifact?.machine === b.machine,
      `${res1.artifact?.size} B · sha ${res1.artifact?.sha256?.slice(0, 16)}… · machine ${res1.artifact?.machine}`);

    // 2. Full pack only (pruned removed from the board config): same bytes.
    await page.evaluate((fqbn) => {
      const board = window.__fullBoards.find((x) => x.fqbn === fqbn);
      board.__savedPacks = board.packs;
      board.packs = board.packs.filter((p) => p.kind !== 'pruned');
    }, b.fqbn);
    const beforeFull = coreRequests.length;
    const r2 = await runBuild(page, 2);
    const res2 = r2.result;
    const req2 = coreRequests.slice(beforeFull);
    await page.evaluate((fqbn) => {
      const board = window.__fullBoards.find((x) => x.fqbn === fqbn);
      board.packs = board.__savedPacks;
      delete board.__savedPacks;
    }, b.fqbn);

    check(`${b.family}: full-only rebuild used no pruned pack and did not fall back`,
      res2.ok && !res2.fallback && req2.every((u) => !u.includes(b.prunedKey)),
      `requests=${req2.map((u) => u.replace(BASE, '')).join(', ') || '(full pack from Cache API)'} · fallback=${!!res2.fallback}`);
    check(`${b.family}: fallback ELF is byte-identical to the full-pack ELF`,
      res1.artifact?.sha256 === res2.artifact?.sha256
      && res1.artifact?.size === res2.artifact?.size,
      `${res1.artifact?.sha256?.slice(0, 16)}… vs ${res2.artifact?.sha256?.slice(0, 16)}…`);

    // 3. Strict pruned-only: an integration that forbids the fallback must get a
    // loud, by-name failure and zero full-core requests. The same omitted-header
    // sketch is reused, so only the policy changes. Use the real UI toggle, not
    // a private test hook: this is the contract the integration pins.
    await page.check('#strict-packs');
    await page.waitForTimeout(100);
    const beforeStrict = coreRequests.length;
    const r3 = await runBuild(page, 3);
    const res3 = r3.result;
    const req3 = coreRequests.slice(beforeStrict);
    const strictFullHits = hitsFor(req3, corePack);
    check(`${b.family}: strict pruned-only fails and never fetches the full core pack`,
      res3.ok === false && res3.strictPacks === true && !res3.fallback
      && strictFullHits === 0 && !res3.artifact,
      `fullCore=${strictFullHits} · fallback=${!!res3.fallback} · ${(res3.error?.message ?? '').slice(0, 110)}`);
    check(`${b.family}: strict failure names the omitted header`,
      `${res3.error?.message ?? ''} ${res3.error?.stderr ?? ''} ${res3.targetNote ?? ''}`.includes(b.header)
      || (res3.targetNote ?? '').includes(b.omitted),
      (res3.targetNote ?? res3.error?.message ?? '').slice(0, 160));
    // The first-class contract: the toggle drove the build, the result carries
    // an actionable omission object, and the UI shows it by name and in the
    // policy badge.
    const policy = await page.evaluate(() => window.__fullPackPolicy);
    check(`${b.family}: strict toggle drove the build policy`,
      policy?.allowFullFallback === false && res3.strictPacks === true,
      `allowFullFallback=${policy?.allowFullFallback} · label=${policy?.label}`);
    check(`${b.family}: strict result carries an actionable E_PRUNED_OMISSION`,
      res3.omission?.code === 'E_PRUNED_OMISSION'
      && JSON.stringify(res3.omission.headers ?? []).includes(b.omitted)
      && /Add the named header/.test(res3.omission.message ?? '')
      && !!res3.omission.prunedPack && !!res3.omission.fullCorePack,
      `${res3.omission?.prunedPack} · ${res3.omission?.headers?.join(', ')} · full=${res3.omission?.fullCorePack}`);
    const omissionBox = await page.evaluate(() => ({
      hidden: document.getElementById('named-error').hidden,
      code: document.getElementById('named-error').dataset.code,
      text: document.getElementById('named-error').textContent,
      badge: document.getElementById('pack-policy').textContent,
    }));
    check(`${b.family}: UI shows the omission by name and the policy badge`,
      omissionBox.hidden === false && omissionBox.code === 'E_PRUNED_OMISSION'
      && omissionBox.text.includes('E_PRUNED_OMISSION') && omissionBox.text.includes(b.header)
      && /strict/.test(omissionBox.badge),
      `${omissionBox.code} · badge=${omissionBox.badge}`);
    await page.uncheck('#strict-packs');
    await page.waitForTimeout(100);
  }

  // The toggle is persisted like the board choice, so an integration or user
  // that pins strict mode keeps it after a reload.
  await page.check('#strict-packs');
  await page.waitForTimeout(200);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length >= 22, null, { timeout: 60000 });
  await page.waitForFunction(() => window.__fullSelectedLibs !== null
    && window.__fullSelectedFqbn, null, { timeout: 60000 });
  const persisted = {
    checked: await page.isChecked('#strict-packs'),
    allow: await page.evaluate(() => window.__fullAllowFullFallback),
    badge: await page.textContent('#pack-policy'),
  };
  check('strict policy toggle survives a reload',
    persisted.checked === true && persisted.allow === false,
    `checked=${persisted.checked} allow=${persisted.allow}`);
  check('policy badge shows strict before any build',
    /strict/.test(persisted.badge), persisted.badge);

  await page.screenshot({ path: SHOT, fullPage: true });
  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${consoleErrors.length} page=${pageErrors.length}`);
} catch (e) {
  console.error(`\nERROR: ${e.message}\n${serverLog.slice(-2000)}`);
  failures++;
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

console.log(`\n${failures ? `${failures} FAILED` : 'ALL PASS'} — ${SHOT}`);
process.exit(failures ? 1 : 0);
