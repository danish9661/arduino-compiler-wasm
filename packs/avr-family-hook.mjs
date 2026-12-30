#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// AVR family hook for packs/families.mjs (registry contract in docs/packaging.md §
// Per-family hook contract). All work is on in-memory copies; upstream is read-only.
import fs from 'node:fs';
import path from 'node:path';
import { transformText as transformPgmspace, RULES as PGM_RULES } from './avr-progmemo.mjs';
import { transformText as transformScript, RULES as SCRIPT_RULES } from './avr-linker-script.mjs';
// ONE canonical builder/serializer is shared by the CLI and this hook.
import { buildPack, boardProfile } from './build-cores-avr.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const CORE_DIR = `${HOME_DIR}/.arduino15/packages/arduino/hardware/avr/1.8.8`;
export const GCC_PKG = `${HOME_DIR}/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7`;

/** Hook: ({files, ctx}) -> files. files maps pack-relative path -> Buffer. */
export function transformIncludeTree({ files, ctx = {} } = {}) {
  const out = { ...files };
  const key = Object.keys(out).find((p) => /(^|\/)avr\/pgmspace\.h$/.test(p) || p === 'avr/pgmspace.h');
  if (!key) {
    if (ctx.strict !== false) throw new Error('avr.transformIncludeTree: harvested include map has no avr/pgmspace.h');
    return out;
  }
  const { text, changes, alreadyApplied } = transformPgmspace(out[key].toString('utf8'));
  if (changes.length) out[key] = Buffer.from(text, 'utf8');
  (ctx.hookLog ||= []).push({
    hook: 'transformIncludeTree', path: key, changes, alreadyApplied,
    ruleIds: PGM_RULES.map((r) => r.id),
  });
  return out;
}

/** Hook: ({name, bytes, ctx}) -> {name, bytes}. Called for every linker script. */
export function transformLinkerScript({ name, bytes, ctx = {} }) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
  const from = SCRIPT_RULES.some((r) => text.includes(r.from));
  const already = SCRIPT_RULES.every((r) => !text.includes(r.from) && text.includes(r.to));
  if (!from && !already) return { name, bytes };       // unrelated script: identity
  const { text: newText, changes, alreadyApplied } = transformScript(text);
  (ctx.hookLog ||= []).push({
    hook: 'transformLinkerScript', name, changes, alreadyApplied,
    ruleIds: SCRIPT_RULES.map((r) => r.id),
  });
  return { name, bytes: Buffer.from(newText, 'utf8') };
}

/**
 * Hook: (ctx) -> [{packPath, source}]. AVR has no boot2/OTA payload: only the
 * board's bootloader hex (from boards.txt) and the matching GCC crt object.
 */
export function bootArtifacts(ctx = {}) {
  const fqbn = ctx.fqbn || 'arduino:avr:uno';
  const gccPkg = ctx.gccPkg || GCC_PKG;
  const p = boardProfile(fqbn);                       // real board identity, no guessing
  const libRoot = path.join(gccPkg, 'avr/lib');
  const arch = fs.readdirSync(libRoot).find((d) =>
    /^avr\d+$/.test(d) && fs.existsSync(path.join(libRoot, d, `crt${p.mcu}.o`)));
  if (!arch) throw new Error(`avr.bootArtifacts: no crt${p.mcu}.o under ${libRoot}`);
  const items = [
    { packPath: `link/${path.basename(p.bootSource)}`, source: p.bootSource },
    { packPath: `link/crt${p.mcu}.o`, source: path.join(libRoot, arch, `crt${p.mcu}.o`) },
  ];
  for (const i of items) {
    if (!fs.existsSync(i.source)) throw new Error(`avr.bootArtifacts: missing source ${i.source}`);
  }
  return items;
}

/** Build wrapper: calls the SAME canonical builder used by build-cores-avr.mjs. */
export function build({ fqbn = 'arduino:avr:uno', out = path.join(ROOT, 'dist/packs') } = {}) {
  return buildPack({ fqbn, out: path.resolve(out) });
}

export const hooks = { transformIncludeTree, transformLinkerScript, bootArtifacts, build };
export const familyDescriptor = {
  id: 'avr', implemented: true, reason: null,
  core: '1.8.8', target: 'avr', package: 'hex',
  fqbns: [
    'arduino:avr:uno',
    'arduino:avr:nano:cpu=atmega328old',
    'arduino:avr:mega:cpu=atmega2560',
    'arduino:avr:leonardo',
  ],
  unimplementedFqbns: {
    'arduino:avr:attiny85': 'Exact arduino-cli error: "Error during build: Invalid FQBN: board arduino:avr:attiny85 not found" (also: "Error getting board details: Unknown FQBN: board arduino:avr:attiny85 not found"). No board entry in arduino:avr@1.8.8 boards.txt; ATTinyCore is a separate package. No flags guessed.',
    'arduino:avr:nano:cpu=atmega328': 'New-bootloader Nano uses optiboot and a different define set; this lane harvests only cpu=atmega328old',
    'arduino:avr:mega:cpu=atmega1280': 'ATmega1280 needs avr51 scripts/libs; not implemented in this lane',
  },
  hooks,
};
