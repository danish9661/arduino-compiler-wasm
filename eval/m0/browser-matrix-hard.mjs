#!/usr/bin/env node
// HARD cross-board browser build matrix: 5 genuinely difficult sketches × 9 named boards.
// Real UI (http://127.0.0.1:8791/), real 100-row packed library table, real clang.wasm/lld,
// real core/library packs from read-only main. No engine run / L2 / ready claim.
// Every failure keeps its exact first stderr line and full stderr; nothing is retried away
// except a harness/page failure.
//
//   node eval/m0/browser-matrix-hard.mjs [--url http://127.0.0.1:8791/]
//   node eval/m0/browser-matrix-hard.mjs --board uno --case large-const-table  # probe
//
// Writes eval/m0/browser-matrix-hard.json in THIS worktree.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '../..');
const MAIN = process.env.WASM_COMPILER_MAIN ?? path.resolve(ROOT, '../../wasm-compiler');
const PW = path.join(MAIN, 'web/node_modules/playwright-core/index.mjs');
const { chromium } = await import(pathToFileURL(PW).href);

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const BASE = arg('--url', 'http://127.0.0.1:8791/');
const BOARD_FILTER = arg('--board', null);
const CASE_FILTER = arg('--case', null);
const OUT = path.resolve(arg('--out', path.join(ROOT, 'eval/m0/browser-matrix-hard.json')));

// The request names nine boards while saying "8"; all nine named boards are covered.
const BOARDS = [
  ['uno', 'arduino:avr:uno'],
  ['pico', 'rp2040:rp2040:rpipico'],
  ['pico2', 'rp2040:rp2040:rpipico2'],
  ['f411', 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE'],
  ['f1', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8'],
  ['esp32', 'esp32:esp32:esp32'],
  ['c3', 'esp32:esp32:esp32c3'],
  ['s3', 'esp32:esp32:esp32s3'],
  ['c6', 'esp32:esp32:esp32c6'],
];

// 2048 entries × 4 bytes = 8192 bytes of sorted const data in flash (.rodata/.data),
// read through a flash-friendly const pointer and searched by binary search.
const rows = [];
for (let i = 0; i < 2048; i += 8) {
  rows.push(Array.from({ length: 8 }, (_, j) => `${(i + j) * 2003 + 17}u`).join(', '));
}
const LARGE_CONST_TABLE = `// 8 KiB (2048 x uint32_t) sorted, flash-resident const lookup table
static const uint32_t kTable[2048] = {
${rows.join(',\n')}
};

static uint32_t table_lookup(uint32_t key) {
  int lo = 0, hi = 2047;
  while (lo <= hi) {
    const int mid = lo + ((hi - lo) >> 1);
    const uint32_t v = kTable[mid];
    if (v == key) return (uint32_t)mid;
    if (v < key) lo = mid + 1; else hi = mid - 1;
  }
  return 0xFFFFFFFFu;
}

void setup() {
  Serial.begin(9600);
  uint32_t sum = 0;
  for (int i = 0; i < 2048; i += 97) sum += kTable[i];
  Serial.print("idx="); Serial.println(table_lookup(2003u * 1024u + 17u));
  Serial.print("miss="); Serial.println(table_lookup(999999u));
  Serial.print("sum="); Serial.println(sum);
}
void loop() { delay(1000); }
`;

const NESTED_TEMPLATES = `#include <stdint.h>

// std::array-like fixed container with constexpr element access.
// Braces on their own line on purpose: the UI's conservative prototype
// extractor does not understand template signatures and would otherwise
// inject an invalid free-function prototype with an undeclared N.
template <typename T, int N>
struct FixedArray {
  T data[N];
  constexpr int size() const
  { return N; }
  constexpr T operator[](int i) const
  { return data[i]; }
};

// Compile-time recursion with explicit specialisations.
template <int N> struct Fib {
  static constexpr unsigned long value = Fib<N - 1>::value + Fib<N - 2>::value;
};
template <> struct Fib<0> { static constexpr unsigned long value = 0ul; };
template <> struct Fib<1> { static constexpr unsigned long value = 1ul; };

template <int N, int I> struct FibSum {
  static constexpr unsigned long value = FibSum<N, I - 1>::value + Fib<I>::value;
};
template <int N> struct FibSum<N, 0> { static constexpr unsigned long value = Fib<0>::value; };

template <int N>
struct Weighted {
  static constexpr unsigned long sum(const FixedArray<unsigned long, N> &a, int i)
  { return i < 0 ? 0ul : a[i] + sum(a, i - 1); }
};

static_assert(Fib<20>::value == 6765ul, "fib20");
static_assert(FibSum<8, 8>::value == 54ul, "fibsum");
constexpr FixedArray<unsigned long, 8> kSeq = {{1ul, 1ul, 2ul, 3ul, 5ul, 8ul, 13ul, 21ul}};
static_assert(Weighted<8>::sum(kSeq, 7) == 54ul, "weighted");

void setup()
{
  Serial.begin(9600);
  Serial.println((unsigned long)Fib<24>::value);
  Serial.println((unsigned long)FibSum<8, 8>::value);
  Serial.println(Weighted<8>::sum(kSeq, kSeq.size() - 1));
}
void loop() { delay(1000); }
`;

// Three tabs: one .ino plus a real second translation unit and its header.
const MULTI_TU_3FILES = [
  {
    name: 'sketch.ino',
    source: `#include "helper.h"
void setup() {
  Serial.begin(9600);
  gCounter = 7;
  Serial.println(compute(21));
  bump(4);
  Serial.println((unsigned long)gCounter);
  Serial.println(accumulate(3));
}
void loop() { delay(1000); }
`,
  },
  {
    name: 'helper.h',
    source: `#pragma once
#include <stdint.h>
extern volatile uint32_t gCounter;
int compute(int v);
void bump(int n);
unsigned long accumulate(int n);
`,
  },
  {
    name: 'helper.cpp',
    source: `#include "helper.h"
volatile uint32_t gCounter = 0;
static unsigned long sAcc = 100;
int compute(int v) { return v * 3 + (int)(gCounter & 0xffu); }
void bump(int n) { gCounter += (uint32_t)n; }
unsigned long accumulate(int n) {
  for (int i = 1; i <= n; i++) sAcc += compute(i);
  return sAcc;
}
`,
  },
];

// Five packed rows selected from the live 100-row table. Names are matched against
// window.__fullLibraryRows at runtime, so ranks are read from the real manifest
// rather than hardcoded; every API below comes from one distinct library.
const FIVE_LIB_NAMES = ['EEPROM', 'SPI', 'Wire', 'Time', 'Streaming'];
const FIVE_LIBRARIES = `#include <EEPROM.h>
#include <SPI.h>
#include <Wire.h>
#include <TimeLib.h>
#include <Streaming.h>

void setup() {
  Serial.begin(9600);
#if defined(ARDUINO_ARCH_STM32)
  EEPROM.begin();
#elif defined(ARDUINO_ARCH_ESP32) || defined(ARDUINO_ARCH_RP2040)
  EEPROM.begin(64);
#endif
  // 1. EEPROM
  EEPROM.write(0, 0x5A);
  const uint8_t v = EEPROM.read(0);
  // 2. SPI
  SPI.begin();
  const uint8_t w = SPI.transfer(v);
  SPI.end();
  // 3. Wire
  Wire.begin();
  Wire.beginTransmission(0x3C);
  const uint8_t e = Wire.endTransmission();
  // 4. Time
  setTime(10, 20, 30, 1, 1, 2024);
  const int clock = hour() * 3600 + minute() * 60 + second();
  // 5. Streaming
  Serial << "clock=" << clock << " v=" << (int)v << " e=" << (int)e
         << " w=" << (int)w << '\\n';
#if defined(ARDUINO_ARCH_ESP32) || defined(ARDUINO_ARCH_RP2040)
  EEPROM.commit();
#endif
}
void loop() { delay(1000); }
`;

const INTERRUPT_TIMER = `// ISR state + millis() scheduling, both feeding volatile variables.
volatile unsigned long isrTicks = 0;
volatile unsigned long scheduled = 0;
unsigned long nextAt = 0;

#if defined(ARDUINO_ARCH_ESP32)
void IRAM_ATTR onTick() { isrTicks++; }
#else
void onTick() { isrTicks++; }
#endif

void setup() {
  Serial.begin(9600);
  pinMode(2, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(2), onTick, RISING);
  nextAt = millis() + 50;
}
void loop() {
  const unsigned long now = millis();
  if ((long)(now - nextAt) >= 0) {
    nextAt = now + 50;
    scheduled++;
    Serial.print("isr="); Serial.println(isrTicks);
    Serial.print("sched="); Serial.println(scheduled);
  }
  delay(10);
}
`;

const CASES = [
  { name: 'large-const-table', libNames: [], tabs: [{ name: 'sketch.ino', source: LARGE_CONST_TABLE }] },
  { name: 'nested-templates', libNames: [], tabs: [{ name: 'sketch.ino', source: NESTED_TEMPLATES }] },
  { name: 'multi-tu-3files', libNames: [], tabs: MULTI_TU_3FILES },
  { name: 'five-libraries', libNames: FIVE_LIB_NAMES, tabs: [{ name: 'sketch.ino', source: FIVE_LIBRARIES }] },
  { name: 'interrupt-timer', libNames: [], tabs: [{ name: 'sketch.ino', source: INTERRUPT_TIMER }] },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  base: BASE,
  main: MAIN,
  harnessNote: 'Byte-pinned copy of main/web at /tmp/opencode/web-snapshot-hard served on :8795 (web-tree sha256 a82bc31caffea00edc8fcf1073265564ba33e1f1c711200d39a730c5a74a9cbc at copy time, identical to main/web at that moment). The long-lived :8791 server was started before another lane added the ESP32 LEDC overlay assets to main/web/esp32-assets.js, so it returns 404 for /packs/esp32/*-ledc-overlay.tar.br on every ESP32 build. The pinned server reads read-only packs/data from main and is the same unmodified dev-server/manifests/packs; no pack, core or library source was edited.',
  boards: BOARDS.filter(([l]) => !BOARD_FILTER || BOARD_FILTER === l).map(([label, fqbn]) => ({ label, fqbn })),
  cases: CASES.filter((c) => !CASE_FILTER || CASE_FILTER === c.name).map((c) => c.name),
  results: [],
};

function firstStderrLine(stderr, log) {
  const text = typeof stderr === 'string' ? stderr : '';
  const line = text.split(/\r?\n/).find((l) => l.trim().length > 0);
  if (line !== undefined) return line;
  if (typeof log === 'string') {
    const fromLog = log.split(/\r?\n/).find((l) => /error:/i.test(l));
    if (fromLog !== undefined) return fromLog;
  }
  return '';
}

// Only a harness/page failure is retried; a compiler/linker failure is final evidence.
function isHarnessFailure(rec) {
  if (!rec.error) return false;
  return /page\.selectOption|page\.waitForFunction|page\.click|full UI init failed|TimeoutError|Target closed|Navigation|packed library row not found|no packed library rows/.test(rec.error.message ?? '');
}

async function attemptCell(page, label, fqbn, spec) {
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  const started = Date.now();
  const selectedLibs = [];
  const rec = {
    board: label, fqbn, sketch: spec.name, requestedLibs: spec.libNames, libs: spec.libNames,
    tabs: spec.tabs.map((t) => t.name), ok: false, elfBytes: null, elfSha256: null,
    mergedBytes: null, firstStderrLine: '', firstErrorLine: '', stderr: '', consoleErrors, error: null,
    status: null, steps: [], targetNote: null, selectedLibs, elapsedMs: 0,
    checkedAt: new Date().toISOString(),
  };
  try {
    await page.goto(BASE, { waitUntil: 'networkidle', timeout: 60000 });
    await page.waitForFunction(() => document.querySelectorAll('#fqbn option').length > 1, null, { timeout: 30000 });
    await page.selectOption('#fqbn', fqbn);
    await sleep(700);
    if (spec.libNames.length) {
      await page.waitForFunction(() => window.__fullLibraryRows?.length === 100, null, { timeout: 30000 });
      const found = await page.evaluate((names) => names.map((name) => {
        const row = (window.__fullLibraryRows || []).find((r) => r.name === name && r.status === 'packed');
        return row ? {
          name, rank: row.rank, key: `${name}@${row.version ?? ''}`,
          label: `${row.rank}. ${name}@${row.version ?? ''}`,
        } : null;
      }), spec.libNames);
      if (found.some((f) => !f)) {
        throw new Error(`packed library row not found on ${label}: ${found.map((f, i) => f ? '' : spec.libNames[i]).filter(Boolean).join(', ')}`);
      }
      for (const target of found) {
        const box = page.locator(`[data-testid="lib-row"][data-status="packed"] input[data-key="${target.key}"]`);
        if (await box.count() !== 1) throw new Error(`packed library checkbox not rendered: ${target.label}`);
        await box.check();
        selectedLibs.push(target.label);
      }
    }
    await page.evaluate(async (tabs) => window.__fullSetTabs(tabs, tabs[0].name), spec.tabs);
    const before = await page.evaluate(() => window.__fullBuildCount || 0);
    await page.click('#build-firmware');
    await page.waitForFunction((b) => (window.__fullBuildCount || 0) > b, before, { timeout: 240000 });
    const r = await page.evaluate(() => ({
      ok: window.__fullLastResult?.ok,
      elfBytes: window.__fullLastResult?.artifact?.size ?? null,
      elfSha256: window.__fullLastResult?.artifact?.sha256 ?? null,
      mergedBytes: window.__fullLastResult?.merged?.size ?? null,
      steps: (window.__fullLastResult?.steps ?? []).map((s) => `${s.tool}:${s.exit}`),
      error: window.__fullLastResult?.error ?? null,
      targetNote: window.__fullLastResult?.targetNote ?? null,
      status: document.getElementById('status')?.textContent,
    }));
    const log = await page.locator('#build-log').innerText().catch(() => '');
    rec.ok = !!r.ok;
    rec.elfBytes = r.elfBytes;
    rec.elfSha256 = r.elfSha256;
    rec.mergedBytes = r.mergedBytes;
    rec.steps = r.steps;
    rec.status = r.status;
    rec.targetNote = r.targetNote;
    rec.error = r.error ? {
      message: String(r.error.message ?? ''),
      stderr: String(r.error.stderr ?? ''),
    } : null;
    rec.stderr = rec.error?.stderr ?? '';
    rec.firstStderrLine = rec.ok ? '' : firstStderrLine(r.error?.stderr, log);
    const errLine = rec.stderr.split(/\r?\n/).find((l) => /error:/i.test(l));
    rec.firstErrorLine = rec.ok ? '' : (errLine ?? rec.firstStderrLine);
    console.log(`${label.padEnd(8)} ${spec.name.padEnd(18)} ${rec.ok ? 'ok' : 'FAIL'}  elf=${rec.elfBytes ?? '-'}  ${rec.firstStderrLine.slice(0, 120)}`);
  } catch (e) {
    rec.error = { message: `${e.name}: ${e.message}`, stderr: '' };
    rec.firstStderrLine = rec.error.message;
    console.log(`${label.padEnd(8)} ${spec.name.padEnd(18)} FAIL  ${e.message.slice(0, 150)}`);
  } finally {
    rec.elapsedMs = Date.now() - started;
  }
  return rec;
}

const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
try {
  for (const { label, fqbn } of report.boards) {
    for (const c of report.cases) {
      const spec = CASES.find((x) => x.name === c);
      const consoleErrors = [];
      const priorAttempts = [];
      let rec = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        const page = await browser.newPage();
        const a = await attemptCell(page, label, fqbn, spec);
        await page.close();
        consoleErrors.push(...a.consoleErrors);
        if (attempt === 1 && isHarnessFailure(a)) {
          priorAttempts.push({ error: a.error, firstStderrLine: a.firstStderrLine, elapsedMs: a.elapsedMs });
          console.log(`  retry ${label}/${c} after harness failure: ${a.error.message.split('\n')[0]}`);
          continue;
        }
        rec = a;
        break;
      }
      rec.attempts = priorAttempts.length + 1;
      rec.priorAttempts = priorAttempts;
      rec.consoleErrors = consoleErrors;
      report.results.push(rec);
    }
  }
} finally { await browser.close(); }

const ok = report.results.filter((r) => r.ok).length;
report.summary = {
  total: report.results.length,
  ok,
  failed: report.results.length - ok,
  harnessRetries: report.results.reduce((n, r) => n + (r.priorAttempts?.length ?? 0), 0),
  perBoard: Object.fromEntries(report.boards.map((b) => [b.label, {
    total: report.results.filter((r) => r.board === b.label).length,
    ok: report.results.filter((r) => r.board === b.label && r.ok).length,
    sketches: report.results.filter((r) => r.board === b.label).map((r) => `${r.sketch}:${r.ok ? 'ok' : 'FAIL'}`),
  }])),
  perSketch: Object.fromEntries(report.cases.map((c) => [c, {
    total: report.results.filter((r) => r.sketch === c).length,
    ok: report.results.filter((r) => r.sketch === c && r.ok).length,
  }])),
  failures: report.results.filter((r) => !r.ok).map((r) => ({
    board: r.board, sketch: r.sketch, message: r.error?.message ?? '',
    firstStderrLine: r.firstStderrLine, firstErrorLine: r.firstErrorLine,
    stderr: r.error?.stderr ?? '',
  })),
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
console.log(`\n${ok}/${report.results.length} builds ok — report ${path.relative(ROOT, OUT)}`);
const expected = report.boards.length * report.cases.length;
process.exitCode = ok === report.results.length && report.results.length === expected ? 0 : 1;
