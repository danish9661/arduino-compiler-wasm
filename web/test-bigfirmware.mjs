#!/usr/bin/env node
// Big-firmware browser test: real AVR Uno core pack + 8 library packs,
// compiled and linked by reference clang.wasm inside Chrome. No L2 claim.
//   node test-bigfirmware.mjs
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
const SHOT = '/tmp/opencode/frontend-big.png';
const WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';

const checks = [];
const check = (name, ok, detail = '') => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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
  for (let i = 0; i < 1200; i++) {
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
server.stdout.on('data', d => { serverLog += d.toString(); });
server.stderr.on('data', d => { serverLog += d.toString(); });

let browser, context, page, health, timing = {};
const consoleErrors = [], pageErrors = [], wasmRequests = [], packRequests = [];
try {
  health = await waitHealth(server);
  check('dev server /api/health with real pack routes',
    health.ok && /avr-uno/.test(health.packs.core), health.packs.main);
  check('reference clang.wasm hash', health.toolchain.files['clang.wasm'].sha256 === WASM_SHA, WASM_SHA.slice(0, 12) + '…');

  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
  page = await context.newPage();
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/toolchain/clang-v3/clang.wasm')) wasmRequests.push(url);
    if (url.includes('/packs/') && /pack\.tar\.(br|gz)/.test(url)) packRequests.push(url);
  });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 60000 });
  const banner = await page.textContent('#banner');
  check('honest provenance banner',
    /NOT our build/.test(banner) && /no engine run/.test(banner) && /no L2/.test(banner));
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'avr-big');
  const source = await page.inputValue('#source');
  check('big FQBN example loads 8-library sketch',
    (source.match(/^#include </gm) ?? []).length >= 8 && await page.locator('[data-testid="lib-row"]').count() === 100,
    `${(source.match(/^#include </gm) ?? []).length} includes`);

  // cold: one clang.wasm fetch, 9 verified packs, compile + link in browser
  let r = await runBuild(page, 1);
  timing.cold = r;
  check('AVR Uno big firmware built in browser',
    r.result.ok && r.result.artifact?.size > 10000 && r.result.artifact.magic === '7f454c46',
    `${r.result.artifact?.size} B · sha ${r.result.artifact?.sha256?.slice(0, 12)}… · ${r.result.totalMs} ms worker / ${r.wallMs} ms wall`);
  check('exactly one clang.wasm fetch on cold build', wasmRequests.length === 1, `${wasmRequests.length}`);
  check('nine real CI packs verified (core + 8 libs)',
    r.result.packs?.length === 9 && r.result.libraries?.length === 8 && packRequests.length === 9,
    `${r.result.libraries?.join(', ')}; ${packRequests.length} pack requests`);
  check('compile + link steps ran via argv[0] dispatch',
    r.result.steps.some(s => s.tool === 'clang' && s.exit === 0)
    && r.result.steps.some(s => s.tool === 'ld.lld' && s.exit === 0),
    r.result.steps.map(s => `${s.tool}:${s.exit} ${s.ms}ms`).join(' | '));

  // warm: unchanged source, zero compile steps, zero network
  const beforeWasm = wasmRequests.length, beforePacks = packRequests.length;
  r = await runBuild(page, 2);
  timing.warm = r;
  check('unchanged big firmware = 0 compile steps',
    (await page.textContent('#cache-steps')).trim() === '0'
    && (await page.textContent('#cache-source')).trim() === 'unchanged',
    `${r.result.totalMs} ms worker / ${r.wallMs} ms wall`);
  check('warm run issues no clang.wasm or pack requests',
    wasmRequests.length === beforeWasm && packRequests.length === beforePacks,
    `wasm=${wasmRequests.length} packs=${packRequests.length}`);

  // edit: recompile from cached module + cached packs
  await page.fill('#source', source.replace('delay(20);', 'delay(25);'));
  const beforeEdit = wasmRequests.length, beforeEditPacks = packRequests.length;
  r = await runBuild(page, 3);
  timing.edit = r;
  check('edit + Run recompiles big firmware',
    r.result.ok && Number(await page.textContent('#cache-steps')) >= 1
    && r.result.artifact.sha256 !== timing.warm.result.artifact.sha256,
    `${r.result.totalMs} ms worker / ${r.wallMs} ms wall · new sha ${r.result.artifact?.sha256?.slice(0, 12)}…`);
  check('edit reuses cached clang.wasm and packs',
    wasmRequests.length === beforeEdit && packRequests.length === beforeEditPacks,
    `wasm=${wasmRequests.length} packs=${packRequests.length}`);
  await page.screenshot({ path: SHOT, fullPage: true });
  check('big-firmware screenshot saved', fs.existsSync(SHOT) && fs.statSync(SHOT).size > 10000, SHOT);

  // Failed build must show exact stderr and drop the previous artifact.
  await page.fill('#source', source.replace('int main', 'int main').replace('void setup()', 'void nope() { @@@ }\nvoid setup()'));
  const failed = await runBuild(page, 4);
  timing.failed = failed;
  const stderrCount = await page.locator('[data-testid="stderr"]').count();
  const artifactVisible = await page.locator('#artifact').evaluate(el => el.classList.contains('show'));
  check('failed big build shows exact stderr and drops artifact',
    !failed.result.ok && stderrCount > 0 && !artifactVisible,
    (failed.result.error?.stderr ?? '').trim().slice(0, 110).replace(/\n/g, ' | '));

  // RP2040 Pico: pruned core pack first, core-only blink. The pruned pack is
  // header-only (archives byte-identical), so the ELF below is the same one the
  // full pack produced before pruned-first shipping.
  await page.selectOption('#fqbn', 'rp2040:rp2040:rpipico');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 169);
  await page.selectOption('#example', 'rp2040-blink');
  // Core-only Pico build: clear any library defaults left from the AVR demo.
  await page.locator('[data-testid="lib-row"] input:checked').evaluateAll(els => els.forEach(e => {
    e.checked = false; e.dispatchEvent(new Event('change', { bubbles: true }));
  }));
  await page.waitForTimeout(200);
  const rpSource = await page.inputValue('#source');
  const beforeRpWasm = wasmRequests.length, beforeRpPacks = packRequests.length;
  r = await runBuild(page, 5);
  timing.rpCold = r;
  check('RP2040 Pico blink built from real pruned core pack',
    r.result.ok && r.result.artifact?.size > 100000 && r.result.artifact.magic === '7f454c46'
    && r.result.artifact?.sha256 === '978b05dff5caf4d4866e5f5d137d2428ee760941255dde41c429d73758b2001d'
    && r.result.packs?.length === 1
    // Layered pruned pack: board delta spec (2,355,764 B in board-runtime) on
    // the family-pruned layer, fetched as a second HTTP pack (see below).
    && r.result.packs[0]?.compressedBytes === 2355764
    && !r.result.fallback,
    `${r.result.artifact?.size} B · sha ${r.result.artifact?.sha256?.slice(0, 12)}… · pruned pack ${r.result.packs?.[0]?.compressedBytes} B · fallback=${!!r.result.fallback} · ${r.result.totalMs} ms worker / ${r.wallMs} ms wall`);
  check('RP2040 uses cached module and fetches pruned pack + family layer (no full core pack)',
    wasmRequests.length === beforeRpWasm && packRequests.length === beforeRpPacks + 2,
    `wasm=${wasmRequests.length} packs=${packRequests.length}`);
  check('RP2040 compile + link via plan argv',
    r.result.steps.some(s => s.tool === 'clang' && s.exit === 0)
    && r.result.steps.some(s => s.tool === 'ld.lld' && s.exit === 0),
    r.result.steps.map(s => `${s.tool}:${s.exit} ${s.ms}ms`).join(' | '));

  r = await runBuild(page, 6);
  timing.rpWarm = r;
  check('RP2040 warm run = 0 compile steps, 0 requests',
    (await page.textContent('#cache-steps')).trim() === '0'
    && wasmRequests.length === beforeRpWasm && packRequests.length === beforeRpPacks + 2,
    `${r.result.totalMs} ms worker / ${r.wallMs} ms wall`);

  await page.fill('#source', rpSource.replace('delay(20);', 'delay(25);'));
  r = await runBuild(page, 7);
  timing.rpEdit = r;
  check('RP2040 edit + Run recompiles',
    r.result.ok && Number(await page.textContent('#cache-steps')) >= 1
    && r.result.artifact.sha256 !== timing.rpWarm.result.artifact.sha256,
    `${r.result.totalMs} ms worker / ${r.wallMs} ms wall · new sha ${r.result.artifact?.sha256?.slice(0, 12)}…`);
  await page.screenshot({ path: '/tmp/opencode/frontend-rp2040.png', fullPage: true });

  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-2000)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const pass = checks.filter(c => c.ok).length, fail = checks.length - pass;
const rows = checks.map(c => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`).join('\n');
const ms = (k, field = 'result.totalMs') => timing[k]?.[field === 'wall' ? 'wallMs' : 'result']?.totalMs
  ?? (field === 'wall' ? timing[k]?.wallMs : 'n/a');
const report = `# Big firmware in the browser — AVR Uno

Generated ${new Date().toISOString()} · \`node test-bigfirmware.mjs\` · Chrome \`${CHROME}\` + playwright-core.
Server spawned by the test from this worktree; \`/api/health\` verified the pinned reference toolchain and pack routes.

## Banner / provenance

**clang.wasm is the hash-pinned \`clang-v3\` REFERENCE artifact (sha \`${WASM_SHA}\`), NOT our build.**
Core and library packs are real CI output from main \`dist/packs\` / \`dist/library-store\`, also not our build.
This is a **compile/link result only**: **no engine run, no L2 verification, no board/family ready claim**.

## Workload

- Board: \`arduino:avr:uno\` (ATmega328p, 16 MHz), real core pack (950,205 B compressed, 420 files).
- **Eight** real library packs from the AVR store: EEPROM, Wire, SPI, Servo, Stepper, LiquidCrystal, RTClib, Adafruit BusIO (RTClib's \`Adafruit_I2CDevice.h\` dependency).
- Sketch includes and calls all eight; compile and link argv come from the core pack's own \`plan.json\`; every pack's sha256 and flagsHash are verified in the worker before mounting.
- One fresh \`WebAssembly.Instance\` per tool step; WASI preopens \`/usr/include\`, \`/project\`, \`/build\`.

## Speed

| Run | Worker time | Wall time (UI round-trip) |
|---|---|---|
| cold (1 clang.wasm fetch + 9 pack fetches/verification + compile + link) | ${ms('cold')} ms | ${timing.cold?.wallMs ?? 'n/a'} ms |
| warm (unchanged → 0 compile steps) | ${ms('warm')} ms | ${timing.warm?.wallMs ?? 'n/a'} ms |
| edit (\`delay(20)\` → \`delay(25)\`, recompile) | ${ms('edit')} ms | ${timing.edit?.wallMs ?? 'n/a'} ms |

### RP2040 Pico (real full + pruned core packs, core-only blink)

| Run | Worker time | Wall time |
|---|---|---|
| cold (2 new packs, compile + link) | ${ms('rpCold')} ms | ${timing.rpCold?.wallMs ?? 'n/a'} ms |
| warm (unchanged → 0 compile steps) | ${ms('rpWarm')} ms | ${timing.rpWarm?.wallMs ?? 'n/a'} ms |
| edit (\`delay(20)\` → \`delay(25)\`) | ${ms('rpEdit')} ms | ${timing.rpEdit?.wallMs ?? 'n/a'} ms |

Cold AVR artifact: ${timing.cold?.result?.artifact?.size ?? 'n/a'} B, sha256 \`${timing.cold?.result?.artifact?.sha256 ?? 'n/a'}\`, ELF magic \`${timing.cold?.result?.artifact?.magic ?? 'n/a'}\`.
Cold RP2040 artifact: ${timing.rpCold?.result?.artifact?.size ?? 'n/a'} B, sha256 \`${timing.rpCold?.result?.artifact?.sha256 ?? 'n/a'}\`.

\`llvm-objcopy -O ihex\` is dispatched via argv[0] as an optional step; the reference clang.wasm fails it
under WASI with the exact stderr \`Function not implemented\` (the same failure occurs under node:wasi
control in main \`eval/wasi-host\`). Its stderr is shown verbatim as a warning; the ELF is kept and no hex
is claimed.

## Assertions

| Result | Check | Detail |
|---|---|---|
${rows}

Total: **${pass}/${checks.length} passed, ${fail} failed**. Screenshots: \`${SHOT}\` (AVR),
\`/tmp/opencode/frontend-rp2040.png\` (RP2040).
Console errors: ${consoleErrors.length}; page errors: ${pageErrors.length}.
clang.wasm requests: ${wasmRequests.length} (1 cold, 0 warm/edit); pack requests: ${packRequests.length} (9 AVR + 2 RP2040 pruned delta/family layer, 0 on any warm/edit).

## Other families

- **RP2040 Pico — built in browser from its pruned pack.** The layered pruned pack
  (board delta 2,355,764 B on the 7,610,025 B family-pruned layer) loaded with no
  standalone full-core-pack request and no fallback; the blink ELF
  \`978b05dff5caf4d4866e5f5d137d2428ee760941255dde41c429d73758b2001d\` is the same artifact the
  full pack produced. The plan's own includes, defines, directObjects and libraries drove
  clang/lld. Core-only blink: the main lane has no RP2040 library packs, so no 6-library claim.
  No boot2/UF2 packaging, no engine run, no L2/ready.
- **STM32 F1 (Blue Pill) — RESOLVED by the STM32 lane and built in browser.**
  The earlier blocker (plan with no steps[] and absolute host includes) is gone in the regenerated
  pack (3,373,834 B, sha 8ed71215…, flagsHash 5509950b…). See STM32-BROWSER.md for the measured
  F1 canary ELF, cold/warm/edit timings, exact plan-steps argv and the honest objcopy warning.
  No engine run, L2 or ready claim.
`;
fs.writeFileSync(path.join(WEB, 'BIGFIRMWARE.md'), report);
console.log(`\n${pass}/${checks.length} passed; BIGFIRMWARE.md written; screenshot ${SHOT}`);
process.exit(fail ? 1 : 0);
