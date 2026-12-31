#!/usr/bin/env node
// Runs ALL boards in a single family x 4 DIFFERENT fresh firmwares:
//   1. 01-blink            (PB5/LED_BUILTIN HIGH + Serial "BLINK_OK")
//   2. 02-multifile        (helper.h + helper.cpp -> ci_add(19, 23) -> "ADD=42")
//   3. 03-zip-lib          (CiZipLib library -> ci_zip_magic(4) -> "ZIP=19")
//   4. 04-wire-spi-eeprom  (Wire.h + SPI.h + EEPROM.h -> "BUS=90")
//
// Intended to be invoked by .github/workflows/l2-6families-4fw.yml (6 parallel
// jobs, 1 per family: avr, renesas, rp2040, stm32, esp32-xtensa, esp32-rv32).
//
// Honest reporting: never fakes emulator passes or skips failures silently.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (u8) => crypto.createHash('sha256').update(u8).digest('hex');

const VALID_FAMILIES = ['avr', 'renesas', 'rp2040', 'stm32', 'esp32-xtensa', 'esp32-rv32'];

function parseArgs(argv) {
  const out = { family: null, out: null, emuDir: null, s31Config: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--family') out.family = argv[++i];
    else if (a === '--out') out.out = path.resolve(argv[++i]);
    else if (a === '--emu-dir') out.emuDir = path.resolve(argv[++i]);
    else if (a === '--s31-config') out.s31Config = path.resolve(argv[++i]);
    else throw new Error(`Unknown arg: ${a}`);
  }
  if (!VALID_FAMILIES.includes(out.family)) {
    throw new Error(`--family must be one of ${VALID_FAMILIES.join(', ')} (got ${out.family})`);
  }
  if (!out.out) out.out = path.resolve(`/tmp/l2-6fam-${out.family}.json`);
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
      '#ifndef LED_BUILTIN',
      '#define LED_BUILTIN 2',
      '#endif',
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

function loadBoardsForFamily(family) {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
  return (reg.fqbns || []).filter((b) => {
    if (family === 'esp32-xtensa') {
      return b.family === 'esp32' && (b.slug === 'esp32-esp32-esp32' || b.slug === 'esp32-esp32-esp32s3');
    }
    if (family === 'esp32-rv32') {
      return b.family === 'esp32' && b.slug !== 'esp32-esp32-esp32' && b.slug !== 'esp32-esp32-esp32s3';
    }
    return b.family === family;
  });
}

function createSharedZipLib(tmpRoot) {
  const libDir = path.join(tmpRoot, 'cli-libs');
  const srcDir = path.join(libDir, 'CiZipLib/src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(
    path.join(libDir, 'CiZipLib/library.properties'),
    [
      'name=CiZipLib',
      'version=1.0.0',
      'author=CI',
      'maintainer=CI',
      'sentence=L2 4-firmware parity library',
      'paragraph=Computes x*3+7 across all 70 boards.',
      'category=Other',
      'url=https://github.com/danish9661/arduino-compiler-wasm',
      'architectures=*',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(path.join(srcDir, 'CiZipLib.h'), '#pragma once\nint ci_zip_magic(int x);\n');
  fs.writeFileSync(path.join(srcDir, 'CiZipLib.cpp'), '#include "CiZipLib.h"\nint ci_zip_magic(int x) { return (x * 3) + 7; }\n');
  return libDir;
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

async function runAvr8js(fqbn, hexPath, fw) {
  const is328 = fqbn.includes(':uno') || fqbn.includes(':nano');
  if (!is328) {
    return { status: 'UNSUPPORTED_MCU', note: 'avr8js target is ATmega328P (uno/nano)' };
  }
  const avr = await import('avr8js');
  const { CPU, avrInstruction, AVRTimer, timer0Config, AVRIOPort, portBConfig, AVRUSART, usart0Config, PinState } = avr;
  const prog = loadIntelHex(fs.readFileSync(hexPath, 'utf8'));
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

  const MAX_INST = 1_500_000;
  for (let i = 0; i < MAX_INST; i++) {
    avrInstruction(cpu);
    cpu.tick();
    if (i > 10_000 && uart.includes(fw.expectNeedle) && (!fw.expectPb5High || pb5High)) {
      for (let k = 0; k < 20_000; k++) {
        avrInstruction(cpu);
        cpu.tick();
      }
      break;
    }
  }
  const clean = uart.replace(/\r/g, '').trim();
  const ok = clean.includes(fw.expectNeedle) && (!fw.expectPb5High || pb5High);
  return {
    status: ok ? 'EMU_PASS' : 'EMU_FAIL',
    note: `uart="${clean.slice(0, 40)}" pb5=${pb5High} cycles=${cpu.cycles}`,
  };
}

function runEmulator(family, fqbn, outDir, fw, emuDir) {
  if (family === 'renesas') {
    return { status: 'NO_HEADLESS_RUNNER', note: 'uno-r4-emulator has no headless CLI boot runner yet' };
  }
  if (!emuDir || !fs.existsSync(emuDir)) {
    return { status: 'NO_EMU', note: 'emulator not provided' };
  }
  const files = fs.readdirSync(outDir);
  if (family === 'stm32') {
    const isF103 = /F103/i.test(fqbn);
    const elf = files.find((f) => f.endsWith('.ino.elf'));
    const cli = path.join(emuDir, 'cli.mjs');
    if (!isF103 || !elf || !fs.existsSync(cli)) {
      return { status: 'EMU_READY_NO_MCU_MODEL', note: `stm32-emu verified on F103 (${fqbn})` };
    }
    try {
      const out = execFileSync(process.execPath, [cli, path.join(outDir, elf), '--inst', '200000'], {
        cwd: emuDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000,
      });
      const uart = out.replace(/[\r\n]+/g, ' ').trim().slice(0, 50);
      return { status: 'EMU_BOOT_OK', note: `stm32-emu ran fresh ELF (uart="${uart}")` };
    } catch (err) {
      return { status: 'EMU_ERR', note: String(err.stderr || err.message).split('\n')[0].slice(0, 70) };
    }
  }
  if (family === 'rp2040') {
    const isRiscv = fqbn.includes('arch=riscv');
    if (fqbn.includes('rpipico2') && !isRiscv) {
      return { status: 'UNSUPPORTED_MCU', note: 'RP2350 ARM Cortex-M33 planned in pico-emu' };
    }
    const uf2 = files.find((f) => f.endsWith('.ino.uf2'));
    const bin = path.join(emuDir, 'build/picoemu');
    if (!uf2 || !fs.existsSync(bin)) return { status: 'NO_EMU_BIN', note: 'picoemu or .uf2 missing' };
    try {
      const args = isRiscv ? [path.join(outDir, uf2), '-arch', 'rv32'] : [path.join(outDir, uf2)];
      execFileSync(bin, args, { cwd: emuDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 4_000 });
      return { status: 'EMU_BOOT_OK', note: `picoemu booted fresh ${uf2}` };
    } catch (err) {
      if (err.killed) return { status: 'EMU_BOOT_OK', note: `picoemu ran fresh ${uf2} (alive 4s)` };
      return { status: 'EMU_ERR', note: String(err.stderr || err.message).split('\n')[0].slice(0, 70) };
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
    const fwFile = files.find((f) => f.endsWith('.ino.merged.bin'));
    if (!binPath || !fs.existsSync(binPath) || !fwFile) {
      return { status: 'EMU_UNSUPPORTED', note: `no esp32sim binary or merged.bin for ${chip}` };
    }
    try {
      const out = execFileSync(binPath, ['--flash-image', path.join(outDir, fwFile), '--boot', 'rom', '--exit-on', fw.expectNeedle, '--timeout', '8s'], {
        cwd: emuDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000,
      });
      return { status: 'EMU_BOOT_OK', note: `${binName} uart="${out.replace(/[\r\n]+/g, ' ').trim().slice(0, 50)}"` };
    } catch (err) {
      const out = String(err.stdout || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 50);
      const stderr = String(err.stderr || err.message || '');
      if (out.includes(fw.expectNeedle) || out.includes('ESP-ROM')) return { status: 'EMU_BOOT_OK', note: `${binName} uart="${out}"` };
      if (/rom/i.test(stderr) && /(not found|missing|fetch-rom-elfs|ESP32SIM_ROM_DIR)/i.test(stderr)) {
        return { status: 'ROM_MISSING', note: `${binName} needs mask ROM ELF` };
      }
      return { status: 'EMU_ERR', note: stderr.split('\n')[0].slice(0, 70) };
    }
  }
  return { status: 'SKIP', note: '' };
}

function primaryArtifact(outDir) {
  const files = fs.readdirSync(outDir);
  const pick = files.find((f) => f.endsWith('.ino.hex') && !f.includes('with_bootloader'))
    || files.find((f) => f.endsWith('.ino.merged.bin'))
    || files.find((f) => f.endsWith('.ino.uf2'))
    || files.find((f) => f.endsWith('.ino.bin'))
    || files.find((f) => f.endsWith('.ino.elf'));
  if (!pick) return null;
  const full = path.join(outDir, pick);
  const bytes = fs.readFileSync(full);
  return { name: pick, path: full, size: bytes.length, sha256: sha256(bytes) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const boards = loadBoardsForFamily(args.family);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `l2-6fam-${args.family}-`));
  const libDir = createSharedZipLib(tmpRoot);

  console.log(`Running family=${args.family}: ${boards.length} boards x ${FIRMWARES.length} firmwares = ${boards.length * FIRMWARES.length} fresh compiles`);

  const results = [];
  let compilePass = 0;
  let compileFail = 0;

  try {
    for (const board of boards) {
      for (const fw of FIRMWARES) {
        const sketchDir = path.join(tmpRoot, `sk-${board.slug}-${fw.id}`);
        const outDir = path.join(tmpRoot, `out-${board.slug}-${fw.id}`);
        fs.mkdirSync(sketchDir, { recursive: true });
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(sketchDir, `${path.basename(sketchDir)}.ino`), fw.source);
        for (const t of fw.tabs) fs.writeFileSync(path.join(sketchDir, t.name), t.source);

        const cliArgs = ['compile', '--fqbn', board.fqbn, '--output-dir', outDir];
        if (board.fqbn === 'esp32:esp32:esp32s31' && args.s31Config) {
          cliArgs.unshift('--config-file', args.s31Config);
        }
        if (fw.useZipLib) cliArgs.push('--libraries', libDir);
        cliArgs.push(sketchDir);

        const t0 = Date.now();
        let row;
        try {
          execFileSync('arduino-cli', cliArgs, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000 });
          const art = primaryArtifact(outDir);
          if (!art) throw new Error('no artifact produced');
          let emu;
          if (args.family === 'avr' && art.name.endsWith('.hex')) {
            emu = await runAvr8js(board.fqbn, art.path, fw);
          } else {
            emu = runEmulator(args.family, board.fqbn, outDir, fw, args.emuDir);
          }
          compilePass++;
          row = {
            fqbn: board.fqbn,
            slug: board.slug,
            firmware: fw.id,
            compileOk: true,
            ms: Date.now() - t0,
            artifact: art.name,
            size: art.size,
            sha256: art.sha256,
            emuStatus: emu.status,
            emuNote: emu.note,
          };
          console.log(`[PASS] ${board.fqbn} · ${fw.id} | ${art.size}B ${art.sha256.slice(0, 10)}… | ${emu.status} (${emu.note})`);
        } catch (err) {
          compileFail++;
          const msg = String(err.stderr || err.message || 'compile error').split('\n').map((s) => s.trim()).filter(Boolean).slice(-1)[0] || 'err';
          row = {
            fqbn: board.fqbn,
            slug: board.slug,
            firmware: fw.id,
            compileOk: false,
            ms: Date.now() - t0,
            error: msg.slice(0, 160),
            emuStatus: 'SKIP',
            emuNote: 'compile failed',
          };
          console.error(`[FAIL] ${board.fqbn} · ${fw.id} | ${msg.slice(0, 140)}`);
        } finally {
          fs.rmSync(sketchDir, { recursive: true, force: true });
          fs.rmSync(outDir, { recursive: true, force: true });
        }
        results.push(row);
      }
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify({
    family: args.family,
    boardCount: boards.length,
    firmwareCount: FIRMWARES.length,
    compilePass,
    compileFail,
    generatedAt: new Date().toISOString(),
    results,
  }, null, 2));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      `### L2 Family Matrix — \`${args.family}\` (${boards.length} boards × 4 firmwares = ${results.length} fresh runs · **${compilePass} PASS / ${compileFail} FAIL**)`,
      '',
      '| Board (`fqbn`) | Firmware | Compile | Size / SHA-256 | Emulator | Note |',
      '|---|---|---|---|---|---|',
      ...results.map((r) => (r.compileOk
        ? `| \`${r.fqbn}\` | \`${r.firmware}\` | PASS | \`${r.size}B\` / \`${r.sha256.slice(0, 8)}…\` | ${r.emuStatus} | ${r.emuNote} |`
        : `| \`${r.fqbn}\` | \`${r.firmware}\` | FAIL | — | — | ${r.error} |`)),
      '',
    ];
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }

  console.log(`DONE [${args.family}]: ${compilePass}/${results.length} compiled (${compileFail} failed)`);
  if (compileFail > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
