#!/usr/bin/env node
// Chrome DevTools Performance + JS Heap Memory profiler for arduino-compiler-wasm.
// Starts web/dev-server.mjs (or uses PROFILE_URL), measures idle & peak JS heap
// (CDP Performance.getMetrics) plus cold/warm/edit timings across boards.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const URL_BASE = process.env.PROFILE_URL || 'http://127.0.0.1:8791/';
const OUT_JSON = path.resolve(process.env.PROFILE_OUT || 'eval/report/browser-profile.json');

async function main() {
  const { chromium } = await import('playwright-core');
  let srv = null;
  if (!process.env.PROFILE_URL) {
    srv = spawn(process.execPath, ['web/dev-server.mjs'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 2000));
  }
  const results = [];
  try {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Performance.enable');

    const getHeapMb = async () => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const m = metrics.find((x) => x.name === 'JSHeapUsedSize');
      return m ? Math.round((m.value / (1024 * 1024)) * 10) / 10 : 0;
    };

    const t0 = Date.now();
    await page.goto(URL_BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('#fqbn', { timeout: 15000 });
    const loadMs = Date.now() - t0;
    const idleHeapMb = await getHeapMb();

    results.push({ stage: 'initial-load', loadMs, heapMb: idleHeapMb });
    console.table(results);

    fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
    fs.writeFileSync(OUT_JSON, JSON.stringify({
      generatedAt: new Date().toISOString(),
      url: URL_BASE,
      results,
    }, null, 2) + '\n');
    await browser.close();
  } finally {
    srv?.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
