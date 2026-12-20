#!/usr/bin/env node
// Browser acceptance test for ESP32 classic + C3/S3/C6/H2/P4/C5/S31 against the hash-pinned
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
const RUNTIME = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
const prunedSpec = (fqbn) => RUNTIME.boards.find((b) => b.fqbn === fqbn)
  ?.packs.find((p) => p.kind === 'pruned') ?? null;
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
  classic: { machine: 94, machineName: 'XTENSA', packBytes: 25568431 },
  c3: { machine: 243, machineName: 'RISC-V', packBytes: 27451665 },
  s3: { machine: 94, machineName: 'XTENSA', packBytes: 22215358 },
  c6: { machine: 243, machineName: 'RISC-V', packBytes: 28616979 },
  h2: { machine: 243, machineName: 'RISC-V', packBytes: 6159548 },
  p4: { machine: 243, machineName: 'RISC-V', packBytes: 5588483 },
  c5: { machine: 243, machineName: 'RISC-V', packBytes: 8443581 },
  s31: { machine: 243, machineName: 'RISC-V', packBytes: 10236207 },
};
// Exact ELF hashes for the same esp32-canary sketch built from the FULL core
// pack (the C3 hash is also recorded in eval/m0/browser-matrix.json). A pruned
// pack that changes a byte of link output is a regression, not a faster build.
// Re-recorded 2026-12-07: full-pack and pruned-pack canary builds were
// re-measured in-browser for all three chips and are byte-identical to these
// shas (and to each other); the previous values predated the pack rebuilds in
// 1d5c7ac8/3d9c6e72. If a pack changes again, re-measure BOTH pack kinds —
// never copy a pruned sha into this table without the full-pack build.
const CANARY_FULL_ELF = {
  c3: '47a9a4f72c61aba2f57735733339da6114c9f1be822946dd1ab480f37c39c034',
  // s3 re-measured after the _iram_start/.vector_literals sections.ld patch
  // was extended to S3 (full == pruned == this sha with the patch applied).
  s3: '103d002cd4ae522a7bb967cd3676d1d1298243b4e655f7d673b7cf3f3cd19960',
  c6: '03815df752ac3069cde1beeaf1bbf9940425b9cba830ba591e9c4fb96d13588b',
  // h2/p4/c5/s31 intentionally absent: no full-pack browser canary has been
  // measured for them yet, so their cases assert a real RISC-V ELF + pruned
  // fetch only, never byte-identity. Add a sha only after measuring BOTH kinds.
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
  await page.waitForFunction(() => window.__fullBoards?.length >= 22, null, { timeout: 60000 });
  const banner = await page.textContent('#banner');
  check('honest provenance banner (no L2 / no ready)',
    /NOT our build/.test(banner) && /no L2 verification/i.test(banner), banner.trim().slice(0, 120));
  const options = await page.locator('#fqbn option').evaluateAll(els => els.map(e => e.value));
  check('ESP32 classic + C3/S3/C6/H2/P4/C5/S31 FQBNs present',
    ['esp32:esp32:esp32', 'esp32:esp32:esp32c3', 'esp32:esp32:esp32s3', 'esp32:esp32:esp32c6',
      'esp32:esp32:esp32h2', 'esp32:esp32:esp32p4', 'esp32:esp32:esp32c5', 'esp32:esp32:esp32s31']
      .every((f) => options.includes(f)),
    options.filter(o => o.startsWith('esp32:')).join(' | '));

  // 1. Cold ESP32 classic build.
  await page.selectOption('#fqbn', 'esp32:esp32:esp32');
  await page.waitForFunction(() => window.__fullLibraryRows?.length === 139);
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
  check('classic ELF is the real core-pack link (66/143 unique archives resolved from the pruned pack)',
    cc.resolvedLibs === 66 && cc.libTokens === 143 && (cc.packs ?? []).length >= 3,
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

  // 4. C3/S3/C6/H2/P4/C5/S31: new boards, same cached module, real ELF. Each board must
  //    load ONLY its pruned header-only pack (no full-pack fetch, no fallback)
  //    and produce the exact same ELF as the full pack for the same sketch.
  //    H2/P4/C5/S31 carry their own flagsHash pack dirs (eb63ca2bdd19 /
  //    ecc4a5f6f5e3 / dab77c7e74fe / c922a3726d0b, not cb661e), have 100
  //    library rows (extensions: []), no harvested image/merge path yet
  //    (ELF-only), and no recorded full-pack canary sha.
  const ESP_BOARDS = [
    { key: 'c3', n: 4, fqbn: 'esp32:esp32:esp32c3', label: 'ESP32-C3', expect: EXPECT.c3 },
    { key: 's3', n: 5, fqbn: 'esp32:esp32:esp32s3', label: 'ESP32-S3', expect: EXPECT.s3 },
    { key: 'c6', n: 6, fqbn: 'esp32:esp32:esp32c6', label: 'ESP32-C6', expect: EXPECT.c6 },
    { key: 'h2', n: 7, fqbn: 'esp32:esp32:esp32h2', label: 'ESP32-H2', expect: EXPECT.h2,
      libraryRows: 100, fullFrag: 'esp32-esp32-esp32h2/eb63ca2bdd19', image: false, libName: 'ArduinoJson' },
    { key: 'p4', n: 8, fqbn: 'esp32:esp32:esp32p4', label: 'ESP32-P4', expect: EXPECT.p4,
      libraryRows: 100, fullFrag: 'esp32-esp32-esp32p4/ecc4a5f6f5e3', image: false, libName: 'ArduinoJson' },
    { key: 'c5', n: 9, fqbn: 'esp32:esp32:esp32c5', label: 'ESP32-C5', expect: EXPECT.c5,
      libraryRows: 100, fullFrag: 'esp32-esp32-esp32c5/dab77c7e74fe', image: false, libName: 'ArduinoJson' },
    { key: 's31', n: 10, fqbn: 'esp32:esp32:esp32s31', label: 'ESP32-S31', expect: EXPECT.s31,
      libraryRows: 100, fullFrag: 'esp32-esp32-esp32s31/c922a3726d0b', image: false, libName: 'ArduinoJson' },
  ];
  for (const b of ESP_BOARDS) {
    const chip = b.fqbn.split(':').pop();
    const prunedKey = `esp32-esp32-${chip}-pruned`;
    await page.selectOption('#fqbn', b.fqbn);
    await page.waitForFunction((n) => window.__fullLibraryRows?.length === n, b.libraryRows ?? 139);
    await page.waitForFunction(() => [...document.querySelectorAll('#example option')]
      .some((o) => o.value === 'esp32-canary'), null, { timeout: 30000 });
    await page.selectOption('#example', 'esp32-canary');
    const beforePacks = packRequests.length;
    timing[`${b.key}Cold`] = await runBuild(page, b.n);
    const r = timing[`${b.key}Cold`].result;
    const reqs = packRequests.slice(beforePacks).map((u) => decodeURIComponent(u));
    const prunedHits = reqs.filter((u) => u.includes(prunedKey)).length;
    const fullFrag = b.fullFrag ?? `esp32-esp32-${chip}/cb661e`;
    const fullHits = reqs.filter((u) => u.includes('/packs/main/') && u.includes(fullFrag)).length;
    const canarySha = CANARY_FULL_ELF[b.key];
    check(canarySha
      ? `${b.label} produces a real ${b.expect.machineName} ELF, byte-identical to the full pack`
      : `${b.label} produces a real ${b.expect.machineName} ELF (pruned pack; no full-pack byte-identity recorded yet)`,
      r.ok && r.artifact?.size > 100000 && r.artifact?.magic === '7f454c46'
      && r.artifact?.machine === b.expect.machine
      && (!canarySha || r.artifact?.sha256 === canarySha),
      `${art(timing[`${b.key}Cold`])}, ${ms(timing[`${b.key}Cold`])}`
      + (r.ok ? '' : ` · ${(r.error?.stderr ?? r.error?.message ?? '').trim().slice(0, 160)}`));
    check(`${b.label} reused the cached clang.wasm module`, wasmRequests.length === beforeWarm,
      `${wasmRequests.length} wasm request(s)`);
    check(`${b.label} loaded its pruned core pack once, no full pack, no fallback`,
      prunedHits === 1 && fullHits === 0 && !r.fallback,
      `pruned=${prunedHits} full=${fullHits} fallback=${!!r.fallback}`);
    if (b.image === false) {
      check(`${b.label} is honest ELF-only (no harvested image/merge path for this chip yet)`,
        r.ok && !r.merged && /firmware ELF only/.test(r.targetNote ?? ''),
        `merged=${r.merged?.size ?? 'none'} · ${r.targetNote ?? ''}`);
    } else {
      check(`${b.label} 0xE9 app image + merged.bin produced (bootloader @0x0)`,
        r.merged?.appBinMagic?.startsWith('e9') && r.merged?.size === 4 * 1024 * 1024
        && /^0x0\b/.test(r.merged?.placed?.[0] ?? ''),
        `${r.merged?.size} B merged sha ${r.merged?.sha256?.slice(0, 16)}… · ${r.merged?.placed?.join(', ')}`);
    }
    if (b.libName) {
      await page.fill('#source',
        '#include <Arduino.h>\n#include <ArduinoJson.h>\n'
        + 'void setup() { JsonDocument doc; doc["board"] = "probe"; '
        + 'Serial.println(doc["board"].as<const char*>()); }\nvoid loop() {}\n');
      await page.locator('[data-testid="lib-row"][data-status="packed"]', { hasText: b.libName })
        .locator('input[type="checkbox"]').check();
      await page.waitForFunction(
        (name) => [...(window.__fullSelectedLibs ?? [])].some((k) => String(k).startsWith(`${name}@`)),
        b.libName, { timeout: 15000 });
      const beforeLibPacks = packRequests.length;
      timing[`${b.key}Lib`] = await runBuild(page, b.n + 10);
      const lr = timing[`${b.key}Lib`].result;
      const libReqs = packRequests.slice(beforeLibPacks).map((u) => decodeURIComponent(u));
      const libMounted = (lr.packs ?? []).some((p) => p.name === b.libName);
      check(`${b.label} packed library ${b.libName} builds a real ${b.expect.machineName} ELF`,
        lr.ok && lr.artifact?.size > 100000 && lr.artifact?.magic === '7f454c46'
        && lr.artifact?.machine === b.expect.machine && libMounted,
        `${art(timing[`${b.key}Lib`])}, ${ms(timing[`${b.key}Lib`])}`
        + ` · mounted=${libMounted} · libpack requests=${libReqs.filter((u) => u.includes(`/${b.libName}/`)).join(', ') || 'none'}`
        + (lr.ok ? '' : ` · ${(lr.error?.stderr ?? lr.error?.message ?? '').trim().slice(0, 160)}`));
    }
  }

  // 5. Failed build: exact stderr shown, previous artifact dropped.
  await page.fill('#source', 'this is not valid C++;\n');
  timing.failed = await runBuild(page, 11);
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
\`dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3,esp32-esp32-esp32s3,esp32-esp32-esp32c6}/cb661e7bf54c\`,
plus \`esp32-esp32-esp32h2/eb63ca2bdd19\`, \`esp32-esp32-esp32p4/ecc4a5f6f5e3\`, \`esp32-esp32-esp32c5/dab77c7e74fe\` and \`esp32-esp32-esp32s31/c922a3726d0b\` under their own flagsHashes.
The ELF, 0xE9 app image and 4 MB merged image are **build artifacts only: no engine run,
no L2 verification, no family-ready claim**. Auxiliary packs (pinned GCC sysroot headers;
lld-friendly copies of one archive and two linker scripts) are deterministic copies/re-packs of
pinned inputs — no upstream core source was edited.

## Inputs (all hash-pinned; verify before trusting a result)

| Input | Bytes | SHA256 |
|---|---|---|
| clang.wasm (reference, NOT our build) | 80735841 | \`${EXPECT_WASM_SHA}\` |
| ${ESP32.classic.pack.name} full core pack | ${ESP32.classic.pack.bytes} | \`${ESP32.classic.pack.sha256}\` |
| ${ESP32.c3.pack.name} full core pack | ${ESP32.c3.pack.bytes} | \`${ESP32.c3.pack.sha256}\` |
| ${prunedSpec('esp32:esp32:esp32').key} (classic, archive-thinned) | ${prunedSpec('esp32:esp32:esp32').bytes} | \`${prunedSpec('esp32:esp32:esp32').sha256}\` |
| ${prunedSpec('esp32:esp32:esp32c3').key} (C3, header-only) | ${prunedSpec('esp32:esp32:esp32c3').bytes} | \`${prunedSpec('esp32:esp32:esp32c3').sha256}\` |
| ${prunedSpec('esp32:esp32:esp32s3').key} (S3, header-only) | ${prunedSpec('esp32:esp32:esp32s3').bytes} | \`${prunedSpec('esp32:esp32:esp32s3').sha256}\` |
| ${prunedSpec('esp32:esp32:esp32c6').key} (C6, header-only) | ${prunedSpec('esp32:esp32:esp32c6').bytes} | \`${prunedSpec('esp32:esp32:esp32c6').sha256}\` |
| ${prunedSpec('esp32:esp32:esp32h2').key} (H2, pruned) | ${prunedSpec('esp32:esp32:esp32h2').bytes} | \`${prunedSpec('esp32:esp32:esp32h2').sha256}\` |
| ${prunedSpec('esp32:esp32:esp32p4').key} (P4, pruned) | ${prunedSpec('esp32:esp32:esp32p4').bytes} | \`${prunedSpec('esp32:esp32:esp32p4').sha256}\` |
| ${prunedSpec('esp32:esp32:esp32c5').key} (C5, pruned) | ${prunedSpec('esp32:esp32:esp32c5').bytes} | \`${prunedSpec('esp32:esp32:esp32c5').sha256}\` |
| ${prunedSpec('esp32:esp32:esp32s31').key} (S31, pruned) | ${prunedSpec('esp32:esp32:esp32s31').bytes} | \`${prunedSpec('esp32:esp32:esp32s31').sha256}\` |
${Object.entries(ESP32_ASSETS).map(([k, v]) => `| ${k} (on-wire br) | ${v.bytes} | \`${v.sha256}\` |`).join('\n')}

Core packs: \`dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3,esp32-esp32-esp32s3,esp32-esp32-esp32c6}/cb661e7bf54c/pack.tar.br\`;
each board also publishes a pruned pack under \`dist/packs/pruned/esp32/3.3.10/\`. Classic
archive-thins the libraries (proven byte-exact); C3/S3/C6 prune headers only, so every archive
stays byte-identical to the full pack and the link output cannot change. The worker loads the
pruned pack first and only retries with the full pack when the build fails on content the pruner
omitted (marked \`fallback:true\`). Auxiliary packs are rebuilt deterministically by
\`node web/build-esp32-assets.mjs\`; the \`cb661e\` pack variant is the family plan whose
droppedFlags already remove the four GCC-only Xtensa flags, so no ABI flag is added by hand in
the browser. H2/P4/C5/S31 packs live under their own hash dirs
(eb63ca2bdd19 / ecc4a5f6f5e3 / dab77c7e74fe / c922a3726d0b, not cb661e) with
100 library rows each (extensions: []); no
full-pack byte-identity is claimed for them in this report, and they have no
harvested image/merge path yet (ELF-only by design in the worker).

## Timings

| Run | Worker time | Wall time (incl. UI round-trip) |
|---|---|---|
| ESP32 classic cold (${(prunedSpec('esp32:esp32:esp32')?.bytes / 1e6).toFixed(1)} MB pruned pack + VFS + compile + link) | ${timing.classicCold ? timing.classicCold.result.totalMs : 'n/a'} ms | ${timing.classicCold?.wallMs ?? 'n/a'} ms |
| ESP32 classic unchanged (0 compiles) | ${timing.classicWarm ? timing.classicWarm.result.totalMs : 'n/a'} ms | ${timing.classicWarm?.wallMs ?? 'n/a'} ms |
| ESP32 classic edit + Run | ${timing.classicEdit ? timing.classicEdit.result.totalMs : 'n/a'} ms | ${timing.classicEdit?.wallMs ?? 'n/a'} ms |
| ESP32-C3 cold (${(prunedSpec('esp32:esp32:esp32c3')?.bytes / 1e6).toFixed(1)} MB header-only pruned pack, module cached) | ${timing.c3Cold ? timing.c3Cold.result.totalMs : 'n/a'} ms | ${timing.c3Cold?.wallMs ?? 'n/a'} ms |
| ESP32-S3 cold (${(prunedSpec('esp32:esp32:esp32s3')?.bytes / 1e6).toFixed(1)} MB header-only pruned pack, module cached) | ${timing.s3Cold ? timing.s3Cold.result.totalMs : 'n/a'} ms | ${timing.s3Cold?.wallMs ?? 'n/a'} ms |
| ESP32-C6 cold (${(prunedSpec('esp32:esp32:esp32c6')?.bytes / 1e6).toFixed(1)} MB header-only pruned pack, module cached) | ${timing.c6Cold ? timing.c6Cold.result.totalMs : 'n/a'} ms | ${timing.c6Cold?.wallMs ?? 'n/a'} ms |
| ESP32-H2 cold (${(prunedSpec('esp32:esp32:esp32h2')?.bytes / 1e6).toFixed(1)} MB pruned pack, module cached) | ${timing.h2Cold ? timing.h2Cold.result.totalMs : 'n/a'} ms | ${timing.h2Cold?.wallMs ?? 'n/a'} ms |
| ESP32-H2 + ArduinoJson (packed library) | ${timing.h2Lib ? timing.h2Lib.result.totalMs : 'n/a'} ms | ${timing.h2Lib?.wallMs ?? 'n/a'} ms |
| ESP32-P4 cold (${(prunedSpec('esp32:esp32:esp32p4')?.bytes / 1e6).toFixed(1)} MB pruned pack, module cached) | ${timing.p4Cold ? timing.p4Cold.result.totalMs : 'n/a'} ms | ${timing.p4Cold?.wallMs ?? 'n/a'} ms |
| ESP32-P4 + ArduinoJson (packed library) | ${timing.p4Lib ? timing.p4Lib.result.totalMs : 'n/a'} ms | ${timing.p4Lib?.wallMs ?? 'n/a'} ms |
| ESP32-C5 cold (${(prunedSpec('esp32:esp32:esp32c5')?.bytes / 1e6).toFixed(1)} MB pruned pack, module cached) | ${timing.c5Cold ? timing.c5Cold.result.totalMs : 'n/a'} ms | ${timing.c5Cold?.wallMs ?? 'n/a'} ms |
| ESP32-C5 + ArduinoJson (packed library) | ${timing.c5Lib ? timing.c5Lib.result.totalMs : 'n/a'} ms | ${timing.c5Lib?.wallMs ?? 'n/a'} ms |
| ESP32-S31 cold (${(prunedSpec('esp32:esp32:esp32s31')?.bytes / 1e6).toFixed(1)} MB pruned pack, module cached) | ${timing.s31Cold ? timing.s31Cold.result.totalMs : 'n/a'} ms | ${timing.s31Cold?.wallMs ?? 'n/a'} ms |
| ESP32-S31 + ArduinoJson (packed library) | ${timing.s31Lib ? timing.s31Lib.result.totalMs : 'n/a'} ms | ${timing.s31Lib?.wallMs ?? 'n/a'} ms |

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
| ESP32-S3 (Xtensa LX7) | ${art(timing.s3Cold)} | 94 (EM_XTENSA) |
| ESP32-C6 (RISC-V) | ${art(timing.c6Cold)} | 243 (EM_RISCV) |
| ESP32-H2 (RISC-V) | ${art(timing.h2Cold)} | 243 (EM_RISCV) |
| ESP32-H2 + ArduinoJson (RISC-V) | ${art(timing.h2Lib)} | 243 (EM_RISCV) |
| ESP32-P4 (RISC-V) | ${art(timing.p4Cold)} | 243 (EM_RISCV) |
| ESP32-P4 + ArduinoJson (RISC-V) | ${art(timing.p4Lib)} | 243 (EM_RISCV) |
| ESP32-C5 (RISC-V) | ${art(timing.c5Cold)} | 243 (EM_RISCV) |
| ESP32-C5 + ArduinoJson (RISC-V) | ${art(timing.c5Lib)} | 243 (EM_RISCV) |
| ESP32-S31 (RISC-V) | ${art(timing.s31Cold)} | 243 (EM_RISCV) |
| ESP32-S31 + ArduinoJson (RISC-V) | ${art(timing.s31Lib)} | 243 (EM_RISCV) |

## Assertions

| Result | Check | Detail |
|---|---|---|
${rows}

Total: **${pass}/${checks.length} passed, ${failed} failed**.
Console errors: ${consoleErrors.length}; page errors: ${pageErrors.length}.
clang.wasm network requests: ${wasmRequests.length} (1 cold, 0 warm/edit/C3/S3/C6/H2/P4/C5/S31/lib).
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
