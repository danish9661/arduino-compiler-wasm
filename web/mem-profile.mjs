#!/usr/bin/env node
// Engine memory profiler: drives one real build in a real Chrome and samples
// the Chrome process-tree PSS. The default fixture is the classic ESP32 SSD1306
// build from test-full-ui, so the historical numbers stay reproducible.
//   node web/mem-profile.mjs            # JSON on stdout
//   OUT=/tmp/mem.json node web/mem-profile.mjs
//
// Environment:
//   CHROME   Chrome/Chromium binary   (default /usr/bin/google-chrome)
//   PORT     dev server port          (default 8795)
//   CDP      remote debugging port    (default 9333)
//   BASE     use an already-running site instead of spawning the dev server
//   FQBN     board to build           (default esp32:esp32:esp32)
//   DEMO     build this shipped demo instead of the SSD1306 fixture
//   STRICT   1 = strict pruned packs (never fetch the full core pack)
//   SKETCH   path to a sketch to build instead of the fixture/demo
//
// PSS (proportional set size) is used rather than RSS because Chrome's renderer
// and GPU processes share pages; summing PSS across the process tree counts a
// shared page once per mapping, in proportion to how many processes map it.
// Compile artifact only: no engine run, no L2, no ready claim.
import { chromium } from 'playwright-core';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(WEB);
const PORT = Number(process.env.PORT ?? 8795);
// A per-process port keeps two profiler runs from attaching to the same
// Chrome; override with CDP when the default range is not free.
const CDP = Number(process.env.CDP ?? (9300 + (process.pid % 500)));
const CHROME = process.env.CHROME ?? '/usr/bin/google-chrome';
const BASE = process.env.BASE ?? `http://127.0.0.1:${PORT}/`;
const FQBN = process.env.FQBN ?? 'esp32:esp32:esp32';
const DEMO = process.env.DEMO ?? '';
const SKETCH = process.env.SKETCH ? fs.readFileSync(process.env.SKETCH, 'utf8') : null;
const STRICT = process.env.STRICT === '1';
const FIXTURE = !DEMO && !SKETCH && FQBN === 'esp32:esp32:esp32';
const LIBS = ['4. SPI@', '5. Wire@', '12. Adafruit GFX', '13. Adafruit SSD1306', '14. Adafruit BusIO'];
const SSD1306 = `#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 display_1(128, 64, &Wire, -1);
void setup() {
  display_1.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  display_1.clearDisplay();
  display_1.setTextSize(2);
  display_1.setTextColor(SSD1306_WHITE);
  display_1.setCursor(8, 24);
  display_1.println("Hello!");
  display_1.display();
}
void loop() {
  display_1.clearDisplay();
  display_1.setTextSize(1);
  display_1.setCursor(0, 0);
  display_1.println("SSD1306 OLED");
  display_1.setTextSize(2);
  display_1.setCursor(20, 30);
  display_1.print(millis() / 1000);
  display_1.println(" s");
  display_1.display();
  delay(1000);
}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pidsUnder(root) {
  const rows = execSync('ps -eo pid=,ppid=', { encoding: 'utf8' }).trim().split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  for (const [pid, ppid] of rows) {
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const out = [], stack = [root];
  while (stack.length) {
    const pid = stack.pop();
    out.push(pid);
    for (const k of kids.get(pid) ?? []) stack.push(k);
  }
  return out;
}
function pssKb(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
    const m = s.match(/^Pss:\s+(\d+) kB/m);
    return m ? Number(m[1]) : 0;
  } catch { return 0; }
}
function treePss(root) {
  let kb = 0;
  for (const pid of pidsUnder(root)) kb += pssKb(pid);
  return kb;
}

async function waitPort(port, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const ok = await new Promise((resolve) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
    });
    if (ok) return;
    await sleep(200);
  }
  throw new Error(`port ${port} did not open`);
}

let server = null;
if (!process.env.BASE) {
  server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
    cwd: ROOT, stdio: 'ignore',
  });
  await waitPort(PORT);
}

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-mem-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-gpu',
  '--enable-precise-memory-info',
  `--remote-debugging-port=${CDP}`,
  `--user-data-dir=${profileDir}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });
const chromePid = chrome.pid;
// A thrown assertion below must not leave Chrome or the dev server behind.
const cleanup = () => {
  try { chrome.kill('SIGKILL'); } catch { /* already gone */ }
  if (server && server.exitCode === null) server.kill('SIGTERM');
  try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* best effort */ }
};
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));
await waitPort(CDP);

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP}`);
const context = browser.contexts()[0] ?? await browser.newContext();
const page = context.pages()[0] ?? await context.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
// Which packs the worker actually fetched during this build. Strict mode's
// claim is that the full core pack is never requested, so this is measured,
// not inferred from the result object.
const packRequests = [];
page.on('request', (req) => {
  const url = req.url();
  if (url.includes('/packs/core/') || url.includes('/packs/main/')) packRequests.push(decodeURIComponent(url));
});

await page.goto(BASE + (STRICT ? '?strictPacks=1' : ''), { waitUntil: 'networkidle', timeout: 120000 });
await page.selectOption('#fqbn', FQBN);
// The board switch loads the registry, its library manifest and the saved
// selection asynchronously. Checking rows earlier races renderLibraries() and
// loses the selection, so wait for the board's own manifest first.
await page.waitForFunction((fqbn) => window.__fullSelectedFqbn === fqbn
  && Array.isArray(window.__fullLibraryRows) && window.__fullLibraryRows.length > 0
  && window.__fullSelectedLibs !== null,
FQBN, { timeout: 60000 });
if (DEMO) {
  await page.waitForFunction((demo) => document.getElementById('example').value === demo,
    DEMO, { timeout: 60000 });
}
await sleep(1000);

if (FIXTURE) {
  const rows = page.locator('[data-testid="lib-row"][data-status="packed"]');
  const rowCount = await rows.count();
  for (const prefix of LIBS) {
    for (let i = 0; i < rowCount; i++) {
      const text = (await rows.nth(i).innerText()).split('\n')[0];
      if (text.startsWith(prefix)) { await rows.nth(i).locator('input').check(); break; }
    }
  }
  await page.evaluate(async (tabs) => window.__fullSetTabs(tabs, tabs[0].name), [{ name: 'sketch.ino', source: SSD1306 }]);
  await sleep(1000);

  // Fail loudly rather than profile a build that silently lost the libraries.
  const chosen = await page.evaluate(() => [...document.querySelectorAll('[data-testid="lib-row"]')]
    .filter((r) => r.querySelector('input')?.checked)
    .map((r) => r.innerText.split('\n')[0]));
  for (const want of ['Adafruit GFX Library', 'Adafruit SSD1306']) {
    if (!chosen.some((t) => t.includes(want))) {
      throw new Error(`library not selected: ${want} (checked: ${chosen.join(', ')})`);
    }
  }
} else if (SKETCH) {
  await page.evaluate(async (source) => window.__fullSetTabs([{ name: 'sketch.ino', source }], 'sketch.ino'), SKETCH);
  await sleep(500);
}

if (STRICT) {
  const strictState = await page.evaluate(() => ({
    checked: document.getElementById('strict-packs').checked,
    allow: window.__fullAllowFullFallback,
  }));
  if (!strictState.checked || strictState.allow !== false) {
    throw new Error(`strictPacks=1 did not enable the UI toggle: ${JSON.stringify(strictState)}`);
  }
}

const idleSamples = [];
for (let i = 0; i < 10; i++) { idleSamples.push(treePss(chromePid)); await sleep(100); }
const idleBefore = { maxKb: Math.max(...idleSamples), lastKb: idleSamples.at(-1) };

const samples = [];
let sampling = true;
const sampler = (async () => {
  while (sampling) { samples.push({ t: Date.now(), kb: treePss(chromePid) }); await sleep(100); }
})();

const before = await page.evaluate(() => window.__fullBuildCount || 0);
const started = Date.now();
await page.click('#build-firmware');
await page.waitForFunction((b) => (window.__fullBuildCount || 0) > b, before, { timeout: 300000 });
const wallMs = Date.now() - started;
await sleep(1200);
sampling = false;
await sampler;

const result = await page.evaluate(() => {
  const r = window.__fullLastResult ?? {};
  return {
    ok: r.ok,
    artifact: r.artifact ? { size: r.artifact.size, sha256: r.artifact.sha256 } : null,
    merged: r.merged ? { size: r.merged.size, sha256: r.merged.sha256 } : null,
    error: r.error ?? null,
    cache: r.cache ?? {},
    steps: (r.steps ?? []).map((s) => ({ name: s.name, ms: s.ms })),
    packs: (r.packs ?? []).map((p) => ({ name: p.name, bytes: p.bytes, ms: p.ms })),
    fallback: r.fallback ?? null,
    strictPacks: r.strictPacks ?? null,
    omission: r.omission ?? null,
    resolvedLibs: r.resolvedLibs,
    libTokens: r.libTokens,
  };
});
await sleep(3000);
const finalSamples = [];
for (let i = 0; i < 10; i++) { finalSamples.push(treePss(chromePid)); await sleep(100); }
const idleAfter = { maxKb: Math.max(...finalSamples), lastKb: finalSamples.at(-1) };
const peakKb = Math.max(...samples.map((s) => s.kb));

const mb = (kb) => Math.round(kb / 1024);
if (STRICT && result.fallback) {
  throw new Error(`strict build fell back to the full pack: ${JSON.stringify(result.fallback)}`);
}
const report = {
  fqbn: FQBN,
  demo: DEMO || null,
  strict: STRICT,
  wallMs,
  idleBeforeMB: { max: mb(idleBefore.maxKb), last: mb(idleBefore.lastKb) },
  peakMB: mb(peakKb),
  idleAfterMB: { max: mb(idleAfter.maxKb), last: mb(idleAfter.lastKb) },
  consoleErrors,
  packRequests,
  result,
  seriesMB: samples.filter((_, i) => i % 5 === 0).map((s) => mb(s.kb)),
};
const json = JSON.stringify(report, null, 2);
if (process.env.OUT) fs.writeFileSync(process.env.OUT, json + '\n');
else console.log(json);

await browser.close();
chrome.kill('SIGKILL');
if (server) server.kill('SIGTERM');
