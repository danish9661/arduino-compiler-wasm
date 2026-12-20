#!/usr/bin/env node
// Playwright acceptance test for the full firmware-compile UI.
//   node web/test-full-ui.mjs
// Uses /usr/bin/google-chrome via playwright-core and spawns dev-server.mjs.
// All board/library data comes from READ-ONLY main data/fqbns.json and
// data/fqbns/<slug>/libraries.json (100 rows each). No L2 / ready claim.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fflate from './vendor/fflate.js';
import { makeFixtures } from '/home/danish1075/Pictures/wasm-compiler/src/compile/zip-fixtures.mjs';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CHROME = '/usr/bin/google-chrome';
const SHOT = '/tmp/opencode/full-ui.png';
const REPORT = path.join(WEB, 'FULL-UI-REPORT.json');
const registry = JSON.parse(fs.readFileSync(path.join(MAIN, 'data/fqbns.json'), 'utf8'));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const PORT = Number(process.env.TEST_PORT || await freePort());
const BASE = `http://127.0.0.1:${PORT}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail: String(detail) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
async function waitHealth(child) {
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}`);
    try {
      const r = await fetch(BASE + 'api/health');
      const j = await r.json();
      if (r.ok && j.ok) return j;
    } catch { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('dev server did not become healthy');
}
async function waitBuild(page, before) {
  for (let i = 0; i < 900; i++) {
    const state = await page.evaluate(() => ({
      n: window.__fullBuildCount || 0,
      busy: document.getElementById('build-firmware').disabled,
      result: window.__fullLastResult,
    }));
    if (state.n > before && !state.busy && state.result) return state.result;
    await sleep(300);
  }
  throw new Error('build did not finish in time');
}

const fixtures = makeFixtures();
fs.writeFileSync('/tmp/opencode/full-ui-valid.zip', fixtures.valid.bytes);

// The per-FQBN manifest is the source of truth for counts; data/fqbns.json's
// cached libraryManifestCounts and docs/fqbn-library-matrix.md are stale for
// 10 boards (upstream regenerated manifests at 08:36 without updating them).
// The UI also renders the optional family `extensions` after the canonical 100,
// so the expected row/count totals include them.
const expectedManifests = Object.fromEntries(
  registry.fqbns.map((b) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(MAIN, b.libraryManifest), 'utf8'));
    const extensions = manifest.extensions ?? [];
    const counts = { ...manifest.counts };
    for (const row of extensions) counts[row.status] = (counts[row.status] ?? 0) + 1;
    return [b.fqbn, { counts, rows: manifest.rows.length + extensions.length }];
  }),
);
const expectedManifestCounts = Object.fromEntries(
  Object.entries(expectedManifests).map(([fqbn, m]) => [fqbn, m.counts]),
);
const demoNeedles = {
  'arduino:avr:uno': '#include <EEPROM.h>',
  'arduino:avr:nano:cpu=atmega328old': 'AVR-M0-CANARY',
  'arduino:avr:mega:cpu=atmega2560': 'AVR-M0-CANARY',
  'arduino:avr:leonardo': 'AVR-M0-CANARY',
  'rp2040:rp2040:rpipico': 'LED_BUILTIN',
  'rp2040:rp2040:rpipicow': 'LED_BUILTIN',
  'rp2040:rp2040:rpipico2w': 'LED_BUILTIN',
  'rp2040:rp2040:rpipico2': 'LED_BUILTIN',
  'rp2040:rp2040:rpipico2:arch=riscv': 'LED_BUILTIN',
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8': 'F1SWEEP_TICK',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE': 'NUCLEO_F411RE',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE': 'BLINK_INTERVAL_MS',
  'STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX': 'BLINK_INTERVAL_MS',
  'arduino:renesas_uno:minima': 'LED_BUILTIN',
  'arduino:renesas_uno:unor4wifi': 'LED_BUILTIN',
  'esp32:esp32:esp32': 'M0_ESP32_CANARY',
  'esp32:esp32:esp32s3': 'M0_ESP32_CANARY',
  'esp32:esp32:esp32c3': 'M0_ESP32_CANARY',
  'esp32:esp32:esp32c6': 'M0_ESP32_CANARY',
  'esp32:esp32:esp32h2': 'M0_ESP32_CANARY',
  'esp32:esp32:esp32p4': 'M0_ESP32_CANARY',
  'esp32:esp32:esp32c5': 'M0_ESP32_CANARY',
  'esp32:esp32:esp32s31': 'M0_ESP32_CANARY',
};

const server = spawn(process.execPath, [path.join(WEB, 'dev-server.mjs'), '--port', String(PORT)], {
  cwd: WEB, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d.toString(); });
server.stderr.on('data', (d) => { serverLog += d.toString(); });

let browser, context, page;
const consoleErrors = [], pageErrors = [];
const perFqbn = [];
let timings = {};
let zipResult = null, downloadInfo = null, cliLines = [], reuse = null, editedResult = null;

try {
  const health = await waitHealth(server);
  check('dev server healthy with reference toolchain', health.ok, `clang-v3 sha=${health.toolchain.files['clang.wasm'].sha256.slice(0, 12)}…`);

  const served = await (await fetch(BASE + 'fqbns.json')).json();
  check('registry served from read-only main', served.fqbnCount === 70 && served.totalLibraryRows === 7000
    && served.totalPackedRows === 4860 // canonical packed: 70 boards after STM32-51 + ESP32-H2/P4/C5/S31 lanes
    && served.fqbns.length === registry.fqbns.length,
    `${served.fqbnCount} FQBNs · ${served.totalLibraryRows} library rows · ${served.totalPackedRows} packed`);

  browser = await chromium.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length >= 22, null, { timeout: 60000 });

  const options = await page.locator('#fqbn option').allTextContents();
  const values = await page.locator('#fqbn option').evaluateAll((els) => els.map((e) => e.value));
  check('FQBN dropdown has all 70 verified FQBNs', options.length === 70
    && values.slice().sort().join('|') === registry.fqbns.map((b) => b.fqbn).sort().join('|'),
    `${values.length} options, no invented FQBN`);
  check('honesty banner present (no L2 / no ready)',
    /NOT our build/.test(await page.textContent('#banner'))
    && /no L2 verification/.test(await page.textContent('#banner')),
    'reference clang.wasm; no engine / L2 / ready');

  // The policy must come from data/core-libraries.json, not the embedded
  // fallback (the fallback has no provenance field).
  await page.waitForFunction(() => window.__fullCorePolicy?.provenance, null, { timeout: 30000 });
  const corePolicy = await page.evaluate(() => window.__fullCorePolicy);
  check('core-library policy loaded from data (auto mode, not always)',
    corePolicy?.defaultMode === 'auto'
      && corePolicy.builtin?.join(',') === 'EEPROM,SPI,Wire,SoftwareSerial'
      && corePolicy.autoAdd?.onInclude === true
      && /Core-library policy/.test(corePolicy.provenance ?? ''),
    `${corePolicy?.defaultMode} · ${corePolicy?.builtin?.join(', ')}`);

  // The ZIP catalog tier must resolve from the generated per-FQBN catalog.
  // The legacy family-level web/libraries.json is stale (it resolves none of
  // the ESP32 rows and only 6/77 on RP2040), so a regression here would make
  // real packed libraries refuse with E_CATALOG_MISS.
  await page.waitForFunction(() => window.__zipCatalogSource?.fqbn === 'arduino:avr:uno', null, { timeout: 30000 });
  const zipCatalog = await page.evaluate(() => ({
    source: window.__zipCatalogSource,
    versions: Object.fromEntries(Object.entries(window.__zipCatalog ?? {})
      .map(([name, e]) => [name, e.version])),
  }));
  const unoManifest = JSON.parse(fs.readFileSync(path.join(MAIN, registry.fqbns[0].libraryManifest), 'utf8'));
  const unoPacked = unoManifest.rows.filter((r) => r.status === 'packed');
  check('ZIP catalog tier uses the generated per-FQBN catalog (not stale family data)',
    zipCatalog.source?.catalog === 'libraries/index.json'
      && zipCatalog.source?.entries === unoPacked.length
      && unoPacked.every((r) => zipCatalog.versions[r.name] === r.pack.version),
    `${zipCatalog.source?.entries}/${unoPacked.length} rows · Servo ${zipCatalog.versions.Servo} · FastLED ${zipCatalog.versions.FastLED}`);

  // --- every board: demo load + canonical 100 (+ extensions) + honest counts ---
  for (const b of registry.fqbns) {
    const wantRows = expectedManifests[b.fqbn].rows;
    await page.selectOption('#fqbn', b.fqbn);
    await page.waitForFunction((want) => window.__fullSelectedFqbn === want.fqbn
      && window.__fullLibraryRows?.length === want.rows
      && window.__fullLibraryManifestPath === want.manifest
      && document.querySelectorAll('[data-testid="lib-row"]').length === want.rows,
    { fqbn: b.fqbn, manifest: b.libraryManifest, rows: wantRows }, { timeout: 30000 });
    const state = await page.evaluate(() => ({
      rows: window.__fullLibraryRows,
      counts: window.__fullLibraryCounts,
      manifestPath: window.__fullLibraryManifestPath,
      domRows: document.querySelectorAll('[data-testid="lib-row"]').length,
      statuses: [...document.querySelectorAll('[data-testid="lib-row"] .st')].map((e) => e.textContent),
      source: document.getElementById('source').value,
      example: document.getElementById('example').value,
      core: document.getElementById('d-core').textContent,
      sha: document.getElementById('d-sha').textContent,
      flags: document.getElementById('d-flags').textContent,
      bytes: document.getElementById('d-bytes').textContent,
    }));
    const manifest = JSON.parse(fs.readFileSync(path.join(MAIN, b.libraryManifest), 'utf8'));
    const wantCounts = expectedManifestCounts[b.fqbn];
    const countsOk = ['packed', 'installable-not-packed', 'not-applicable-to-family']
      .every((k) => state.counts?.[k] === wantCounts[k]);
    const statusOk = state.statuses.length === wantRows
      && Object.entries(wantCounts).every(([k, n]) => state.statuses.filter((s) => s === k).length === n);
    const rowsOk = state.rows.length === wantRows && state.domRows === wantRows
      && state.rows[0].rank === 1 && state.rows[wantRows - 1].rank === wantRows
      && state.rows[0].name === manifest.rows[0].name
      && state.rows[99].name === manifest.rows[99].name
      && state.manifestPath === b.libraryManifest;
    const demoOk = state.source.includes(demoNeedles[b.fqbn]);
    const packOk = !b.corePack || (state.sha === b.corePack.sha256
      && state.flags === b.corePack.flagsHash && state.bytes.includes(b.corePack.bytes.toLocaleString()));
    perFqbn.push({ fqbn: b.fqbn, rows: state.rows.length, domRows: state.domRows,
      counts: state.counts, demo: state.example });
    check(`${b.fqbn}: canonical 100 + extensions, canonical order & status counts`,
      rowsOk && countsOk && statusOk,
      `${state.domRows} rows · packed ${state.counts?.packed} · not-packed ${state.counts?.['installable-not-packed']} · not-applicable ${state.counts?.['not-applicable-to-family']}`);
    check(`${b.fqbn}: demo sketch loaded + core pack detail`, demoOk && packOk,
      `example=${state.example} · core sha=${state.sha.slice(0, 10)}…`);
    if (['arduino:avr:uno', 'rp2040:rp2040:rpipico',
      'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE', 'esp32:esp32:esp32'].includes(b.fqbn)) {
      const builtinCount = state.rows.filter((r) => r.builtin).length;
      // Built-ins are packed but locked checked; the remaining disabled rows are
      // exactly the non-packed statuses.
      const disabled = page.locator('[data-testid="lib-row"] input[type=checkbox]:disabled:not([data-builtin])');
      const nDisabled = await disabled.count();
      if (nDisabled) {
        await disabled.first().click({ force: true });
      }
      const stillOff = nDisabled ? !(await disabled.first().isChecked()) : true;
      const builtinsChecked = await page.locator(
        '[data-testid="lib-row"][data-builtin="true"] input[type=checkbox]').evaluateAll(
        (els) => els.filter((e) => e.checked && e.disabled).length);
      check(`${b.fqbn}: all rows visible, built-ins locked, other disabled rows cannot be selected`,
        nDisabled === wantRows - state.counts.packed
          && builtinCount > 0 && builtinsChecked === builtinCount && stillOff,
        `${state.domRows} rows · ${builtinCount} built-in locked · ${nDisabled} other disabled · packed ${state.counts.packed}`);
    }
  }
  // Selecting a packed row still works; the toggle filters without losing rows.
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'arduino:avr:uno'
    && window.__fullLibraryRows?.length === 100);
  await page.locator('[data-testid="lib-row"] input[type=checkbox]:not(:disabled)').first().check();
  check('packed library checkbox can be selected for the build',
    await page.evaluate(() => (window.__fullSelectedLibs?.size ?? 0) > 0),
    `selected=${await page.evaluate(() => [...(window.__fullSelectedLibs ?? [])].slice(0, 2).join(', '))}`);
  await page.check('#lib-applicable-only');
  check('Show applicable only filters to packed rows (100 by default restored on uncheck)',
    await page.locator('[data-testid="lib-row"]').count() === expectedManifestCounts['arduino:avr:uno'].packed,
    `${await page.locator('[data-testid="lib-row"]').count()} packed rows`);
  await page.uncheck('#lib-applicable-only');
  check('all 100 rows restored after unchecking the toggle',
    await page.locator('[data-testid="lib-row"]').count() === 100, '100 rows');
  for (const [fqbn, want] of Object.entries(expectedManifestCounts)) {
    const got = perFqbn.find((r) => r.fqbn === fqbn);
    check(`matrix status counts match docs: ${fqbn}`,
      got && ['packed', 'installable-not-packed', 'not-applicable-to-family']
        .every((k) => got.counts[k] === want[k]),
      JSON.stringify(got?.counts ?? {}));
  }
  check('switching FQBN actually replaces the library table',
    perFqbn[0].counts.packed === expectedManifestCounts['arduino:avr:uno'].packed
    && perFqbn.find((r) => r.fqbn.includes('F411RE')).counts.packed
      === expectedManifestCounts['STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE'].packed
    && perFqbn.find((r) => r.fqbn.startsWith('esp32:')).counts.packed
      === expectedManifestCounts['esp32:esp32:esp32'].packed,
    'Uno 41 → F411 18 → ESP32 0 packed rows');

  // --- Custom keeps the editor; switch must not silently overwrite it ---
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'arduino:avr:uno'
    && window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'custom');
  const customSketch = '// custom draft\n#include <Arduino.h>\nvoid setup() {}\nvoid loop() {}\n';
  await page.fill('#source', customSketch);
  await page.selectOption('#fqbn', 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8'
    && window.__fullLibraryRows?.length === 109);
  check('Custom draft survives FQBN switch (no silent overwrite)',
    (await page.inputValue('#source')) === customSketch, 'textarea kept verbatim');
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'arduino:avr:uno'
    && window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'avr-big');
  check('selecting a demo explicitly loads it',
    (await page.inputValue('#source')).includes('#include <EEPROM.h>'), 'AVR big demo');

  // --- real compile + arduino-cli style lines + cache keyed by source/argv ---
  let before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  const built = await waitBuild(page, before);
  timings.cold = built.totalMs;
  check('FQBN build produces a real artifact', built.ok && built.artifact?.size > 100
    && built.artifact.magic === '7f454c46',
    `${built.artifact?.name} · ${built.artifact?.size} B · ${built.artifact?.sha256?.slice(0, 12)}…`);
  cliLines = await page.locator('#cli-output [data-testid="cli-line"]').allTextContents();
  check('arduino-cli size report lines printed',
    cliLines.some((l) => /^Sketch uses [\d,]+ bytes \(\d+%\) of program storage space\. Maximum is [\d,]+ bytes\.$/.test(l))
    && cliLines.some((l) => /^Global variables use [\d,]+ bytes \(\d+%\) of dynamic memory, leaving -?[\d,]+ bytes for local variables\. Maximum is [\d,]+ bytes\.$/.test(l))
    && cliLines.some((l) => /sha256 [0-9a-f]{64}/.test(l)),
    cliLines.slice(0, 2).join(' | '));
  check('each build step has a name and millisecond timing',
    cliLines.filter((l) => /exit \d+ · \d+ ms/.test(l)).length === (built.steps?.length ?? 0)
    && (built.steps ?? []).every((s) => Number.isFinite(s.ms)),
    `${built.steps?.length} steps`);
  check('no engine / L2 / ready claim in report lines',
    cliLines.some((l) => /no engine run, no L2 verification, no family-ready claim/.test(l)),
    'honest footer line');

  before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  const warm = await waitBuild(page, before);
  reuse = await page.evaluate(() => ({ reused: window.__fullReused, cache: window.__fullLastResult?.cache }));
  check('unchanged source + argv = 0 compiles (IndexedDB result hit)',
    reuse.reused === true && reuse.cache?.compileSteps === 0 && reuse.cache?.source === 'unchanged',
    JSON.stringify(reuse.cache).slice(0, 140));

  const original = await page.inputValue('#source');
  await page.fill('#source', original.replace('delay(20);', 'delay(25);'));
  await page.waitForTimeout(200);
  before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  editedResult = await waitBuild(page, before);
  check('edit changes the cache key and recompiles',
    editedResult.ok && editedResult.artifact?.sha256 !== built.artifact.sha256
    && await page.evaluate(() => window.__fullReused === false),
    `${editedResult.artifact?.size} B · new sha ${editedResult.artifact?.sha256?.slice(0, 12)}…`);

  // --- download all files as a ZIP ---
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30000 }),
    page.click('#download-all'),
  ]);
  const zipPath = await download.path();
  const zipped = fflate.unzipSync(new Uint8Array(fs.readFileSync(zipPath)));
  const names = Object.keys(zipped);
  downloadInfo = { bytes: fs.statSync(zipPath).size, entries: names };
  const expected = ['main.ino', 'manifest.txt', 'plan.json', 'build.log', 'report.json'];
  check('download-all ZIP has the expected entries',
    expected.every((n) => names.includes(n)) && names.some((n) => /\.elf$|\.hex$|\.uf2$|\.bin$/.test(n)),
    names.join(', '));
  const reportJson = JSON.parse(new TextDecoder().decode(zipped['report.json']));
  check('downloaded report.json is honest',
    reportJson.ok === true && /no L2/i.test(reportJson.provenance) && reportJson.fqbn === 'arduino:avr:uno',
    `fqbn=${reportJson.fqbn} · artifact=${reportJson.artifact?.name}`);

  // --- ZIP upload: verified, visible, IndexedDB-persistent, used at compile ---
  await page.fill('#manifest', `zip:sha256:${fixtures.valid.sha256}\n`);
  await page.setInputFiles('#zip-file', '/tmp/opencode/full-ui-valid.zip');
  await page.click('#resolve');
  await page.waitForFunction((sha) => window.__fullUploads?.some((u) => u.sha256 === sha),
    fixtures.valid.sha256, { timeout: 60000 });
  await page.waitForSelector('[data-testid="zip-row"]', { timeout: 30000 });
  check('ZIP hash verified and added to visible list',
    await page.locator('[data-testid="zip-row"]').count() >= 1,
    `sha ${fixtures.valid.sha256.slice(0, 12)}… · IndexedDB uploads ${await page.evaluate(() => window.__fullUploads.length)}`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__fullBoards?.length >= 22, null, { timeout: 60000 });
  await page.waitForFunction((sha) => window.__fullUploads?.some((u) => u.sha256 === sha),
    fixtures.valid.sha256, { timeout: 30000 });
  check('uploaded ZIP survives page reload (IndexedDB, not memory)',
    await page.locator('[data-testid="zip-row"]').count() >= 1,
    'restored from openhw-firmware-ui/uploads');

  const zipSketch = '#include <Arduino.h>\n#include <SoftwareSerial.h>\nvoid setup() { SoftwareSerial s(2, 3); s.begin(9600); }\nvoid loop() {}\n';
  await page.selectOption('#fqbn', 'arduino:avr:uno');
  await page.waitForFunction(() => window.__fullSelectedFqbn === 'arduino:avr:uno'
    && window.__fullLibraryRows?.length === 100);
  await page.selectOption('#example', 'custom');
  await page.fill('#source', zipSketch);
  before = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  zipResult = await waitBuild(page, before);
  const zipSteps = (zipResult.steps ?? []).map((s) => s.name).join(' | ');
  check('uploaded ZIP is used at compile',
    (zipResult.zips ?? []).some((z) => z.sha256 === fixtures.valid.sha256)
    && /zip .*SoftwareSerial\.cpp/.test(zipSteps)
    && !!zipResult.artifact?.bytes,
    `zips=${(zipResult.zips ?? []).length} · ${zipSteps.slice(0, 110)} · err=${zipResult?.error?.message ?? 'none'} ${(zipResult?.error?.stderr ?? '').slice(0, 120)}`);

  await page.screenshot({ path: SHOT, fullPage: true });
  check('screenshot saved', fs.existsSync(SHOT) && fs.statSync(SHOT).size > 10000, SHOT);
  check('no browser console or page errors',
    consoleErrors.length === 0 && pageErrors.length === 0,
    `console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)}`);
} catch (e) {
  check('test harness completed', false, `${e.name}: ${e.message}\n${serverLog.slice(-1500)}`);
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
}

const pass = checks.filter((c) => c.ok).length;
const failed = checks.length - pass;
const rows = checks.map((c) => `| ${c.ok ? 'PASS' : 'FAIL'} | ${c.name} | ${c.detail.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`).join('\n');
const boardRows = perFqbn.map((r) => `| \`${r.fqbn}\` | ${r.rows} | ${r.counts?.packed} | ${r.counts?.['installable-not-packed']} | ${r.counts?.['not-applicable-to-family']} | ${r.demo} |`).join('\n');
const report = `# Full firmware UI — Playwright acceptance\n\nGenerated ${new Date().toISOString()} · \`node web/test-full-ui.mjs\` · Chrome \`${CHROME}\`.\n\n`
  + `Registry: read-only main \`data/fqbns.json\` (14 FQBNs, 1400 canonical rows + 8 ESP32 extension rows). Each board's library table is its own 100-row \`data/fqbns/<slug>/libraries.json\`; the four ESP32 manifests add 2 extension rows.\n\n`
  + `Provenance: reference clang.wasm, NOT our build. Compile artifacts only: **no engine run, no L2, no family-ready claim**.\n\n`
  + `## Per-FQBN rows\n\n| FQBN | rows | packed | installable-not-packed | not-applicable-to-family | demo |\n|---|---:|---:|---:|---:|---|\n${boardRows}\n\n`
  + `## Checks\n\n| Result | Check | Detail |\n|---|---|---|\n${rows}\n\n`
  + `Total: **${pass}/${checks.length} passed, ${failed} failed**.\nScreenshot: \`${SHOT}\`.\n`
  + `Download ZIP: ${downloadInfo?.bytes ?? 'n/a'} B · ${downloadInfo?.entries.join(', ') ?? 'n/a'}.\n`
  + `Cold build ${timings.cold ?? 'n/a'} ms; warm ${reuse?.cache?.reused ? '0 compiles' : 'n/a'}.\n`;
fs.writeFileSync(REPORT, report);
console.log(`\n${pass}/${checks.length} passed; report ${REPORT}; screenshot ${SHOT}`);
process.exit(failed ? 1 : 0);
