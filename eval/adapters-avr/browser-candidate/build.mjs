#!/usr/bin/env node
// Drive the REAL browser compile UI at http://127.0.0.1:8791/ with Playwright,
// select arduino:avr:uno, paste the AVR canary, click "Build board firmware",
// and save the ELF the app actually produced (via its Download .elf button).
// Read-only use of main/web and the dev server; no main files are edited.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from '/home/danish1075/Pictures/wasm-compiler/web/node_modules/playwright-core/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.join(HERE, 'sketch.ino');
const OUT_ELF = path.join(HERE, 'browser-canary.elf');
const OUT_REPORT = path.join(HERE, 'browser-build.json');
const BASE = process.env.OPENHW_WEB_URL || 'http://127.0.0.1:8791/';
const CHROME = '/usr/bin/google-chrome';
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(new URL('api/health', BASE));
      const j = await r.json();
      if (r.ok && j.ok) return j;
    } catch { /* server still starting */ }
    await sleep(500);
  }
  throw new Error(`dev server not healthy at ${BASE}`);
}

const source = fs.readFileSync(SOURCE, 'utf8');
const sourceSha = createHash('sha256').update(source).digest('hex');
const health = await waitHealth();
console.log('server health:', health.ok === true, 'toolchain:', Object.keys(health.toolchain?.files ?? {}).join(','));

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
try {
  const context = await browser.newContext({ viewport: { width: 1360, height: 940 }, acceptDownloads: true });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Array.isArray(window.__fullBoards) && window.__fullBoards.length > 0,
    null, { timeout: 90000 });

  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.fill('#source', source);
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');

  let result = null;
  for (let i = 0; i < 900; i++) {
    const s = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (s.n > before && !s.busy && s.result) { result = s.result; break; }
    await sleep(300);
  }
  if (!result) throw new Error(`browser build did not finish (page errors: ${pageErrors.join(' | ')})`);
  if (!result.ok || !result.artifact?.bytes) {
    throw new Error(`browser build failed: ${result.error?.message || 'no artifact bytes'}`);
  }

  // Save the artifact through the app's own Download .elf control.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#download-elf'),
  ]);
  await download.saveAs(OUT_ELF);

  const elfSha = sha(OUT_ELF);
  if (elfSha !== result.artifact.sha256) {
    throw new Error(`downloaded ELF sha ${elfSha} != UI-reported ${result.artifact.sha256}`);
  }
  const report = {
    schema: 1,
    source: 'real browser UI at ' + BASE,
    fqbn: 'arduino:avr:uno',
    buildButton: '#build-firmware -> Download .elf',
    sourcePath: 'eval/adapters/browser-candidate/sketch.ino',
    sourceSha256: sourceSha,
    sketchSource: source,
    artifactPath: 'eval/adapters/browser-candidate/browser-canary.elf',
    artifactNameFromUI: result.artifact.name,
    artifactSha256: elfSha,
    artifactSha256ReportedByUI: result.artifact.sha256,
    artifactSize: result.artifact.size,
    artifactMagic: result.artifact.magic,
    steps: (result.steps ?? []).map((s) => ({ name: s.name, exit: s.exit, ms: s.ms })),
    cache: result.cache ?? null,
    totalMs: result.totalMs,
    pageErrors,
    note: 'Real browser-produced ELF; no reference artifact, no L2 verdict, no L3.',
  };
  fs.writeFileSync(OUT_REPORT, JSON.stringify(report, null, 2) + '\n');
  console.log(`browser artifact: ${result.artifact.name} ${result.artifact.size} B sha256=${elfSha}`);
  console.log(`source sha256: ${sourceSha}`);
  console.log(`report: ${OUT_REPORT}`);
} finally {
  await browser.close();
}
