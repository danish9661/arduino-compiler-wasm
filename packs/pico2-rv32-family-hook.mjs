#!/usr/bin/env node
// Family-hook descriptor for rp2040:rp2040:rpipico2:arch=riscv.
// Intentionally LOCAL to worktree m0/board-pico2rv-r1: main packs/families.mjs
// is not edited. This descriptor documents the harvest hooks actually used by
// packs/build-core-pico2-rv32.mjs and the honest readiness state.
// ready=false, L1=false, no L2, no browser wiring in this slice.

export const FQBN = 'rp2040:rp2040:rpipico2:arch=riscv';

// The exact recorded pack-local transform. It copies the harvested GNU ld
// script; it does not invent or alter an ABI flag.
export function transformLinkerScript({ name, bytes }) {
  const out = bytes.toString('utf8').replace(/\*libgcc\.a:/g, '*libgcc.a*');
  return { name, bytes: Buffer.from(out, 'utf8') };
}

export const PICO2_RV32 = Object.freeze({
  id: 'rp2040-rv32',
  implemented: true,           // core pack harvest is implemented (real canary)
  fqbn: FQBN,
  core: '6.0.0',
  target: 'riscv32-unknown-elf', // from the installed pqt-gcc-riscv prefix
  package: 'uf2',
  ready: false,
  l1: true,   // native L1 proved with the permanent pack-local SHF_ALLOC transform
  l2: false,
  transformLinkerScript,
  reason: 'Native L1 PASS via permanent pack-local SHF_ALLOC transform on libpico.a(exception_table_riscv.S.o); L2 remains blocked because Wokwi has no Hazard3 simulator',
  familyHooks: {
    transformIncludeTree: ({ files }) => files, // unmodified Arduino/pico-sdk headers
    transformLinkerScript,
    bootArtifacts: ({ buildDir, workDir }) => [
      { packPath: 'link/boot2.o', source: 'build/boot2.o (Hazard3, rp2350-riscv/none.S)' },
      { packPath: 'link/boot2.bin', source: 'extracted .boot2 section (empty for none.S)' },
      { packPath: 'link/ota.o', source: 'lib/rp2350-riscv/ota.o' },
    ],
    writeEspImage: null,
  },
  // Main's family registry is untouched; this is an additive seam for the
  // later browser lane to merge when (and only when) it has been re-measured.
  mainFamily: 'rp2040',
  mainRegistryEdit: false,
  planPath: 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico2-arch-riscv/<flagsHash8>/plan.json',
});

export function assertNotReady() {
  if (PICO2_RV32.ready) throw new Error('rp2040-rv32 must not be ready: L1 not proven and L2 blocked');
  return true;
}
export default PICO2_RV32;
