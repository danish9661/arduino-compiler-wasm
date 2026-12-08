#!/usr/bin/env node
// Multi-worker TU pool acceptance (docs/multiworker-tu-plan.md §8):
//   1. >=6-TU sketch: pool ELF byte-identical to sequential (hash-gate exit 0)
//   2. failure fixture: error names the lowest-index failing TU, steps canonical
//   3. cache fixture: second identical build spawns no pool steps
//   4. pool-kill fixture: sequential fallback completes, poolFallback visible
//   5. ZIP library with >=8 TUs compiles via the pool (buildLibrary path)
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from '/home/danish1075/Pictures/wasm-compiler/web/vendor/fflate.js';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(WEB);
const CHROME = '/usr/bin/google-chrome';
const REPORT = path.join(WEB, 'TU-POOL-REPORT.json');
const freePort = () => new Promise((r, j) => {
  const s = net.createServer(); s.on('error', j);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)],
  { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', d => { serverLog += d.toString(); });
server.stderr.on('data', d => { serverLog += d.toString(); });

async function waitHealth() {
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(`server exited ${server.exitCode}`);
    try { const r = await fetch(BASE + 'api/health'); if (r.ok && (await r.json()).ok) return; } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('dev server did not become healthy');
}
async function runBuild(page) {
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  for (;;) {
    const s = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      r: window.__fullLastResult,
    }));
    if (s.n > before && !s.busy && s.r) return s.r;
    await sleep(200);
  }
}
async function selectPico(page) {
  // Let the default board's async load settle first, then select Pico with
  // bounded retries (board switching itself is covered by test-full-ui).
  await page.waitForFunction(() => (window.__fullLibraryRows?.length ?? 0) > 0, null, { timeout: 90000 }).catch(() => {});
  for (let attempt = 1; attempt <= 3; attempt++) {
    await page.selectOption('#fqbn', 'rp2040:rp2040:rpipico');
    try {
      await page.waitForFunction(() => window.__fullSelectedFqbn === 'rp2040:rp2040:rpipico'
        && (window.__fullLibraryRows?.length ?? 0) > 0, null, { timeout: 90000 });
      break;
    } catch (e) {
      if (attempt === 3) throw e;
      await sleep(1000);
    }
  }
  await sleep(800);
}
const PARTS_H = 'int part0(); int part1(); int part2(); int part3(); int part4(); int part5();\n';
const tabs6 = (brokenIdx = -1, mainExtra = '', padChar = 'p') => [
  { name: 'main.ino', source: `#include <Arduino.h>\n#include "src/parts.h"\n${mainExtra}void setup(){ Serial.begin(115200); Serial.println(part0()+part1()+part2()+part3()+part4()+part5()); }\nvoid loop(){}\n` },
  { name: 'src/parts.h', source: PARTS_H },
  // ~15 KiB of comment padding per TU so the pool's 64 KiB source gate passes.
  ...Array.from({ length: 6 }, (_, i) => ({
    name: `src/part${i}.cpp`,
    source: (i === brokenIdx
      ? `#include "src/parts.h"\nint part${i}(){ return @@@; }\n`
      : `#include "src/parts.h"\nint part${i}(){ return ${i * 7}; }\n`)
      + `// ${padChar.repeat(15000)}\n`,
  })),
];

let browser;
try {
  await waitHealth();
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 940 } });
  const page = await ctx.newPage();
  const consoleErrors = [], pageErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => pageErrors.push(e.message));

  // --- sequential baseline (?tuPool=0) ---
  await page.goto(BASE + '?tuPool=0', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 180000 });
  await selectPico(page);
  await page.evaluate((tabs) => window.__fullSetTabs(tabs, 'main.ino'), tabs6());
  const seq = await runBuild(page);
  check('sequential 6-TU build ok', seq.ok === true, seq.error?.message ?? seq.artifact?.sha256?.slice(0, 12));
  const seqElfPath = '/tmp/opencode/tu-pool-seq.elf';
  if (seq.ok) {
    const bytes = await page.evaluate(() => Array.from(new Uint8Array(window.__fullLastResult.artifact.bytes)));
    fs.writeFileSync(seqElfPath, Buffer.from(bytes));
  }
  const seqSteps = (seq.steps ?? []).filter(s => /part\d/.test(s.name))
    .map(s => ({ name: s.name, sha256: s.sha256 ?? null }));

  // --- pool build (?tuPool=3) — page reload resets the worker's in-memory
  // object cache, so pool dispatch sees all TUs uncached (persistent
  // entries are never consulted by pool dispatch) ---
  await page.goto(BASE + '?tuPool=3', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 180000 });
  await selectPico(page);
  await page.evaluate((tabs) => window.__fullSetTabs(tabs, 'main.ino'), tabs6(-1, '', 'q'));
  const par = await runBuild(page);
  const poolSteps = (par.steps ?? []).filter(s => s.pool);
  check('pool build ok with pool-flagged TU steps', par.ok === true && poolSteps.length >= 6,
    `ok=${par.ok} poolSteps=${poolSteps.length} err=${par.error?.message ?? ''}`);
  const parSteps = (par.steps ?? []).filter(s => /part\d/.test(s.name))
    .map(s => ({ name: s.name, sha256: s.sha256 ?? null }));
  check('per-TU object hashes equal by TU (pool vs sequential)',
    JSON.stringify(parSteps) === JSON.stringify(seqSteps),
    `${parSteps.length} vs ${seqSteps.length} TU steps`);
  let gateOk = false;
  if (par.ok && seq.ok) {
    const parElfPath = '/tmp/opencode/tu-pool-par.elf';
    const bytes = await page.evaluate(() => Array.from(new Uint8Array(window.__fullLastResult.artifact.bytes)));
    fs.writeFileSync(parElfPath, Buffer.from(bytes));
    try {
      execFileSync('node', [path.join(ROOT, 'eval/hash-gate/check.mjs'),
        '--reference', seqElfPath, '--candidate', parElfPath, '--board', 'rp2040:rp2040:rpipico'],
        { stdio: 'pipe' });
      gateOk = true;
    } catch (e) {
      console.log('hash-gate:', String(e.stdout ?? '') + String(e.stderr ?? ''));
    }
  }
  check('hash-gate: pool ELF byte-identical to sequential ELF', gateOk);

  // --- cache fixture: identical rebuild replays the result cache (0 compile
  // steps, worker never runs); a sketch-only tweak then proves pooled TU
  // objects entered the TU object cache (tabs hit cache, no pool spawns) ---
  const again = await runBuild(page);
  check('identical rebuild replays result cache, spawns no pool',
    again.ok === true && again.cache?.reused === true,
    `ok=${again.ok} reused=${again.cache?.reused} compileSteps=${again.cache?.compileSteps}`);
  await page.evaluate((tabs) => window.__fullSetTabs(tabs, 'main.ino'), tabs6(-1, '// cache-fixture tweak\n', 'q'));
  const tweaked = await runBuild(page);
  const tweakedPool = (tweaked.steps ?? []).filter(s => s.pool);
  const tweakedTabCached = (tweaked.steps ?? []).filter(s => /part\d/.test(s.name) && s.cached);
  check('sketch-tweaked rebuild hits TU object cache, spawns no pool',
    tweaked.ok === true && tweakedPool.length === 0 && tweakedTabCached.length >= 6,
    `ok=${tweaked.ok} poolSteps=${tweakedPool.length} cachedTabs=${tweakedTabCached.length}`);

  // --- failure fixture: TU #2 broken, pool on (reload + padChar 'q' so no
  // TU can hit the object cache and mask canonical step names) ---
  await page.goto(BASE + '?tuPool=3', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 180000 });
  await selectPico(page);
  await page.evaluate((tabs) => window.__fullSetTabs(tabs, 'main.ino'), tabs6(2, '', 'r'));
  const fail = await runBuild(page);
  const failNames = (fail.steps ?? []).map(s => s.name);
  check('failure fixture: error names lowest failing TU, no link ran',
    fail.ok === false && /part2/.test(fail.error?.step ?? '') && !fail.steps?.some(s => s.tool === 'ld.lld'),
    `error.step=${fail.error?.step}`);
  check('failure fixture: steps in canonical order (all TUs recorded)',
    JSON.stringify(failNames.filter(n => /part\d/.test(n)))
      === JSON.stringify([0, 1, 2, 3, 4, 5].map(i => `clang (src/part${i}.cpp) → tab${i}.o`)),
    failNames.filter(n => /part\d/.test(n)).join(' | '));

  // --- kill fixture: pool killed at init -> sequential fallback (reload +
  // padChar 'r'; comment padding never reaches the object, ELF must match) ---
  await page.goto(BASE + '?tuPool=3', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15, null, { timeout: 180000 });
  await selectPico(page);
  await page.evaluate(() => { window.__fullTuPoolKill = true; });
  await page.evaluate((tabs) => window.__fullSetTabs(tabs, 'main.ino'), tabs6(-1, '', 's'));
  const killed = await runBuild(page);
  check('pool-kill falls back sequentially and completes', killed.ok === true, `ok=${killed.ok} err=${killed.error?.message ?? ''}`);
  check('poolFallback is surfaced (never silent)', killed.poolFallback === true
    && (killed.steps ?? []).some(s => /sequential fallback/.test(s.name)),
    `poolFallback=${killed.poolFallback}`);
  check('pool-kill ELF identical to sequential', killed.artifact?.sha256 === seq.artifact?.sha256,
    `${killed.artifact?.sha256?.slice(0, 12)} vs ${seq.artifact?.sha256?.slice(0, 12)}`);
  await page.evaluate(() => { window.__fullTuPoolKill = false; });

  // --- ZIP library fixture: 8 TUs through buildLibrary pool ---
  const libFiles = {
    'library.properties': 'name=PoolLib\nversion=1.0.0\nauthor=bench\nmaintainer=bench\nsentence=Pool fixture.\nparagraph=Pool fixture.\ncategory=Data Processing\nurl=\narchitectures=*\nincludes=src/pool.h\n',
    'src/pool.h': Array.from({ length: 8 }, (_, i) => `int pool_fn${i}();`).join('\n') + '\n',
  };
  for (let i = 0; i < 8; i++) {
    const pad = `// ${'x'.repeat(9000)}\n`.repeat(2);
    libFiles[`src/pool${i}.cpp`] = `#include "pool.h"\n${pad}int pool_fn${i}(){ return ${i}; }\n`;
  }
  const zipBytes = zipSync(Object.fromEntries(Object.entries(libFiles).map(([k, v]) => [k, strToU8(v)])));
  fs.writeFileSync('/tmp/opencode/tu-pool-lib.zip', zipBytes);
  await page.setInputFiles('#zip-file', '/tmp/opencode/tu-pool-lib.zip');
  await sleep(600);
  await page.click('#resolve');
  await page.waitForFunction(() => window.__zipLastResolution?.name === 'PoolLib', null, { timeout: 120000 });
  await page.click('#zip-run');
  await page.waitForFunction(() => window.__zipLastResult && window.__zipLastResult.ok !== undefined, null, { timeout: 240000 });
  const zipRes = await page.evaluate(() => window.__zipLastResult);
  const zipPoolSteps = (zipRes?.steps ?? []).filter(s => s.pool);
  check('ZIP library (8 TUs) compiles via pool', zipRes?.ok === true && zipPoolSteps.length >= 5,
    `ok=${zipRes?.ok} poolSteps=${zipPoolSteps.length} err=${zipRes?.error?.message ?? ''}`);

  check('no browser console/page errors', consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${consoleErrors.length} page=${pageErrors.length}`);
  await browser.close();
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${e.stack}\n${serverLog.slice(-800)}`);
  if (browser) await browser.close().catch(() => {});
}
const pass = checks.filter(c => c.ok).length;
fs.writeFileSync(REPORT, JSON.stringify({ schema: 1, pass, failed: checks.length - pass, checks }, null, 2) + '\n');
console.log(`\n${pass}/${checks.length} passed; report ${REPORT}`);
server.kill('SIGTERM');
process.exit(pass === checks.length ? 0 : 1);
