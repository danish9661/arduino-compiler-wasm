// PROTOTYPE — see src/compile/README.md. Artifact selection per plan §6.6.
// Returns a path + runner key from plan.json; no objcopy/UF2/image merge runs here.
import { SUPPORTED_FAMILIES, UnsupportedFamilyError } from './link.ts';
import type { Plan } from './plan.ts';

export interface ArtifactSelection {
  family: string;
  path: string;
  runnerKey: 'hex' | 'uf2' | 'elf' | 'merged-bin';
  needsPackaging: boolean;
  note: string;
}

const TABLE: Record<string, { key: keyof Plan['artifacts']; runner: ArtifactSelection['runnerKey']; packaging: boolean; note: string }> = {
  avr: { key: 'hex', runner: 'hex', packaging: true, note: 'llvm-objcopy -O ihex from ELF' },
  rp2040: { key: 'uf2', runner: 'uf2', packaging: true, note: 'prepend boot2.bin then wrap 256-byte UF2 blocks' },
  stm32: { key: 'elf', runner: 'elf', packaging: false, note: 'runner consumes ELFBASE64: directly' },
  esp32: { key: 'bin', runner: 'merged-bin', packaging: true, note: 'merge bootloader/partitions/boot_app0/app image' },
};

export function selectArtifact(plan: Plan): ArtifactSelection {
  if (!SUPPORTED_FAMILIES.has(plan.family)) throw new UnsupportedFamilyError(plan.family);
  const rule = TABLE[plan.family];
  const artifacts = plan.artifacts ?? {} as Record<string, string>;
  const pathFromPlan = artifacts[rule.key];
  const needsPackaging = !pathFromPlan || rule.packaging;
  return {
    family: plan.family,
    path: pathFromPlan ?? artifacts.elf ?? '/build/app.elf',
    runnerKey: rule.runner,
    needsPackaging,
    note: needsPackaging ? `${rule.note} (not performed in this prototype)` : rule.note,
  };
}
