#!/usr/bin/env node
// Per-family harvest hooks (plan §5.2, §6.6; agent.md §3/§4).
//
// Only `rp2040` is implemented. The other families are explicit, named stubs:
// calling any of their hooks throws UnimplementedFamilyHook with a reason.
// `build-cores.mjs --all` checks `implemented` BEFORE touching the filesystem
// and emits SKIP <fqbn>: [<family>] <reason> — it never fabricates a pack.

import path from 'node:path';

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

// ---- rp2040: fully implemented (M0 seam proof + accepted core pack) ----------
const rp2040 = {
  id: 'rp2040',
  implemented: true,
  reason: null,
  core: '6.0.0',
  target: 'thumbv6m-none-eabi',
  package: 'uf2',
  fqbns: [
    'rp2040:rp2040:rpipico', 'rp2040:rp2040:rpipicow',
    'rp2040:rp2040:rpipico2', 'rp2040:rp2040:rpipico2w',
  ],
  // Per-board harvest profiles. chip selects lib/<chip> and boot2/<chip>.
  // Targets/ABI values are still harvested verbatim from compile_commands.json;
  // `target` is only the clang triple needed for direct non-driver invocation.
  fqbnProfiles: {
    'rp2040:rp2040:rpipico': { chip: 'rp2040', target: 'thumbv6m-none-eabi' },
    'rp2040:rp2040:rpipicow': { chip: 'rp2040', target: 'thumbv6m-none-eabi' },
    'rp2040:rp2040:rpipicow:ipbtstack=ipv4btcble': { chip: 'rp2040', target: 'thumbv6m-none-eabi' },
    'rp2040:rp2040:rpipico2': { chip: 'rp2350', target: 'thumbv8m-none-eabi' },
    'rp2040:rp2040:rpipico2w:ipbtstack=ipv4btcble': { chip: 'rp2350', target: 'thumbv8m-none-eabi' },
  },
  unimplementedFqbns: {},
  // pico 2 (Cortex-M33, softfp) needs a PACK-LOCAL linker-script copy: GNU ld
  // understands the colon form `*libgcc.a:` in EXCLUDE_FILE, ld.lld does not,
  // so libgcc's .text* stays in FLASH instead of being routed to .data.
  fqbnHooks: {
    'rp2040:rp2040:rpipico2': {
      linkerScriptTransform: 'pack-local EXCLUDE_FILE(*libgcc.a:) -> *libgcc.a* (lld matches the archive member string, not the colon form)',
      transformLinkerScript({ name, bytes }) {
        const text = bytes.toString('utf8');
        const out = text.replace(/\*libgcc\.a:/g, '*libgcc.a*');
        return { name, bytes: Buffer.from(out, 'utf8') };
      },
    },
    'rp2040:rp2040:rpipico2w:ipbtstack=ipv4btcble': {
      linkerScriptTransform: 'pack-local EXCLUDE_FILE(*libgcc.a:) -> *libgcc.a* (lld matches the archive member string, not the colon form)',
      transformLinkerScript({ name, bytes }) {
        const text = bytes.toString('utf8');
        const out = text.replace(/\*libgcc\.a:/g, '*libgcc.a*');
        return { name, bytes: Buffer.from(out, 'utf8') };
      },
    },
  },
  hooks: {
    // Hook contract: ({files, ctx}) -> files. Identity is correct here: the
    // accepted rpipico pack uses the unmodified Arduino/pico-sdk header tree.
    transformIncludeTree({ files }) { return files; },

    // Hook contract: ({name, bytes, ctx}) -> {name, bytes}. ld.lld 19 accepts
    // the harvested memmap_default.ld unchanged (M0 seam check #2, plan §7).
    transformLinkerScript({ name, bytes }) { return { name, bytes }; },

    // Hook contract: (ctx) -> [{packPath, source}]. All sources must already
    // exist on disk when the hook is called; the builder copies them verbatim.
    bootArtifacts({ linkDir, buildDir, workDir }) {
      return [
        { packPath: 'link/boot2.o', source: path.join(buildDir, 'boot2.o') },
        { packPath: 'link/boot2.bin', source: path.join(workDir, 'boot2.bin') },
        { packPath: 'link/ota.o', source: path.join(linkDir, 'ota.o') },
      ];
    },

    // No ESP image is needed for RP2040 (UF2 is made from the ELF by picotool).
    writeEspImage: null,
  },
};

// ---- AVR: named stubs --------------------------------------------------------
const avr = {
  id: 'avr',
  implemented: false,
  reason: 'AVR core 1.8.8 ships GCC LTO IR (plan D4); the mandatory -fno-lto GCC rebuild is not implemented in this lane',
  core: '1.8.8',
  target: 'avr',
  package: 'hex',
  fqbns: ['arduino:avr:uno', 'arduino:avr:nano', 'arduino:avr:mega'],
  hooks: {
    transformIncludeTree: stub(
      'avr.transformIncludeTree',
      'pack-local <pgmspace.h> transform interface is not implemented: AVR PROGMEM headers must be rewritten to pack-local copies without editing core source (plan D4/R2, agent.md §1.11)'),
    transformLinkerScript: stub(
      'avr.transformLinkerScript',
      'LLD-compatible AVR linker-script copy is not implemented (plan §7, R5)'),
    bootArtifacts: stub(
      'avr.bootArtifacts',
      'AVR boot artifact list is empty by design but the hook is unimplemented; no boot2/OTA payload may be guessed'),
    writeEspImage: null,
  },
};

// ---- STM32: named stubs ------------------------------------------------------
const stm32 = {
  id: 'stm32',
  implemented: false,
  reason: 'STMicroelectronics:stm32@2.12.0 is not installed in this worktree and the per-board include/memmap harvest profile is not implemented',
  core: '2.12.0',
  target: 'thumbv7m-none-eabi',
  package: 'elf',
  fqbns: [
    'STMicroelectronics:stm32:GenF4:pnum=NUCLEO_F411RE',
    'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
  ],
  hooks: {
    transformIncludeTree: stub(
      'stm32.transformIncludeTree',
      'per-board STM32 CMSIS/HAL include-tree transform is not implemented (plan §4 checklist step 2)'),
    transformLinkerScript: stub(
      'stm32.transformLinkerScript',
      'STM32 LLD-compatible linker-script copy (F1 vs F4 flash/RAM, KEEP shapes) is not implemented (plan §7 seam checks)'),
    bootArtifacts: stub(
      'stm32.bootArtifacts',
      'STM32 boot artifact list (none / board-specific bootloader) is not implemented'),
    writeEspImage: null,
  },
};

// ---- ESP32: named stubs ------------------------------------------------------
const esp32 = {
  id: 'esp32',
  implemented: false,
  reason: 'Xtensa lld linker-script differences (plan R1) and the ESP app-image + merged .bin writer are not implemented',
  core: '3.3.10',
  target: 'xtensa-esp-elf',
  package: 'merged-bin',
  fqbns: ['esp32:esp32:esp32', 'esp32:esp32:esp32s3'],
  hooks: {
    transformIncludeTree: stub(
      'esp32.transformIncludeTree',
      'ESP32 IDF include-tree transform is not implemented (plan §5.2 harvest profile)'),
    transformLinkerScript: stub(
      'esp32.transformLinkerScript',
      'ESP32 Xtensa LLD-compatible linker-script copy is not implemented (plan §7 / R1)'),
    bootArtifacts: stub(
      'esp32.bootArtifacts',
      'ESP32 boot artifact list (bootloader.bin, partitions.bin, boot_app0.bin) is not implemented (plan §5.2)'),
    // ESP image writer hook: ({packPath, packBuf, plan, meta, ctx}) -> {bytes, sha256}
    writeEspImage: stub(
      'esp32.writeEspImage',
      'ESP image writer (magic 0xE9, segment headers, checksum, [bootloader@0x0][partitions@0x8000][boot_app0@0xe000][app@0x10000] merge) is not implemented (plan §6.6 / R1)'),
  },
};

export const FAMILIES = Object.freeze({ rp2040, avr, stm32, esp32 });

export function getFamily(id) {
  const f = FAMILIES[id];
  if (!f) throw new Error(`[${id}]: unknown family (known: ${Object.keys(FAMILIES).join(', ')})`);
  return f;
}

/** Fail loudly before any harvest work for an unimplemented family. */
export function assertImplemented(id) {
  const f = getFamily(id);
  if (!f.implemented) throw new Error(`[${id}] ${f.reason}`);
  return f;
}

/** Named reason for an unsupported (family, FQBN) pair, or null if supported. */
export function fqbnReason(id, fqbn) {
  const f = getFamily(id);
  if (!f.implemented) return `[${id}] ${f.reason}`;
  const r = f.unimplementedFqbns?.[fqbn];
  if (r) return `[${id}/${fqbn}] ${r}`;
  if (!f.fqbnProfiles?.[fqbn]) return `[${id}/${fqbn}] no harvest profile registered`;
  return null;
}
export function profileFor(id, fqbn) {
  const f = getFamily(id);
  return f.fqbnProfiles?.[fqbn] || null;
}
/** Hooks for one FQBN: per-board overrides win over family defaults. */
export function hooksFor(id, fqbn) {
  const f = getFamily(id);
  return { ...f.hooks, ...(f.fqbnHooks?.[fqbn] || {}) };
}
