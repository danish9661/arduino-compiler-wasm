#!/usr/bin/env node
// Chrome DevTools Performance + JS Heap Memory profiler for arduino-compiler-wasm.
// Measures initial load and board-switch heap/timing across Uno, RP2040, STM32F4,
// and ESP32-S3 using CDP `Performance.getMetrics` (JSHeapUsedSize).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const URL_BASE = process.env.PROFILE_URL || 'http://127.0.0.1:8791/';
const OUT_JSON = path.resolve(process.env.PROFILE_OUT || 'eval/report/browser-profile.json');
const BOARD_TARGETS = [
  'arduino:avr:uno',
  'rp2040:rp2040:rpipico',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE',
  'esp32:esp32:esp32s3',
];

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
    results.push({ stage: 'initial-load', ms: Date.now() - t0, heapMb: await getHeapMb() });

    for (const fqbn of BOARD_TARGETS) {
      const exists = await page.evaluate((id) => {
        const sel = document.getElementById('fqbn');
        if (!sel || ![...sel.options].some((o) => o.value === id)) return false;
        sel.value = id;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }, fqbn);
      if (!exists) {
        results.push({ stage: `board:${fqbn}`, ms: 0, heapMb: await getHeapMb(), skipped: true });
        continue;
      }
      const ts = Date.now();
      await page.waitForTimeout(350);
      results.push({ stage: `board:${fqbn}`, ms: Date.now() - ts, heapMb: await getHeapMb() });
    }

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
