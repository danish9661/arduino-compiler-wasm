// AVR-owned local registry snapshot for the family-hook contract test.
// Deliberately does NOT import or copy the main-lane packs/families.mjs, which
// is owned by the RP2040 lane and may gain unrelated boards at any time.
import { familyDescriptor } from './avr-family-hook.mjs';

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
const other = (id, core, fqbns, reason) => ({
  id, implemented: false, reason, core, target: id, package: 'elf', fqbns,
  hooks: { transformIncludeTree: stub(`${id}.transformIncludeTree`, reason),
    transformLinkerScript: stub(`${id}.transformLinkerScript`, reason),
    bootArtifacts: stub(`${id}.bootArtifacts`, reason), writeEspImage: null },
});
export const FAMILIES = Object.freeze({
  avr: { ...familyDescriptor },
  rp2040: other('rp2040', '6.0.0', ['rp2040:rp2040:rpipico'], 'owned by the RP2040 lane; not used by AVR tests'),
  stm32: other('stm32', '2.12.0', ['STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8'], 'owned by the STM32 lane; not used by AVR tests'),
  esp32: other('esp32', '3.3.10', ['esp32:esp32:esp32'], 'owned by the ESP32 lane; not used by AVR tests'),
});
export function getFamily(id) {
  const f = FAMILIES[id];
  if (!f) throw new Error(`[${id}]: unknown family`);
  return f;
}
export function assertImplemented(id) {
  const f = getFamily(id);
  if (!f.implemented) throw new Error(`[${id}] ${f.reason}`);
  return f;
}
export function fqbnReason(id, fqbn) {
  const f = getFamily(id);
  if (!f.implemented) return `[${id}] ${f.reason}`;
  return f.unimplementedFqbns?.[fqbn] || null;
}
