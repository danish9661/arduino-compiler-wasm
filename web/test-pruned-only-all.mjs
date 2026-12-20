#!/usr/bin/env node
// Pruned-only proof for EVERY board (no fallback allowed).
//
// The downstream integration cannot use the full-pack fallback, so for each of
// 70 boards this test loads the UI in strict mode (`?strictPacks=1`, i.e.
// cfg.allowFullFallback:false) and builds the board's shipped demo exactly as
// the UI loads it. It requires:
//   - the build succeeds with no `fallback` field,
//   - exactly one request for that board's pruned core pack,
//   - zero requests for that board's full core pack,
//   - the loaded core pack stats are the pruned pack's compressed bytes,
//   - a real ELF with the expected machine for the family.
//
// `web/test-pruned-fallback.mjs` separately proves the fallback still works
// when content really is omitted; this test proves it is never needed for the
// supported sketches we ship.
//
//   node web/test-pruned-only-all.mjs
//   ONLY=uno node web/test-pruned-only-all.mjs        # one board while iterating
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
const SHOT = '/tmp/opencode/pruned-only-all.png';

const RUNTIME = JSON.parse(fs.readFileSync(path.join(WEB, 'board-runtime.json'), 'utf8'));
const REGISTRY = JSON.parse(fs.readFileSync(
  path.join(WEB, '..', 'data/fqbns.json'), 'utf8'));
const MANIFEST = new Map(REGISTRY.fqbns.map((b) => [b.fqbn, b.libraryManifest]));
const BOARDS = RUNTIME.boards
  .filter((b) => (b.packs ?? []).some((p) => p.kind === 'pruned'))
  .filter((b) => !process.env.ONLY || b.board === process.env.ONLY);

function expectedMachine(board) {
  if (board.family === 'avr') return 83;
  if (board.family === 'stm32' || board.family === 'renesas') return 40;
  if (board.family === 'rp2040') return board.board === 'pico2-riscv' ? 243 : 40;
  if (board.family === 'esp32') return ['c3', 'c6', 'h2', 'p4', 'c5', 's31'].includes(board.board) ? 243 : 94;
  return null;
}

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
  await page.waitForFunction(() => !document.getElementById('build-firmware').disabled,
    null, { timeout: 60000 });
  await page.click('#build-firmware');
  for (let i = 0; i < 3000; i++) {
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
const packRequests = [];
try {
  await waitHealth(server);
  browser = await chromium.launch({
    executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  page = await (await browser.newContext({ viewport: { width: 1360, height: 960 } })).newPage();
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/packs/core/') || url.includes('/packs/main/')) {
      packRequests.push(decodeURIComponent(url));
    }
  });
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  // Strict mode: the worker may not retry with the full core pack at all.
  await page.goto(`${BASE}?strictPacks=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length >= 22, null, { timeout: 60000 });
  // The first load selects a board with preserveSource:true asynchronously. Let
  // it settle before dispatching our own change, otherwise the two selections
  // race and the demo stays 'custom' instead of the board's shipped demo.
  await page.waitForFunction(() => window.__fullSelectedLibs !== null
    && window.__fullSelectedFqbn, null, { timeout: 60000 });
  await page.waitForTimeout(300);

  console.log(`\nPruned-only builds: ${BOARDS.length} board(s)`);
  for (const b of BOARDS) {
    console.log(`\n## ${b.fqbn} (${b.demo})`);
    const core = b.packs.find((p) => p.kind === 'core');
    const pruned = b.packs.find((p) => p.kind === 'pruned');
    const machine = expectedMachine(b);

    await page.evaluate(({ fqbn }) => {
      const sel = document.getElementById('fqbn');
      sel.value = fqbn;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, b);
    await page.waitForFunction(({ fqbn, demo, manifest }) => (
      window.__fullSelectedFqbn === fqbn
      && document.getElementById('example').value === demo
      && window.__fullLibraryManifestPath === manifest
      && window.__fullSelectedLibs !== null
    ), { fqbn: b.fqbn, demo: b.demo, manifest: MANIFEST.get(b.fqbn) }, { timeout: 120000 });
    // Let the demo's default library selection settle (AVR Uno's big firmware).
    await page.waitForTimeout(250);

    const before = packRequests.length;
    const r = await runBuild(page, b.fqbn);
    const res = r.result;
    const reqs = packRequests.slice(before);
    // toolchain.packUrl() rewrites .tar.br to .tar.gz on both the dev server and
    // Pages, and a non-pruned pack can also be resolved through /packs/main/dist/…,
    // so match the exact key route or the dist path without pinning the suffix.
    const packHits = (list, pack) => list.filter((u) => u.includes(`/packs/core/${pack.key}/`)
      || u.includes(pack.path.replace(/\.tar\.(br|gz)$/, ''))).length;
    const prunedHits = packHits(reqs, pruned);
    const fullHits = packHits(reqs, core);
    const loadedPruned = (res.packs ?? []).some((p) => p.compressedBytes === pruned.bytes);
    const loadedFull = (res.packs ?? []).some((p) => p.compressedBytes === core.bytes);

    check(`${b.board}: strict pruned-only build succeeds with no fallback`,
      res.ok === true && !res.fallback && res.strictPacks === true,
      `strict=${res.strictPacks} · fallback=${JSON.stringify(res.fallback ?? null)} · error=${res.error?.message?.slice(0, 80) ?? 'none'}`);
    check(`${b.board}: strict toggle and policy badge agree with the build`,
      (await page.isChecked('#strict-packs')) === true
      && (await page.evaluate(() => window.__fullPackPolicy?.label)) === 'strict · pruned only'
      && (await page.evaluate(() => window.__fullPackPolicy?.allowFullFallback)) === false,
      `checked=${await page.isChecked('#strict-packs')} · badge=${await page.evaluate(() => window.__fullPackPolicy?.label)}`);
    check(`${b.board}: pruned core pack requested exactly once, full core never`,
      prunedHits === 1 && fullHits === 0,
      `pruned=${prunedHits} fullCore=${fullHits} totalPacks=${reqs.length}`);
    check(`${b.board}: loaded core pack bytes are the pruned pack, not the full pack`,
      loadedPruned && !loadedFull,
      `pruned=${loadedPruned} full=${loadedFull}`);
    check(`${b.board}: real ELF for the family`,
      res.artifact?.magic === '7f454c46' && res.artifact?.size > 1000
      && res.artifact?.machine === machine,
      `${res.artifact?.size} B · sha ${res.artifact?.sha256?.slice(0, 16)}… · machine ${res.artifact?.machine}/${machine}`);
    if (b.family !== 'esp32') {
      check(`${b.board}: packaged image emitted`, !!res.packaged && res.packaged.size > 0,
        `${res.packaged?.kind} ${res.packaged?.size} B · sha ${res.packaged?.sha256?.slice(0, 16)}…`);
    }
    console.log(`   ${b.board}: ${r.wallMs} ms · ELF ${res.artifact?.size} B`);
  }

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
