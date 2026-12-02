import { FAMILIES as MAIN } from '/home/danish1075/Pictures/wasm-compiler/packs/families.mjs';
import { esp32FamilyHook } from '/home/danish1075/Pictures/wasm-compiler/packs/esp32-family-hook.mjs';
export const FAMILIES = { ...MAIN, esp32: esp32FamilyHook };
export const getFamily = (id) => FAMILIES[id];
export function assertImplemented(id) { const f = getFamily(id); if (!f?.implemented) throw new Error(id + ': ' + f?.reason); return f; }
export function fqbnReason(id, fqbn) { const f = getFamily(id); return f.unimplementedFqbns?.[fqbn] ?? null; }
