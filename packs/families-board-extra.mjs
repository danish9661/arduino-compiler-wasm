#!/usr/bin/env node
// Board-extra lane-local families/hook descriptor. Deliberately does NOT edit
// or import main's packs/families.mjs (read-only, another lane owns it).
// Every value is read from a real seam report + canonical pack report:
//   eval/m0/board-extra/{attiny85,f401,f429}-seam.json
//   packs/{attiny85,f401,f429}-pack-report.json
// `implemented` = the harvest/pack hook exists for the one VERIFIED board.
// `ready` stays FALSE everywhere: L1 build evidence only, no L2, no browser gate.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8'));

export const BOARD_EXTRA_FQBNS = Object.freeze({
  attiny85: 'ATTinyCore:avr:attinyx5:chip=85,clock=8internal,LTO=disable',
  f401: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE',
  f429: 'STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI',
});
export const NAMED_SKIP = 'BOARD-EXTRA-FQBN-NOT-HARVESTED';

export class UnimplementedFamilyHook extends Error {
  constructor(hook, reason) { super(`${hook}: ${reason}`); this.name = 'UnimplementedFamilyHook'; this.hook = hook; this.reason = reason; }
}
export function stub(hook, reason) {
  const fn = () => { throw new UnimplementedFamilyHook(hook, reason); };
  fn.unimplemented = true; fn.reason = reason; return fn;
}

const PROFILES = [
  { key: 'attiny85', family: 'avr', board: 'ATTINYX5_CHIP85', core: '1.5.2', target: 'avr',
    floatAbi: 'soft', mcu: 'attiny85', package: 'hex', evidence: 'eval/m0/board-extra/attiny85-seam.json' },
  { key: 'f401', family: 'stm32', board: 'NUCLEO_F401RE', core: '2.12.0', target: 'cortex-m4',
    floatAbi: 'hard', mcu: 'cortex-m4', package: 'elf', evidence: 'eval/m0/board-extra/f401-seam.json' },
  { key: 'f429', family: 'stm32', board: 'NUCLEO_F429ZI', core: '2.12.0', target: 'cortex-m4',
    floatAbi: 'hard', mcu: 'cortex-m4', package: 'elf', evidence: 'eval/m0/board-extra/f429-seam.json' },
];

function makeProfile(P) {
  const seam = read(P.evidence);
  const pack = read(`packs/${P.key}-pack-report.json`);
  if (seam.fqbn !== BOARD_EXTRA_FQBNS[P.key] || seam.l1 !== true || seam.ready !== false ||
      seam.l2Claim !== false || pack.ready !== false)
    throw new Error(`${P.key}: seam/pack report is not a clean L1-only artifact`);
  if (pack.flagsHash !== seam.flags.flagsHash || pack.l1.flagsHash !== seam.flags.flagsHash)
    throw new Error(`${P.key}: flagsHash collision between seam and pack`);
  return {
    name: `board-extra-${P.key}`, fqbn: seam.fqbn, board: P.board, family: P.family,
    core: P.core, target: P.target, mcu: P.mcu, floatAbi: P.floatAbi, package: P.package,
    gccMultilib: seam.flags.compilerFromMultilibDir || seam.multilib,
    flagsHash: pack.flagsHash,
    abiFlags: seam.flags.abiFlags, defines: seam.flags.defines,
    pack: pack.packPath, packSha256: pack.sha256, packBytes: pack.bytes,
    l1Evidence: P.evidence, packEvidence: `packs/${P.key}-pack-report.json`,
    l1Verdict: seam.verdict, l1Deltas: seam.deltas, unresolved: seam.unresolved.count,
    sourceDateEpoch: '0', ready: false, l2Claim: false,
  };
}

export const FQBN_PROFILES = Object.freeze(Object.fromEntries(PROFILES.map(P => [BOARD_EXTRA_FQBNS[P.key], makeProfile(P)])));

const hooks = {
  // Headers are used verbatim; no upstream source is rewritten.
  transformIncludeTree({ files }) { return files; },
  // The pack already carries the measured, lld-compatible script; no browser-side rewrite.
  transformLinkerScript() { return { packRelative: null, note: 'use plan.json linkerScript from the verified pack' }; },
  bootArtifacts() { return []; },
  writeEspImage: null,
};

function family(id) {
  const profiles = Object.values(FQBN_PROFILES).filter(p => p.family === id);
  if (profiles.length === 0) throw new Error(`[${id}]: no board-extra profiles`);
  return {
    id, implemented: true, reason: null, ready: false, l1: true, l2Claim: false, level: 'L1',
    core: id === 'avr' ? '1.5.2' : '2.12.0',
    fqbns: profiles.map(p => p.fqbn),
    fqbnProfiles: Object.fromEntries(profiles.map(p => [p.fqbn, p])),
    namedSkips: {
      [NAMED_SKIP]: {
        appliesTo: 'any FQBN not harvested by this lane',
        reason: `[${id}/${NAMED_SKIP}]: no verified pack/L1 evidence. Harvest compile_commands.json, syslibs, linker script and direct objects for the FQBN; never reuse or guess flags.`,
        rule: (fqbn) => !(fqbn in FQBN_PROFILES),
      },
    },
    hooks,
  };
}
export const FAMILIES = Object.freeze({ avr: family('avr'), stm32: family('stm32') });
export function getFamily(id) {
  const f = FAMILIES[id];
  if (!f) throw new Error(`[${id}]: unknown family (known: ${Object.keys(FAMILIES).join(', ')})`);
  return f;
}
export function assertImplemented(id) { const f = getFamily(id); if (!f.implemented) throw new Error(`[${id}] ${f.reason}`); return f; }
export function fqbnReason(id, fqbn) {
  const f = getFamily(id);
  if (FQBN_PROFILES[fqbn] && FQBN_PROFILES[fqbn].family === id) return null;
  return `[${id}/${NAMED_SKIP}] ${fqbn}: no harvest profile registered`;
}
export function profileFor(id, fqbn) {
  const p = FQBN_PROFILES[fqbn];
  return p && p.family === id ? p : null;
}
export function hooksFor(id, fqbn) { return profileFor(id, fqbn) ? hooks : null; }
