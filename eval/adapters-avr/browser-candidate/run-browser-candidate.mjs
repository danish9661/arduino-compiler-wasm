#!/usr/bin/env node
// Feed the REAL browser-produced AVR Uno ELF into the avr8js adapter and
// persist its evidence under eval/adapters/captured/browser-candidate/.
// The sibling .hex is derived from that exact browser ELF with the installed
// arduino:avr avr-objcopy (conversion only; no bytes are authored here).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runInEngine, ENGINE_INFO } from '../engine.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAPTURED = path.join(HERE, '..', 'captured', 'browser-candidate');
const ARTIFACT = path.join(HERE, 'browser-canary.elf');
const HEX = path.join(HERE, 'browser-canary.hex');
const BUILD_REPORT = path.join(HERE, 'browser-build.json');
const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const build = JSON.parse(fs.readFileSync(BUILD_REPORT, 'utf8'));
if (build.artifactSha256 !== sha(ARTIFACT)) {
  throw new Error('browser ELF changed since browser-build.json was written');
}

const res = await runInEngine({
  artifactPath: ARTIFACT,
  family: 'avr', board: 'uno', sketch: 'blink', mode: 'browser',
  workDir: CAPTURED,
  canaryNeedles: ['AVR-M0-CANARY'], // real sketch output, verified against captured serial below
});

const serial = fs.readFileSync(res.serialPath, 'utf8');
const telemetry = JSON.parse(fs.readFileSync(res.telemetryPath, 'utf8'));
const needles = JSON.parse(fs.readFileSync(res.needlesPath, 'utf8'));
if (!serial.includes('AVR-M0-CANARY')) throw new Error('canary token absent from real serial; refusing needle');
if (needles['AVR-M0-CANARY'] !== true) throw new Error('needle not verified; refusing to record it');
if (telemetry.firmware.sha256Before !== sha(ARTIFACT) || telemetry.firmware.sha256After !== sha(ARTIFACT)) {
  throw new Error('browser artifact sha mismatch');
}

const report = {
  schema: 1,
  verdict: null, // execution evidence only; no harness verdict, no L3, no ready
  level: 'evidence',
  provenance: 'real browser UI compile (arduino:avr:uno) -> avr8js execution; HEX derived from browser ELF via arduino:avr avr-objcopy',
  source: {
    path: 'eval/adapters/browser-candidate/sketch.ino',
    sha256: build.sourceSha256,
    text: fs.readFileSync(path.join(HERE, 'sketch.ino'), 'utf8'),
  },
  browserBuild: {
    url: build.source,
    fqbn: build.fqbn,
    artifactName: build.artifactNameFromUI,
    artifactSha256: build.artifactSha256,
    artifactSha256ReportedByUI: build.artifactSha256ReportedByUI,
    artifactSize: build.artifactSize,
  },
  emulator: ENGINE_INFO,
  execution: {
    artifactPath: 'eval/adapters/browser-candidate/browser-canary.elf',
    artifactSha256Before: telemetry.firmware.sha256Before,
    artifactSha256After: telemetry.firmware.sha256After,
    hexPath: 'eval/adapters/browser-candidate/browser-canary.hex',
    hexSha256: telemetry.firmware.hexSha256,
    cycles: telemetry.cycles,
    simulatedMs: telemetry.simulatedMs,
    uartBaud: telemetry.uart.baud,
    uartBytes: telemetry.uart.bytesTransmitted,
    ledTransitions: telemetry.gpio.ledTransitions,
  },
  needle: { token: 'AVR-M0-CANARY', presentInRealSerial: true, writtenAs: needles },
  evidence: {
    serial: 'eval/adapters/captured/browser-candidate/evidence/serial.txt',
    telemetry: 'eval/adapters/captured/browser-candidate/evidence/telemetry.json',
    needles: 'eval/adapters/captured/browser-candidate/evidence/needles.json',
  },
};
fs.writeFileSync(path.join(CAPTURED, 'browser-candidate-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log('browser candidate serial:', JSON.stringify(serial));
console.log('needles:', JSON.stringify(needles));
console.log('artifact sha:', report.execution.artifactSha256Before);
console.log('hex sha:', report.execution.hexSha256);
console.log('report:', path.join(CAPTURED, 'browser-candidate-report.json'));
