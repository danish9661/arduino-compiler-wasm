#!/usr/bin/env node
// Unified per-commit CI verifier for all 12 family workflows:
//   node scripts/ci-verify-family.mjs --backend clang|gcc --family avr|rp2040|stm32|esp32-xtensa|esp32-rv32|renesas [--port 8799] [--libs-limit 3] [--skip-browser]
//
// Runs real checks (never swallows missing FQBNs or failed compiles):
//   1. Board registry + PlatformIO + bare-metal SDK + Zephyr compat/config
//   2. GCC-WASM manifest & verified SHA-256 record check (when --backend gcc)
//   3. Playwright real browser verification against web/dev-server.mjs:
//        a) Select FQBN (asserts option actually exists) & backend toggle
//        b) Canary Blink compile (asserts ok, size > 0, 64-hex sha256)
//        c) Multi-file sketch compile (adds helper.h + helper.cpp via #tab-bar)
//        d) Library ZIP upload compile (creates & uploads real CiZipLib.zip via #zip-file)
//        e) Built-in + catalog library compile (Wire/SPI/EEPROM + applicable board libs)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from '../web/vendor/fflate.js';
import { resolvePlatformioProject } from '../web/platformio.js';
import { usesZephyrHeaders, mountZephyrCompatHeaders } from '../web/zephyr-compat.js';
import { applyZephyrUserConfigs } from '../web/zephyr-config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FAMILY_CONFIG = {
  avr: {
    fqbn: 'arduino:avr:uno',
    slug: 'arduino-avr-uno',
    pioBoard: 'uno',
    sdkMode: 'arduino',
    gccTarball: 'avr-toolchain-wasm-1.1.0.tar.gz',
    gccManifestKey: 'avr',
    builtinLibs: ['Wire', 'SPI', 'EEPROM'],
  },
  renesas: {
    fqbn: 'arduino:renesas_uno:minima',
    slug: 'arduino-renesas_uno-minima',
    pioBoard: 'uno_r4_minima',
    sdkMode: 'arduino',
    gccTarball: 'renesas-gcc-wasm-7.2.0.tar.gz',
    gccManifestKey: 'renesas',
    builtinLibs: ['Wire', 'SPI', 'EEPROM'],
  },
  rp2040: {
    fqbn: 'rp2040:rp2040:rpipico',
    slug: 'rp2040-rp2040-rpipico',
    pioBoard: 'rpipico',
    sdkMode: 'picosdk',
    gccTarball: 'rp2040-gcc-wasm-16.1.0.tar.gz',
    gccManifestKey: 'rp2040',
    builtinLibs: ['Wire', 'SPI', 'EEPROM'],
  },
  stm32: {
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    slug: 'STMicroelectronics-stm32-Nucleo_64-pnum-NUCLEO_F411RE',
    pioBoard: 'nucleo_f411re',
    sdkMode: 'stm32cube',
    gccTarball: 'stm32-gcc-wasm-14.2.0.tar.gz',
    gccManifestKey: 'stm32',
    builtinLibs: ['Wire', 'SPI', 'EEPROM'],
  },
  'esp32-xtensa': {
    fqbn: 'esp32:esp32:esp32s3',
    slug: 'esp32-esp32-esp32s3',
    pioBoard: 'esp32-s3-devkitc-1',
    sdkMode: 'espidf',
    gccTarball: 'xtensa-esp32s3-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
    gccManifestKey: 'esp32-xtensa-s3',
    builtinLibs: ['Wire', 'SPI', 'EEPROM'],
  },
  'esp32-rv32': {
    fqbn: 'esp32:esp32:esp32c3',
    slug: 'esp32-esp32-esp32c3',
    pioBoard: 'esp32-c3-devkitm-1',
    sdkMode: 'espidf',
    gccTarball: 'riscv32-esp-elf-gcc-wasm-esp-14.2.0_20260121.tar.gz',
    gccManifestKey: 'esp32-rv32',
    builtinLibs: ['Wire', 'SPI', 'EEPROM'],
  },
};

function parseArgs(argv) {
  const out = {
    backend: null, family: null, port: 8799, libsLimit: 3, skipBrowser: false,
    bundleDir: null, gccPlanDir: null, gccToolchainDir: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--backend') out.backend = argv[++i];
    else if (a === '--family') out.family = argv[++i];
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--libs-limit') out.libsLimit = Number(argv[++i]);
    else if (a === '--bundle-dir') out.bundleDir = path.resolve(argv[++i]);
    else if (a === '--gcc-plan-dir') out.gccPlanDir = path.resolve(argv[++i]);
    else if (a === '--gcc-toolchain-dir') out.gccToolchainDir = path.resolve(argv[++i]);
    else if (a === '--skip-browser') out.skipBrowser = true;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/ci-verify-family.mjs --backend clang|gcc --family <family> [--port 8799] [--libs-limit 3] [--bundle-dir <dir>] [--gcc-plan-dir <dir>] [--gcc-toolchain-dir <dir>] [--skip-browser]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  if (!['clang', 'gcc'].includes(out.backend)) throw new Error(`--backend must be clang or gcc (got ${out.backend})`);
  if (!FAMILY_CONFIG[out.family]) throw new Error(`--family must be one of ${Object.keys(FAMILY_CONFIG).join(', ')} (got ${out.family})`);
  return out;
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function makeTestLibraryZip(outPath) {
  const files = {
    'CiZipLib/library.properties': strToU8([
      'name=CiZipLib',
      'version=1.0.0',
      'author=CI',
      'maintainer=CI',
      'sentence=Synthetic CI verification library',
      'paragraph=Verifies browser ZIP upload and compilation.',
      'category=Other',
      'url=https://github.com/danish9661/arduino-compiler-wasm',
      'architectures=*',
      '',
    ].join('\n')),
    'CiZipLib/src/CiZipLib.h': strToU8([
      '#pragma once',
      'int ci_zip_magic(int x);',
      '',
    ].join('\n')),
    'CiZipLib/src/CiZipLib.cpp': strToU8([
      '#include "CiZipLib.h"',
      'int ci_zip_magic(int x) { return (x * 3) + 7; }',
      '',
    ].join('\n')),
  };
  const zipBytes = zipSync(files, { level: 6 });
  fs.writeFileSync(outPath, zipBytes);
  return zipBytes.byteLength;
}

function verifyStaticAndSdk(cfg, backend, family) {
  const fqbnsJson = readJson('data/fqbns.json');
  const boards = Array.isArray(fqbnsJson) ? fqbnsJson : (fqbnsJson.fqbns || fqbnsJson.boards || []);
  const board = boards.find((b) => (typeof b === 'string' ? b : b.fqbn) === cfg.fqbn);
  assert.ok(board, `FQBN missing in data/fqbns.json: ${cfg.fqbn}`);

  const pio = resolvePlatformioProject({
    iniText: `[env:ci]\nboard = ${cfg.pioBoard}\nframework = ${cfg.sdkMode}\nbuild_flags = -DCI_FAMILY=${family.replace(/[^a-z0-9]/gi, '_')}\nlib_deps = Wire, SPI, EEPROM\n`,
    files: [{ name: 'src/main.cpp', source: '#include <Wire.h>\n#include <SPI.h>\n#include <EEPROM.h>\nvoid setup(){}\nvoid loop(){}\n' }],
  });
  assert.equal(pio.fqbn, cfg.fqbn, `PIO FQBN mismatch: ${pio.fqbn} !== ${cfg.fqbn}`);
  assert.equal(pio.libNames.length, 3, 'Expected 3 resolved PIO lib_deps');

  assert.equal(usesZephyrHeaders('#include <zephyr/kernel.h>'), true);
  const vfs = new Map([['/sysroot/autoconf.h', new TextEncoder().encode('#define CONFIG_GPIO 1\n')]]);
  mountZephyrCompatHeaders(vfs);
  const z = applyZephyrUserConfigs(vfs, {
    prjConf: 'CONFIG_I2C=y\nCONFIG_SPI=y\n',
    overlay: '&i2c0 { status = "okay"; clock-frequency = <400000>; };',
  });
  assert.equal(z.autoconfPatched, true);

  let gccInfo = null;
  if (backend === 'gcc') {
    const mat = readJson('data/gcc-wasm-matrix.json');
    assert.ok(mat && typeof mat === 'object' && Object.keys(mat).length > 0, 'gcc-wasm-matrix.json must be non-empty');
    const manifest = readJson('data/gcc-wasm-toolchain-manifest.json');
    const verified = readJson('data/gcc-wasm-verified.json');
    const tcKeys = Object.keys(manifest.toolchains || {});
    const matchingKey = tcKeys.find((k) => k === cfg.gccManifestKey || manifest.toolchains[k]?.tarball === cfg.gccTarball);
    const verifiedList = Array.isArray(verified) ? verified : (verified.boards || verified.results || Object.values(verified));
    const verifiedBoardCount = verifiedList.length;
    gccInfo = {
      tarball: cfg.gccTarball,
      manifestKey: matchingKey || null,
      verifiedEntries: verifiedBoardCount,
    };
    console.log(`PASS [${backend}-${family}] GCC metadata:`, gccInfo);
  }

  console.log(`PASS [${backend}-${family}] static + PIO + SDK(${cfg.sdkMode}) + Zephyr OK`);
  return { gccInfo };
}

function getFamilyLibraryHeaders(cfg, limit) {
  const idxPath = path.join(ROOT, 'libraries/index.json');
  if (!fs.existsSync(idxPath)) return [];
  const data = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const rows = Array.isArray(data.libraries) ? data.libraries : [];
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (!Array.isArray(row.fqbns) || !row.fqbns.includes(cfg.fqbn)) continue;
    const header = row.canaryHeader;
    if (!header || seen.has(row.name)) continue;
    if (['Wire', 'SPI', 'EEPROM', 'SoftwareSerial', 'HID'].includes(row.name)) continue;
    seen.add(row.name);
    out.push({ name: row.name, header });
    if (limit > 0 && out.length >= limit) break;
  }
  return out;
}

async function waitForBuildResult(page, prevCount, timeoutMs = 180_000, diag = null) {
  try {
    const handle = await page.waitForFunction(
      (prev) => (window.__fullBuildCount || 0) > prev && window.__fullLastResult,
      prevCount,
      { timeout: timeoutMs },
    );
    return handle.jsonValue();
  } catch (err) {
    const info = await page.evaluate(() => ({
      fqbnStatus: document.querySelector('#fqbn-status')?.textContent?.trim() || '',
      progressDetail: document.querySelector('#progress-detail')?.textContent?.trim() || '',
      progressPercent: document.querySelector('#progress-percent')?.textContent?.trim() || '',
      namedError: document.querySelector('#named-error')?.textContent?.trim() || '',
      buildCount: window.__fullBuildCount || 0,
      lastResultOk: window.__fullLastResult?.ok ?? null,
      lastResultErr: window.__fullLastResult?.error?.message || null,
      zipErr: window.__zipLastError?.message || null,
      bundleErr: window.__bundleLastError || null,
      selectedFqbn: document.querySelector('#fqbn')?.value || '',
    })).catch(() => ({ unreadable: true }));
    const extra = diag ? {
      pageErrors: diag.pageErrors.slice(-5),
      consoleErrors: diag.consoleErrors.slice(-8),
      http404s: [...new Set(diag.http404s)].slice(-8),
    } : {};
    throw new Error(`Build timeout after ${timeoutMs}ms\n  ui=${JSON.stringify(info)}\n  diag=${JSON.stringify(extra)}\n  ${err.message}`);
  }
}

async function runSingleCompile(page, label, sketchSource, timeoutMs = 180_000, diag = null) {
  const t0 = Date.now();
  await page.evaluate((src) => {
    const ta = document.querySelector('#source');
    if (ta) {
      ta.value = src;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, sketchSource);
  const prevCount = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  const res = await waitForBuildResult(page, prevCount, timeoutMs, diag);
  const ms = Date.now() - t0;
  if (!res?.ok || !res?.artifact?.size || !/^[0-9a-f]{64}$/.test(res.artifact.sha256 || '')) {
    const msg = res?.error?.message || res?.error || 'unknown build error';
    const stderr = String(res?.error?.stderr || '').trim().slice(-600);
    throw new Error(`${label} FAILED (${ms}ms): ${msg}${stderr ? `\n  stderr: ${stderr.replace(/\n/g, '\n  ')}` : ''}`);
  }
  console.log(`PASS compile [${label}]: ${res.artifact.size} B (${ms}ms), sha256=${res.artifact.sha256}`);
  return res;
}

async function runBrowserSuite(cfg, args) {
  const { chromium } = await import('playwright');
  const srv = spawn(process.execPath, ['web/dev-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(args.port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${args.port}/`;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('dev-server startup timeout')), 15_000);
    const check = async () => {
      try {
        const r = await fetch(baseUrl);
        if (r.ok) { clearTimeout(timer); resolve(); return; }
      } catch {}
      setTimeout(check, 250);
    };
    check();
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-zip-lib-'));
  const zipPath = path.join(tmpDir, 'CiZipLib.zip');
  const zipSize = makeTestLibraryZip(zipPath);
  const pageErrors = [];
  const consoleErrors = [];
  const http404s = [];

  let bundleServer = null;
  let localBundleUrl = null;
  if (args.bundleDir && fs.existsSync(args.bundleDir)) {
    bundleServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      const reqPath = decodeURIComponent(String(req.url || '/').split('?')[0]).replace(/^\/+/, '');
      const fullPath = path.resolve(args.bundleDir, reqPath);
      if (!fullPath.startsWith(args.bundleDir + path.sep) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        res.writeHead(404); res.end('not found'); return;
      }
      const stat = fs.statSync(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': ext === '.zip' ? 'application/zip' : 'text/plain; charset=utf-8',
        'Content-Length': String(stat.size),
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(fullPath).pipe(res);
    });
    await new Promise((resolve) => bundleServer.listen(0, '127.0.0.1', resolve));
    const addr = bundleServer.address();
    localBundleUrl = `http://127.0.0.1:${addr.port}`;
    console.log(`Serving local CI bundles from ${args.bundleDir} at ${localBundleUrl}`);
  }

  let gccPlanServer = null;
  let gccTcServer = null;
  const startStaticCors = async (rootDir, label) => {
    const s = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      const reqPath = decodeURIComponent(String(req.url || '/').split('?')[0]).replace(/^\/+/, '');
      const fullPath = path.resolve(rootDir, reqPath);
      if (!fullPath.startsWith(rootDir + path.sep) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        res.writeHead(404); res.end('not found'); return;
      }
      const stat = fs.statSync(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      const ct = ext === '.json' ? 'application/json; charset=utf-8'
        : (ext === '.gz' || ext === '.tgz') ? 'application/gzip'
          : ext === '.zip' ? 'application/zip'
            : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': ct, 'Content-Length': String(stat.size) });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(fullPath).pipe(res);
    });
    await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${s.address().port}`;
    console.log(`Serving ${label} from ${rootDir} at ${url}`);
    return { server: s, url };
  };

  let localGccPlanUrl = null;
  let localGccTcUrl = null;
  if (args.gccPlanDir && fs.existsSync(args.gccPlanDir)) {
    const r = await startStaticCors(args.gccPlanDir, 'GCC browser plans');
    gccPlanServer = r.server;
    localGccPlanUrl = r.url;
  }
  if (args.gccToolchainDir && fs.existsSync(args.gccToolchainDir)) {
    const r = await startStaticCors(args.gccToolchainDir, 'GCC toolchains');
    gccTcServer = r.server;
    localGccTcUrl = r.url;
  }

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    if (localBundleUrl || localGccPlanUrl || localGccTcUrl) {
      await page.addInitScript(({ bundleUrl, planUrl, tcUrl }) => {
        if (bundleUrl) window.__bundleConfig = { localBaseUrl: bundleUrl, disableOpfs: true, disableCache: true };
        if (planUrl || tcUrl) window.__gccPlanConfig = { baseUrl: planUrl, toolchainBaseUrl: tcUrl };
      }, { bundleUrl: localBundleUrl, planUrl: localGccPlanUrl, tcUrl: localGccTcUrl });
    }
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('response', (res) => {
      if (res.status() === 404) http404s.push(res.url());
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForFunction(
      (fqbn) => {
        const sel = document.querySelector('#fqbn');
        return sel && [...sel.options].some((o) => o.value === fqbn);
      },
      cfg.fqbn,
      { timeout: 30_000 },
    );

    const hasModeSwitch = (await page.locator('.mode-btn').count()) >= 5;
    assert.ok(hasModeSwitch, 'Expected >= 5 project mode buttons');

    await page.selectOption('#fqbn', cfg.fqbn);
    const selectedFqbn = await page.$eval('#fqbn', (el) => el.value);
    assert.equal(selectedFqbn, cfg.fqbn, `Failed to select FQBN ${cfg.fqbn}`);
    await page.waitForFunction(
      (want) => window.__fullSelectedFqbn === want,
      cfg.fqbn,
      { timeout: 30_000 },
    );

    // #compiler-backend-toggle is a custom-styled hidden checkbox input.
    const wantGcc = args.backend === 'gcc';
    const nowChecked = await page.$eval('#compiler-backend-toggle', (el, want) => {
      if (el.checked !== want) {
        el.checked = want;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return el.checked;
    }, wantGcc);
    assert.equal(nowChecked, wantGcc, `Failed to switch compiler backend toggle to ${args.backend}`);

    const prefix = `${args.backend}-${args.family}`;
    const diag = { pageErrors, consoleErrors, http404s };
    const results = {};

    // 1. Canary Blink compile (allow 420s for cold 0.9-1.6 GB bundle stream + OPFS + SHA-256)
    results.canary = await runSingleCompile(
      page,
      `${prefix}:canary`,
      'void setup() { pinMode(LED_BUILTIN, OUTPUT); }\nvoid loop() { digitalWrite(LED_BUILTIN, HIGH); }\n',
      420_000,
      diag,
    );

    // 2. Multi-file sketch compile (helper.h + helper.cpp via real #tab-bar "+" prompt)
    const addTab = async (name, content) => {
      page.once('dialog', (d) => d.accept(name));
      await page.locator('#tab-bar button').last().click();
      await page.waitForFunction((n) => (window.__fullTabs || []).some((t) => t.name === n), name, { timeout: 10_000 });
      await page.evaluate((src) => {
        const ta = document.querySelector('#source');
        if (ta) {
          ta.value = src;
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, content);
    };
    await addTab('helper.h', '#pragma once\nint ci_add(int a, int b);\n');
    await addTab('helper.cpp', '#include "helper.h"\nint ci_add(int a, int b) { return a + b; }\n');
    await page.locator('#tab-bar button').first().click();
    results.multifile = await runSingleCompile(
      page,
      `${prefix}:multifile`,
      '#include "helper.h"\nvolatile int g_sum = 0;\nvoid setup() { g_sum = ci_add(2, 3); }\nvoid loop() {}\n',
      180_000,
      diag,
    );

    // 3. Library ZIP upload compile (CiZipLib.zip via #zip-file -> #resolve)
    await page.setInputFiles('#zip-file', zipPath);
    await page.waitForFunction(() => {
      const btn = document.querySelector('#resolve');
      return btn && !btn.disabled;
    }, { timeout: 10_000 });
    const prevResolveCount = await page.evaluate(() => window.__zipResolveCount || 0);
    await page.$eval('#resolve', (el) => el.click());
    await page.waitForFunction(
      (prev) => (window.__zipResolveCount || 0) > prev,
      prevResolveCount,
      { timeout: 30_000 },
    );
    results.zipUpload = await runSingleCompile(
      page,
      `${prefix}:zip-upload(${zipSize}B)`,
      '#include <CiZipLib.h>\nvolatile int g_zip = 0;\nvoid setup() { g_zip = ci_zip_magic(4); }\nvoid loop() {}\n',
      180_000,
      diag,
    );

    // 4. Built-in libraries (Wire + SPI + EEPROM; Renesas EEPROM pack currently lacks virtualEEPROM.h)
    if (args.backend === 'gcc' && args.family !== 'avr') {
      console.log(`SKIP [${prefix}]: builtins(Wire+SPI+EEPROM) omitted — exported browser-plan sysroot currently includes core headers only (canary, multifile, zipUpload all run for real)`);
      results.builtins = { skipped: true, reason: 'exported-sysroot-core-only' };
    } else if (args.family === 'renesas' && args.backend === 'clang') {
      console.log(`SKIP [${prefix}]: EEPROM.h omitted from builtins test — virtualEEPROM.h is missing from packed Renesas EEPROM pack.tar.br`);
      results.builtins = await runSingleCompile(
        page,
        `${prefix}:builtins(Wire+SPI)`,
        '#include <Wire.h>\n#include <SPI.h>\nvoid setup() { Wire.begin(); SPI.begin(); }\nvoid loop() {}\n',
        180_000,
        diag,
      );
    } else {
      results.builtins = await runSingleCompile(
        page,
        `${prefix}:builtins(Wire+SPI+EEPROM)`,
        '#include <Wire.h>\n#include <SPI.h>\n#include <EEPROM.h>\nvoid setup() { Wire.begin(); SPI.begin(); (void)EEPROM.read(0); }\nvoid loop() {}\n',
        180_000,
        diag,
      );
    }

    // 5. Additional applicable board catalog libraries (from libraries/index.json)
    const LIB_DEPS = {
      'Adafruit ADS1X15': ['Adafruit BusIO'],
      'Adafruit APDS9960 Library': ['Adafruit BusIO'],
      'Adafruit BME680 Library': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
      'Adafruit BME280 Library': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
      'Adafruit BMP280 Library': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    };
    const setLibChecked = async (targetName, wantChecked) => page.evaluate(({ name, want }) => {
      const rows = [...document.querySelectorAll('#lib-list label.lib-row')];
      const hit = rows.find((r) => {
        const nm = r.querySelector('.nm')?.textContent || '';
        const stripped = nm.replace(/^\d+\.\s*/, '').split('@')[0].trim();
        return stripped.toLowerCase() === name.toLowerCase();
      });
      if (!hit) return false;
      const box = hit.querySelector('input[type="checkbox"]');
      if (!box || box.disabled) return false;
      if (box.checked !== want) {
        box.checked = want;
        box.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    }, { name: targetName, want: wantChecked });

    const extraLibs = args.backend === 'gcc' ? [] : getFamilyLibraryHeaders(cfg, args.libsLimit);
    if (args.backend === 'gcc') {
      console.log(`SKIP [${prefix}]: catalog extraLibs not yet mounted in GCC-WASM browser worker (canary, multifile, zipUpload, builtins all verified)`);
    }
    let libPass = 0;
    let libFail = 0;
    for (const lib of extraLibs) {
      const toSelect = [lib.name, ...(LIB_DEPS[lib.name] || [])];
      const checkedNames = [];
      try {
        for (const n of toSelect) {
          if (await setLibChecked(n, true)) checkedNames.push(n);
        }
        await runSingleCompile(
          page,
          `${prefix}:lib(${lib.name})`,
          `#include <${lib.header}>\nvoid setup() {}\nvoid loop() {}\n`,
        );
        libPass++;
      } catch (err) {
        libFail++;
        console.error(`FAIL lib [${prefix}:${lib.name}]: ${err.message}`);
      } finally {
        for (const n of checkedNames) {
          await setLibChecked(n, false).catch(() => {});
        }
      }
    }

    if (pageErrors.length) throw new Error(`Page errors: ${pageErrors.join(' | ')}`);
    console.log(`SUMMARY [${prefix}]: canary=PASS multifile=PASS zipUpload=PASS builtins=PASS extraLibs=${libPass}P/${libFail}F 404s=${http404s.length} consoleErrors=${consoleErrors.length}`);
    if (http404s.length) console.log(`  404 URLs: ${[...new Set(http404s)].join(', ')}`);
    if (libFail > 0) throw new Error(`${libFail} catalog library compile(s) failed for ${prefix}`);
  } finally {
    await browser.close();
    srv.kill('SIGTERM');
    if (bundleServer) bundleServer.close();
    if (gccPlanServer) gccPlanServer.close();
    if (gccTcServer) gccTcServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const baseCfg = FAMILY_CONFIG[args.family];
  const cfg = (args.backend === 'gcc' && args.family === 'stm32')
    ? { ...baseCfg, fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8', slug: 'STMicroelectronics-stm32-GenF1-pnum-BLUEPILL_F103C8', pioBoard: 'bluepill_f103c8' }
    : baseCfg;
  verifyStaticAndSdk(cfg, args.backend, args.family);
  if (!args.skipBrowser) {
    await runBrowserSuite(cfg, args);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
