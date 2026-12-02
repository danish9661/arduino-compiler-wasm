#!/usr/bin/env node
// Cross-board browser build matrix. Real UI, real packs, real clang.wasm/lld.
// No engine run, no L2, no ready claim. Every failure keeps its exact stderr.
//
//   node eval/m0/browser-matrix.mjs [--url http://127.0.0.1:8791/]

import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '../../web/node_modules/playwright-core/index.mjs';

const urlArg = process.argv.indexOf('--url');
const BASE = urlArg >= 0 ? process.argv[urlArg + 1] : 'http://127.0.0.1:8791/';
const ROOT = path.resolve(import.meta.dirname, '../..');
const OUT = path.join(ROOT, 'eval/m0/browser-matrix.json');

const BOARDS = [
  ['pico1', 'rp2040:rp2040:rpipico'],
  ['pico2', 'rp2040:rp2040:rpipico2'],
  ['f411', 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE'],
  ['f1', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8'],
  ['esp32', 'esp32:esp32:esp32'],
  ['c3', 'esp32:esp32:esp32c3'],
  ['s3', 'esp32:esp32:esp32s3'],
  ['c6', 'esp32:esp32:esp32c6'],
];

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

const CASES = [
  {
    name: 'blink', libs: [],
    tabs: [{ name: 'sketch.ino', source: `void setup() { pinMode(2, OUTPUT); }
void loop() { digitalWrite(2, HIGH); delay(500); digitalWrite(2, LOW); delay(500); }` }],
  },
  {
    name: 'serial-math', libs: [],
    tabs: [{ name: 'sketch.ino', source: `#include <math.h>
void setup() { Serial.begin(9600); }
void loop() {
  float x = sin(millis() / 1000.0) * 100;
  Serial.print("x="); Serial.println(x, 2);
  delay(1000);
}` }],
  },
  {
    // Wire is a built-in: <Wire.h> brings the real pack in automatically.
    name: 'wire-only', libs: [],
    tabs: [{ name: 'sketch.ino', source: `#include <Wire.h>
void setup() { Wire.begin(); Wire.beginTransmission(0x3C); Wire.endTransmission(); }
void loop() { delay(1000); }` }],
  },
  {
    name: 'multifile', libs: [],
    tabs: [
      { name: 'sketch.ino', source: `#include "helper.h"
void setup() { Serial.begin(9600); Serial.println(twice(21)); }
void loop() { delay(1000); }` },
      { name: 'helper.h', source: `#pragma once
static inline int twice(int v) { return v * 2; }` },
    ],
  },
  // SPI/Wire are built-ins; the sketch already includes <Wire.h>, and the
  // Adafruit libraries stay explicit just like any non-core library.
  { name: 'ssd1306', libs: ['Adafruit GFX Library', 'Adafruit SSD1306', 'Adafruit BusIO'], tabs: [{ name: 'sketch.ino', source: SSD1306 }] },
];

const wantLibPrefix = {
  'SPI': ['4. SPI@'], 'Wire': ['5. Wire@'],
  'Adafruit GFX Library': ['12. Adafruit GFX'], 'Adafruit SSD1306': ['13. Adafruit SSD1306'],
  'Adafruit BusIO': ['14. Adafruit BusIO'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { schema: 1, generatedAt: new Date().toISOString(), base: BASE, boards: [], cases: CASES.map(c => c.name), results: [] };

const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
try {
  for (const [label, fqbn] of BOARDS) {
    report.boards.push({ label, fqbn });
    for (const c of CASES) {
      const page = await browser.newPage();
      const consoleErrors = [];
      page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
      try {
        await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
        await page.selectOption('#fqbn', fqbn);
        await sleep(700);
        if (c.libs.length) {
          const rows = page.locator('[data-testid="lib-row"][data-status="packed"]');
          const rowCount = await rows.count();
          for (const lib of c.libs) {
            const prefixes = wantLibPrefix[lib] ?? [];
            for (let i = 0; i < rowCount; i++) {
              const text = (await rows.nth(i).innerText()).split('\n')[0];
              if (prefixes.some((p) => text.startsWith(p))) { await rows.nth(i).locator('input').check(); break; }
            }
          }
        }
        await page.evaluate(async (tabs) => window.__fullSetTabs(tabs, tabs[0].name), c.tabs);
        const before = await page.evaluate(() => window.__fullBuildCount || 0);
        await page.click('#build-firmware');
        await page.waitForFunction((b) => (window.__fullBuildCount || 0) > b, before, { timeout: 180000 });
        const r = await page.evaluate(() => ({
          ok: window.__fullLastResult?.ok,
          elf: window.__fullLastResult?.artifact?.size ?? null,
          elfSha: window.__fullLastResult?.artifact?.sha256 ?? null,
          merged: window.__fullLastResult?.merged?.size ?? null,
          steps: (window.__fullLastResult?.steps ?? []).map((s) => `${s.tool}:${s.exit}`),
          error: window.__fullLastResult?.error ?? null,
          targetNote: window.__fullLastResult?.targetNote ?? null,
          status: document.getElementById('status')?.textContent,
        }));
        const log = await page.locator('#build-log').innerText();
        const firstError = log.split('\n').find((l) => /error:/i.test(l)) ?? '';
        report.results.push({ board: label, fqbn, case: c.name, ok: !!r.ok, elf: r.elf, elfSha: r.elfSha,
          merged: r.merged, status: r.status, firstError: firstError.slice(0, 220),
          error: r.error ? { message: r.error.message, stderr: String(r.error.stderr ?? '').slice(0, 400) } : null,
          targetNote: r.targetNote, consoleErrors });
        console.log(`${label.padEnd(12)} ${c.name.padEnd(12)} ${r.ok ? 'ok' : 'FAIL'}  elf=${r.elf ?? '-'}  ${firstError.slice(0, 100)}`);
      } catch (e) {
        report.results.push({ board: label, fqbn, case: c.name, ok: false, error: { message: `${e.name}: ${e.message}` }, consoleErrors });
        console.log(`${label.padEnd(12)} ${c.name.padEnd(12)} FAIL  ${e.message.slice(0, 140)}`);
      } finally { await page.close(); }
    }
  }
} finally { await browser.close(); }

fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
const ok = report.results.filter((r) => r.ok).length;
console.log(`\n${ok}/${report.results.length} builds ok — report ${path.relative(ROOT, OUT)}`);
process.exitCode = ok === report.results.length ? 0 : 1;
