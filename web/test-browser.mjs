#!/usr/bin/env node
// Browser acceptance test for the FQBN-based firmware UI (no legacy controls).
//   node web/test-browser.mjs
// Uses playwright-core + /usr/bin/google-chrome and spawns dev-server.mjs.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const CHROME = '/usr/bin/google-chrome';
const SHOT = '/tmp/opencode/frontend.png';
const EXPECT_WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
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
  for (let i = 0; i < 900; i++) {
    const s = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (s.n > before && !s.busy && s.result) return { result: s.result, wallMs: Date.now() - started };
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

let browser, context, page, health;
const consoleErrors = [], pageErrors = [], wasmRequests = [], bundleRequests = [];
const timings = {};
try {
  health = await waitHealth(server);
  check('dev server /api/health', health.ok,
    `clang-v3 reference files verified: ${Object.keys(health.toolchain.files).join(', ')}`);
  check('server serves the pinned reference hash',
    health.toolchain.files['clang.wasm'].sha256 === EXPECT_WASM_SHA, EXPECT_WASM_SHA.slice(0, 12) + '…');
  check('health lists exactly clang.wasm + include.tgz (no bundle.json)',
    Object.keys(health.toolchain.files).sort().join(',') === 'clang.wasm,include.tgz',
    Object.keys(health.toolchain.files).join(', '));

  browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  context = await browser.newContext({ viewport: { width: 1360, height: 940 } });
  page = await context.newPage();
  page.on('request', (req) => {
    if (req.url().includes('/toolchain/clang-v3/clang.wasm')) wasmRequests.push(req.url());
    if (req.url().includes('/toolchain/clang-v3/bundle.json')) bundleRequests.push(req.url());
  });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });
  const banner = await page.textContent('#banner');
  check('UI loads with honest provenance banner',
    /NOT our build/.test(banner) && /no L2 verification/i.test(banner),
    'reference clang.wasm; no L2 / no ready');
  check('editor, FQBN/example selects, full Run and progress present',
    await page.locator('#source').isVisible() && await page.locator('#fqbn').isVisible()
    && await page.locator('#example').isVisible() && await page.locator('#build-firmware').isVisible()
    && await page.locator('#progress-fill').count() === 1);
  check('legacy Build mode / Target triple controls removed',
    await page.locator('#mode').count() === 0 && await page.locator('#target').count() === 0
    && await page.locator('#run').count() === 0, 'no legacy controls in DOM');
  check('FQBN dropdown lists all 15 verified boards',
    await page.locator('#fqbn option').count() === 15, '15 options');

  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'avr-big');
  check('Uno example sketch loaded from real eval/m0 canary',
    (await page.inputValue('#source')).includes('#include <EEPROM.h>'),
    'AVR big-firmware demo');

  // 1. cold AVR build through the FQBN UI
  let r = await runBuild(page, 1);
  timings.cold = r;
  check('AVR Run produces ELF bytes',
    r.result.ok && r.result.artifact?.size > 100 && r.result.artifact.magic === '7f454c46',
    `${r.result.artifact?.size} B, sha ${r.result.artifact?.sha256?.slice(0, 12)}…, ${r.result.totalMs} ms worker / ${r.wallMs} ms wall`);
  check('cold build fetched clang.wasm exactly once', wasmRequests.length === 1, `${wasmRequests.length} request(s)`);
  check('browser never requests bundle.json', bundleRequests.length === 0, `${bundleRequests.length} request(s)`);
  check('build steps report exact ms timings',
    (r.result.steps ?? []).length >= 2 && (r.result.steps ?? []).every((s) => Number.isFinite(s.ms)),
    (r.result.steps ?? []).map((s) => `${s.name}:${s.ms}ms`).join(' '));
  const cli = await page.locator('#cli-output [data-testid="cli-line"]').allTextContents();
  check('arduino-cli style flash/RAM report printed',
    cli.some((l) => /^Sketch uses [\d,]+ bytes \(\d+%\) of program storage space/.test(l))
    && cli.some((l) => /^Global variables use [\d,]+ bytes/.test(l)),
    cli.slice(1, 3).join(' | '));

  // 2. unchanged source: warm result, zero compiles
  const beforeWarm = wasmRequests.length;
  r = await runBuild(page, 2);
  timings.warm = r;
  check('unchanged source = 0 compile steps',
    await page.evaluate(() => window.__fullReused === true)
    && r.result.cache?.compileSteps === 0 && r.result.cache?.source === 'unchanged',
    `steps=${r.result.cache?.compileSteps}, source=${r.result.cache?.source}`);
  check('warm Run issues no clang.wasm request', wasmRequests.length === beforeWarm,
    `${wasmRequests.length} total request(s)`);

  // 3. edit -> recompile with a new artifact
  const edited = (await page.inputValue('#source')).replace('delay(20);', 'delay(25);');
  await page.fill('#source', edited);
  const beforeEdit = wasmRequests.length;
  r = await runBuild(page, 3);
  timings.edit = r;
  check('edit then Run recompiles with a new artifact',
    r.result.ok && r.result.artifact.sha256 !== timings.warm.result.artifact.sha256
    && await page.evaluate(() => window.__fullReused === false),
    `${r.result.totalMs} ms, new sha ${r.result.artifact?.sha256?.slice(0, 12)}…`);
  check('edit Run reuses cached clang.wasm (no request)', wasmRequests.length === beforeEdit,
    `${wasmRequests.length} total request(s)`);
  check('Cache API reported a hit or worker-cached module',
    /cache-hit|module in worker/.test(await page.textContent('#cache-clang')),
    await page.textContent('#cache-clang'));

  // 4. failed build: exact stderr, no artifact
  await page.fill('#source', 'this is not valid C++;\n');
  r = await runBuild(page, 4);
  timings.failed = r;
  const statusText = await page.textContent('#status');
  const stderrShown = await page.locator('[data-testid="stderr"]').count();
  const namedPreflight = /E_MISSING_ARDUINO_ENTRYPOINTS/.test(r.result.error?.message ?? '');
  const artifactVisible = await page.locator('#artifact').evaluate((el) => el.classList.contains('show'));
  check('failed build shows exact stderr and drops the old artifact',
    !r.result.ok && (stderrShown > 0 || namedPreflight)
    && (/error:/.test(r.result.error?.stderr ?? '') || namedPreflight)
    && /FAILED/.test(statusText) && !artifactVisible,
    (r.result.error?.stderr ?? '').trim().slice(0, 90).replace(/\n/g, ' '));
  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);

  await page.screenshot({ path: SHOT, fullPage: true });
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-2000)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const pass = checks.filter((c) => c.ok).length;
const failed = checks.length - pass;
const rows = checks.map((c) => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`).join('\n');
const ms = (k) => timings[k] ? `${timings[k].result.totalMs} ms worker / ${timings[k].wallMs} ms wall` : 'n/a';
const artifact = (k) => timings[k]?.result?.artifact
  ? `${timings[k].result.artifact.size} B · \`${timings[k].result.artifact.sha256}\`` : 'n/a';
const report = `# Browser test — FQBN firmware UI\n\nGenerated ${new Date().toISOString()} · \`node web/test-browser.mjs\` · Chrome \`${CHROME}\` via playwright-core.\n\n`
  + `## Provenance\n\nThe toolchain is the **hash-pinned clang-v3 reference** (\`clang.wasm\` sha \`${EXPECT_WASM_SHA}\`), **NOT our build**.\n`
  + `Compile artifacts only: **no L2 verification, no board/family ready claim**. The only public compile path is FQBN selection + board options.\n\n`
  + `## Timings\n\n| Run | Worker time | Wall time |\n|---|---|---|\n| cold (Uno big firmware) | ${ms('cold')} |\n| warm (unchanged source → 0 compiles) | ${ms('warm')} |\n| edit (new source → recompile) | ${ms('edit')} |\n\n`
  + `## Artifacts\n\n| Run | ELF |\n|---|---|\n| cold | ${artifact('cold')} |\n| edit | ${artifact('edit')} |\n\n`
  + `## Assertions\n\n| Result | Check | Detail |\n|---|---|---|\n${rows}\n\n`
  + `Total: **${pass}/${checks.length} passed, ${failed} failed**.\nScreenshot: \`${SHOT}\`.\n`
  + `Console errors: ${consoleErrors.length}; page errors: ${pageErrors.length}.\nclang.wasm network requests: ${wasmRequests.length}.\n`;
fs.writeFileSync(path.join(WEB, 'TEST.md'), report);
console.log(`\n${pass}/${checks.length} passed; TEST.md written; screenshot ${SHOT}`);
process.exit(failed ? 1 : 0);
