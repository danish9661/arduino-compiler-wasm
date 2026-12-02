#!/usr/bin/env node
// Re-run the REAL browser C3 build and capture the ELF bytes + exact argv.
// Read-only use of main/web dev server (already running at BASE_URL).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from '/home/danish1075/Pictures/wasm-compiler/web/node_modules/playwright-core/index.mjs';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8791/';
const CHROME = '/usr/bin/google-chrome';
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const source = fs.readFileSync(path.join(MAIN, 'eval/l2-esp-emu/candidate/canary.ino'), 'utf8');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const health = await fetch(new URL('api/health', BASE)).then((r) => r.json());
if (!health.ok) throw new Error('dev server health not ok');

const browser = await chromium.launch({ executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({ viewport: { width: 1360, height: 940 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (window.__fullBoards?.length || 0) > 0, null, { timeout: 60000 });
  await page.selectOption('#fqbn', 'esp32:esp32:esp32c3');
  await page.fill('#source', source);
  const before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  let result;
  for (let i = 0; i < 2400; i++) {
    const st = await page.evaluate(() => ({ n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled, result: window.__fullLastResult }));
    if (st.n > before && !st.busy && st.result) { result = st.result; break; }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!result) throw new Error('browser build did not finish');
  if (!result.ok) throw new Error(`browser build failed: ${JSON.stringify(result.error ?? result).slice(0, 600)}`);
  const data = await page.evaluate(() => {
    const res = window.__fullLastResult;
    const bytes = new Uint8Array(res.artifact.bytes);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return {
      b64: btoa(bin),
      artifact: { name: res.artifact.name, size: res.artifact.size, sha256: res.artifact.sha256, machine: res.artifact.machine },
      steps: (res.steps || []).map((s) => ({ name: s.name, tool: s.tool, exit: s.exit,
        bytes: s.bytes, sha256: s.sha256, argv: s.tool === 'clang' || s.tool === 'ld.lld' ? s.argv : undefined })),
      merged: res.merged ? { size: res.merged.size, sha256: res.merged.sha256,
        appBinSha256: res.merged.appBinSha256, placed: res.merged.placed } : null,
      options: window.__fullCfgOptions ?? null,
      preprocessedSource: window.__fullPreprocessed?.source ?? null,
    };
  });
  const elf = Buffer.from(data.b64, 'base64');
  const out = path.resolve('eval/byte-identity/out');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'browser-c3-app.elf'), elf);
  fs.writeFileSync(path.join(out, 'browser-c3-capture.json'), JSON.stringify({
    ...data, b64: undefined, measuredElfSha256: sha(elf), measuredElfBytes: elf.length,
    pageErrors: errors,
  }, null, 2) + '\n');
  console.log(JSON.stringify({ measuredElfSha256: sha(elf), measuredElfBytes: elf.length,
    appReported: data.artifact, merged: data.merged, steps: data.steps.map((s) => ({ name: s.name, tool: s.tool, exit: s.exit, bytes: s.bytes, sha256: s.sha256 })), pageErrors: errors }, null, 2));
} finally {
  await browser.close();
}
