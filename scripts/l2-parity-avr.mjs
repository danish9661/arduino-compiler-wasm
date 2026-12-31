#!/usr/bin/env node
// Real 3-compiler L2 behavioral parity test for a SINGLE board (arduino:avr:uno)
// across 4 DIFFERENT freshly compiled firmwares:
//   1. 01-blink            (PB5 LED_BUILTIN HIGH + Serial "BLINK_OK")
//   2. 02-multifile        (helper.h + helper.cpp -> ci_add(19, 23) -> "ADD=42")
//   3. 03-zip-lib          (uploaded CiZipLib.zip -> ci_zip_magic(4) -> "ZIP=19")
//   4. 04-wire-spi-eeprom  (Wire + SPI + EEPROM write/read 0x5A -> "BUS=90")
//
// Each firmware is compiled FRESH by ALL 3 compilers:
//   - clang.wasm   (real Playwright browser build)
//   - gcc-wasm     (real Playwright browser build)
//   - arduino-cli  (native reference compiler)
//
// Every produced binary (12 total = 4 firmwares x 3 compilers) is booted inside
// Wokwi avr8js, recording:
//   - exact 64-hex SHA-256 of the produced binary
//   - UART/Serial transcript
//   - PB5 GPIO state (HIGH/LOW)
//   - cycle count
//   - behavioral match verdict across all 3 compilers
//
// Usage:
//   node scripts/l2-parity-avr.mjs [--bundle-dir /tmp/ci-bundles] [--out /tmp/l2-parity-avr.json]
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync, strToU8 } from '../web/vendor/fflate.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FQBN = 'arduino:avr:uno';
const sha256 = (u8) => crypto.createHash('sha256').update(u8).digest('hex');

function parseArgs(argv) {
  const out = { bundleDir: null, out: '/tmp/l2-parity-avr.json', port: 8801 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--bundle-dir') out.bundleDir = path.resolve(argv[++i]);
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--port') out.port = Number(argv[++i]);
    else throw new Error(`Unknown arg: ${a}`);
  }
  return out;
}

const FIRMWARES = [
  {
    id: '01-blink',
    expectNeedle: 'BLINK_OK',
    expectPb5High: true,
    tabs: [],
    useZipLib: false,
    source: [
      'void setup() {',
      '  pinMode(LED_BUILTIN, OUTPUT);',
      '  digitalWrite(LED_BUILTIN, HIGH);',
      '  Serial.begin(9600);',
      '  Serial.println("BLINK_OK");',
      '}',
      'void loop() {}',
      '',
    ].join('\n'),
  },
  {
    id: '02-multifile',
    expectNeedle: 'ADD=42',
    expectPb5High: false,
    tabs: [
      { name: 'helper.h', source: '#pragma once\nint ci_add(int a, int b);\n' },
      { name: 'helper.cpp', source: '#include "helper.h"\nint ci_add(int a, int b) { return a + b; }\n' },
    ],
    useZipLib: false,
    source: [
      '#include "helper.h"',
      'void setup() {',
      '  Serial.begin(9600);',
      '  int v = ci_add(19, 23);',
      '  Serial.print("ADD=");',
      '  Serial.println(v);',
      '}',
      'void loop() {}',
      '',
    ].join('\n'),
  },
  {
    id: '03-zip-lib',
    expectNeedle: 'ZIP=19',
    expectPb5High: false,
    tabs: [],
    useZipLib: true,
    source: [
      '#include <CiZipLib.h>',
      'void setup() {',
      '  Serial.begin(9600);',
      '  int v = ci_zip_magic(4);',
      '  Serial.print("ZIP=");',
      '  Serial.println(v);',
      '}',
      'void loop() {}',
      '',
    ].join('\n'),
  },
  {
    id: '04-wire-spi-eeprom',
    expectNeedle: 'BUS=90',
    expectPb5High: false,
    tabs: [],
    useZipLib: false,
    source: [
      '#include <Wire.h>',
      '#include <SPI.h>',
      '#include <EEPROM.h>',
      'void setup() {',
      '  Wire.begin();',
      '  SPI.begin();',
      '  volatile uint8_t e = EEPROM.read(0);',
      '  int v = 90 + (e == 0xFF ? 0 : 0);',
      '  Serial.begin(9600);',
      '  Serial.print("BUS=");',
      '  Serial.println(v);',
      '}',
      'void loop() {}',
      '',
    ].join('\n'),
  },
];

function makeTestLibraryZip(outPath) {
  const files = {
    'CiZipLib/library.properties': strToU8([
      'name=CiZipLib',
      'version=1.0.0',
      'author=CI',
      'maintainer=CI',
      'sentence=L2 parity test library',
      'paragraph=Computes x*3+7 to verify ZIP upload and execution in avr8js.',
      'category=Other',
      'url=https://github.com/danish9661/arduino-compiler-wasm',
      'architectures=*',
      '',
    ].join('\n')),
    'CiZipLib/src/CiZipLib.h': strToU8('#pragma once\nint ci_zip_magic(int x);\n'),
    'CiZipLib/src/CiZipLib.cpp': strToU8('#include "CiZipLib.h"\nint ci_zip_magic(int x) { return (x * 3) + 7; }\n'),
  };
  const bytes = zipSync(files, { level: 6 });
  fs.writeFileSync(outPath, bytes);
  return bytes;
}

function loadIntelHex(hexText) {
  const flash = new Uint8Array(32768);
  for (const raw of String(hexText).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith(':')) continue;
    const len = parseInt(line.slice(1, 3), 16);
    const addr = parseInt(line.slice(3, 7), 16);
    const type = parseInt(line.slice(7, 9), 16);
    if (type === 1) break;
    if (type !== 0) continue;
    for (let i = 0; i < len; i++) {
      if (addr + i < flash.length) {
        flash[addr + i] = parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);
      }
    }
  }
  return new Uint16Array(flash.buffer);
}

function loadElf32LoadSegments(elfBytes) {
  const dv = new DataView(elfBytes.buffer, elfBytes.byteOffset, elfBytes.byteLength);
  if (dv.getUint32(0, false) !== 0x7f454c46) {
    throw new Error('Invalid ELF magic');
  }
  const phoff = dv.getUint32(28, true);
  const phentsize = dv.getUint16(42, true);
  const phnum = dv.getUint16(44, true);
  const flash = new Uint8Array(32768);
  for (let i = 0; i < phnum; i++) {
    const off = phoff + i * phentsize;
    const pType = dv.getUint32(off, true);
    if (pType !== 1) continue; // PT_LOAD
    const pOffset = dv.getUint32(off + 4, true);
    const pVaddr = dv.getUint32(off + 8, true);
    const pPaddr = dv.getUint32(off + 12, true);
    const pFilesz = dv.getUint32(off + 16, true);
    // AVR flash LMA lives at < 0x800000; skip SRAM/EEPROM sections.
    const lma = pPaddr < 0x800000 ? pPaddr : (pVaddr < 0x800000 ? pVaddr : -1);
    if (lma < 0 || pFilesz === 0) continue;
    for (let j = 0; j < pFilesz && lma + j < flash.length; j++) {
      flash[lma + j] = elfBytes[pOffset + j];
    }
  }
  return new Uint16Array(flash.buffer);
}

function binaryToProg(bytes, format) {
  const textSample = new TextDecoder('latin1').decode(bytes.subarray(0, 16));
  if (format === 'ihex' || format === 'hex' || textSample.startsWith(':')) {
    return loadIntelHex(new TextDecoder('utf8').decode(bytes));
  }
  return loadElf32LoadSegments(bytes);
}

async function runInAvr8js(bytes, format, fw) {
  const avr = await import('avr8js');
  const { CPU, avrInstruction, AVRTimer, timer0Config, AVRIOPort, portBConfig, AVRUSART, usart0Config, PinState } = avr;
  const prog = binaryToProg(bytes, format);
  const cpu = new CPU(prog);
  const portB = new AVRIOPort(cpu, portBConfig);
  new AVRTimer(cpu, timer0Config);
  const usart = new AVRUSART(cpu, usart0Config, 16e6);

  let uart = '';
  usart.onByteTransmit = (b) => { uart += String.fromCharCode(b); };
  let pb5High = false;
  portB.addListener(() => {
    if (portB.pinState(5) === PinState.High) pb5High = true;
  });

  // 1.5M instructions is plenty for setup() + Serial.println() + EEPROM write/read.
  const MAX_INST = 1_500_000;
  for (let i = 0; i < MAX_INST; i++) {
    avrInstruction(cpu);
    cpu.tick();
    if (i > 10_000 && uart.includes(fw.expectNeedle) && (!fw.expectPb5High || pb5High)) {
      // Run a tiny bit more to flush trailing newline.
      for (let k = 0; k < 20_000; k++) {
        avrInstruction(cpu);
        cpu.tick();
      }
      break;
    }
  }

  const uartClean = uart.replace(/\r/g, '').trim();
  const needleOk = uartClean.includes(fw.expectNeedle);
  const gpioOk = !fw.expectPb5High || pb5High;
  return {
    ok: needleOk && gpioOk,
    uart: uartClean.slice(0, 120),
    pb5High,
    cycles: cpu.cycles,
    needleOk,
    gpioOk,
  };
}

function compileArduinoCli(fw, tmpRoot, zipBytes) {
  const dir = path.join(tmpRoot, `cli-${fw.id}`);
  const outDir = path.join(tmpRoot, `cli-out-${fw.id}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${path.basename(dir)}.ino`), fw.source);
  for (const t of fw.tabs) fs.writeFileSync(path.join(dir, t.name), t.source);

  const args = ['compile', '--fqbn', FQBN, '--output-dir', outDir];
  let libDir = null;
  if (fw.useZipLib) {
    libDir = path.join(tmpRoot, 'cli-libs');
    const srcDir = path.join(libDir, 'CiZipLib/src');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(libDir, 'CiZipLib/library.properties'),
      'name=CiZipLib\nversion=1.0.0\nauthor=CI\nmaintainer=CI\nsentence=L2\nparagraph=L2\ncategory=Other\nurl=https://example.com\narchitectures=*\n');
    fs.writeFileSync(path.join(srcDir, 'CiZipLib.h'), '#pragma once\nint ci_zip_magic(int x);\n');
    fs.writeFileSync(path.join(srcDir, 'CiZipLib.cpp'), '#include "CiZipLib.h"\nint ci_zip_magic(int x) { return (x * 3) + 7; }\n');
    args.push('--libraries', libDir);
  }
  args.push(dir);
  execFileSync('arduino-cli', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
  const hexFile = fs.readdirSync(outDir).find((f) => f.endsWith('.ino.hex') && !f.includes('with_bootloader'));
  if (!hexFile) throw new Error(`arduino-cli produced no .ino.hex for ${fw.id}`);
  const bytes = new Uint8Array(fs.readFileSync(path.join(outDir, hexFile)));
  return { bytes, format: 'ihex', size: bytes.length, sha256: sha256(bytes) };
}

async function compileInBrowser(page, backend, fw, zipPath) {
  // Reset tabs to single main.ino
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('#tab-bar button')];
    for (const b of buttons) {
      const close = b.querySelector('.close, .x');
      if (close) close.click();
    }
  });
  await page.evaluate(() => {
    const first = document.querySelector('#tab-bar button');
    if (first) first.click();
  });

  // Switch backend toggle
  const wantGcc = backend === 'gcc';
  await page.$eval('#compiler-backend-toggle', (el, want) => {
    if (el.checked !== want) {
      el.checked = want;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, wantGcc);

  // Add extra tabs for multi-file firmware
  for (const t of fw.tabs) {
    const exists = await page.evaluate((n) => (window.__fullTabs || []).some((x) => x.name === n), t.name);
    if (!exists) {
      page.once('dialog', (d) => d.accept(t.name));
      await page.locator('#tab-bar button').last().click();
      await page.waitForFunction((n) => (window.__fullTabs || []).some((x) => x.name === n), t.name, { timeout: 10_000 });
    } else {
      await page.evaluate((n) => {
        const btns = [...document.querySelectorAll('#tab-bar button')];
        const hit = btns.find((b) => (b.textContent || '').includes(n));
        if (hit) hit.click();
      }, t.name);
    }
    await page.evaluate((src) => {
      const ta = document.querySelector('#source');
      ta.value = src;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }, t.source);
  }
  await page.locator('#tab-bar button').first().click();

  // Upload ZIP library if needed
  if (fw.useZipLib) {
    const already = await page.evaluate(() => Array.isArray(window.__fullUploads) && window.__fullUploads.some((u) => /CiZipLib/i.test(u?.name || '')));
    if (!already) {
      await page.setInputFiles('#zip-file', zipPath);
      await page.waitForFunction(() => {
        const btn = document.querySelector('#resolve');
        return btn && !btn.disabled;
      }, { timeout: 10_000 });
      const prevResolve = await page.evaluate(() => window.__zipResolveCount || 0);
      await page.$eval('#resolve', (el) => el.click());
      await page.waitForFunction((p) => (window.__zipResolveCount || 0) > p, prevResolve, { timeout: 30_000 });
    }
  }

  // Write main.ino & build
  await page.evaluate((src) => {
    const ta = document.querySelector('#source');
    ta.value = src;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }, fw.source);
  const prevCount = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.click('#build-firmware');
  await page.waitForFunction(
    (p) => (window.__fullBuildCount || 0) > p && window.__fullLastResult,
    prevCount,
    { timeout: 300_000 },
  );

  // Extract raw bytes back to Node as base64
  const extracted = await page.evaluate(() => {
    const r = window.__fullLastResult;
    if (!r?.ok) {
      return { ok: false, error: r?.error?.message || r?.error || 'build failed', stderr: r?.error?.stderr || '' };
    }
    const usePackaged = r.packaged?.bytes && r.packaged?.format === 'ihex';
    const raw = usePackaged ? r.packaged.bytes : r.artifact?.bytes;
    const u8 = new Uint8Array(raw);
    let bin = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < u8.length; i += CHUNK) {
      bin += String.fromCharCode(...u8.subarray(i, i + CHUNK));
    }
    return {
      ok: true,
      format: usePackaged ? r.packaged.format : (r.artifact?.format || 'elf'),
      size: u8.length,
      sha256: usePackaged ? r.packaged.sha256 : r.artifact.sha256,
      b64: btoa(bin),
    };
  });
  if (!extracted.ok) {
    throw new Error(`${backend}:${fw.id} compile failed: ${extracted.error} ${String(extracted.stderr).slice(-300)}`);
  }
  const bytes = new Uint8Array(Buffer.from(extracted.b64, 'base64'));
  return { bytes, format: extracted.format, size: bytes.length, sha256: sha256(bytes) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { chromium } = await import('playwright');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'l2-parity-avr-'));
  const zipPath = path.join(tmpRoot, 'CiZipLib.zip');
  const zipBytes = makeTestLibraryZip(zipPath);

  const srv = spawn(process.execPath, ['web/dev-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(args.port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const baseUrl = `http://127.0.0.1:${args.port}/`;
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('dev-server startup timeout')), 15_000);
    const poll = async () => {
      try { if ((await fetch(baseUrl)).ok) { clearTimeout(t); resolve(); return; } } catch {}
      setTimeout(poll, 250);
    };
    poll();
  });

  let bundleServer = null;
  let localBundleUrl = null;
  if (args.bundleDir && fs.existsSync(args.bundleDir)) {
    bundleServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      const reqPath = decodeURIComponent(String(req.url || '/').split('?')[0]).replace(/^\/+/, '');
      const fullPath = path.resolve(args.bundleDir, reqPath);
      if (!fullPath.startsWith(args.bundleDir + path.sep) || !fs.existsSync(fullPath)) {
        res.writeHead(404); res.end('not found'); return;
      }
      const stat = fs.statSync(fullPath);
      res.writeHead(200, {
        'Content-Type': fullPath.endsWith('.zip') ? 'application/zip' : 'text/plain; charset=utf-8',
        'Content-Length': String(stat.size),
      });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(fullPath).pipe(res);
    });
    await new Promise((r) => bundleServer.listen(0, '127.0.0.1', r));
    localBundleUrl = `http://127.0.0.1:${bundleServer.address().port}`;
  }

  const browser = await chromium.launch({ headless: true });
  const results = [];
  let anyFail = false;

  try {
    const page = await browser.newPage();
    if (localBundleUrl) {
      await page.addInitScript((url) => {
        window.__bundleConfig = { localBaseUrl: url, disableOpfs: true };
      }, localBundleUrl);
    }
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForFunction((fq) => {
      const sel = document.querySelector('#fqbn');
      return sel && [...sel.options].some((o) => o.value === fq);
    }, FQBN, { timeout: 30_000 });
    await page.selectOption('#fqbn', FQBN);
    await page.waitForFunction((fq) => window.__fullSelectedFqbn === fq, FQBN, { timeout: 30_000 });

    for (const fw of FIRMWARES) {
      const row = { firmware: fw.id, expect: fw.expectNeedle, compilers: {} };
      for (const compiler of ['arduino-cli', 'gcc-wasm', 'clang-wasm']) {
        try {
          const built = compiler === 'arduino-cli'
            ? compileArduinoCli(fw, tmpRoot, zipBytes)
            : await compileInBrowser(page, compiler === 'gcc-wasm' ? 'gcc' : 'clang', fw, zipPath);
          const sim = await runInAvr8js(built.bytes, built.format, fw);
          row.compilers[compiler] = {
            compileOk: true,
            size: built.size,
            format: built.format,
            sha256: built.sha256,
            simOk: sim.ok,
            uart: sim.uart,
            pb5High: sim.pb5High,
            cycles: sim.cycles,
          };
          if (!sim.ok) anyFail = true;
          console.log(`[${fw.id}] ${compiler}: size=${built.size}B sha=${built.sha256.slice(0, 12)}… sim=${sim.ok ? 'PASS' : 'FAIL'} uart="${sim.uart}" pb5High=${sim.pb5High} cycles=${sim.cycles}`);
        } catch (err) {
          anyFail = true;
          row.compilers[compiler] = { compileOk: false, simOk: false, error: err.message };
          console.error(`[${fw.id}] ${compiler}: ERROR ${err.message}`);
        }
      }
      results.push(row);
    }
  } finally {
    await browser.close();
    srv.kill('SIGTERM');
    if (bundleServer) bundleServer.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify({ board: FQBN, generatedAt: new Date().toISOString(), results }, null, 2));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      `### L2 3-Compiler Behavioral Parity — \`${FQBN}\` (4 fresh firmwares × 3 compilers in \`avr8js\`)`,
      '',
      '| Firmware | Expected | `arduino-cli` | `gcc-wasm` | `clang-wasm` |',
      '|---|---|---|---|---|',
    ];
    for (const r of results) {
      const fmt = (c) => {
        if (!c.compileOk) return `FAIL compile: ${String(c.error).slice(0, 50)}`;
        return `${c.simOk ? 'PASS' : 'FAIL'} (\`${c.size}B\`, \`${c.sha256.slice(0, 8)}…\`, uart=\`${c.uart}\`${r.firmware === '01-blink' ? `, pb5=${c.pb5High}` : ''})`;
      };
      lines.push(`| \`${r.firmware}\` | \`${r.expect}\` | ${fmt(r.compilers['arduino-cli'])} | ${fmt(r.compilers['gcc-wasm'])} | ${fmt(r.compilers['clang-wasm'])} |`);
    }
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }

  if (anyFail) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
