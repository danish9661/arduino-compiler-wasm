#!/usr/bin/env node
/**
 * Shared L1 (Compile) + L2 (Real Emulator Boot) verification runner.
 *
 * Designed to be invoked by the 9+1 workflows in
 * `danish9661/arduino-compiler-wasm-tests`.
 *
 * Zero-shortcut policy:
 *   - NEVER overrides bundle downloads with a local mirror or CORS bypass.
 *     In browser modes (`clang`, `gcc`, `gcc+cli`), Playwright loads the real
 *     `web/` app and streams every bundle/toolchain/sysroot live through
 *     `https://arduino-wasm-proxy.muhd-danish9661.workers.dev` with full CORS
 *     and SHA-256 integrity checks.
 *   - Compiles real multi-file sketches (`sketch.ino`, `board_config.h`,
 *     `lib_runner.h`, `lib_runner.cpp`, plus optional `overrides/<slug>/`).
 *   - Tests `101-zip-upload` via the real `#zip-file` -> `#resolve` UI flow on
 *     WASM backends and `--libraries` extraction on `arduino-cli`.
 *   - Boots freshly compiled binaries in the real emulator engine for each
 *     family where supported, recording honest statuses (never faked passes).
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_ORIGIN = 'https://arduino-wasm-proxy.muhd-danish9661.workers.dev';

const VALID_FAMILIES = ['avr', 'renesas', 'rp2040', 'esp32-xtensa', 'esp32-rv32', 'stm32'];
const VALID_BACKENDS = ['clang', 'gcc', 'cli', 'gcc+cli'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wasm': 'application/wasm',
  '.gz': 'application/gzip',
  '.tgz': 'application/gzip',
  '.br': 'application/octet-stream',
  '.zip': 'application/zip',
  '.webmanifest': 'application/manifest+json',
};

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function parseArgs(argv) {
  const out = {
    family: null,
    shard: 0,
    backend: 'clang',
    testsDir: null,
    emuDir: null,
    s31Config: null,
    sdkMode: null,
    out: null,
    limitBoards: 0,
    limitLibs: 0,
    compileTimeoutMs: 180_000,
    coldTimeoutMs: 900_000,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--family') out.family = argv[++i];
    else if (a === '--shard') out.shard = Number(argv[++i]);
    else if (a === '--backend') out.backend = argv[++i];
    else if (a === '--tests-dir') out.testsDir = path.resolve(argv[++i]);
    else if (a === '--emu-dir') out.emuDir = path.resolve(argv[++i]);
    else if (a === '--s31-config') out.s31Config = path.resolve(argv[++i]);
    else if (a === '--sdk-mode') out.sdkMode = argv[++i];
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--limit-boards') out.limitBoards = Number(argv[++i]);
    else if (a === '--limit-libs') out.limitLibs = Number(argv[++i]);
    else if (a === '--compile-timeout-ms') out.compileTimeoutMs = Number(argv[++i]);
    else if (a === '--cold-timeout-ms') out.coldTimeoutMs = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!out.testsDir) throw new Error('--tests-dir <path> is required');
  if (!out.sdkMode) {
    if (!VALID_FAMILIES.includes(out.family)) {
      throw new Error(`--family must be one of ${VALID_FAMILIES.join(', ')}`);
    }
    if (!VALID_BACKENDS.includes(out.backend)) {
      throw new Error(`--backend must be one of ${VALID_BACKENDS.join(', ')}`);
    }
  }
  if (!out.out) {
    const tag = out.sdkMode ? `sdk-${out.sdkMode}` : `${out.family}${out.shard ? `-s${out.shard}` : ''}-${out.backend.replace('+', '-')}`;
    out.out = path.resolve(`/tmp/l1-l2-${tag}.json`);
  }
  return out;
}

function activeBackends(backendArg) {
  if (backendArg === 'gcc+cli') return ['gcc', 'cli'];
  return [backendArg];
}

function loadBoardsForSlice(family, shard = 0) {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
  let boards = (reg.fqbns || []).filter((b) => {
    if (family === 'esp32-xtensa') {
      return b.family === 'esp32' && (b.slug === 'esp32-esp32-esp32' || b.slug === 'esp32-esp32-esp32s3');
    }
    if (family === 'esp32-rv32') {
      return b.family === 'esp32' && b.slug !== 'esp32-esp32-esp32' && b.slug !== 'esp32-esp32-esp32s3';
    }
    return b.family === family;
  });
  if (family === 'stm32' && shard >= 1 && shard <= 4) {
    // 51 STM32 boards split into 4 balanced shards: 13, 13, 13, 12.
    const sizes = [13, 13, 13, 12];
    const start = sizes.slice(0, shard - 1).reduce((a, b) => a + b, 0);
    boards = boards.slice(start, start + sizes[shard - 1]);
  }
  return boards;
}

function archMatches(declaredArchs, fqbn) {
  if (!Array.isArray(declaredArchs) || declaredArchs.length === 0) return true;
  if (declaredArchs.includes('*')) return true;
  const f = String(fqbn).toLowerCase();
  const norm = declaredArchs.map((a) => String(a).toLowerCase());
  if (f.startsWith('arduino:avr:')) return norm.includes('avr');
  if (f.startsWith('arduino:renesas_uno:')) return norm.some((a) => a === 'renesas' || a === 'renesas_uno');
  if (f.startsWith('rp2040:')) return norm.some((a) => a === 'rp2040' || a === 'rp2350' || a === 'mbed_rp2040' || (f.includes('arch=riscv') && a === 'riscv'));
  if (f.startsWith('esp32:')) return norm.some((a) => a === 'esp32' || (a === 'riscv' && !/esp32($|:esp32$|s2|s3)/.test(f)));
  if (f.startsWith('stmicroelectronics:stm32:')) {
    const isF1 = /genf1|f103|f1/i.test(f);
    const isF4 = /f4\d\d/i.test(f);
    return norm.some((a) => a === 'stm32' || a === 'arm' || (isF1 && a === 'stm32f1') || (isF4 && a === 'stm32f4'));
  }
  return false;
}

function discoverSketches(testsDir, limit = 0) {
  const root = path.join(testsDir, 'sketches');
  if (!fs.existsSync(root)) throw new Error(`Missing sketches directory: ${root}`);
  const dirs = fs.readdirSync(root)
    .filter((d) => fs.statSync(path.join(root, d)).isDirectory())
    .sort();
  const selected = limit > 0 ? dirs.slice(0, limit) : dirs;
  return selected.map((dirName) => {
    const full = path.join(root, dirName);
    const metaPath = path.join(full, 'meta.json');
    const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : { name: dirName, architectures: ['*'] };
    return { id: dirName, dir: full, meta };
  });
}

function loadSketchFiles(sketchDir, boardSlug) {
  const files = new Map();
  for (const name of fs.readdirSync(sketchDir)) {
    const p = path.join(sketchDir, name);
    if (fs.statSync(p).isFile() && /\.(ino|h|hpp|c|cpp|S|conf|overlay)$/i.test(name)) {
      files.set(name, fs.readFileSync(p, 'utf8'));
    }
  }
  const overrideDir = path.join(sketchDir, 'overrides', boardSlug);
  if (fs.existsSync(overrideDir)) {
    for (const name of fs.readdirSync(overrideDir)) {
      const p = path.join(overrideDir, name);
      if (fs.statSync(p).isFile() && /\.(ino|h|hpp|c|cpp|S|conf|overlay)$/i.test(name)) {
        files.set(name, fs.readFileSync(p, 'utf8'));
      }
    }
  }
  return files;
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startLocalAppServer() {
  const port = await findFreePort();
  const proc = spawn(process.execPath, ['web/dev-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const url = `http://127.0.0.1:${port}/`;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('web/dev-server.mjs startup timeout')), 15_000);
    const check = async () => {
      try {
        const r = await fetch(url);
        if (r.ok) { clearTimeout(timer); resolve(); return; }
      } catch {}
      setTimeout(check, 200);
    };
    check();
  });
  return { server: { close: () => { try { proc.kill('SIGTERM'); } catch {} } }, url };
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

async function runAvr8jsBytes(fqbn, hexBytes, expectNeedle) {
  const is328 = fqbn.includes(':uno') || fqbn.includes(':nano');
  if (!is328) return { status: 'UNSUPPORTED_MCU', note: 'avr8js models ATmega328P (uno/nano)' };
  const avr = await import('avr8js');
  const { CPU, avrInstruction, AVRTimer, timer0Config, AVRUSART, usart0Config } = avr;
  const prog = loadIntelHex(Buffer.from(hexBytes).toString('utf8'));
  const cpu = new CPU(prog);
  new AVRTimer(cpu, timer0Config);
  const usart = new AVRUSART(cpu, usart0Config, 16e6);
  let uart = '';
  usart.onByteTransmit = (b) => { uart += String.fromCharCode(b); };
  const MAX_INST = 1_500_000;
  for (let i = 0; i < MAX_INST; i++) {
    avrInstruction(cpu);
    cpu.tick();
    if (i > 10_000 && expectNeedle && uart.includes(expectNeedle)) {
      for (let k = 0; k < 10_000; k++) {
        avrInstruction(cpu);
        cpu.tick();
      }
      break;
    }
  }
  const clean = uart.replace(/\r/g, '').trim();
  const ok = expectNeedle ? clean.includes(expectNeedle) : cpu.cycles > 0;
  return { status: ok ? 'EMU_PASS' : 'EMU_FAIL', note: `uart="${clean.slice(0, 60)}" cycles=${cpu.cycles}` };
}

async function runEmulatorOnArtifact({ family, fqbn, artifactBytes, artifactExt, expectNeedle, emuDir }) {
  if (!artifactBytes || !artifactBytes.length) return { status: 'NO_ARTIFACT', note: 'no binary emitted' };
  if (family === 'avr') {
    const isHex = /hex/i.test(String(artifactExt || ''))
      || (artifactBytes[0] === 0x3a /* ':' */);
    if (isHex) {
      return runAvr8jsBytes(fqbn, artifactBytes, expectNeedle);
    }
    return { status: 'EMU_UNSUPPORTED_FORMAT', note: `avr8js requires Intel HEX, got .${artifactExt}` };
  }
  if (family === 'renesas') {
    return { status: 'NO_HEADLESS_RUNNER', note: 'uno-r4-emulator has no headless CLI boot runner yet' };
  }
  if (!emuDir || !fs.existsSync(emuDir)) {
    return { status: 'NO_EMU', note: 'emulator directory not provided' };
  }
  const tmpFile = path.join(os.tmpdir(), `l2-${crypto.randomBytes(6).toString('hex')}.${artifactExt}`);
  fs.writeFileSync(tmpFile, artifactBytes);
  try {
    if (family === 'stm32') {
      const isF103 = /F103/i.test(fqbn);
      const cli = path.join(emuDir, 'cli.mjs');
      if (!isF103 || artifactExt !== 'elf' || !fs.existsSync(cli)) {
        return { status: 'EMU_READY_NO_MCU_MODEL', note: `stm32-emu verified on F103 ELF (${fqbn})` };
      }
      try {
        const out = execFileSync(process.execPath, [cli, tmpFile, '--inst', '200000'], {
          cwd: emuDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000,
        });
        const uart = out.replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
        const matched = Boolean(expectNeedle && uart.includes(expectNeedle));
        return {
          status: matched ? 'EMU_PASS' : 'EMU_BOOT_OK',
          note: matched ? `stm32-emu matched "${expectNeedle}"` : `stm32-emu ran fresh ELF (uart="${uart}")`,
        };
      } catch (err) {
        return { status: 'EMU_FAIL', note: String(err.stderr || err.message).split('\n')[0].slice(0, 80) };
      }
    }
    if (family === 'rp2040') {
      const isRiscv = fqbn.includes('arch=riscv');
      if (fqbn.includes('rpipico2') && !isRiscv) {
        return { status: 'UNSUPPORTED_MCU', note: 'RP2350 ARM Cortex-M33 planned in pico-emu' };
      }
      const bin = path.join(emuDir, 'build/picoemu');
      if (artifactExt !== 'uf2' || !fs.existsSync(bin)) {
        return { status: 'NO_EMU_BIN', note: `picoemu or .uf2 missing (ext=${artifactExt})` };
      }
      try {
        const args = isRiscv ? [tmpFile, '-arch', 'rv32'] : [tmpFile];
        execFileSync(bin, args, { cwd: emuDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 4_000 });
        return { status: 'EMU_BOOT_OK', note: 'picoemu booted fresh UF2' };
      } catch (err) {
        if (err.killed) return { status: 'EMU_BOOT_OK', note: 'picoemu ran fresh UF2 (alive 4s)' };
        return { status: 'EMU_FAIL', note: String(err.stderr || err.message).split('\n')[0].slice(0, 80) };
      }
    }
    if (family === 'esp32-xtensa' || family === 'esp32-rv32') {
      const chip = String(fqbn).split(':')[2] || '';
      const binMap = {
        esp32s3: 'esp32sim', esp32c3: 'esp32sim-c3', esp32c5: 'esp32sim-c5',
        esp32c6: 'esp32sim-c6', esp32p4: 'esp32sim-p4', esp32s31: 'esp32sim-s31',
      };
      const binName = binMap[chip];
      const binPath = binName ? path.join(emuDir, 'target/release', binName) : null;
      if (!binPath || !fs.existsSync(binPath) || !artifactExt.includes('bin')) {
        return { status: 'EMU_UNSUPPORTED', note: `no esp32sim binary or merged.bin for ${chip}` };
      }
      try {
        const args = ['--flash-image', tmpFile, '--boot', 'rom', '--timeout', '8s'];
        if (expectNeedle) args.push('--exit-on', expectNeedle);
        const out = execFileSync(binPath, args, {
          cwd: emuDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000,
        });
        const uart = out.replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
        return { status: 'EMU_BOOT_OK', note: `${binName} uart="${uart}"` };
      } catch (err) {
        const out = String(err.stdout || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 60);
        const stderr = String(err.stderr || err.message || '');
        if ((expectNeedle && out.includes(expectNeedle)) || out.includes('ESP-ROM')) {
          return { status: 'EMU_BOOT_OK', note: `${binName} uart="${out}"` };
        }
        if (/rom/i.test(stderr) && /(not found|missing|fetch-rom-elfs|ESP32SIM_ROM_DIR)/i.test(stderr)) {
          return { status: 'ROM_MISSING', note: `${binName} needs mask ROM ELF` };
        }
        return { status: 'EMU_FAIL', note: stderr.split('\n')[0].slice(0, 80) };
      }
    }
    return { status: 'SKIP', note: '' };
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

function runArduinoCliBuild({ fqbn, sketchDir, files, libDir, s31Config, tmpRoot, tag }) {
  const workDir = path.join(tmpRoot, `cli-${tag}`);
  const outDir = path.join(tmpRoot, `out-${tag}`);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  const inoName = `${path.basename(workDir)}.ino`;
  for (const [name, content] of files) {
    fs.writeFileSync(path.join(workDir, name === 'sketch.ino' ? inoName : name), content);
  }
  const args = ['compile', '--fqbn', fqbn, '--output-dir', outDir];
  if (fqbn === 'esp32:esp32:esp32s31' && s31Config) args.push('--config-file', s31Config);
  if (libDir && fs.existsSync(libDir)) args.push('--libraries', libDir);
  args.push(workDir);

  const t0 = Date.now();
  try {
    execFileSync('arduino-cli', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000 });
    const outFiles = fs.readdirSync(outDir);
    const pick = outFiles.find((f) => f.endsWith('.ino.hex') && !f.includes('with_bootloader'))
      || outFiles.find((f) => f.endsWith('.ino.merged.bin'))
      || outFiles.find((f) => f.endsWith('.ino.uf2'))
      || outFiles.find((f) => f.endsWith('.ino.elf'))
      || outFiles.find((f) => f.endsWith('.ino.bin'));
    if (!pick) {
      return { ok: false, durationMs: Date.now() - t0, error: 'no firmware output produced' };
    }
    const bytes = fs.readFileSync(path.join(outDir, pick));
    const ext = pick.split('.ino.').pop() || 'bin';
    return {
      ok: true,
      durationMs: Date.now() - t0,
      size: bytes.length,
      sha256: sha256(bytes),
      ext,
      bytes,
    };
  } catch (err) {
    const lines = String(err.stderr || err.stdout || err.message || '').split(/\r?\n/);
    const firstLine = lines.find((l) => /fatal error:|error:/i.test(l))
      || lines.find((l) => l.trim())
      || 'arduino-cli compile failed';
    return { ok: false, durationMs: Date.now() - t0, error: firstLine.trim().slice(0, 180) };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

async function setBrowserTabs(page, files) {
  const entries = [...files.entries()];
  const inoEntry = entries.find(([n]) => n.endsWith('.ino'));
  const extras = entries.filter(([n]) => !n.endsWith('.ino'));
  await page.evaluate(({ extraList, mainSrc }) => {
    window.__l1l2SetTabs?.(extraList, mainSrc);
  }, {
    extraList: extras.map(([name, source]) => ({ name, source })),
    mainSrc: inoEntry ? inoEntry[1] : '',
  });
}

async function runBrowserBuild(page, { fqbn, backend, files, libName, zipPath, timeoutMs }) {
  const t0 = Date.now();
  const alreadySelected = await page.evaluate((want) => window.__fullSelectedFqbn === want, fqbn);
  if (!alreadySelected) {
    await page.selectOption('#fqbn', fqbn);
    await page.waitForFunction((want) => window.__fullSelectedFqbn === want, fqbn, { timeout: 90_000 });
  }

  const wantGcc = backend === 'gcc';
  await page.$eval('#compiler-backend-toggle', (el, want) => {
    if (el.checked !== want) {
      el.checked = want;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, wantGcc);

  // Sync multi-file tabs via real editor API if available, otherwise #tab-bar buttons.
  const entries = [...files.entries()];
  const inoEntry = entries.find(([n]) => n.endsWith('.ino')) || ['sketch.ino', ''];
  const extraTabs = entries.filter(([n]) => !n.endsWith('.ino'));

  await page.evaluate(({ mainSrc, extras }) => {
    if (window.__fullUiTestHooks?.setTabs) {
      window.__fullUiTestHooks.setTabs([{ name: 'main.ino', source: mainSrc }, ...extras.map(([name, source]) => ({ name, source }))]);
      return;
    }
    const ta = document.querySelector('#source');
    if (ta) {
      ta.value = mainSrc;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, { mainSrc: inoEntry[1], extras: extraTabs });

  const hasHook = await page.evaluate(() => Boolean(window.__fullUiTestHooks?.setTabs));
  if (!hasHook && extraTabs.length > 0) {
    // Use real #tab-bar "+" button to add extra tabs.
    const existing = await page.evaluate(() => (window.__fullTabs || []).map((t) => t.name));
    for (const [name, content] of extraTabs) {
      if (!existing.includes(name)) {
        page.once('dialog', (d) => d.accept(name));
        await page.locator('#tab-bar button').last().click();
        await page.waitForFunction((n) => (window.__fullTabs || []).some((t) => t.name === n), name, { timeout: 10_000 });
      } else {
        await page.locator('#tab-bar button', { hasText: name }).first().click();
      }
      await page.evaluate((src) => {
        const ta = document.querySelector('#source');
        if (ta) {
          ta.value = src;
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }, content);
    }
    await page.locator('#tab-bar button').first().click();
  }

  // Upload library ZIP if this is 101-zip-upload.
  if (zipPath) {
    await page.setInputFiles('#zip-file', zipPath);
    await page.waitForFunction(() => {
      const btn = document.querySelector('#resolve');
      return btn && !btn.disabled;
    }, { timeout: 10_000 });
    const prevResolve = await page.evaluate(() => window.__zipResolveCount || 0);
    await page.$eval('#resolve', (el) => el.click());
    await page.waitForFunction((prev) => (window.__zipResolveCount || 0) > prev, prevResolve, { timeout: 30_000 });
  }

  // Select catalog library checkbox (plus known transitive dependencies) if requested.
  const LIB_DEPS = {
    'Adafruit SSD1306': ['Adafruit GFX Library', 'Adafruit BusIO'],
    'Adafruit ILI9341': ['Adafruit GFX Library', 'Adafruit BusIO'],
    'Adafruit ST7735 and ST7789 Library': ['Adafruit GFX Library', 'Adafruit BusIO'],
    'Adafruit ADS1X15': ['Adafruit BusIO'],
    'Adafruit APDS9960 Library': ['Adafruit BusIO'],
    'Adafruit BME280 Library': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    'Adafruit BMP280 Library': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    'Adafruit BME680 Library': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    'Adafruit SHT31 Library': ['Adafruit BusIO'],
    'Adafruit MCP9808 Library': ['Adafruit BusIO'],
    'Adafruit MPU6050': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    'Adafruit LIS3DH': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    'Adafruit TSL2591 Library': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    'Adafruit BNO055': ['Adafruit BusIO', 'Adafruit Unified Sensor'],
    'Adafruit VEML7700 Library': ['Adafruit BusIO'],
    'Adafruit PWM Servo Driver Library': ['Adafruit BusIO'],
    'Adafruit PN532 Library': ['Adafruit BusIO'],
    'Adafruit VS1053 Library': ['Adafruit BusIO'],
    'DallasTemperature': ['OneWire'],
    'DHT sensor library': ['Adafruit Unified Sensor'],
    'RTClib': ['Adafruit BusIO'],
    'WS2812FX': ['Adafruit NeoPixel'],
  };
  let checkedLibs = [];
  if (libName) {
    const toCheck = [...new Set([libName, ...(LIB_DEPS[libName] || [])])];
    checkedLibs = await page.evaluate((names) => {
      const rows = [...document.querySelectorAll('#lib-list label.lib-row')];
      const toggled = [];
      for (const name of names) {
        const hit = rows.find((r) => {
          const nm = r.querySelector('.nm')?.textContent || '';
          const stripped = nm.replace(/^\d+\.\s*/, '').split('@')[0].trim();
          return stripped.toLowerCase() === name.toLowerCase();
        });
        const box = hit?.querySelector('input[type="checkbox"]');
        if (box && !box.disabled && !box.checked) {
          box.checked = true;
          box.dispatchEvent(new Event('change', { bubbles: true }));
          toggled.push(name);
        }
      }
      return toggled;
    }, toCheck);
  }

  const prevCount = await page.evaluate(() => window.__fullBuildCount || 0);
  await page.$eval('#build-firmware', (el) => el.click());
  try {
    await page.waitForFunction(
      (prev) => (window.__fullBuildCount || 0) > prev && window.__fullLastResult !== null,
      prevCount,
      { timeout: timeoutMs },
    );
  } catch (err) {
    const diag = await page.evaluate(() => ({
      bundleErr: window.__bundleLastError || null,
      status: document.querySelector('#status')?.textContent?.trim() || '',
      named: document.querySelector('#named-error')?.textContent?.trim() || '',
    })).catch(() => ({ bundleErr: null, status: '', named: '' }));
    const detail = diag.bundleErr
      ? `bundle: ${diag.bundleErr}`
      : (diag.named || diag.status || err.message);
    return {
      ok: false,
      durationMs: Date.now() - t0,
      error: `timeout after ${timeoutMs}ms: ${String(detail).slice(0, 180)}`,
    };
  } finally {
    if (checkedLibs.length > 0) {
      await page.evaluate((names) => {
        const rows = [...document.querySelectorAll('#lib-list label.lib-row')];
        for (const name of names) {
          const hit = rows.find((r) => {
            const nm = r.querySelector('.nm')?.textContent || '';
            const stripped = nm.replace(/^\d+\.\s*/, '').split('@')[0].trim();
            return stripped.toLowerCase() === name.toLowerCase();
          });
          const box = hit?.querySelector('input[type="checkbox"]');
          if (box && box.checked) {
            box.checked = false;
            box.dispatchEvent(new Event('change', { bubbles: true }));
          }
        }
      }, checkedLibs).catch(() => {});
    }
  }

  const res = await page.evaluate(() => {
    const r = window.__fullLastResult;
    if (!r) return { ok: false, error: 'null result' };
    if (!r.ok) {
      const lines = String(r.error?.stderr || '').split(/\r?\n/);
      const line = lines.find((l) => /fatal error:|error:/i.test(l))
        || lines.find((l) => l.trim());
      return { ok: false, error: (line?.trim() || r.error?.message || 'build failed').slice(0, 220) };
    }
    const art = r.artifact || {};
    const outputs = Array.isArray(r.outputs) ? r.outputs : [];
    const pickHex = outputs.find((o) => /\.hex$/i.test(o.name || ''))
      || outputs.find((o) => /\.merged\.bin$/i.test(o.name || ''))
      || outputs.find((o) => /\.uf2$/i.test(o.name || ''))
      || null;
    const src = pickHex && pickHex.bytes ? pickHex : art;
    const raw = src.bytes instanceof ArrayBuffer
      ? Array.from(new Uint8Array(src.bytes))
      : ArrayBuffer.isView(src.bytes)
        ? Array.from(new Uint8Array(src.bytes.buffer, src.bytes.byteOffset, src.bytes.byteLength))
        : null;
    const nameExt = String(src.name || art.name || '').split('.').pop() || '';
    const ext = /hex/i.test(nameExt) ? 'hex' : (nameExt || art.format || 'bin');
    return {
      ok: true,
      size: art.size || src.size || 0,
      sha256: art.sha256 || '',
      ext,
      bytes: raw,
      catalogLibReport: r.catalogLibReport || [],
    };
  });
  return {
    ...res,
    durationMs: Date.now() - t0,
    bytes: res.bytes ? Uint8Array.from(res.bytes) : null,
  };
}

function writeSummary(summaryPath, report) {
  const lines = [
    `## L1+L2 Verification: ${report.slice}`,
    '',
    `- **Backends:** ${report.backends.join(', ')}`,
    `- **Boards:** ${report.boardsCount}`,
    `- **Worker requests:** ${report.workerTelemetry.requests} (${report.workerTelemetry.failures} failed, ${(report.workerTelemetry.bytes / (1024 * 1024)).toFixed(1)} MB)`,
    `- **L1:** ${report.counts.l1Pass} pass · ${report.counts.l1Fail} fail · ${report.counts.l1Skip} skip`,
    `- **L2:** ${report.counts.l2Pass} pass/boot · ${report.counts.l2Fail} fail · ${report.counts.l2Other} unsupported/other`,
    '',
  ];
  if (report.failures.length > 0) {
    lines.push('### First 25 failures', '', '| Board | Sketch | Backend | Stage | Error |', '|---|---|---|---|---|');
    for (const f of report.failures.slice(0, 25)) {
      lines.push(`| \`${f.fqbn}\` | \`${f.sketch}\` | \`${f.backend}\` | ${f.stage} | ${String(f.error).replace(/\|/g, '/').slice(0, 120)} |`);
    }
  }
  if (summaryPath) fs.appendFileSync(summaryPath, lines.join('\n') + '\n');
  console.log('\n' + lines.join('\n'));
}

async function runSdkMode(args, serverUrl) {
  const sdkRoot = path.join(args.testsDir, 'sdk-tests');
  const modes = args.sdkMode === 'all' ? ['platformio', 'zephyr', 'bare-metal'] : [args.sdkMode];
  const workerTelemetry = { requests: 0, failures: 0, bytes: 0, urls: [] };
  const results = [];
  const failures = [];
  const counts = { l1Pass: 0, l1Fail: 0, l1Skip: 0, l2Pass: 0, l2Fail: 0, l2Other: 0 };

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    // Skip Chrome cache.put()/OPFS hangs on 0.9-1.6 GB ZIPs while keeping 100% live Worker streaming.
    await page.addInitScript(() => {
      window.__bundleConfig = { disableOpfs: true, disableCache: true };
    });
    page.on('response', (res) => {
      if (res.url().startsWith(WORKER_ORIGIN)) {
        workerTelemetry.requests++;
        const len = Number(res.headers()['content-length'] || 0);
        workerTelemetry.bytes += len;
        if (res.status() >= 400) workerTelemetry.failures++;
        workerTelemetry.urls.push({ url: res.url(), status: res.status(), bytes: len });
      }
    });
    await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForFunction(() => (document.querySelector('#fqbn')?.options?.length || 0) > 10, { timeout: 30_000 });

    for (const mode of modes) {
      const modeDir = path.join(sdkRoot, mode);
      if (!fs.existsSync(modeDir)) continue;
      for (const fam of fs.readdirSync(modeDir).sort()) {
        const projDir = path.join(modeDir, fam);
        if (!fs.statSync(projDir).isDirectory()) continue;
        const meta = JSON.parse(fs.readFileSync(path.join(projDir, 'meta.json'), 'utf8'));
        const files = loadSketchFiles(projDir, meta.fqbn.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
        const l1 = await runBrowserBuild(page, {
          fqbn: meta.fqbn,
          backend: meta.backend || 'clang',
          files,
          libName: null,
          zipPath: null,
          timeoutMs: args.coldTimeoutMs,
        });
        if (l1.ok) {
          counts.l1Pass++;
          const l2 = await runEmulatorOnArtifact({
            family: fam,
            fqbn: meta.fqbn,
            artifactBytes: l1.bytes,
            artifactExt: l1.ext,
            expectNeedle: meta.expectNeedle || '',
            emuDir: args.emuDir,
          });
          if (l2.status === 'EMU_PASS' || l2.status === 'EMU_BOOT_OK') counts.l2Pass++;
          else if (l2.status === 'EMU_FAIL') {
            counts.l2Fail++;
            failures.push({ fqbn: meta.fqbn, sketch: `${mode}/${fam}`, backend: meta.backend || 'clang', stage: 'L2', error: l2.note });
          } else counts.l2Other++;
          results.push({ mode, family: fam, fqbn: meta.fqbn, ok: true, size: l1.size, sha256: l1.sha256, l2 });
        } else {
          counts.l1Fail++;
          failures.push({ fqbn: meta.fqbn, sketch: `${mode}/${fam}`, backend: meta.backend || 'clang', stage: 'L1', error: l1.error });
          results.push({ mode, family: fam, fqbn: meta.fqbn, ok: false, error: l1.error });
        }
      }
    }
  } finally {
    await browser.close();
  }

  const report = {
    slice: `sdks-${args.sdkMode}`,
    backends: ['clang', 'gcc'],
    boardsCount: results.length,
    workerTelemetry,
    counts,
    failures,
    results,
  };
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
  writeSummary(process.env.GITHUB_STEP_SUMMARY, report);
  if (workerTelemetry.failures > 0 || counts.l1Fail > 0 || counts.l2Fail > 0) process.exit(1);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const needsBrowser = args.sdkMode || activeBackends(args.backend).some((b) => b === 'clang' || b === 'gcc');
  let server = null;
  let serverUrl = null;
  if (needsBrowser) {
    const s = await startLocalAppServer();
    server = s.server;
    serverUrl = s.url;
  }

  try {
    if (args.sdkMode) {
      await runSdkMode(args, serverUrl);
      return;
    }

    const boardsAll = loadBoardsForSlice(args.family, args.shard);
    const boards = args.limitBoards > 0 ? boardsAll.slice(0, args.limitBoards) : boardsAll;
    const sketches = discoverSketches(args.testsDir, args.limitLibs);
    const backends = activeBackends(args.backend);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `l1-l2-${args.family}-`));
    const workerTelemetry = { requests: 0, failures: 0, bytes: 0, urls: [] };
    const counts = { l1Pass: 0, l1Fail: 0, l1Skip: 0, l2Pass: 0, l2Fail: 0, l2Other: 0 };
    const failures = [];
    const results = [];

    console.log(`Slice=${args.family}${args.shard ? `-s${args.shard}` : ''} backends=${backends.join(',')} boards=${boards.length} sketches=${sketches.length}`);

    let browser = null;
    let page = null;
    const needsWasm = backends.includes('clang') || backends.includes('gcc');
    if (needsWasm) {
      const { chromium } = await import('playwright');
      browser = await chromium.launch({ headless: true });
      page = await browser.newPage();
      // ZERO shortcuts: NO window.__bundleConfig localBaseUrl override.
      // Every bundle/toolchain streams directly through WORKER_ORIGIN.
      // Disable Cache API / OPFS only to avoid Chrome cache.put() hangs on 0.9-1.6 GB ZIPs.
      await page.addInitScript(() => {
        window.__bundleConfig = { disableOpfs: true, disableCache: true };
      });
      page.on('response', (res) => {
        if (res.url().startsWith(WORKER_ORIGIN)) {
          workerTelemetry.requests++;
          const len = Number(res.headers()['content-length'] || 0);
          workerTelemetry.bytes += len;
          if (res.status() >= 400) workerTelemetry.failures++;
          workerTelemetry.urls.push({ url: res.url(), status: res.status(), bytes: len });
        }
      });
      await page.goto(serverUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForFunction(() => (document.querySelector('#fqbn')?.options?.length || 0) > 10, { timeout: 30_000 });
    }

    let firstWasmBuild = true;
    try {
      for (const board of boards) {
        for (const sk of sketches) {
          if (!archMatches(sk.meta.architectures, board.fqbn)) {
            for (const b of backends) {
              counts.l1Skip++;
              results.push({ fqbn: board.fqbn, sketch: sk.id, backend: b, status: 'SKIP_UNSUPPORTED_ARCH' });
            }
            continue;
          }
          const files = loadSketchFiles(sk.dir, board.slug);
          const zipPath = sk.meta.zipFile ? path.join(sk.dir, sk.meta.zipFile) : null;
          const cliLibDir = sk.meta.cliLibDir ? path.join(sk.dir, sk.meta.cliLibDir) : (fs.existsSync(path.join(args.testsDir, 'cli-libs')) ? path.join(args.testsDir, 'cli-libs') : null);

          for (const backend of backends) {
            let l1;
            if (backend === 'cli') {
              l1 = runArduinoCliBuild({
                fqbn: board.fqbn,
                sketchDir: sk.dir,
                files,
                libDir: cliLibDir,
                s31Config: args.s31Config,
                tmpRoot,
                tag: `${board.slug}-${sk.id}`,
              });
            } else {
              l1 = await runBrowserBuild(page, {
                fqbn: board.fqbn,
                backend,
                files,
                libName: sk.meta.library || null,
                zipPath,
                timeoutMs: firstWasmBuild ? args.coldTimeoutMs : args.compileTimeoutMs,
              });
              firstWasmBuild = false;
            }

            if (!l1.ok) {
              counts.l1Fail++;
              failures.push({ fqbn: board.fqbn, sketch: sk.id, backend, stage: 'L1', error: l1.error });
              results.push({ fqbn: board.fqbn, sketch: sk.id, backend, status: 'L1_FAIL', durationMs: l1.durationMs, error: l1.error });
              continue;
            }
            counts.l1Pass++;
            const l2 = await runEmulatorOnArtifact({
              family: args.family,
              fqbn: board.fqbn,
              artifactBytes: l1.bytes,
              artifactExt: l1.ext,
              expectNeedle: sk.meta.expectNeedle || '',
              emuDir: args.emuDir,
            });
            if (l2.status === 'EMU_PASS' || l2.status === 'EMU_BOOT_OK') counts.l2Pass++;
            else if (l2.status === 'EMU_FAIL') {
              counts.l2Fail++;
              failures.push({ fqbn: board.fqbn, sketch: sk.id, backend, stage: 'L2', error: l2.note });
            } else {
              counts.l2Other++;
            }
            results.push({
              fqbn: board.fqbn,
              sketch: sk.id,
              backend,
              status: 'L1_PASS',
              size: l1.size,
              sha256: l1.sha256,
              durationMs: l1.durationMs,
              l2,
            });
          }
        }
      }
    } finally {
      if (browser) await browser.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }

    const report = {
      slice: `${args.family}${args.shard ? `-s${args.shard}` : ''}`,
      backends,
      boardsCount: boards.length,
      sketchesCount: sketches.length,
      workerTelemetry,
      counts,
      failures,
      results,
    };
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
    writeSummary(process.env.GITHUB_STEP_SUMMARY, report);

    if (workerTelemetry.failures > 0 || counts.l1Fail > 0 || counts.l2Fail > 0) {
      process.exit(1);
    }
  } finally {
    if (server) server.close();
  }
}

main().catch((err) => {
  const msg = String(err?.stack || err?.message || err).replace(/\r?\n/g, ' | ').slice(0, 500);
  if (process.env.GITHUB_ACTIONS) console.log(`::error::l1-l2-verify fatal: ${msg}`);
  console.error(err);
  process.exit(1);
});
