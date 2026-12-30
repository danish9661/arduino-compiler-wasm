#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Generate plan §9.1 golden VECTORS (hashes + sizes only) from real arduino-cli
// reference firmware. NEVER writes a binary under eval/golden/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { deserializePack } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const READELF = '/usr/bin/llvm-readelf';
const GOLDEN = path.join(ROOT, 'eval/golden/avr');
const REF = path.join(ROOT, 'dist/.golden-ref');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const CORE_VERSION = '1.8.8';
const cliVersion = spawnSync(CLI, ['version'], { encoding: 'utf8' }).stdout.split('\n')[0];
function coreFlags(slug) {
  const root = path.join(ROOT, 'dist/packs/cores/avr', CORE_VERSION, slug);
  const h = fs.readdirSync(root).find((x) => fs.existsSync(path.join(root, x, 'pack.tar.br')));
  const p = deserializePack(fs.readFileSync(path.join(root, h, 'pack.tar.br')));
  return { flagsHash: p.meta.flagsHash, fqbn: p.meta.fqbn };
}
const uno = coreFlags('arduino-avr-uno');

// (board dir, FQBN, core-pack slug, sketch dir, sketch file, sketch label)
const VECTORS = [
  ['uno', 'arduino:avr:uno', 'arduino-avr-uno', 'eval/m0/avr/sketch', 'sketch.ino', 'blink-serial-f'],
  ['nano', 'arduino:avr:nano:cpu=atmega328old', 'arduino-avr-nano-cpu-atmega328old', 'eval/m0/avr/sketch', 'sketch.ino', 'blink-serial-f'],
  ['mega', 'arduino:avr:mega:cpu=atmega2560', 'arduino-avr-mega-cpu-atmega2560', 'eval/m0/avr/sketch', 'sketch.ino', 'blink-serial-f'],
  ['leonardo', 'arduino:avr:leonardo', 'arduino-avr-leonardo', 'eval/m0/avr/sketch', 'sketch.ino', 'blink-serial-f'],
  ['uno', 'arduino:avr:uno', 'arduino-avr-uno', 'eval/m0/avr/probe-libs/EEPROM', 'EEPROM.ino', 'lib-eeprom'],
  ['uno', 'arduino:avr:uno', 'arduino-avr-uno', 'eval/m0/avr/probe-libs/HID', 'HID.ino', 'lib-hid'],
  ['uno', 'arduino:avr:uno', 'arduino-avr-uno', 'eval/m0/avr/probe-libs/SoftwareSerial', 'SoftwareSerial.ino', 'lib-softwareserial'],
  ['uno', 'arduino:avr:uno', 'arduino-avr-uno', 'eval/m0/avr/probe-libs/SPI', 'SPI.ino', 'lib-spi'],
  ['uno', 'arduino:avr:uno', 'arduino-avr-uno', 'eval/m0/avr/probe-libs/Wire', 'Wire.ino', 'lib-wire'],
];

fs.rmSync(REF, { recursive: true, force: true });
fs.mkdirSync(REF, { recursive: true });
let written = 0;

for (const [board, fqbn, slug, sketchDir, ino, label] of VECTORS) {
  const outDir = path.join(REF, board, label);
  fs.mkdirSync(outDir, { recursive: true });
  const sketch = path.join(ROOT, sketchDir, ino);
  // Real production reference firmware: arduino-cli with NO build-property overrides.
  const r = spawnSync(CLI, ['compile', '-b', fqbn, sketch, '--build-path', outDir], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`[${board}/${label}] arduino-cli failed: ${(r.stderr || '').split('\n').slice(0, 4).join(' | ')}`);
  const base = path.basename(ino, '.ino');
  const elf = path.join(outDir, `${base}.ino.elf`);
  const hex = path.join(outDir, `${base}.ino.hex`);
  if (!fs.existsSync(elf) || !fs.existsSync(hex)) throw new Error(`[${board}/${label}] missing reference ELF/hex`);

  // Read exact section addresses/sizes from the real ELF (hex strings in readelf).
  const rd = spawnSync(READELF, ['-SW', elf], { encoding: 'utf8' });
  if (rd.status !== 0) throw new Error(`[${board}/${label}] llvm-readelf failed`);
  const sections = {};
  for (const line of rd.stdout.split('\n')) {
    const m = line.match(/^\s*\[\s*\d+\]\s+(\.text|\.data|\.bss)\s+\S+\s+([0-9a-fA-F]+)\s+[0-9a-fA-F]+\s+([0-9a-fA-F]+)/);
    if (m) sections[m[1]] = { addr: '0x' + m[2].toLowerCase(), size: parseInt(m[3], 16) };
  }
  if (!sections['.text']) throw new Error(`[${board}/${label}] no .text section parsed`);
  const ram = (sections['.data']?.size || 0) + (sections['.bss']?.size || 0);
  const flagsHash = (slug === 'arduino-avr-uno' ? uno : coreFlags(slug)).flagsHash;

  const dir = path.join(GOLDEN, board, label);
  fs.mkdirSync(dir, { recursive: true });
  const sha256Doc = {
    schema: 1, family: 'avr', board, fqbn, sketch: label,
    sketchSource: path.relative(ROOT, sketchDir), sketchFile: ino,
    reference: {
      coreVersion: CORE_VERSION, arduinoCliVersion: cliVersion, flagsHash,
      kind: 'arduino-cli default build (production LTO firmware)',
      buildDir: path.relative(ROOT, outDir),
      elf: { path: path.relative(ROOT, elf), bytes: fs.statSync(elf).size, sha256: sha(elf) },
      hex: { path: path.relative(ROOT, hex), bytes: fs.statSync(hex).size, sha256: sha(hex) },
    },
    evidence: {
      serial: { status: 'pending', file: 'serial.txt', present: false },
      telemetry: { status: 'pending', file: 'telemetry.json', present: false },
    },
    l2: 'not_claimed (no engine in this lane)',
  };
  const sizesDoc = {
    schema: 1, family: 'avr', board, fqbn, sketch: label, flagsHash,
    elfPath: path.relative(ROOT, elf), tool: 'llvm-readelf -SW',
    sections, ram, flash: (sections['.text'].size || 0) + (sections['.data']?.size || 0),
    hexBytes: fs.statSync(hex).size,
  };
  fs.writeFileSync(path.join(dir, 'sha256.json'), JSON.stringify(sha256Doc, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'sizes.json'), JSON.stringify(sizesDoc, null, 2) + '\n');
  console.log(`${board}/${label}: text=${sections['.text'].size} ram=${ram} hex=${fs.statSync(hex).size} sha=${sha(hex).slice(0, 16)}…`);
  written++;
}
console.log(`wrote ${written} golden vectors under ${path.relative(ROOT, GOLDEN)} (hashes + sizes only)`);
