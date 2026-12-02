// REAL offline L2 execution adapter (no frontend repo required).
//
// The "runner" is the emulator binary/module itself, driven directly on a real
// artifact produced by the browser compiler. This is deliberately NOT a
// test-only reimplementation of a verdict: `runInEngine` writes the actual
// process stdout/stderr as serial.txt/emulator.log, derives telemetry.json
// from measured emulator output, and sets needles.json true ONLY when the
// exact token from eval/fixtures/needles.json is present in captured serial.
//
// Supported runners (all local, offline, no token, no hardware):
//   avr/uno          -> avr8js 0.21.0 (eval/adapters-avr/engine.mjs)
//   rp2040/pico      -> native picoemu, -arch m0+
//   rp2040/pico2     -> native picoemu, -arch m33
//   esp32/c3, c6     -> esp-emu --chip esp32c3|esp32c6
//   stm32/bluepill   -> local stm32f1-emu JS/WASM core with real UART + ADC inject
// Unsupported boards throw EngineUnavailable with a named reason: verdicts
// stay "blocked" for classic Xtensa, S3, F411 QEMU mismatch, etc.
// No L3, no ready claim.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const NEEDLES_FILE = path.join(ROOT, 'eval/fixtures/needles.json');
const FIXTURE = JSON.parse(fs.readFileSync(NEEDLES_FILE, 'utf8'));
const VALID = new Set(FIXTURE.quotedTokens ?? []);

const PICOEMU = '/home/danish1075/Documents/rp2350/Pico-emu/picoemu';
const F1_DIR = '/home/danish1075/Documents/stm32 emu blue pill';
const F1_EMU = path.join(F1_DIR, 'pkg/stm32f1.js');
const F1_WASM = path.join(F1_DIR, 'pkg/stm32_bluepill_wasm_bg.wasm');
const AVR_OBJCOPY = '/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7/bin/avr-objcopy';
const AVR_ADAPTER = path.join(HERE, '..', 'adapters-avr', 'engine.mjs');
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const AVR = await import(pathToFileURL(AVR_ADAPTER).href);

export const RUNNERS = Object.freeze({
  'avr/uno': 'avr8js',
  'rp2040/pico': 'picoemu(m0+)',
  'rp2040/pico2': 'picoemu(m33)',
  'esp32/c3': 'esp-emu(esp32c3)',
  'esp32/c6': 'esp-emu(esp32c6)',
  'stm32/bluepill': 'stm32f1-emu(JS/WASM)',
});
const espEmuPresent = spawnSync('esp-emu', ['--version'], { encoding: 'utf8' }).status === 0;
export const ADAPTER_PRESENT = !!AVR.ADAPTER_PRESENT || fs.existsSync(PICOEMU)
  || espEmuPresent || fs.existsSync(F1_EMU);
export const ENGINE_INFO = Object.freeze({
  picoemu: fs.existsSync(PICOEMU) ? PICOEMU : null,
  espEmu: espEmuPresent,
  avr8js: AVR.ENGINE_INFO ?? null,
  stm32f1: fs.existsSync(F1_EMU) ? F1_DIR : null,
});

export class EngineUnavailable extends Error {
  constructor(msg) { super(msg); this.name = 'EngineUnavailable'; }
}

function boardKey(family, board) {
  const b = String(board ?? '');
  if (family === 'rp2040') return b.includes('pico2') ? 'rp2040/pico2' : (b.includes('pico') ? 'rp2040/pico' : null);
  if (family === 'esp32') {
    if (b.includes('c3')) return 'esp32/c3';
    if (b.includes('c6')) return 'esp32/c6';
    return null; // classic Xtensa and S3 have no offline runner
  }
  if (family === 'avr' && b === 'uno') return 'avr/uno';
  // STM32 F411 stays blocked: no faithful offline engine for the exact FQBN.
  // The Blue Pill F103C8 has a real local JS/WASM core with UART + ADC inject.
  if (family === 'stm32' && b === 'bluepill') return 'stm32/bluepill';
  return null;
}

function writeEvidence(workDir, { serial, stderr, meta, needles }) {
  const ev = path.join(workDir, 'evidence');
  fs.mkdirSync(ev, { recursive: true });
  fs.writeFileSync(path.join(ev, 'serial.txt'), serial);
  fs.writeFileSync(path.join(ev, 'emulator.log'), stderr);
  fs.writeFileSync(path.join(ev, 'telemetry.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(ev, 'needles.json'), JSON.stringify(needles, null, 2) + '\n');
  return ev;
}

function needlesFrom(serial) {
  const out = {};
  for (const token of VALID) out[token] = serial.includes(token);
  return out;
}

function copyArtifact(artifactPath, workDir) {
  const dest = path.join(workDir, path.basename(artifactPath));
  if (path.resolve(dest) !== path.resolve(artifactPath)) fs.copyFileSync(artifactPath, dest);
  return dest;
}

/** Run one real artifact in a real emulator and return harness-shaped evidence. */
export async function runInEngine({ artifactPath, family, board, sketch, mode, workDir }) {
  if (!artifactPath || !workDir) throw new EngineUnavailable('artifactPath and workDir are required');
  fs.mkdirSync(workDir, { recursive: true });
  const key = boardKey(family, board);
  // Refuse unsupported boards before touching the artifact: a missing file on
  // an unsupported board must still name the engine gap, not throw ENOENT.
  if (!RUNNERS[key]) {
    throw new EngineUnavailable(`no real offline runner for ${family}/${board} — no L2 verdict is claimed`);
  }
  let before;
  try { before = sha(artifactPath); }
  catch (e) { throw new EngineUnavailable(`artifact unreadable: ${e.message}`); }

  if (key === 'avr/uno') {
    // avr8js loads Intel HEX. Derive it from the browser ELF with the pinned
    // installed avr-objcopy when the app download did not include one.
    const hex = artifactPath.replace(/\.elf$/i, '.hex');
    if (!fs.existsSync(hex)) {
      const r = spawnSync(AVR_OBJCOPY, ['-O', 'ihex', artifactPath, hex], { encoding: 'utf8' });
      if (r.status !== 0) throw new EngineUnavailable(`avr-objcopy failed: ${String(r.stderr ?? '').slice(0, 300)}`);
    }
    const res = await AVR.runInEngine({ artifactPath, family, board, sketch, mode, workDir });
    return { ...res, toolchain: 'browser clang.wasm/lld + avr8js', runner: 'avr8js' };
  }

  if (key === 'rp2040/pico' || key === 'rp2040/pico2') {
    if (!fs.existsSync(PICOEMU)) throw new EngineUnavailable('picoemu runner not installed');
    const arch = key.endsWith('pico2') ? 'm33' : 'm0+';
    const r = spawnSync(PICOEMU, [artifactPath, '-clock', '125', '-max-steps', '10000000', '-arch', arch], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000,
    });
    if (r.error) throw new EngineUnavailable(`picoemu failed: ${r.error.message}`);
    const after = sha(artifactPath);
    if (after !== before) throw new EngineUnavailable(`firmware mutated during picoemu run: ${before} -> ${after}`);
    const serial = String(r.stdout ?? '');
    const ev = writeEvidence(workDir, {
      serial, stderr: String(r.stderr ?? ''),
      meta: { kind: 'simulator execution (native picoemu, not hardware)', runner: PICOEMU,
        runnerSha256: sha(PICOEMU), arch, clockMHz: 125, maxSteps: 10000000,
        exitCode: r.status, firmwareSha256Before: before, firmwareSha256After: after },
      needles: needlesFrom(serial),
    });
    return { artifactPath: copyArtifact(artifactPath, workDir), evidenceDir: ev,
      toolchain: 'browser clang.wasm/lld', runner: `picoemu(${arch})` };
  }

  if (key === 'esp32/c3' || key === 'esp32/c6') {
    const short = key.slice('esp32/'.length);
    const chip = short.startsWith('esp32') ? short : `esp32${short}`;
    const r = spawnSync('esp-emu', ['--chip', chip, '--firmware', artifactPath,
      '--timeout', '10s', '--exit-on', 'M0_ESP32_CANARY', '--log-color', 'never'], {
      encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 60000,
      env: { ...process.env, RUST_LOG: 'info', NO_COLOR: '1' },
    });
    if (r.error) throw new EngineUnavailable(`esp-emu failed: ${r.error.message}`);
    const after = sha(artifactPath);
    if (after !== before) throw new EngineUnavailable(`firmware mutated during esp-emu run: ${before} -> ${after}`);
    const serial = String(r.stdout ?? '');
    const log = String(r.stderr ?? '');
    const bytes = log.match(/\[INFO\s+esp_emu\] Loaded firmware: (\d+) bytes/);
    const ev = writeEvidence(workDir, {
      serial, stderr: log,
      meta: { kind: 'simulator execution (esp-emu, not hardware)', runner: 'esp-emu',
        runnerVersion: (spawnSync('esp-emu', ['--version'], { encoding: 'utf8' }).stdout || '').trim(),
        chip, firmwareBytes: bytes ? Number(bytes[1]) : null, exitCode: r.status,
        firmwareSha256Before: before, firmwareSha256After: after },
      needles: needlesFrom(serial),
    });
    return { artifactPath: copyArtifact(artifactPath, workDir), evidenceDir: ev,
      toolchain: 'browser clang.wasm/lld', runner: `esp-emu(${chip})` };
  }

  if (key === 'stm32/bluepill') {
    if (!fs.existsSync(F1_EMU) || !fs.existsSync(F1_WASM)) {
      throw new EngineUnavailable('stm32f1-emu runner not installed');
    }
    const { STM32F1 } = await import(pathToFileURL(F1_EMU).href);
    // Host-injected analogue value: A0 (ADC channel 0) held at 1650 mV for
    // BOTH the GCC reference and the browser candidate. The sketch prints the
    // converted value under the seeded F1ADC_VAL: needle.
    const channel = 0, injectedMv = 1650, instructions = 120_000_000;
    let mcu = null, serial = '', log = '';
    try {
      mcu = await STM32F1.fromELF(fs.readFileSync(artifactPath));
      for (const port of ['usart1', 'usart2']) {
        if (mcu[port]) mcu[port].onData = (byte) => { serial += String.fromCharCode(byte); };
      }
      mcu.adc1.setVoltage(channel, injectedMv);
      const res = await mcu.execute(instructions);
      log = JSON.stringify(res);
    } catch (e) {
      throw new EngineUnavailable(`stm32f1-emu failed: ${e.message}`);
    } finally {
      try { mcu?.close(); } catch { /* emulator already stopped */ }
    }
    const after = sha(artifactPath);
    if (after !== before) throw new EngineUnavailable(`firmware mutated during stm32f1-emu run: ${before} -> ${after}`);
    const ev = writeEvidence(workDir, {
      serial, stderr: log,
      meta: { kind: 'simulator execution (local stm32f1-emu JS/WASM, not hardware)',
        runner: F1_EMU,
        runnerSha256: `${sha(F1_EMU)}:${sha(F1_WASM)}`,
        chip: 'STM32F103C8', adcChannel: channel, injectedMv, instructions,
        exitCode: 0, firmwareSha256Before: before, firmwareSha256After: after },
      needles: needlesFrom(serial),
    });
    return { artifactPath: copyArtifact(artifactPath, workDir), evidenceDir: ev,
      toolchain: 'browser clang.wasm/lld + stm32f1-emu', runner: 'stm32f1-emu(JS/WASM)' };
  }

  throw new EngineUnavailable(`no real offline runner for ${family}/${board} — no L2 verdict is claimed`);
}
