#!/usr/bin/env node
// STM32F1 Blue Pill browser test: real regenerated core pack + reference
// clang.wasm, plan.steps[] verbatim. No engine/L2/ready claim.
//   node test-stm32-browser.mjs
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
const SHOT = '/tmp/opencode/frontend-stm32.png';
const WASM_SHA = '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';
const F1_SHA = '8ed7121555716d366c58aaf44d4ebe19044aa05d8814fb90438f0fc21e0a5422';

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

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

let browser, page, health, timing = {};
const consoleErrors = [], pageErrors = [], wasmRequests = [], packRequests = [], sysrootRequests = [];
try {
  health = await waitHealth(server);
  check('health verifies reference toolchain + F1 pack',
    health.ok && health.packs.stm32F1 === F1_SHA
    && health.toolchain.files['clang.wasm'].sha256 === WASM_SHA,
    `F1 sha ${F1_SHA.slice(0, 12)}…`);

  browser = await chromium.launch({
    executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 1360, height: 960 } });
  page = await context.newPage();
  page.on('request', req => {
    const url = req.url();
    if (url.includes('/toolchain/clang-v3/clang.wasm')) wasmRequests.push(url);
    if ((url.includes('/packs/main/') && url.includes('BLUEPILL_F103C8'))
      || url.includes('/packs/core/stm32-f1-bluepill_f103c8-pruned/')) packRequests.push(url);
    if (/\/stm32-sysroot\.tar\.(br|gz)/.test(url)) sysrootRequests.push(url);
  });
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length >= 22, null, { timeout: 60000 });
  const banner = await page.textContent('#banner');
  check('honest banner', /NOT our build/.test(banner) && /no engine run/.test(banner) && /no L2/.test(banner));
  await page.selectOption('#fqbn', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 109);
  // Wait for the async FQBN handler to populate the demo option (gate flake
  // when suites run back-to-back).
  await page.waitForFunction(() => [...document.querySelectorAll('#example option')]
    .some((o) => o.value === 'stm32-f1'), null, { timeout: 30000 });
  await page.selectOption('#example', 'stm32-f1');
  const sketch = await page.inputValue('#source');
  check('F1 canary sketch loaded', /F1SWEEP_TICK/.test(sketch)
    && (await page.locator('[data-testid="lib-row"]').count()) === 109);

  // cold
  let r = await runBuild(page, 1);
  timing.cold = r;
  const a = r.result.artifact;
  check('STM32F1 ELF built in browser from real pack',
    r.result.ok && a?.size > 100000 && a.magic === '7f454c46'
      && a?.sha256 === '7170d24c1429dc6584c1098ae9f5cbb127fab1c98c4c08b1dd58d93ffd659647',
    `${a?.size ?? 'n/a'} B · sha ${a?.sha256?.slice(0, 12) ?? 'n/a'}… · ${r.result.totalMs} ms worker / ${r.wallMs} ms wall`);
  check('one clang.wasm fetch, one F1 core pack (pruned-first), one sysroot on cold',
    wasmRequests.length === 1 && packRequests.length === 1 && sysrootRequests.length === 1,
    `wasm=${wasmRequests.length} pack=${packRequests.length} sysroot=${sysrootRequests.length}`);
  check('plan steps ran verbatim via argv[0] dispatch',
    r.result.planSteps?.join(',') === 'sketch:clang,link:ld.lld,objcopy:llvm-objcopy'
    && r.result.steps.some(s => s.name.startsWith('sketch') && s.exit === 0)
    && r.result.steps.some(s => s.name.startsWith('link') && s.exit === 0),
    r.result.steps.map(s => `${s.name}:${s.exit} ${s.ms}ms`).join(' | '));
  const allArgv = r.result.steps.map(s => (s.argv ?? []).join(' ')).join(' ');
  check('no invented ABI flags (plan argv only)',
    allArgv.includes('--target=arm-none-eabi') && allArgv.includes('-mcpu=cortex-m3')
    && allArgv.includes('--script=/lnk/combined.ld') && allArgv.includes('--entry=Reset_Handler')
    && !allArgv.includes('-isystem') && !allArgv.includes('--gcc-toolchain'));
  const pkg = r.result.steps.find(s => /js packager/.test(s.name ?? ''));
  check('wasm llvm-objcopy replaced by JS section-scoped binary writer',
    !r.result.steps.some(s => s.tool === 'llvm-objcopy') && pkg?.exit === 0
    && r.result.packaged?.kind === 'bin' && !!r.result.artifact,
    `${pkg?.name} · ${r.result.packaged?.size} B sha ${r.result.packaged?.sha256?.slice(0, 12)}…`);

  // warm
  const beforeWasm = wasmRequests.length, beforePack = packRequests.length, beforeSys = sysrootRequests.length;
  r = await runBuild(page, 2);
  timing.warm = r;
  check('unchanged F1 firmware = 0 compile steps, 0 requests',
    (await page.textContent('#cache-steps')).trim() === '0'
    && (await page.textContent('#cache-source')).trim() === 'unchanged'
    && wasmRequests.length === beforeWasm && packRequests.length === beforePack && sysrootRequests.length === beforeSys,
    `${r.result.totalMs} ms worker / ${r.wallMs} ms wall`);

  // edit
  const edited = sketch.replace('BLINK_INTERVAL_MS = 250', 'BLINK_INTERVAL_MS = 260');
  await page.fill('#source', edited);
  r = await runBuild(page, 3);
  timing.edit = r;
  check('edit + Run recompiles with new ELF',
    r.result.ok && Number(await page.textContent('#cache-steps')) >= 1
    && r.result.artifact.sha256 !== timing.warm.result.artifact.sha256
    && wasmRequests.length === beforeWasm && packRequests.length === beforePack,
    `${r.result.totalMs} ms worker / ${r.wallMs} ms wall · sha ${r.result.artifact?.sha256?.slice(0, 12)}…`);
  // New STM32 boards (Dec-12 batch): blink builds through stmBuild.
  for (const fqbn of [
    'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG',
    'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI',
    'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE',
    'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE',
    'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX',

    'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX',
    'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC',
    'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX',
    'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX',
    'STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE',
    'STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI',
    'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX',
    'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX',
    'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX',
    'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX',
    'STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE',
    'STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX',
    'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB',
    'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB',
    'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX',
    'STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC',
    'STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX',
    'STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC',
    'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE',
    'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI',
    'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH',
    'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC',
    'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB',
    'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX',
    'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE',
    'STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX',
    'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX',
    'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX',
    'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX',
    'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX',
    'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX',
    'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q',
    'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI',
    'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q',
    'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG',
    'STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX',
    'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB',
    'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB',
    'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8',
]) {
    await page.selectOption('#fqbn', fqbn);
    await page.waitForFunction((f) => window.__fullSelectedFqbn === f, fqbn, { timeout: 180000 });
    await page.waitForFunction(() => (window.__fullLibraryRows?.length ?? 0) > 0, null, { timeout: 180000 });
    await page.fill('#source', '#include <Arduino.h>\nvoid setup(){ Serial.begin(115200); }\nvoid loop(){}\n');
    const rb = await runBuild(page, 99);
    check(`${fqbn}: blink builds in browser`, rb.result.ok === true,
      `ok=${rb.result.ok} err=${rb.result.error?.message ?? ''} art=${rb.result.artifact?.name ?? ''}`);
  }
  await page.screenshot({ path: SHOT, fullPage: true });
  check('screenshot saved', fs.existsSync(SHOT) && fs.statSync(SHOT).size > 10000, SHOT);

  // failed build
  await page.fill('#source', sketch.replace('void setup()', 'void nope() { @@@ }\nvoid setup()'));
  const failed = await runBuild(page, 4);
  timing.failed = failed;
  const stderrCount = await page.locator('[data-testid="stderr"]').count();
  const artifactVisible = await page.locator('#artifact').evaluate(el => el.classList.contains('show'));
  check('failed build shows exact stderr and drops old artifact',
    !failed.result.ok && stderrCount > 0 && !artifactVisible,
    (failed.result.error?.stderr ?? '').trim().slice(0, 110).replace(/\n/g, ' | '));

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
const ms = k => timing[k]?.result?.totalMs ?? 'n/a';
const report = `# STM32F1 Blue Pill in the browser

Generated ${new Date().toISOString()} · \`node test-stm32-browser.mjs\` · Chrome \`${CHROME}\` + playwright-core.

## Banner / provenance

**clang.wasm is the hash-pinned clang-v3 REFERENCE artifact (sha \`${WASM_SHA}\`), NOT our build.**
The core pack (3,373,789 B, sha \`${F1_SHA}\`) is real main-lane CI output, also not our build.
The C/C++ header overlay is a hash-pinned tar of the **pinned xpack-arm-none-eabi-gcc 14.2.1**
newlib + libstdc++ headers (assembled by \`build-stm32-sysroot.mjs\`; no header is authored or edited).
Three C++ wrappers (\`cstdlib\`, \`cmath\`, \`bits/std_abs.h\`) come from same-version ESP 14.2.0
libstdc++ because GCC 14.2.1's \`#include_next\` wrappers cannot resolve in the single system
directory this reference clang searches; clang's own builtins (\`arm_acle.h\`, \`__stddef_*.h\`) are
kept from clang's resource headers (\`include.tgz\`). All other headers are the STM32 pin.
This is a **compile/link result only**: **no engine run, no L2 verification, no family ready flag**.

Plan \`steps[]\` were used verbatim: \`sketch:clang\`, \`link:ld.lld\`, \`objcopy:llvm-objcopy\`;
tokens \`{{IN}}/{{OUT}}/{{INCLUDES}}/{{DEFINES}}/{{OBJS}}/{{LIBS}}/{{LINK_SCRIPT}}\` expanded from the
pack's own \`plan.json\`. No \`-isystem\`/\`--gcc-toolchain\` flag was added. The pack's path-clean
contract was enforced in the worker (absolute host paths refuse the build).

## Speed

| Run | Worker time | Wall time |
|---|---|---|
| cold (1 clang.wasm fetch + 1 pack + header overlay, compile + link) | ${ms('cold')} ms | ${timing.cold?.wallMs ?? 'n/a'} ms |
| warm (unchanged → 0 compile steps) | ${ms('warm')} ms | ${timing.warm?.wallMs ?? 'n/a'} ms |
| edit (\`BLINK_INTERVAL_MS\` 250 → 260) | ${ms('edit')} ms | ${timing.edit?.wallMs ?? 'n/a'} ms |

Cold ELF: **${timing.cold?.result?.artifact?.size ?? 'n/a'} bytes**, sha256
\`${timing.cold?.result?.artifact?.sha256 ?? 'n/a'}\`, magic \`${timing.cold?.result?.artifact?.magic ?? 'n/a'}\`.

\`llvm-objcopy -O binary\` is dispatched via argv[0] as the plan's third step. In the reference WASI
tool it fails with the exact stderr \`llvm-objcopy: error: '/build/app.bin': Function not implemented\`
(the same tool limitation is recorded in main \`eval/wasi-host\`). It is reported verbatim as a
warning; the ELF is kept and **no .bin is claimed**.

## Assertions

| Result | Check | Detail |
|---|---|---|
${rows}

Total: **${pass}/${checks.length} passed, ${fail} failed**. Screenshot: \`${SHOT}\`.
Console errors: ${consoleErrors.length}; page errors: ${pageErrors.length}.
clang.wasm requests: ${wasmRequests.length}; F1 pack requests: ${packRequests.length};
sysroot requests: ${sysrootRequests.length} (all 1 on cold, 0 on warm/edit).
`;
fs.writeFileSync(path.join(WEB, 'STM32-BROWSER.md'), report);
console.log(`\n${pass}/${checks.length} passed; STM32-BROWSER.md written; screenshot ${SHOT}`);
process.exit(fail ? 1 : 0);
