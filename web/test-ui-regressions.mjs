#!/usr/bin/env node
// Deterministic live-UI regression suite for the three named UI bugs:
//   A. a named error from a failed build must clear on the next successful result;
//   B. data files on a non-ESP32 board must get an explicit named refusal,
//      not a silent ignore;
//   C. download-all ZIP must contain every individually downloadable artifact,
//      including the FS image.
//
// Serves THIS directory (a byte copy of main/web) on its own free port via its
// own dev server and uses a fresh browser context per case. No main/web edits,
// no fabricated artifacts: every byte compared comes from real downloads.
//
//   node test-ui-regressions.mjs
//   Evidence: ui-regressions-evidence.json
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { unzipSync } from './vendor/fflate.js';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const EVIDENCE = path.join(WEB, 'ui-regressions-evidence.json');
const CHROME = '/usr/bin/google-chrome';
const TINY = '#include <Arduino.h>\nvoid setup() {}\nvoid loop() {}\n';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const optionsJson = JSON.parse(fs.readFileSync(path.join(WEB, 'board-options.json'), 'utf8'));
const fsCatalog = JSON.parse(fs.readFileSync(path.join(WEB, 'esp32-fs.json'), 'utf8'));
const FS_ENTRY = fsCatalog.entries[0];
const spec = (fqbn) => optionsJson.boards.find((b) => b.fqbn === fqbn);
const defaultsFor = (fqbn) => Object.fromEntries(spec(fqbn).menus
  .filter((m) => m.available)
  .map((m) => [m.id, m.options.find((o) => o.default)?.value ?? m.options[0]?.value]));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});

const cases = [];
function check(id, ok, detail, data = {}) {
  const row = { ...data, id, ok: !!ok, detail: String(detail) };
  cases.push(row);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id} — ${String(detail).slice(0, 200)}`);
  return row;
}

const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)],
  { cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });
let browser;
const consoleErrors = [];
const pageErrors = [];

async function waitServer() {
  for (let i = 0; i < 240; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) return true; } catch { /* wait */ }
    await sleep(250);
  }
  return false;
}
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length === 15
    && typeof window.__fullSetTabs === 'function' && typeof window.__fullSetDataFiles === 'function',
  null, { timeout: 60000 });
  await page.evaluate((src) => window.__fullSetTabs([{ name: 'main.ino', source: src }]), TINY);
  return { context, page };
}
async function selectBoard(page, fqbn) {
  await page.selectOption('#fqbn', fqbn);
  await page.waitForFunction((f) => window.__fullSelectedFqbn === f && !!window.__fullOptions, fqbn, { timeout: 30000 });
}
async function setOption(page, menu, value) {
  await page.selectOption(`#board-options select[data-menu="${menu}"]`, value);
  await page.waitForFunction(([m, v]) => window.__fullOptions?.[m] === v, [menu, value], { timeout: 10000 });
}
async function setOptions(page, desired) {
  const current = await page.evaluate(() => ({ ...(window.__fullOptions ?? {}) }));
  for (const [m, v] of Object.entries(current)) {
    if (desired[m] !== undefined && desired[m] !== v) await setOption(page, m, desired[m]);
  }
  for (const [m, v] of Object.entries(desired)) {
    if (current[m] === undefined && v !== undefined) await setOption(page, m, v);
  }
}
async function compact(page, r) {
  if (!r) return null;
  const ui = await page.evaluate(() => {
    const named = document.getElementById('named-error');
    const btn = (id) => ({ disabled: document.getElementById(id).disabled, hidden: document.getElementById(id).hidden });
    return {
      named: { code: named.dataset.code ?? null, text: named.textContent, hidden: named.hidden },
      artifactShown: document.getElementById('artifact').classList.contains('show'),
      buttons: {
        all: btn('download-all'), firmware: btn('download-firmware'), elf: btn('download-elf'),
        merged: btn('download-merged'), fs: btn('download-fs'),
      },
    };
  });
  return {
    ok: r.ok, error: r.error?.message ?? null, fqbn: r.fqbn ?? null,
    artifact: r.artifact ? { name: r.artifact.name, size: r.artifact.size, sha256: r.artifact.sha256 } : null,
    merged: r.merged ? {
      name: r.merged.name, size: r.merged.size, sha256: r.merged.sha256,
      fs: r.merged.fs ? { name: r.merged.fs.name, bytes: r.merged.fs.bytes, sha256: r.merged.fs.sha256 } : null,
    } : null,
    ...ui,
  };
}
async function build(page, timeout = 180000) {
  // A pre-build named refusal (e.g. data files on a non-ESP32 board) produces
  // no worker result at all, so also wait for a newly visible named error.
  const before = await page.evaluate(() => {
    const b = document.getElementById('named-error');
    return { n: window.__fullBuildCount || 0, app: window.__buildCount || 0,
      code: b.dataset.code ?? null, hidden: b.hidden };
  });
  await page.click('#build-firmware');
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const s = await page.evaluate(() => {
      const b = document.getElementById('named-error');
      return {
        n: window.__fullBuildCount || 0, app: window.__buildCount || 0,
        busy: document.getElementById('build-firmware').disabled,
        r: window.__fullLastResult,
        named: { code: b.dataset.code ?? null, hidden: b.hidden, text: b.textContent },
      };
    });
    const resultArrived = (s.n > before.n || s.app > before.app) && !s.busy && s.r;
    const namedRefusal = !s.busy && !s.named.hidden && s.named.code
      && (s.named.code !== before.code || before.hidden);
    if (resultArrived) return compact(page, s.r);
    if (namedRefusal) return compact(page, { ok: false, error: { message: s.named.text } });
    await sleep(150);
  }
  throw new Error('build timeout');
}
async function download(page, buttonId) {
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.click('#' + buttonId),
  ]);
  const buffer = fs.readFileSync(await dl.path());
  return { button: buttonId, name: dl.suggestedFilename(), bytes: buffer.length, sha256: sha(buffer), buffer };
}

let started = Date.now();
try {
  if (!(await waitServer())) throw new Error('dev server did not start: ' + serverLog.slice(-800));
  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });

  // ---- A. stale named error --------------------------------------------------
  {
    const { context, page } = await newPage();
    try {
      await selectBoard(page, 'esp32:esp32:esp32');
      await setOptions(page, defaultsFor('esp32:esp32:esp32'));
      await setOption(page, 'PartitionScheme', 'no_ota');
      const failed = await build(page);
      check('A1:failed-build-shows-named-error',
        !failed.named.hidden && failed.named.code === 'E_NO_HARVESTED_PLAN' && !failed.ok,
        `named=${failed.named.code} hidden=${failed.named.hidden} ok=${failed.ok}`,
        { named: failed.named, ok: failed.ok });
      await setOptions(page, defaultsFor('esp32:esp32:esp32'));
      const good = await build(page);
      check('A2:success-clears-named-error',
        good.ok && !!good.artifact && good.named.hidden && !good.named.code
        && good.artifactShown && !good.buttons.all.disabled && !good.buttons.elf.disabled,
        `ok=${good.ok} named=${good.named.code ?? 'none'}/hidden=${good.named.hidden} artifact=${good.artifactShown} dl=${!good.buttons.all.disabled}`,
        { success: good, failedNamed: failed.named });
    } finally { await context.close(); }
  }

  // ---- B. non-ESP32 data files ----------------------------------------------
  {
    const { context, page } = await newPage();
    try {
      // RP2040 gained a real LittleFS writer, so the no-FS-writer refusal now
      // applies to AVR (families other than esp32/rp2040) — use Uno here.
      await selectBoard(page, 'arduino:avr:uno');
      const cardHidden = await page.evaluate(() => document.getElementById('fs-card').hidden);
      await page.evaluate(async () => {
        await window.__fullSetDataFiles([{ name: 'unknown.txt', bytes: new TextEncoder().encode('data\n').buffer }]);
      });
      const r = await build(page);
      const named = !r.named.hidden && r.named.code === 'E_NO_FS_WRITER';
      const inError = /E_NO_FS_WRITER/.test(r.error ?? '');
      check('B1:non-esp32-data-files-explicit-refusal', named || inError,
        `named=${r.named.code ?? 'none'}/hidden=${r.named.hidden} error=${r.error ?? 'none'}`,
        { named: r.named, error: r.error, fsCardHidden: cardHidden });
      check('B2:non-esp32-no-silent-ignore', !r.ok && !r.artifact && !r.merged?.fs,
        `ok=${r.ok} artifact=${!!r.artifact} fs=${!!r.merged?.fs}`,
        { ok: r.ok, artifact: r.artifact, fs: r.merged?.fs ?? null });
    } finally { await context.close(); }
  }

  // ---- C. download-all ZIP completeness -------------------------------------
  {
    const { context, page } = await newPage();
    try {
      await selectBoard(page, 'esp32:esp32:esp32');
      await setOptions(page, defaultsFor('esp32:esp32:esp32'));
      await page.selectOption('#example', 'esp32-canary');
      await page.evaluate(async () => {
        document.getElementById('fs-demo').click();
        for (let i = 0; i < 50 && window.__fullDataFiles?.length !== 1; i++) await new Promise((r) => setTimeout(r, 20));
      });
      const r = await build(page);
      check('C1:fs-build-succeeds', r.ok && !!r.merged?.fs
        && r.merged.fs.sha256 === FS_ENTRY.image.sha256 && r.merged.fs.bytes === FS_ENTRY.image.bytes,
        `ok=${r.ok} fs=${r.merged?.fs?.name ?? 'none'} ${r.merged?.fs?.bytes ?? 0} B sha=${String(r.merged?.fs?.sha256 ?? '').slice(0, 12)}`,
        { fs: r.merged?.fs ?? null, catalog: { bytes: FS_ENTRY.image.bytes, sha256: FS_ENTRY.image.sha256 } });
      if (!r.ok || !r.merged?.fs) throw new Error('no FS build to verify ZIP against');
      const downloads = [];
      for (const id of ['download-elf', 'download-merged', 'download-fs', 'download-firmware', 'download-all']) {
        downloads.push(await download(page, id));
      }
      const bundle = downloads.find((d) => d.button === 'download-all');
      const entries = unzipSync(new Uint8Array(bundle.buffer));
      for (const d of downloads.filter((x) => x.button !== 'download-all')) {
        const e = entries[d.name];
        check(`C2:zip-contains:${d.name}`, !!e && e.length === d.bytes && sha(e) === d.sha256,
          e ? `${e.length} B sha=${sha(e).slice(0, 12)} == individual ${d.bytes} B sha=${d.sha256.slice(0, 12)}`
            : `MISSING from ZIP (${Object.keys(entries).join(', ')})`,
          { name: d.name, individual: { bytes: d.bytes, sha256: d.sha256 },
            zipEntry: e ? { bytes: e.length, sha256: sha(e) } : null });
      }
      const missing = downloads.filter((d) => d.button !== 'download-all' && !entries[d.name]).map((d) => d.name);
      check('C3:every-individual-download-in-zip', missing.length === 0,
        missing.length ? `missing: ${missing.join(', ')}` : `all ${downloads.length - 1} downloads found in ${Object.keys(entries).length} ZIP entries`,
        { zipEntries: Object.keys(entries).map((k) => ({ name: k, bytes: entries[k].length, sha256: sha(entries[k]) })), missing });
    } finally { await context.close(); }
  }

  check('D:no-console-or-page-errors', consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`, { consoleErrors, pageErrors });
} catch (e) {
  check('harness:completed', false, `${e.name}: ${e.message}\n${(e.stack ?? '').slice(0, 600)}\n${serverLog.slice(-600)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  const pass = cases.filter((c) => c.ok).length;
  const report = {
    schema: 1, startedAt: new Date(started).toISOString(), finishedAt: new Date().toISOString(),
    base: BASE, files: { served: WEB },
    totals: { pass, fail: cases.length - pass, total: cases.length },
    cases, consoleErrors, pageErrors,
  };
  fs.writeFileSync(EVIDENCE, JSON.stringify(report, null, 2) + '\n');
  console.log(`\n${pass}/${cases.length} checks passed; evidence: ${path.relative(WEB, EVIDENCE)}`);
  if (pass !== cases.length) process.exitCode = 1;
}
