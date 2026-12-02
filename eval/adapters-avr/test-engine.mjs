#!/usr/bin/env node
// Deterministic test for the REAL offline AVR engine adapter (no fakes).
// Run: node eval/adapters/test-engine.mjs
//
// Every assertion is backed by a real arduino-cli-built AVR Uno artifact
// executed in the locally installed avr8js emulator. No serial text, needle,
// telemetry value or verdict is synthesised here.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ADAPTER_PRESENT, ENGINE_INFO, EngineUnavailable,
  findHexFor, parseIntelHex, runInEngine,
} from './engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..'); // eval/
const ARTIFACT = path.join(ROOT, 'm0/avr/build/sketch-wide/nolto/sketch-wide.ino.elf');
const CLI = '/home/danish1075/bin/arduino-cli';
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

let total = 0, failed = 0;
function check(name, cond, detail = '') {
  total++;
  if (cond) console.log(`PASS  ${name}${detail ? '  ' + detail : ''}`);
  else { failed++; console.error(`FAIL  ${name}${detail ? '  ' + detail : ''}`); }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir ? os.tmpdir() : '/tmp', 'avr-engine-test-'));

try {
  // ---- engine discovery ----------------------------------------------------
  check('offline avr8js emulator is present', ADAPTER_PRESENT === true,
    ENGINE_INFO ? `${ENGINE_INFO.name}@${ENGINE_INFO.version}` : 'none');
  check('emulator module resolves on local disk', !!ENGINE_INFO?.path && fs.existsSync(ENGINE_INFO.path),
    ENGINE_INFO?.path || '');
  check('real GCC-built AVR Uno ELF exists', fs.existsSync(ARTIFACT), path.relative(ROOT, ARTIFACT));

  const hexPath = findHexFor(ARTIFACT);
  check('sibling Intel HEX located from ELF', fs.existsSync(hexPath), path.basename(hexPath));
  const parsed = parseIntelHex(fs.readFileSync(hexPath, 'utf8'));
  check('Intel HEX parses into AVR program words', parsed.records > 0 && parsed.nonzeroWords > 1000,
    `${parsed.records} records, ${parsed.nonzeroWords} nonzero words`);

  const elfSha = sha(ARTIFACT);
  const hexSha = sha(hexPath);

  // ---- two independent real executions ------------------------------------
  const runs = [];
  for (const label of ['run-a', 'run-b']) {
    const workDir = path.join(tmp, label);
    const res = await runInEngine({
      artifactPath: ARTIFACT,
      family: 'avr', board: 'uno', sketch: 'string-heap', mode: 'browser', workDir,
    });
    runs.push({
      res,
      serial: fs.readFileSync(res.serialPath, 'utf8'),
      telemetry: JSON.parse(fs.readFileSync(res.telemetryPath, 'utf8')),
      needles: JSON.parse(fs.readFileSync(res.needlesPath, 'utf8')),
    });
  }
  const a = runs[0], b = runs[1];

  check('adapter copied the real artifact into workDir',
    fs.existsSync(a.res.artifactPath) && sha(a.res.artifactPath) === elfSha);
  check('serial.txt is real emulator output (canary line)',
    a.serial.includes('AVR-M0-WIDE'), JSON.stringify(a.serial.slice(0, 20)));
  check('serial.txt contains real F()/sprintf_P/PROGMEM/String output',
    a.serial.includes('SPRINTF_P=P:1') && a.serial.includes('TABLE=AVR-WIDE') && a.serial.includes('STR:1'));
  check('firmware ELF sha256 unchanged by execution',
    a.telemetry.firmware.sha256Before === elfSha && a.telemetry.firmware.sha256After === elfSha,
    elfSha.slice(0, 16));
  check('firmware HEX sha256 unchanged by execution',
    a.telemetry.firmware.hexSha256 === hexSha, hexSha.slice(0, 16));
  check('telemetry records real emulator + version',
    a.telemetry.emulator.name === 'avr8js' && a.telemetry.emulator.version === ENGINE_INFO.version);
  check('telemetry byte count matches captured serial',
    a.telemetry.uart.bytesTransmitted === Buffer.byteLength(a.serial, 'latin1'),
    `${a.telemetry.uart.bytesTransmitted} bytes`);
  check('telemetry reports real 16 MHz AVR UART baud', a.telemetry.uart.baud === 9615,
    `${a.telemetry.uart.baud} baud`);
  // This firmware prints PROGMEM/String results but never writes D13, so zero
  // transitions is the truthful reading; the blink canary below does toggle it.
  check('telemetry truthfully reports D13 transitions for a non-blink sketch',
    a.telemetry.gpio.ledTransitions === 0, `${a.telemetry.gpio.ledTransitions} toggles`);
  check('simulated cycle budget is respected',
    a.telemetry.cycles >= 8_000_000 && a.telemetry.cycles < 8_500_000,
    `${a.telemetry.cycles} cycles / ${a.telemetry.simulatedMs} ms`);
  check('needles.json contains only fixture vocabulary (avr/string-heap => empty)',
    JSON.stringify(a.needles) === '{}');
  check('needles.json values are booleans only',
    Object.values(a.needles).every(v => typeof v === 'boolean'));
  check('two runs produce byte-identical serial.txt', a.serial === b.serial);
  check('two runs produce identical cycle/PC telemetry',
    a.telemetry.cycles === b.telemetry.cycles && a.telemetry.pc === b.telemetry.pc,
    `${a.telemetry.cycles} cycles, pc=${a.telemetry.pc}`);

  // ---- refusal paths -------------------------------------------------------
  let refused = false;
  try {
    await runInEngine({ artifactPath: ARTIFACT, family: 'rp2040', board: 'pico',
      sketch: 'blink', mode: 'browser', workDir: path.join(tmp, 'wrong-family') });
  } catch (e) { refused = e instanceof EngineUnavailable; }
  check('adapter refuses non-AVR families instead of faking evidence', refused);

  // ---- drive through the real eval/run.mjs harness path --------------------
  if (fs.existsSync(CLI)) {
    const work = path.join(tmp, 'harness');
    const r = spawnSync(process.execPath, [
      path.join(ROOT, 'run.mjs'), '--family', 'avr', '--board', 'uno',
      '--sketch', 'blink', '--mode', 'browser', '--work', work,
    ], {
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, OPENHW_ENGINE_ADAPTER: fileURLToPath(new URL('./engine.mjs', import.meta.url)) },
    });
    const reportPath = path.join(ROOT, 'report', 'avr', 'uno.json');
    const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : null;
    const evidenceDir = path.join(work, 'browser', 'avr', 'uno', 'blink', 'evidence');
    check('eval/run.mjs completes with the real adapter wired in', r.status === 0,
      `exit=${r.status}`);
    check('harness wrote real candidate serial/telemetry/needles',
      ['serial.txt', 'telemetry.json', 'needles.json'].every(f => fs.existsSync(path.join(evidenceDir, f))));
    check('harness candidate serial is real emulator output',
      fs.existsSync(path.join(evidenceDir, 'serial.txt')) &&
      fs.readFileSync(path.join(evidenceDir, 'serial.txt'), 'utf8').includes('AVR-M0-CANARY'));
    const harnessTelemetry = JSON.parse(fs.readFileSync(path.join(evidenceDir, 'telemetry.json'), 'utf8'));
    check('blink canary shows real D13 toggles from PORTB',
      harnessTelemetry.gpio.ledTransitions >= 2, `${harnessTelemetry.gpio.ledTransitions} toggles`);
    check('harness still reports blocked (no client path / no AVR needle)',
      report?.verdict === 'blocked' && report?.blocked === true);
    check('blocked report keeps §9.5 fields (no fabricated L2 pass)',
      !!report && report.level === 'L2' && 'serialMatch' in report.deltas && 'needles' in report.deltas);
  } else {
    console.log('SKIP  harness integration (arduino-cli not present)');
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\ntest-engine: ${failed ? failed + ' FAILED' : 'all passed'} (${total} checks, real AVR firmware in avr8js)`);
process.exit(failed ? 1 : 0);
