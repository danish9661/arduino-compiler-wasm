#!/usr/bin/env node
// Drive the REAL browser UI at http://127.0.0.1:8791/ to compile the tiny
// canary sketch and download the merged.bin the app produces. Read-only use
// of main/web (dev server must already be running). No token, no L3/ready.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from '/home/danish1075/Pictures/wasm-compiler/web/node_modules/playwright-core/index.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8791/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SKETCH = path.join(HERE, 'canary.ino');
const source = fs.readFileSync(SKETCH, 'utf8');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const targets = {
  esp32c3: { fqbn: 'esp32:esp32:esp32c3' },
  esp32c6: { fqbn: 'esp32:esp32:esp32c6' },
};

async function waitBuild(page, before) {
  for (let i = 0; i < 2400; i++) {
    const st = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (st.n > before && !st.busy && st.result) return st.result;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('browser build did not finish');
}

const health = await fetch(new URL('api/health', BASE)).then((r) => r.json()).catch((e) => {
  throw new Error(`dev server unavailable at ${BASE}: ${e.message}`);
});
if (!health.ok) throw new Error('dev server /api/health is not ok');

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 1360, height: 940 }, acceptDownloads: true });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

const metadata = {
  source: { path: 'eval/l2-esp-emu/candidate/canary.ino', sha256: sha(source), bytes: Buffer.byteLength(source) },
  base: BASE,
  browser: `playwright-core + ${CHROME}`,
  note: 'Artifacts downloaded from the real browser UI build button; no engine run is claimed here.',
  boards: {},
};

try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window.__fullBoards?.length || 0) > 0, null, { timeout: 60000 });

  for (const [chip, target] of Object.entries(targets)) {
    await page.selectOption('#fqbn', target.fqbn);
    await page.waitForFunction((fqbn) => {
      const s = document.getElementById('source');
      return !!s && [...document.getElementById('fqbn').options].some((o) => o.value === fqbn);
    }, target.fqbn, { timeout: 30000 });
    await page.fill('#source', source);
    const before = await page.evaluate(() => window.__fullBuildCount || 0);
    await page.click('#build-firmware');
    const result = await waitBuild(page, before);
    if (!result.ok || !result.merged?.bytes) {
      throw new Error(`${target.fqbn} browser build failed: ${JSON.stringify(result.error || result).slice(0, 600)}`);
    }
    await page.waitForFunction(() => !document.getElementById('download-merged').disabled, null, { timeout: 30000 });
    const dir = path.join(HERE, chip);
    fs.mkdirSync(dir, { recursive: true });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 60000 }),
      page.click('#download-merged'),
    ]);
    const mergedPath = path.join(dir, 'merged.bin');
    await download.saveAs(mergedPath);
    const measured = sha(fs.readFileSync(mergedPath));
    if (measured !== result.merged.sha256) {
      throw new Error(`${chip}: downloaded sha ${measured} != app-reported ${result.merged.sha256}`);
    }
    metadata.boards[chip] = {
      fqbn: target.fqbn,
      merged: {
        file: `eval/l2-esp-emu/candidate/${chip}/merged.bin`,
        bytes: result.merged.size,
        sha256: measured,
        appReportedSha256: result.merged.sha256,
        appBinSha256: result.merged.appBinSha256,
        placed: result.merged.placed,
      },
      artifact: {
        name: result.artifact?.name,
        bytes: result.artifact?.size,
        sha256: result.artifact?.sha256,
        machine: result.artifact?.machine,
      },
      steps: (result.steps || []).map((s) => ({ name: s.name, tool: s.tool, exit: s.exit, ms: s.ms })),
      totalMs: result.totalMs,
      targetNote: result.targetNote,
    };
    console.log(`${chip}: ${target.fqbn} merged ${result.merged.size} B sha=${measured} (app sha matches)`);
  }
  metadata.consoleErrors = consoleErrors;
  fs.writeFileSync(path.join(HERE, 'build-metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
  if (consoleErrors.length) console.error('browser console errors:', JSON.stringify(consoleErrors));
  console.log(`wrote ${path.join(HERE, 'build-metadata.json')}`);
} finally {
  await browser.close();
}
