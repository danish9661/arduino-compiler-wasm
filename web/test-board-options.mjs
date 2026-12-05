#!/usr/bin/env node
// Playwright test for Arduino-IDE style board options in the full UI.
//   node web/test-board-options.mjs
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const CHROME = '/usr/bin/google-chrome';
const REPORT = path.join(WEB, 'BOARD-OPTIONS-REPORT.json');
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
async function buildState(page) {
  return page.evaluate(() => ({
    n: window.__fullBuildCount || 0,
    busy: document.getElementById('build-firmware').disabled,
    result: window.__fullLastResult,
    status: document.getElementById('status')?.textContent ?? '',
    named: document.getElementById('named-error')?.dataset.code ?? '',
    statusText: document.getElementById('status')?.textContent ?? '',
  }));
}
async function waitBuild(page, before) {
  for (let i = 0; i < 900; i++) {
    const s = await buildState(page);
    if (s.n > before && !s.busy && s.result) return s.result;
    // A named refusal ends the run without posting to the worker. Fail fast
    // with the real reason instead of burning the full polling budget.
    if (s.n > before && s.named && s.named !== 'E_NO_HARVESTED_PLAN') {
      throw new Error(`build refused: ${s.named} · ${s.statusText}`);
    }
    await sleep(300);
  }
  const s = await buildState(page);
  throw new Error(`build did not finish in time (n=${s.n} before=${before} busy=${s.busy} named=${s.named} status=${s.statusText})`);
}
async function changeOption(page, menu, value) {
  await page.selectOption(`#board-options select[data-menu="${menu}"]`, value);
  await page.waitForFunction(([m, v]) => window.__fullOptions?.[m] === v, [menu, value]);
}

const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });
let browser, context, page;
const consoleErrors = [], pageErrors = [];
try {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) break; } catch { /* wait */ }
    await sleep(250);
  }
  const manifest = await (await fetch(BASE + 'board-options.json')).json();
  check('board-options.json covers all 14 FQBNs',
    manifest.boards.length === 14 && manifest.boards.every((b) => b.menus.length >= 3),
    `${manifest.boards.length} boards`);

  const byFqbn = (f) => manifest.boards.find((b) => b.fqbn === f);
  const menu = (f, id) => byFqbn(f).menus.find((m) => m.id === id);
  // --- checklist per family ---------------------------------------------------
  const cases = [
    ['arduino:avr:nano:cpu=atmega328old', 'cpu', true, ['atmega328', 'atmega328old']],
    ['arduino:avr:nano:cpu=atmega328old', 'clock', false, []],
    ['arduino:avr:nano:cpu=atmega328old', 'bod', false, []],
    ['rp2040:rp2040:rpipico', 'flash', true, ['2097152_0']],
    ['rp2040:rp2040:rpipico', 'freq', true, ['133']],
    ['rp2040:rp2040:rpipico', 'opt', true, ['Small']],
    ['rp2040:rp2040:rpipico', 'usbstack', true, ['picosdk']],
    ['rp2040:rp2040:rpipico', 'boot2', false, []],
    ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 'pnum', true, ['BLUEPILL_F103C8']],
    ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 'xserial', true, ['generic']],
    ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 'opt', true, ['osstd']],
    ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 'fab', false, []],
    ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 'clock', false, []],
    ['esp32:esp32:esp32', 'FlashSize', true, ['4M', '8M']],
    ['esp32:esp32:esp32', 'FlashMode', true, ['dio']],
    ['esp32:esp32:esp32', 'FlashFreq', true, ['80']],
    ['esp32:esp32:esp32', 'PartitionScheme', true, ['default', 'no_ota']],
    ['esp32:esp32:esp32', 'CPUFreq', true, ['240']],
    ['esp32:esp32:esp32', 'PSRAM', true, ['disabled']],
    ['esp32:esp32:esp32', 'DebugLevel', true, ['none']],
    ['esp32:esp32:esp32', 'UploadSpeed', true, ['921600']],
  ];
  for (const [fqbn, id, available, values] of cases) {
    const m = menu(fqbn, id);
    const ok = !!m && m.available === available
      && (available ? values.every((v) => m.options.some((o) => o.value === v))
        : /no .*menu\./.test(m.reason ?? ''));
    check(`checklist: ${fqbn.split(':').slice(-1)[0]} / ${id} ${available ? 'present' : 'named-unavailable'}`,
      ok, available ? `${m?.options.length} values` : (m?.reason ?? '').slice(0, 80));
  }
  check('Upload Speed is informational only',
    menu('esp32:esp32:esp32', 'UploadSpeed').informational === true
    && menu('esp32:esp32:esp32', 'UploadSpeed').options.every((o) => o.harvested === false),
    'flash-time only; no compile flag');

  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 14, null, { timeout: 60000 });

  // --- UI dropdowns per family ------------------------------------------------
  for (const [fqbn, count] of [
    ['arduino:avr:nano:cpu=atmega328old', 3],
    ['rp2040:rp2040:rpipico', 5],
    ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', 5],
    ['esp32:esp32:esp32', 8],
  ]) {
    await page.selectOption('#fqbn', fqbn);
    await page.waitForFunction((n) => document.querySelectorAll('[data-testid="board-option"]').length === n,
      count, { timeout: 30000 });
    const rows = await page.locator('[data-testid="board-option"]').evaluateAll((els) => els.map((e) => ({
      menu: e.dataset.menu, available: e.dataset.available,
      disabled: e.querySelector('select').disabled,
      why: e.querySelector('.why')?.textContent ?? '',
    })));
    check(`UI dropdowns for ${fqbn.split(':').slice(-1)[0]}`, rows.length === count
      && rows.every((r) => r.available === String(!r.disabled)),
    rows.map((r) => `${r.menu}:${r.available}`).join(' '));
  }

  // --- ESP32 flash size changes argv, image metadata and cache key -----------
  await page.selectOption('#fqbn', 'esp32:esp32:esp32');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 102);
  await page.selectOption('#example', 'esp32-canary');
  let before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  const baseBuild = await waitBuild(page, before);
  const beforeArgv = (baseBuild.steps?.[0]?.argv ?? []).join(' ');
  await changeOption(page, 'FlashSize', '8M');
  before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  const wide = await waitBuild(page, before);
  check('ESP32 Flash Size changes selected options + cache key',
    wide.ok && (wide.options ?? []).some((o) => o.id === 'FlashSize' && o.value === '8M')
    && await page.evaluate(() => window.__fullReused === false),
    `options=${(wide.options ?? []).filter((o) => !o.default).map((o) => `${o.id}=${o.value}`).join(',')}`);
  check('ESP32 Flash Size feeds the 0xE9 image writer',
    wide.merged?.flashSize === '8MB' && wide.merged?.size === 8 * 1024 * 1024
    && (wide.merged?.appBinMagic ?? '').startsWith('e9'),
    `merged ${wide.merged?.size} B · ${wide.merged?.flashMode}/${wide.merged?.flashSize}/${wide.merged?.flashFreq}`);
  const cli = await page.locator('#cli-output [data-testid="cli-line"]').allTextContents();
  check('CLI summary includes FQBN, options and image offsets',
    cli.some((l) => /^Board: esp32:esp32:esp32 · options:/.test(l))
    && cli.some((l) => /^Offsets: /.test(l)) && cli.some((l) => /^Image: /.test(l)),
    cli.filter((l) => /^Board:|^Offsets:|^Image:/.test(l)).join(' | ').slice(0, 200));

  // --- unsupported combination: named error, no fake build -------------------
  await changeOption(page, 'PartitionScheme', 'no_ota');
  before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  // The refusal is synchronous in the UI; wait for the real DOM state, not a
  // fixed 10 s budget that can expire under concurrent browser load.
  await page.waitForFunction((n) => window.__fullBuildCount > n
    && document.getElementById('named-error')?.dataset.code === 'E_NO_HARVESTED_PLAN',
  before, { timeout: 60000 });
  const named = await page.evaluate(() => ({
    code: document.getElementById('named-error').dataset.code,
    text: document.getElementById('named-error').textContent,
    artifact: document.getElementById('artifact').classList.contains('show'),
    status: document.getElementById('status').textContent,
  }));
  check('unharvested Partition Scheme gives a named error, no artifact',
    named.code === 'E_NO_HARVESTED_PLAN' && /no harvested/.test(named.text)
    && !named.artifact && /FAILED/.test(named.status),
    named.text.slice(0, 130));

  // --- RP2040 flash size alters harvested argv tokens ------------------------
  await page.selectOption('#fqbn', 'rp2040:rp2040:rpipico');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100
    && document.getElementById('fqbn').value === 'rp2040:rp2040:rpipico');
  await page.selectOption('#example', 'rp2040-blink');
  // Let the async FQBN/example state settle before starting the next build;
  // after a named refusal the result panel can still be finishing its render.
  await page.waitForFunction(() => !document.getElementById('build-firmware').disabled
    && window.__fullBoards?.length === 14, null, { timeout: 30000 });
  await sleep(400);
  const flashMenu = menu('rp2040:rp2040:rpipico', 'flash');
  const other = flashMenu.options.find((o) => o.value !== '2097152_0' && o.planInputs.length > 0);
  await changeOption(page, 'flash', other.value);
  before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  const rp = await waitBuild(page, before);
  const argv = (rp.steps?.[0]?.argv ?? []).join(' ');
  check('RP2040 Flash Size token appears in harvested argv',
    (rp.options ?? []).some((o) => o.id === 'flash' && o.value === other.value)
    && other.planInputs.some((p) => argv.includes(p.token)),
    `value=${other.value} token=${other.planInputs[0]?.token.slice(0, 40)}`);
  check('no console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-1400)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const pass = checks.filter((c) => c.ok).length;
const failed = checks.length - pass;
const rows = checks.map((c) => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|')} |`).join('\n');
fs.writeFileSync(REPORT, JSON.stringify({
  schema: 1, generatedAt: new Date().toISOString(), pass, failed,
  checks, provenance: 'Installed cores boards.txt + read-only main eval/m0. No L2 / ready claim.',
}, null, 2) + '\n');
console.log(`\n${pass}/${checks.length} passed; report ${REPORT}`);
process.exit(failed ? 1 : 0);
