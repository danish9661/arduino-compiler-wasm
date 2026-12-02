#!/usr/bin/env node
// STM32-lane-owned local families/hook descriptor for the F1 harvest.
// Deliberately does NOT edit or import main's packs/families.mjs (read-only and
// owned by another lane). Every ABI value here is READ from the harvested seam
// report and canonical pack report; nothing is guessed.
//
// `implemented` means the harvest/pack hook exists for the one VERIFIED pnum.
// `ready` is the browser-exposure gate and stays FALSE: L1 only, no L2.
// Every other GenF1 pnum is a NAMED SKIP, never an inferred profile.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));
const seam = readJson('eval/m0/stm32/f1-seam.json');
const packReport = readJson('packs/f1-pack-report.json');

export class UnimplementedFamilyHook extends Error {
  constructor(hook, reason) {
    super(`${hook}: ${reason}`);
    this.name = 'UnimplementedFamilyHook';
    this.hook = hook;
    this.reason = reason;
  }
}
export function stub(hook, reason) {
  const fn = () => { throw new UnimplementedFamilyHook(hook, reason); };
  fn.unimplemented = true;
  fn.reason = reason;
  return fn;
}

export const F1_FQBN = 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8';
export const F1_SKIP = 'F1-PNUM-NOT-HARVESTED';
const OTHER_SKIP = 'STM32-PNUM-OUT-OF-SCOPE';

const whySkip = (fqbn) =>
  `[stm32/${F1_SKIP}] ${fqbn}: no harvested/verified F1 profile. Only ${F1_FQBN} was built and ` +
  `verified (cortex-m3 / soft float / thumb/v7-m/nofp, flagsHash ${seam.flags.flagsHash}). ` +
  'Defines, includes, linker script, direct object list and syslibs must be re-harvested from ' +
  'compile_commands.json for this pnum; guessing flags is forbidden.';

// These are examples harvested from `arduino-cli board details --fqbn .../GenF1`;
// the rule below applies to EVERY other GenF1 pnum, not just the examples.
const OTHER_F1_PNUM_EXAMPLES = [
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C6',
  'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB',
  'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103C8',
  'STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB',
  'STMicroelectronics:stm32:GenF1:pnum=MAPLEMINI_F103CB',
  'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103C8TX',
  'STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX',
];

const stm32 = {
  id: 'stm32',
  implemented: true,                 // harvest hook for the verified F1 pnum exists
  reason: null,
  ready: false,                      // browser gate: L1 only, L2 unclaimed
  l1: seam.l1 === true,
  l2Claim: false,
  level: 'L1',
  core: '2.12.0',
  target: 'cortex-m3',
  floatAbi: 'soft',
  package: 'elf',
  fqbns: [F1_FQBN],
  fqbnProfiles: {
    [F1_FQBN]: {
      name: 'f1-bluepill-f103c8',
      fqbn: F1_FQBN,
      board: 'BLUEPILL_F103C8',
      core: '2.12.0',
      target: 'cortex-m3',
      floatAbi: 'soft',
      gccMultilib: seam.flags.compilerFromMultilibDir,
      flagsHash: seam.flags.flagsHash,
      abiFlags: seam.flags.abiFlags,     // verbatim, from canonical abiFlagsFrom()
      defines: seam.flags.defines,       // verbatim from compile_commands.json
      includes: seam.flags.includes,     // verbatim from compile_commands.json
      pack: packReport.packPath,
      packSha256: packReport.sha256,
      packBytes: packReport.bytes,
      l1Evidence: 'eval/m0/stm32/f1-seam.json',
      determinismEvidence: 'eval/m0/stm32/f1/determinism.json',
      sourceDateEpoch: '0',
      ready: false,
    },
  },
  namedSkips: {
    [F1_SKIP]: {
      appliesTo: 'any STMicroelectronics:stm32:GenF1:pnum=* other than BLUEPILL_F103C8',
      examples: OTHER_F1_PNUM_EXAMPLES,
      reason: whySkip('<other GenF1 pnum>'),
      rule: (fqbn) => fqbn.startsWith('STMicroelectronics:stm32:GenF1:pnum=') && fqbn !== F1_FQBN,
    },
    [OTHER_SKIP]: {
      appliesTo: 'STM32 families/boards outside GenF1 (e.g. GenF4 / NUCLEO_F411RE)',
      reason: '[stm32/STM32-PNUM-OUT-OF-SCOPE] not harvested in this lane; F411 hard-float flags are not reused for F1',
    },
  },
  unimplementedFqbns: Object.fromEntries(OTHER_F1_PNUM_EXAMPLES.map(f => [f, whySkip(f)])),
  hooks: {
    // Verbatim harvested headers; no header is rewritten (no per-board transform needed).
    transformIncludeTree({ files }) { return files; },
    // The pack-local, ld.lld-compatible merged script is a real harvested artifact.
    transformLinkerScript() {
      // Both harvested GNU scripts are merged into one pack-local copy for ld.lld.
      return { name: 'f1-link/combined.ld',
        bytes: fs.readFileSync(path.join(ROOT, 'packs/f1-link/combined.ld')) };
    },
    // STM32 consumes the ELF directly: no boot2/OTA/bootloader payload.
    bootArtifacts() { return []; },
    writeEspImage: null,
  },
};

export const FAMILIES = Object.freeze({ stm32 });
export function getFamily(id) {
  const f = FAMILIES[id];
  if (!f) throw new Error(`[${id}]: unknown family (known: ${Object.keys(FAMILIES).join(', ')})`);
  return f;
}
export function assertImplemented(id) {
  const f = getFamily(id);
  if (!f.implemented) throw new Error(`[${id}] ${f.reason}`);
  return f;
}
/** Named reason for an unsupported (family, FQBN) pair, or null when supported. */
export function fqbnReason(id, fqbn) {
  const f = getFamily(id);
  if (fqbn === F1_FQBN && id === 'stm32') return null;
  if (f.namedSkips?.[F1_SKIP]?.rule(fqbn)) return whySkip(fqbn);
  return `[stm32/${OTHER_SKIP}] ${fqbn}: no harvest profile registered`;
}
export function profileFor(id, fqbn) {
  return getFamily(id).fqbnProfiles?.[fqbn] || null;
}
export function hooksFor(id, fqbn) {
  const f = getFamily(id);
  if (!f.fqbnProfiles?.[fqbn]) return null;
  return f.hooks;
}
