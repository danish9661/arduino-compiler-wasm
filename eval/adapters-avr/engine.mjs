// REAL offline AVR L2 execution adapter (worktree m0/avr only).
//
// Engine: avr8js 0.21.0 (Wokwi, MIT), installed locally at
//   /home/danish1075/Documents/simulator/openhw-studio-emulator/node_modules/avr8js
// No network, no hardware, no wokwi-cli / simavr / qemu-system-avr are used.
//
// Contract (plan §9.4 / eval/adapters/engine.mjs stub in main):
//   - load the *real* arduino-cli-built AVR artifact (ELF + sibling Intel HEX),
//   - execute it in the same AVR engine the app uses (avr8js via AVRSimulator),
//   - capture real serial.txt and telemetry.json (no wall-clock timestamps),
//   - write needles.json derived from eval/fixtures/needles.json (no invented
//     needle names; a needle is true only if the exact token is in real serial),
//   - return paths so eval/run.mjs can consume the evidence.
//
// HONESTY / KNOWN BLOCKER: main's src/compile/client.ts and worker.ts are
// prototypes that never compile or return an ELF, and this worktree has no
// frontend repo. This adapter can execute a real reference artifact; it cannot
// close the three-way (reference vs browser vs pack-linked) client-code-path
// requirement on its own. See eval/adapters/README.md.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, '..', 'fixtures', 'needles.json');
const FREQ_HZ = 16_000_000; // Arduino Uno / ATmega328P
const PROGRAM_WORDS = 16_384; // 32 KB flash, word-addressed
const SRAM_BYTES = 8192;
const DEFAULT_CYCLES = 8_000_000; // deterministic 0.5 s of simulated time

export class EngineUnavailable extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'EngineUnavailable';
  }
}

/** Resolve the offline avr8js install. Never contacts the network. */
export function resolveAvr8js() {
  const candidates = [
    process.env.OPENHW_AVR8JS_PATH,
    path.join(HERE, '..', '..', 'node_modules', 'avr8js'),
    '/home/danish1075/Documents/simulator/openhw-studio-emulator/node_modules/avr8js',
    '/home/danish1075/Documents/simulator/OpenHW-studio-frontend/node_modules/avr8js',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      const pkg = require(path.join(p, 'package.json'));
      if (pkg.name === 'avr8js') {
        const mod = require(p);
        if (typeof mod.CPU === 'function' && typeof mod.avrInstruction === 'function') {
          return { path: p, version: pkg.version, mod };
        }
      }
    } catch { /* try next candidate */ }
  }
  return null;
}

const ENGINE = resolveAvr8js();
export const ADAPTER_PRESENT = ENGINE !== null;
export const ENGINE_INFO = ENGINE ? { name: 'avr8js', version: ENGINE.version, path: ENGINE.path } : null;

const sha = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

/** Parse Intel HEX byte addresses into AVR program words (word = 2 bytes). */
export function parseIntelHex(text) {
  const program = new Uint16Array(PROGRAM_WORDS);
  let byteCount = 0;
  let records = 0;
  let unsupported = 0;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith(':')) continue;
    const b = Buffer.from(s.slice(1), 'hex');
    if (b.length < 5) throw new EngineUnavailable('truncated Intel HEX record');
    const count = b[0];
    const addr = b.readUInt16BE(1);
    const type = b[3];
    if (type === 0x01) break;
    if (type !== 0x00) { unsupported++; continue; }
    const data = b.subarray(4, 4 + count);
    if (data.length !== count) throw new EngineUnavailable('short Intel HEX data record');
    for (let i = 0; i < count; i += 2) {
      const lo = data[i];
      const hi = i + 1 < count ? data[i + 1] : 0;
      program[(addr + i) >> 1] = lo | (hi << 8);
    }
    byteCount += count;
    records++;
  }
  if (!records) throw new EngineUnavailable('no data records in Intel HEX');
  let nonzeroWords = 0;
  for (const w of program) if (w !== 0) nonzeroWords++;
  return { program, byteCount, records, unsupported, nonzeroWords };
}

/** Locate a loadable binary: HEX directly, or the sibling HEX of a real ELF. */
export function findHexFor(artifactPath) {
  if (!fs.existsSync(artifactPath)) throw new EngineUnavailable(`artifact not found: ${artifactPath}`);
  if (artifactPath.toLowerCase().endsWith('.hex')) return artifactPath;
  const stem = artifactPath.replace(/\.elf$/i, '');
  const candidates = [stem + '.hex', stem + '.ino.hex'];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new EngineUnavailable(`no sibling Intel HEX for ${artifactPath} (avr8js loads HEX)`);
}

/** Read the needle vocabulary; only tokens present there may be emitted. */
function expectedNeedles(family, sketch) {
  if (!fs.existsSync(FIXTURES)) throw new EngineUnavailable(`needle fixture missing: ${FIXTURES}`);
  const fixture = JSON.parse(fs.readFileSync(FIXTURES, 'utf8'));
  const override = fixture.familyOverrides?.[family]?.[sketch];
  return [...new Set(override || fixture.sketches?.[sketch] || [])];
}

/**
 * Execute one real artifact and write evidence into `workDir/evidence`.
 * Returns the shape eval/run.mjs's browserCandidate expects.
 */
export async function runInEngine({ artifactPath, family, board, sketch, mode, workDir }) {
  if (!ENGINE) throw new EngineUnavailable('avr8js is not installed at any known offline path');
  if (family !== 'avr' || board !== 'uno') {
    throw new EngineUnavailable(`this adapter executes AVR/uno only (got ${family}/${board})`);
  }
  if (!artifactPath || !workDir) throw new EngineUnavailable('artifactPath and workDir are required');

  const cyclesRequested = Number(process.env.OPENHW_AVR_CYCLES || DEFAULT_CYCLES);
  if (!Number.isInteger(cyclesRequested) || cyclesRequested <= 0) {
    throw new EngineUnavailable('OPENHW_AVR_CYCLES must be a positive integer');
  }

  const artifactShaBefore = sha(artifactPath);
  const hexPath = findHexFor(artifactPath);
  const hexSha = sha(hexPath);
  const { program, byteCount, records, unsupported, nonzeroWords } = parseIntelHex(fs.readFileSync(hexPath, 'utf8'));

  const A = ENGINE.mod;
  const cpu = new A.CPU(program, SRAM_BYTES);
  const timer0 = new A.AVRTimer(cpu, A.timer0Config);
  const timer1 = new A.AVRTimer(cpu, A.timer1Config);
  const timer2 = new A.AVRTimer(cpu, A.timer2Config);
  const usart = new A.AVRUSART(cpu, A.usart0Config, FREQ_HZ);
  const portB = new A.AVRIOPort(cpu, A.portBConfig);
  const portC = new A.AVRIOPort(cpu, A.portCConfig);
  const portD = new A.AVRIOPort(cpu, A.portDConfig);
  void timer0; void timer1; void timer2; void portC; void portD;

  const bytes = [];
  usart.onByteTransmit = (v) => { bytes.push(v & 0xff); };

  let ledTransitions = 0;
  let lastLed = null;
  const portValues = { B: 0, C: 0, D: 0 };
  portB.addListener((value) => {
    portValues.B = value;
    const level = (value >> 5) & 1; // Arduino D13 == PB5 on the Uno
    if (lastLed !== null && level !== lastLed) ledTransitions++;
    lastLed = level;
  });
  portC.addListener((value) => { portValues.C = value; });
  portD.addListener((value) => { portValues.D = value; });

  // avrInstruction() advances cpu.cycles by the instruction's real cycle count;
  // cpu.tick() services timers/interrupts. Stop on cycle budget, not instruction
  // count, so the simulated duration is deterministic and matches telemetry.
  let instructions = 0;
  while (cpu.cycles < cyclesRequested) {
    A.avrInstruction(cpu);
    cpu.tick();
    if (++instructions > cyclesRequested * 2) {
      throw new EngineUnavailable('emulation did not advance cycles; refusing to report evidence');
    }
  }

  const artifactShaAfter = sha(artifactPath);
  if (artifactShaAfter !== artifactShaBefore) {
    throw new EngineUnavailable('firmware changed during emulation; refusing to report evidence');
  }

  const outDir = path.resolve(workDir);
  const evidenceDir = path.join(outDir, 'evidence');
  fs.mkdirSync(evidenceDir, { recursive: true });
  const localArtifact = path.join(outDir, path.basename(artifactPath));
  if (path.resolve(localArtifact) !== path.resolve(artifactPath)) {
    fs.copyFileSync(artifactPath, localArtifact);
  }

  const serialText = Buffer.from(bytes).toString('latin1');
  fs.writeFileSync(path.join(evidenceDir, 'serial.txt'), serialText);

  const tokens = expectedNeedles(family, sketch);
  const needles = {};
  for (const token of tokens) needles[token] = serialText.includes(token) === true;
  fs.writeFileSync(path.join(evidenceDir, 'needles.json'), JSON.stringify(needles, null, 2) + '\n');

  const telemetry = {
    schema: 1,
    emulator: { ...ENGINE_INFO, offline: true, note: 'local avr8js module; no network, no hardware' },
    mcu: 'ATmega328P',
    board,
    sketch,
    mode,
    clockHz: FREQ_HZ,
    cycles: cpu.cycles,
    cyclesRequested, // cycle budget (avrInstruction advances cpu.cycles)
    instructionsExecuted: instructions,
    simulatedMs: +(cpu.cycles / (FREQ_HZ / 1000)).toFixed(3),
    pc: cpu.pc,
    firmware: {
      artifactPath: path.resolve(artifactPath),
      sha256Before: artifactShaBefore,
      sha256After: artifactShaAfter,
      hexPath: path.resolve(hexPath),
      hexSha256: hexSha,
      hexBytesLoaded: byteCount,
      hexRecords: records,
      hexUnsupportedRecords: unsupported,
      programWordsNonZero: nonzeroWords,
    },
    uart: {
      unit: 0,
      baud: usart.baudRate,
      bytesTransmitted: bytes.length,
      lines: serialText.split(/\r?\n/).length - 1,
    },
    gpio: {
      ledPin: 13,
      ledPort: 'PORTB',
      ledBit: 5,
      ledLevelAtEnd: lastLed,
      ledPinStateAtEnd: portB.pinState(5),
      ledTransitions,
      portB: portValues.B,
      portC: portValues.C,
      portD: portValues.D,
    },
    clockSource: 'simulated cycles only; no wall-clock timestamps in serial.txt',
  };
  fs.writeFileSync(path.join(evidenceDir, 'telemetry.json'), JSON.stringify(telemetry, null, 2) + '\n');

  return {
    artifactPath: localArtifact,
    toolchain: `arduino-cli AVR GCC artifact executed in ${ENGINE_INFO.name} ${ENGINE_INFO.version} (offline)`,
    evidenceDir,
    serialPath: path.join(evidenceDir, 'serial.txt'),
    telemetryPath: path.join(evidenceDir, 'telemetry.json'),
    needlesPath: path.join(evidenceDir, 'needles.json'),
  };
}
