// PROTOTYPE — see src/compile/README.md. Selects and substitutes a link step;
// never invokes ld.lld here and never claims a link happened.
import { substitute, findStep, type Plan } from './plan.ts';

export const SUPPORTED_FAMILIES = new Set(['avr', 'rp2040', 'stm32', 'esp32']);
export class UnsupportedFamilyError extends Error {
  constructor(family: string) {
    super(`unsupported family '${family}': no artifact/package contract in this prototype`);
    this.name = 'UnsupportedFamilyError';
  }
}

export interface LinkCommand { tool: string; argv: string[] }

export function selectLinkCommand(
  plan: Plan,
  vars: { objs: string[]; libs: string[]; linkerScript?: string; out?: string },
): LinkCommand {
  if (!SUPPORTED_FAMILIES.has(plan.family)) throw new UnsupportedFamilyError(plan.family);
  const step = findStep(plan, 'link');
  const argv = substitute(step.argv, {
    OBJS: vars.objs,
    LIBS: vars.libs,
    LINKER_SCRIPT: vars.linkerScript ?? '/link/memmap_default.ld',
    OUT: vars.out ?? plan.artifacts?.elf ?? '/build/app.elf',
    IN: plan.artifacts?.elf ?? '/build/app.elf',
    INCLUDES: plan.includes ?? [],
    DEFINES: plan.defines ?? [],
  });
  return { tool: step.tool, argv };
}
