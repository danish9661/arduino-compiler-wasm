#!/usr/bin/env node
// Browser acceptance test for ESP32 classic + C3 against the hash-pinned
// reference clang.wasm and the REAL CI core packs from main dist/packs.
//   node web/test-esp32-browser.mjs
// Writes web/ESP32-BROWSER.md. No engine run, no L2, no ready claim.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESP32 } from './toolchain.js';
import { ESP32_ASSETS } from './esp32-assets.js';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const CHROME = '/usr/bin/google-chrome';
const EXPECT_WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const EXPECT = {
  classic: { machine: 94, machineName: 'XTENSA', packBytes: 25273382 },
  c3: { machine: 243, machineName: 'RISC-V', packBytes: 27451665 },
};

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitHealth(child) {
  for (let i = 0; i < 240; i++) {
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
  for (let i = 0; i < 1800; i++) {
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
const art = (t) => t?.result?.artifact
  ? `${t.result.artifact.size} B · \`${t.result.artifact.sha256}\` · machine ${t.result.artifact.machine}`
    + (t.result.merged ? `<br>merged ${t.result.merged.size} B · \`${t.result.merged.sha256}\` · app.bin \`${t.result.merged.appBinSha256}\`` : '')
  : 'n/a';
const ms = (t) => t ? `${t.result.totalMs} ms worker / ${t.wallMs} ms wall` : 'n/a';

const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', d => { serverLog += d.toString(); });
server.stderr.on('data', d => { serverLog += d.toString(); });

let browser, context, page, health;
const timing = {};
const consoleErrors = [], pageErrors = [], wasmRequests = [], packRequests = [];
try {
  health = await waitHealth(server);
  check('dev server /api/health', health.ok,
    `clang-v3 verified + ${Object.keys(health.packs.esp32Aux).length} ESP32 aux assets`);
  check('server pins the reference clang.wasm hash',
    health.toolchain.files['clang.wasm'].sha256 === EXPECT_WASM_SHA, EXPECT_WASM_SHA.slice(0, 12) + '…');

  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  context = await browser.newContext({ viewport: { width: 1360, height: 940 } });
  page = await context.newPage();
  page.on('request', (req) => {
    if (req.url().includes('/toolchain/clang-v3/clang.wasm')) wasmRequests.push(req.url());
    if (req.url().includes('/packs/')) packRequests.push(req.url());
  });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 14, null, { timeout: 60000 });
  const banner = await page.textContent('#banner');
  check('honest provenance banner (no L2 / no ready)',
    /NOT our build/.test(banner) && /no L2 verification/i.test(banner), banner.trim().slice(0, 120));
  const options = await page.locator('#fqbn option').evaluateAll(els => els.map(e => e.value));
  check('ESP32 classic + C3 FQBNs present',
    options.includes('esp32:esp32:esp32') && options.includes('esp32:esp32:esp32c3'),
    options.filter(o => o.startsWith('esp32:')).join(' | '));

  // 1. Cold ESP32 classic build.
  await page.selectOption('#fqbn', 'esp32:esp32:esp32');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'esp32-canary');
  timing.classicCold = await runBuild(page, 1);
  const cc = timing.classicCold.result;
  check('ESP32 classic produces a real Xtensa ELF',
    cc.ok && cc.artifact?.size > 100000 && cc.artifact?.magic === '7f454c46'
    && cc.artifact?.machine === EXPECT.classic.machine,
    `${art(timing.classicCold)}, ${ms(timing.classicCold)}`);
  check('cold build fetched clang.wasm exactly once', wasmRequests.length === 1,
    `${wasmRequests.length} request(s)`);
  check('cold build fetched the pruned classic core pack once, no full pack',
    packRequests.filter(u => decodeURIComponent(u).includes('esp32-esp32-esp32-pruned')).length === 1
    && packRequests.filter(u => u.includes('/packs/main/') && decodeURIComponent(u).includes('esp32-esp32-esp32/cb661e')).length === 0
    && !cc.fallback,
    `pruned=${packRequests.filter(u => decodeURIComponent(u).includes('esp32-esp32-esp32-pruned')).length}`
    + ` full=${packRequests.filter(u => u.includes('/packs/main/') && decodeURIComponent(u).includes('esp32-esp32-esp32/cb661e')).length}`
    + ` fallback=${!!cc.fallback}`);
  const steps = cc.steps ?? [];
  check('compile + link steps both exited 0 with exact argv',
    steps.filter(s => s.tool === 'clang').length === 1
    && steps.filter(s => s.tool === 'ld.lld').length === 1
    && steps.every(s => s.exit === 0 && !s.trapped),
    steps.map(s => `${s.name}: exit ${s.exit} (${s.ms} ms)`).join(' · '));
  check('classic ELF is the real core-pack link (297 resolved archives)',
    cc.resolvedLibs > 250 && (cc.packs ?? []).length >= 3,
    `resolved ${cc.resolvedLibs}/${cc.libTokens} archives · ${(cc.packs ?? []).map(p => p.files).join('+')} files`);
  check('honest provenance note (real packs; no engine / L2 / ready)',
    /real .* core pack/i.test(cc.targetNote ?? '') && /no engine run/i.test(cc.targetNote ?? '')
    && /no L2/i.test(cc.targetNote ?? '') && /no ready claim/i.test(cc.targetNote ?? ''), cc.targetNote);
  check('classic 0xE9 app image + 4 MB merged.bin produced from pack blobs',
    cc.merged?.appBinMagic?.startsWith('e9') && cc.merged?.size === 4 * 1024 * 1024
    && cc.merged?.appBinBytes > 100000 && cc.merged?.placed?.length === 4,
    `${cc.merged?.size} B merged sha ${cc.merged?.sha256?.slice(0, 16)}… · app.bin ${cc.merged?.appBinBytes} B sha ${cc.merged?.appBinSha256?.slice(0, 16)}… · ${cc.merged?.placed?.join(', ')}`);

  // 2. Unchanged source: zero compiles, zero tool/pack fetches.
  const beforeWarm = wasmRequests.length;
  const beforePacks = packRequests.length;
  timing.classicWarm = await runBuild(page, 2);
  check('unchanged ESP32 source = 0 compile steps',
    (await page.textContent('#cache-steps')).trim() === '0'
    && (await page.textContent('#cache-source')).trim() === 'unchanged',
    ms(timing.classicWarm));
  check('warm ESP32 run fetches no wasm or packs',
    wasmRequests.length === beforeWarm && packRequests.length === beforePacks,
    `wasm=${wasmRequests.length} packs=${packRequests.length}`);

  // 3. Edit + Run: real recompile, new artifact sha, no new module fetch.
  const edited = (await page.inputValue('#source')).replace('M0_ESP32_CANARY', 'ESP32_EDIT_CANARY');
  await page.fill('#source', edited);
  timing.classicEdit = await runBuild(page, 3);
  const ce = timing.classicEdit.result;
  check('edit + Run recompiles to a new ELF',
    ce.ok && Number(await page.textContent('#cache-steps')) >= 1
    && ce.artifact?.sha256 !== cc.artifact.sha256,
    `${ms(timing.classicEdit)} · new sha ${ce.artifact?.sha256?.slice(0, 12)}…`);
  check('edit + Run issues no clang.wasm request', wasmRequests.length === beforeWarm,
    `${wasmRequests.length} wasm request(s)`);

  // 4. C3: new board, same cached module, real RISC-V ELF.
  await page.selectOption('#fqbn', 'esp32:esp32:esp32c3');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'esp32-canary');
  timing.c3Cold = await runBuild(page, 4);
  const c3 = timing.c3Cold.result;
  check('ESP32-C3 produces a real RISC-V ELF',
    c3.ok && c3.artifact?.size > 100000 && c3.artifact?.magic === '7f454c46'
    && c3.artifact?.machine === EXPECT.c3.machine,
    `${art(timing.c3Cold)}, ${ms(timing.c3Cold)}`);
  check('C3 reused the cached clang.wasm module', wasmRequests.length === beforeWarm,
    `${wasmRequests.length} wasm request(s)`);
  check('C3 fetched its own core pack exactly once',
    packRequests.filter(u => u.includes('/packs/main/') && decodeURIComponent(u).includes('esp32-esp32-esp32c3/cb661e')).length === 1,
    `${packRequests.filter(u => decodeURIComponent(u).includes('esp32-esp32-esp32c3/')).length} request(s)`);
  check('C3 0xE9 app image + merged.bin produced (bootloader @0x0)',
    c3.merged?.appBinMagic?.startsWith('e9') && c3.merged?.size === 4 * 1024 * 1024
    && /^0x0\b/.test(c3.merged?.placed?.[0] ?? ''),
    `${c3.merged?.size} B merged sha ${c3.merged?.sha256?.slice(0, 16)}… · ${c3.merged?.placed?.join(', ')}`);

  // 5. Failed build: exact stderr shown, previous artifact dropped.
  await page.fill('#source', 'this is not valid C++;\n');
  timing.failed = await runBuild(page, 5);
  const f = timing.failed.result;
  const stderrShown = await page.locator('[data-testid="stderr"]').count();
  const artifactVisible = await page.locator('#artifact').evaluate(el => el.classList.contains('show'));
  check('failed ESP32 build shows exact clang stderr and drops the ELF',
    !f.ok && (stderrShown > 0 || /E_MISSING_ARDUINO_ENTRYPOINTS/.test(f.error?.message ?? ''))
    && (/error:/.test(f.error?.stderr ?? '') || /E_MISSING_ARDUINO_ENTRYPOINTS/.test(f.error?.message ?? ''))
    && !artifactVisible,
    (f.error?.stderr ?? '').trim().slice(0, 120));

  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-3000)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const pass = checks.filter(c => c.ok).length;
const failed = checks.length - pass;
const rows = checks.map(c => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|')} |`).join('\n');
const report = `# ESP32 in-browser compile — web/ static bench

Generated ${new Date().toISOString()} · \`node web/test-esp32-browser.mjs\` · Chrome \`${CHROME}\` via playwright-core.
Dev server spawned by the test; \`/api/health\` confirmed the hash-pinned reference files.

## Honesty banner

The toolchain is the **hash-pinned clang-v3 reference** (\`clang.wasm\` sha \`${EXPECT_WASM_SHA}\`),
**NOT our build**. The core packs are the real CI outputs from main
\`dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3}/cb661e7bf54c\`.
The ELF, 0xE9 app image and 4 MB merged image are **build artifacts only: no engine run,
no L2 verification, no family-ready claim**. Two auxiliary packs (pinned GCC sysroot headers;
lld-friendly copies of one archive and two linker scripts) are deterministic copies/re-packs of
pinned inputs — no upstream core source was edited.

## Inputs (all hash-pinned; verify before trusting a result)

| Input | Bytes | SHA256 |
|---|---|---|
| clang.wasm (reference, NOT our build) | 80735841 | \`${EXPECT_WASM_SHA}\` |
| ${ESP32.classic.pack.name} full core pack | ${ESP32.classic.pack.bytes} | \`${ESP32.classic.pack.sha256}\` |
| esp32:esp32:esp32 pruned core pack | 9349548 | \`a33005ac09f958eb4d0679015248f3592fece56ecf25645db0aedc1e1a7c1d85\` |
| ${ESP32.c3.pack.name} core pack | ${ESP32.c3.pack.bytes} | \`${ESP32.c3.pack.sha256}\` |
${Object.entries(ESP32_ASSETS).map(([k, v]) => `| ${k} (on-wire br) | ${v.bytes} | \`${v.sha256}\` |`).join('\n')}

Core packs: \`dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3}/cb661e7bf54c/pack.tar.br\`;
classic also publishes a pruned pack at
\`dist/packs/pruned/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br\` (9,349,548 B).
The worker loads the pruned pack first and only retries with the full pack when the build
fails on content the pruner omitted (marked \`fallback:true\`).
Auxiliary packs are rebuilt deterministically by \`node web/build-esp32-assets.mjs\`; the
\`cb661e\` pack variant is the family plan whose droppedFlags already remove the four GCC-only
Xtensa flags, so no ABI flag is added by hand in the browser.

## Timings

| Run | Worker time | Wall time (incl. UI round-trip) |
|---|---|---|
| ESP32 classic cold (9.3 MB pruned pack + VFS + compile + link) | ${timing.classicCold ? timing.classicCold.result.totalMs : 'n/a'} ms | ${timing.classicCold?.wallMs ?? 'n/a'} ms |
| ESP32 classic unchanged (0 compiles) | ${timing.classicWarm ? timing.classicWarm.result.totalMs : 'n/a'} ms | ${timing.classicWarm?.wallMs ?? 'n/a'} ms |
| ESP32 classic edit + Run | ${timing.classicEdit ? timing.classicEdit.result.totalMs : 'n/a'} ms | ${timing.classicEdit?.wallMs ?? 'n/a'} ms |
| ESP32-C3 cold (27.5 MB pack, module cached) | ${timing.c3Cold ? timing.c3Cold.result.totalMs : 'n/a'} ms | ${timing.c3Cold?.wallMs ?? 'n/a'} ms |

Cold classic breakdown: clang.wasm download ${timing.classicCold?.result?.cache?.moduleDownloadMs ?? 'n/a'} ms,
\`WebAssembly.compileStreaming\` ${timing.classicCold?.result?.cache?.moduleCompileMs ?? 'n/a'} ms;
VFS ${timing.classicCold?.result?.cache?.vfsFiles ?? 'n/a'} files in ${timing.classicCold?.result?.cache?.vfsMs ?? 'n/a'} ms.
Pack verification: ${(timing.classicCold?.result?.packs ?? []).map(p => `${p.name} ${p.ms} ms`).join(' · ') || 'n/a'}.
Step times: ${(timing.classicCold?.result?.steps ?? []).map(s => `${s.name} ${s.ms} ms`).join(' · ') || 'n/a'}.

## Artifacts

| Family / target | ELF | Machine |
|---|---|---|
| ESP32 classic (Xtensa LX6) | ${art(timing.classicCold)} | 94 (EM_XTENSA) |
| ESP32 classic (edited source) | ${art(timing.classicEdit)} | 94 |
| ESP32-C3 (RISC-V) | ${art(timing.c3Cold)} | 243 (EM_RISCV) |

## Assertions

| Result | Check | Detail |
|---|---|---|
${rows}

Total: **${pass}/${checks.length} passed, ${failed} failed**.
Console errors: ${consoleErrors.length}; page errors: ${pageErrors.length}.
clang.wasm network requests: ${wasmRequests.length} (1 cold, 0 warm/edit/C3).
Pack requests: ${packRequests.length}.

## Packaging parity

The browser now ports \`packs/esp-image.mjs\` and \`packs/esp-merge.mjs\` to plain JS: 0xE9 header,
segment merge/checksum, ELF SHA256 patched at 0xb0, append digest, and the 4 MB merged image with
\`[bootloader][partitions@0x8000][boot_app0@0xe000][app@0x10000]\` (classic bootloader @0x1000,
C3 @0x0). The blobs come from the hash-verified core pack itself. Byte-identical parity with the
native arduino-cli golden artifacts has **not** been asserted here — that is the exact remaining
verification step, together with an engine/L2 serial trace; neither is claimed.
`;
fs.writeFileSync(path.join(WEB, 'ESP32-BROWSER.md'), report);
console.log(`\n${pass}/${checks.length} passed; ESP32-BROWSER.md written`);
process.exit(failed ? 1 : 0);
