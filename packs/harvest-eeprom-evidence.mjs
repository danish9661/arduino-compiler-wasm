#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Harvest the REAL arduino-cli reference build for the `eeprom-spi` sketch on
// STM32 F1 (BLUEPILL_F103C8) and F411 (NUCLEO_F411RE).
//
//   - sketch is the verbatim browser-matrix-extra `eeprom-spi` source;
//   - compile_commands.json / build.options.json / verbose link line / link map
//     are copied unmodified from the pinned arduino-cli 1.5.1 + core 2.12.0 build;
//   - the EEPROM GCC object is taken from that build (never fabricated);
//   - every non-library link input is copied verbatim and hashed, and the link
//     argv is tokenised so the offline regression test can re-link without the
//     scratch build directory.
//
// Writes only into this worktree: scratch/ is transient, eval/ is evidence.
// No upstream source, main pack, manifest or flag is edited.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRATCH = path.join(OUT, 'scratch/eeprom-spi');
const EVIDENCE = path.join(OUT, 'eval/m0/stm32/eeprom-spi');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
};

// Byte-for-byte the sketch in board-extra/eval/m0/browser-matrix-extra.mjs.
export const EEPROM_SPI = `#include <EEPROM.h>
#include <SPI.h>
void setup() {
  Serial.begin(9600);
#if defined(ARDUINO_ARCH_ESP32) || defined(ARDUINO_ARCH_RP2040)
  EEPROM.begin(64);
#endif
  EEPROM.write(0, 0xA5);
  uint8_t stored = EEPROM.read(0);
  SPI.begin();
  uint8_t back = SPI.transfer(stored);
  SPI.end();
#if defined(ARDUINO_ARCH_ESP32) || defined(ARDUINO_ARCH_RP2040)
  EEPROM.commit();
#endif
  Serial.print("eeprom="); Serial.println(stored);
  Serial.print("spi="); Serial.println(back);
}
void loop() { delay(1000); }`;

export const SPECS = [
  { tag: 'f1', slug: 'stm32-genf1-bluepill-f103c8',
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    flagsHash: '5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377' },
  { tag: 'f411', slug: 'stm32-nucleo64-nucleo-f411re',
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    flagsHash: '7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7' },
];

const USER_LIB_OBJECT_RE = /\/(?:libraries\/)(EEPROM|SPI)\//;
const TOOLCHAIN_PREFIX = `${HOME_DIR}/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc`;

function tokens(line) {
  if (/"|'/.test(line)) throw new Error('unexpected quoted argument in link line');
  return line.trim().split(/\s+/);
}

export function harvest(spec) {
  const sketchDir = path.join(SCRATCH, spec.tag, 'eeprom-spi');
  const buildDir = path.join(SCRATCH, spec.tag, 'build');
  fs.rmSync(path.join(SCRATCH, spec.tag), { recursive: true, force: true });
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.mkdirSync(buildDir, { recursive: true });
  fs.writeFileSync(path.join(sketchDir, 'eeprom-spi.ino'), EEPROM_SPI);
  const r = spawnSync(CLI, [
    'compile', '--fqbn', spec.fqbn, '--build-path', buildDir,
    '--verbose', sketchDir,
  ], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 600000 });
  const log = String(r.stdout || '') + '\n' + String(r.stderr || '');
  if (r.status !== 0) throw new Error(`${spec.tag}: arduino-cli compile failed: ${log.slice(-600)}`);

  const realBuild = fs.realpathSync(buildDir);
  const linkLine = log.split(/\r?\n/).find((l) => l.startsWith(TOOLCHAIN_PREFIX)
    && /\s-o\s+\S+\.elf/.test(l));
  if (!linkLine) throw new Error(`${spec.tag}: no GCC verbose link line`);
  const argv = tokens(linkLine);
  const cxx = argv[0];
  const cc = readJson(path.join(realBuild, 'compile_commands.json'));
  const ccPath = path.join(realBuild, 'compile_commands.json');
  const optsPath = path.join(realBuild, 'build.options.json');
  const mapPath = path.join(realBuild, 'eeprom-spi.ino.map');
  const elfPath = path.join(realBuild, 'eeprom-spi.ino.elf');
  for (const p of [ccPath, optsPath, mapPath, elfPath]) {
    if (!fs.existsSync(p)) throw new Error(`${spec.tag}: missing reference artifact ${p}`);
  }

  // Copy the verbatim harvest artefacts into the worktree evidence tree.
  const harvestDir = path.join(EVIDENCE, spec.tag, 'harvest');
  const evidenceDir = path.join(EVIDENCE, spec.tag, 'evidence');
  fs.mkdirSync(harvestDir, { recursive: true });
  fs.mkdirSync(evidenceDir, { recursive: true });
  for (const [src, name] of [
    [ccPath, 'compile_commands.json'], [optsPath, 'build.options.json'],
    [mapPath, 'eeprom-spi.ino.map'], [elfPath, 'eeprom-spi.ino.elf'],
  ]) fs.copyFileSync(src, path.join(harvestDir, name));

  // Library objects are supplied by the packs (EEPROM rebuilt here, SPI from
  // the existing SSD1306-rebuilt pack). Everything else is a real, hashed
  // arduino-cli input copied verbatim into evidence/.
  const inputs = [];
  const rewritten = [];
  const libObjectTokens = [];
  for (const tok of argv) {
    if (tok === cxx) { rewritten.push('{{CXX}}'); continue; }
    if (tok.startsWith(realBuild + path.sep)) {
      const rel = path.relative(realBuild, tok).split(path.sep).join('/');
      if (rel === 'eeprom-spi.ino.elf' || rel === 'eeprom-spi.ino.map' || rel.endsWith('.bin') || rel.endsWith('.hex')) {
        rewritten.push(`{{BUILD}}/${rel}`);
        continue;
      }
      const abs = fs.realpathSync(tok);
      if (USER_LIB_OBJECT_RE.test(abs)) {
        libObjectTokens.push({ rel, token: `{{LIBOBJ}}/${path.basename(rel)}` });
        rewritten.push(`{{LIBOBJ}}/${path.basename(rel)}`);
        continue;
      }
      const dst = path.join(evidenceDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(abs, dst);
      inputs.push({ rel, sha256: sha256(fs.readFileSync(abs)), bytes: fs.statSync(abs).size });
      rewritten.push(`{{BUILD}}/${rel}`);
      continue;
    }
    if (tok.startsWith(`${HOME_DIR}/`) && fs.existsSync(tok) && fs.statSync(tok).isFile()) {
      inputs.push({ abs: tok, sha256: sha256(fs.readFileSync(tok)), bytes: fs.statSync(tok).size });
    }
    rewritten.push(tok);
  }

  // EEPROM object(s) from the real compile database, with sha256 provenance.
  const refLibObjects = [];
  for (const e of cc) {
    if (!/\/libraries\/EEPROM\//.test(e.file)) continue;
    const oi = e.arguments.indexOf('-o');
    const obj = e.arguments[oi + 1];
    if (!fs.existsSync(obj)) throw new Error(`${spec.tag}: EEPROM object missing: ${obj}`);
    const b = fs.readFileSync(obj);
    const rel = path.relative(realBuild, obj).split(path.sep).join('/');
    // Keep a verbatim copy in evidence so pack rebuilds are self-contained and
    // never require the transient scratch build directory.
    const evObj = path.join(evidenceDir, rel);
    fs.mkdirSync(path.dirname(evObj), { recursive: true });
    fs.copyFileSync(obj, evObj);
    refLibObjects.push({
      source: e.file,
      rel,
      name: path.basename(obj),
      sha256: sha256(b), bytes: b.length,
    });
  }
  if (!refLibObjects.length) throw new Error(`${spec.tag}: no EEPROM object in reference compile database`);

  const evidence = {
    schema: 1, tag: spec.tag, slug: spec.slug, fqbn: spec.fqbn, flagsHash: spec.flagsHash,
    generatedAt: new Date().toISOString(),
    cxx, cxxSha256: sha256(fs.readFileSync(cxx)),
    argv: rewritten,
    inputs,
    libObjectTokens,
    referenceLibraryObjects: refLibObjects,
    reference: {
      mapSha256: sha256(fs.readFileSync(mapPath)),
      elfSha256: sha256(fs.readFileSync(elfPath)),
      elfBytes: fs.statSync(elfPath).size,
      sketchSha256: sha256(fs.readFileSync(path.join(sketchDir, 'eeprom-spi.ino'))),
      // arduino-cli emits compile_commands.json in parallel compile order, so
      // the raw file hash is not reproducible. Canonicalise by `file` for the
      // pack's provenance; keep the raw hash in the evidence only.
      compileCommandsSha256: sha256(fs.readFileSync(ccPath)),
      compileCommandsCanonicalSha256: sha256(Buffer.from(JSON.stringify(
        [...cc].sort((a, b) => a.file.localeCompare(b.file)), null, 2) + '\n')),
      undefinedBeforeFix: ['eeprom_write_byte', 'eeprom_read_byte'],
    },
    canary: EEPROM_SPI,
    note: 'Real arduino-cli 1.5.1 / core 2.12.0 build of the verbatim eeprom-spi sketch. argv is verbatim from --verbose with only build-dir paths tokenised. No flag is hand-written, no object fabricated.',
  };
  writeJson(path.join(EVIDENCE, spec.tag, 'link-evidence.json'), evidence);
  console.log(`${spec.tag}: ${inputs.length} link inputs, ${refLibObjects.length} EEPROM object(s), ${rewritten.length} argv tokens`);
  return evidence;
}

if (process.argv[1] && path.basename(process.argv[1]) === 'harvest-eeprom-evidence.mjs') {
  for (const spec of SPECS) {
    const e = harvest(spec);
    console.log(`  EEPROM ${e.referenceLibraryObjects.map((o) => `${o.name} sha=${o.sha256.slice(0, 12)}… ${o.bytes} B`).join(', ')}`);
  }
}
