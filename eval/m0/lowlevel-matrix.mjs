#!/usr/bin/env node
// Low-level / hardware-adjacent source-pattern matrix through the REAL browser UI.
//
//   node eval/m0/lowlevel-matrix.mjs [--url http://127.0.0.1:8791/] [--board f1] [--case stm32-hal-direct]
//
// Serves: byte-pinned copy of main/web in <worktree>/web-pin on 127.0.0.1:8791
// (started separately from main/web/dev-server.mjs; packs/data are read-only main).
// Real clang.wasm/lld, real immutable core packs. No engine run, no L2 claim,
// no source/core/library edits, no fabrication, no harness retries.
//
// Writes eval/m0/lowlevel-matrix.json in THIS worktree.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MAIN = process.env.WASM_COMPILER_MAIN ?? '/home/danish1075/Pictures/wasm-compiler';
const PIN = path.join(ROOT, 'web-pin');
const PW = path.join(MAIN, 'web/node_modules/playwright-core/index.mjs');
const { chromium } = await import(pathToFileURL(PW).href);

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const BASE = arg('--url', 'http://127.0.0.1:8791/');
const BOARD_FILTER = arg('--board', null);
const CASE_FILTER = arg('--case', null);
const OUT = path.resolve(arg('--out', path.join(ROOT, 'eval/m0/lowlevel-matrix.json')));

const BOARDS = [
  ['f1', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8'],
  ['f411', 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE'],
  ['uno', 'arduino:avr:uno'],
  ['pico', 'rp2040:rp2040:rpipico'],
];

// The literal header asked for in the task. There is no stm32yyxx_hal.h in
// either core pack (only stm32f1xx_hal.h / stm32f4xx_hal.h and stm32yyxx_hal.c),
// so this probes the exact failure before the family-header variant below.
const STM32_HAL_LITERAL = `#include <stm32yyxx_hal.h>
void setup() {
  __HAL_RCC_GPIOA_CLK_ENABLE();
  HAL_GPIO_TogglePin(GPIOA, GPIO_PIN_5);
  HAL_Delay(10);
}
void loop() {
  HAL_GPIO_TogglePin(GPIOA, GPIO_PIN_5);
  HAL_Delay(10);
}
`;

const stm32Family = (family) => `#include <stm32${family}xx_hal.h>
void setup() {
  __HAL_RCC_GPIOA_CLK_ENABLE();
  HAL_GPIO_TogglePin(GPIOA, GPIO_PIN_5);
  HAL_Delay(10);
}
void loop() {
  HAL_GPIO_TogglePin(GPIOA, GPIO_PIN_5);
  HAL_Delay(10);
}
`;

const AVR_LIBC = `#include <avr/io.h>
#include <avr/interrupt.h>
#include <util/delay.h>

volatile uint8_t isrTicks = 0;
ISR(INT0_vect) { isrTicks++; }

void setup() {
  DDRB |= (1 << DDB5);          // direct DDRB register write
  PORTB &= ~(1 << PORTB5);      // direct PORTB register write
  EICRA |= (1 << ISC01);
  EIMSK |= (1 << INT0);
  sei();
  _delay_ms(10);
}
void loop() {
  PORTB ^= (1 << PORTB5);
  _delay_ms(100);
  if (isrTicks > 100) isrTicks = 0;
}
`;

// Same direct avr-libc headers/registers/ISR, but Arduino delay() instead of
// util/delay.h's _delay_ms(), to isolate the builtin gap reported above.
const AVR_LIBC_REGS = `#include <avr/io.h>
#include <avr/interrupt.h>

volatile uint8_t isrTicks = 0;
ISR(INT0_vect) { isrTicks++; }

void setup() {
  DDRB |= (1 << DDB5);
  PORTB &= ~(1 << PORTB5);
  EICRA |= (1 << ISC01);
  EIMSK |= (1 << INT0);
  sei();
}
void loop() {
  PORTB ^= (1 << PORTB5);
  delay(100);
  if (isrTicks > 100) isrTicks = 0;
}
`;

const RP2040_SDK = `#include <hardware/gpio.h>
#include <pico/stdlib.h>

void setup() {
  gpio_init(25);
  gpio_set_dir(25, GPIO_OUT);
  gpio_put(25, 1);
  sleep_ms(10);
}
void loop() {
  gpio_put(25, !gpio_get(25));
  sleep_ms(100);
}
`;

const AVR_ASM = `#include <avr/io.h>
void setup() {
  uint8_t v = 7;
  asm volatile("nop\\n\\t" ::: "memory");
  asm volatile("mov %0, %1" : "=r"(v) : "r"(v));
  DDRB = v;
}
void loop() {
  asm volatile("nop\\n\\t" ::: "memory");
}
`;

const STM32_ASM = `#include <stdint.h>
void setup() {
  uint32_t a = 21, b = 0;
  asm volatile("nop\\n\\t" ::: "memory");
  asm volatile("mov %0, %1" : "=r"(b) : "r"(a) : "memory");
  (void)b;
}
void loop() {
  asm volatile("nop\\n\\t" ::: "memory");
}
`;

// A real assembly tab plus a C++ declaration. The UI's own "+ add tab" prompt
// only accepts .ino/.cpp/.c/.h, and preprocess() rejects other suffixes.
const ASM_TAB_TABS = [
  { name: 'sketch.ino', source: `extern "C" int asm_add(int a, int b);
void setup() {
  Serial.println(asm_add(20, 22));
}
void loop() { delay(1000); }
` },
  { name: 'asm.S', source: `.syntax unified
.globl asm_add
.type asm_add, %function
asm_add:
  add r0, r0, r1
  bx lr
.size asm_add, .-asm_add
` },
];

const CASES = [
  { name: 'stm32-hal-direct', board: 'f1', tabs: [{ name: 'sketch.ino', source: STM32_HAL_LITERAL }] },
  { name: 'stm32-hal-direct', board: 'f411', tabs: [{ name: 'sketch.ino', source: STM32_HAL_LITERAL }] },
  { name: 'stm32-hal-family', board: 'f1', tabs: [{ name: 'sketch.ino', source: stm32Family('f1') }] },
  { name: 'stm32-hal-family', board: 'f411', tabs: [{ name: 'sketch.ino', source: stm32Family('f4') }] },
  { name: 'avr-avrlibc-direct', board: 'uno', tabs: [{ name: 'sketch.ino', source: AVR_LIBC }] },
  { name: 'avr-avrlibc-regs', board: 'uno', tabs: [{ name: 'sketch.ino', source: AVR_LIBC_REGS }] },
  { name: 'rp2040-sdk-direct', board: 'pico', tabs: [{ name: 'sketch.ino', source: RP2040_SDK }] },
  { name: 'inline-asm', board: 'uno', tabs: [{ name: 'sketch.ino', source: AVR_ASM }] },
  { name: 'inline-asm', board: 'f1', tabs: [{ name: 'sketch.ino', source: STM32_ASM }] },
  { name: 'inline-asm', board: 'f411', tabs: [{ name: 'sketch.ino', source: STM32_ASM }] },
  { name: 'asm-tab', board: 'uno', tabs: ASM_TAB_TABS, special: 'asm-tab' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shaFile = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const pinFiles = ['dev-server.mjs', 'index.html', 'app.js', 'full-ui.js', 'full-worker.js',
  'toolchain.js', 'preprocess.js', 'pack-files.json', 'board-options.json', 'board-runtime.json'];
const pinHashes = Object.fromEntries(pinFiles.map((f) => [f, shaFile(path.join(PIN, f))]));
const mainHashes = Object.fromEntries(pinFiles.map((f) => {
  const p = path.join(MAIN, 'web', f);
  return [f, fs.existsSync(p) ? shaFile(p) : null];
}));

const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  base: BASE,
  main: MAIN,
  pinnedWeb: PIN,
  probeNote: 'Byte-pinned copy of main/web (sha256 below) served from <worktree>/web-pin on :8791; packs/data read from read-only main. No source/core/library edits, no harness retries.',
  pinnedWebSha256: pinHashes,
  mainWebSha256AtStart: mainHashes,
  boards: BOARDS.filter(([l]) => !BOARD_FILTER || BOARD_FILTER === l).map(([label, fqbn]) => ({ label, fqbn })),
  cases: [...new Set(CASES.filter((c) => (!BOARD_FILTER || BOARD_FILTER === c.board)
    && (!CASE_FILTER || CASE_FILTER === c.name)).map((c) => c.name))],
  results: [],
};

function firstNonEmpty(text) {
  return String(text ?? '').split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
}
function firstErrorLine(text) {
  return String(text ?? '').split(/\r?\n/).find((l) => /error:|undefined symbol/i.test(l)) ?? '';
}
function undefinedSymbols(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(/undefined symbol:\s*([^\r\n]+)/g)) out.add(m[1].trim());
  return [...out];
}

const browser = await chromium.launch({
  headless: true, executablePath: '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
try {
  // One context for the whole matrix: Cache API holds clang.wasm across cells.
  const context = await browser.newContext({ viewport: { width: 1360, height: 940 } });
  const page = await context.newPage();
  let pageErrors = [];
  let consoleErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

  for (const spec of CASES) {
    if (BOARD_FILTER && BOARD_FILTER !== spec.board) continue;
    if (CASE_FILTER && CASE_FILTER !== spec.name) continue;
    const fqbn = BOARDS.find(([l]) => l === spec.board)[1];
    const started = Date.now();
    const rec = {
      board: spec.board, fqbn, case: spec.name, ok: false,
      tabs: spec.tabs.map((t) => t.name),
      elfBytes: null, elfSha256: null, mergedBytes: null,
      steps: [], firstStderrLine: '', firstErrorLine: '', stderr: '',
      undefinedSymbols: [], error: null, status: null, targetNote: null,
      consoleErrors: [], pageErrors: [], namedBehavior: null,
      elapsedMs: 0, checkedAt: new Date().toISOString(), attempts: 1,
    };
    const cErrAt = consoleErrors.length;
    const pErrAt = pageErrors.length;
    try {
      await page.goto(BASE, { waitUntil: 'networkidle', timeout: 90000 });
      await page.waitForFunction(() => document.querySelectorAll('#fqbn option').length > 1, null, { timeout: 40000 });
      await page.selectOption('#fqbn', fqbn);
      await page.waitForFunction(() => window.__fullLibraryRows?.length > 0, null, { timeout: 40000 });
      await sleep(400);
      // For the asm-tab probe, first load only the valid main tab so the UI's
      // own +add control is tested on a clean tab set.
      await page.evaluate(async (tabs) => window.__fullSetTabs(tabs, tabs[0].name),
        spec.special === 'asm-tab' ? [spec.tabs[0]] : spec.tabs);

      if (spec.special === 'asm-tab') {
        // (a) The UI's own +tab control: prompt + rejection alert.
        const dialogs = [];
        let dialogIndex = 0;
        const onDialog = async (d) => {
          const i = dialogIndex++;
          dialogs.push({ index: i, type: d.type(), message: d.message() });
          try {
            if (d.type() === 'prompt') await d.accept('asm.S');
            else await d.accept();
          } catch (e) {
            dialogs[dialogs.length - 1].acceptError = `${e.name}: ${e.message}`;
          }
        };
        page.on('dialog', onDialog);
        await page.click('[data-testid="tab-add"]');
        await sleep(500);
        page.off('dialog', onDialog);
        const tabsAfterUi = await page.evaluate(() => (window.__fullTabs ?? []).map((t) => t.name));
        rec.namedBehavior = { uiAddDialogs: dialogs, tabsAfterUiAdd: tabsAfterUi };

        // (b) Programmatic .S tab reaches preprocess() and must be refused by name.
        await page.evaluate(async (tabs) => window.__fullSetTabs(tabs, tabs[0].name), spec.tabs);
        const before = await page.evaluate(() => window.__fullBuildCount || 0);
        await page.click('#build-firmware');
        await sleep(700);
        const after = await page.evaluate(() => ({
          buildCount: window.__fullBuildCount || 0,
          status: document.getElementById('status')?.textContent ?? '',
          named: document.getElementById('named-error')?.textContent ?? '',
          namedHidden: document.getElementById('named-error')?.hidden ?? null,
          preprocessed: !!window.__fullPreprocessed,
          lastResult: window.__fullLastResult ?? null,
        }));
        rec.namedBehavior.programmatic = after;
        rec.status = after.status;
        rec.ok = false;
        // Report only what the page actually surfaced: the synchronous
        // preprocess() throw is expected to appear as an unhandled rejection.
        const thrown = pageErrors.slice(pErrAt).find((m) => /E_TAB_NAME|invalid tab name|PreprocessError/.test(m)) ?? '';
        rec.firstStderrLine = firstNonEmpty(thrown) || firstNonEmpty(after.named);
        rec.firstErrorLine = rec.firstStderrLine;
        rec.stderr = thrown;
      } else {
        const before = await page.evaluate(() => window.__fullBuildCount || 0);
        await page.click('#build-firmware');
        await page.waitForFunction((b) => (window.__fullBuildCount || 0) > b, before, { timeout: 240000 });
        const r = await page.evaluate(() => {
          const x = window.__fullLastResult ?? {};
          return {
            ok: !!x.ok,
            elfBytes: x.artifact?.size ?? null,
            elfSha256: x.artifact?.sha256 ?? null,
            mergedBytes: x.merged?.size ?? null,
            steps: (x.steps ?? []).map((s) => ({
              name: s.name, tool: s.tool, exit: s.exit, ms: s.ms,
              stderr: String(s.stderr ?? '').slice(0, 2000),
            })),
            error: x.error ? { step: x.error.step, exit: x.error.exit,
              message: String(x.error.message ?? ''), stderr: String(x.error.stderr ?? '') } : null,
            targetNote: x.targetNote ?? null,
            status: document.getElementById('status')?.textContent ?? '',
          };
        });
        rec.ok = r.ok;
        rec.elfBytes = r.elfBytes;
        rec.elfSha256 = r.elfSha256;
        rec.mergedBytes = r.mergedBytes;
        rec.steps = r.steps;
        rec.error = r.error;
        rec.status = r.status;
        rec.targetNote = r.targetNote;
        const log = await page.locator('#build-log').innerText().catch(() => '');
        rec.stderr = String(r.error?.stderr ?? '');
        rec.firstStderrLine = rec.ok ? '' : (firstNonEmpty(rec.stderr) || firstErrorLine(log));
        rec.firstErrorLine = rec.ok ? '' : (firstErrorLine(rec.stderr) || rec.firstStderrLine);
        rec.undefinedSymbols = undefinedSymbols(`${rec.stderr}\n${log}`);
      }
    } catch (e) {
      rec.ok = false;
      rec.error = { message: `${e.name}: ${e.message}`, stderr: '' };
      rec.firstStderrLine = rec.error.message;
      rec.firstErrorLine = rec.error.message;
    } finally {
      rec.consoleErrors = consoleErrors.slice(cErrAt);
      rec.pageErrors = pageErrors.slice(pErrAt);
      rec.elapsedMs = Date.now() - started;
      report.results.push(rec);
      const detail = rec.firstStderrLine || rec.error?.message || '';
      console.log(`${spec.board.padEnd(5)} ${spec.name.padEnd(19)} ${rec.ok ? 'ok  ' : 'FAIL'}  elf=${rec.elfBytes ?? '-'}  ${detail.slice(0, 150)}`);
    }
  }
} finally {
  await browser.close();
}

report.mainWebSha256AtEnd = Object.fromEntries(pinFiles.map((f) => {
  const p = path.join(MAIN, 'web', f);
  return [f, fs.existsSync(p) ? shaFile(p) : null];
}));
report.pinnedWebUnchanged = pinFiles.every((f) => report.mainWebSha256AtStart[f] === report.mainWebSha256AtEnd[f]);
const ok = report.results.filter((r) => r.ok).length;
report.summary = {
  total: report.results.length, ok, failed: report.results.length - ok,
  perCase: Object.fromEntries(report.cases.map((c) => [c, {
    total: report.results.filter((r) => r.case === c).length,
    ok: report.results.filter((r) => r.case === c && r.ok).length,
  }])),
  failures: report.results.filter((r) => !r.ok).map((r) => ({
    board: r.board, case: r.case, firstStderrLine: r.firstStderrLine,
    undefinedSymbols: r.undefinedSymbols,
  })),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
console.log(`\n${ok}/${report.results.length} cells ok — ${path.relative(ROOT, OUT)}`);
process.exitCode = ok === report.results.length && report.results.length === CASES.filter((c) =>
  (!BOARD_FILTER || BOARD_FILTER === c.board) && (!CASE_FILTER || CASE_FILTER === c.name)).length ? 0 : 1;
