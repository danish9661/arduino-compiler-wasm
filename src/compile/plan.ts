// PROTOTYPE — src/compile/ lives in the wasm-compiler worktree, NOT in the
// OpenHW-studio-frontend repo. The real frontend is absent here; nothing in
// this file is wired into the app and no build/execution claim is made.
import { flagsHash, abiFlagsFrom } from './hash.ts';

export type PlanScalar = string;
export type PlanList = string[];
export type PlanValue = PlanScalar | PlanList;

export interface PlanStep {
  id: string;
  tool: 'clang' | 'clang++' | 'ld.lld' | 'llvm-objcopy' | 'clang-preprocess';
  argv: string[];
}

export interface Plan {
  schema: 1;
  kind: 'core' | 'sketch';
  family: string;
  fqbn: string;
  coreVersion: string;
  target: string;
  flagsHash: string;
  defines: string[];
  includes: string[];
  steps: PlanStep[];
  artifacts: Record<string, string>;
  abiFlags?: string[];
  pack?: Record<string, string>;
}

export class FlagsHashMismatch extends Error {
  constructor(expected: string, actual: string) {
    super(`flagsHash mismatch: plan expects ${expected}, computed ${actual}; refusing to link`);
    this.name = 'FlagsHashMismatch';
  }
}

/** Replace {{KEY}} placeholders without reimplementing platform.txt expansion. */
export function substitute(argv: readonly string[], vars: Record<string, PlanValue>): string[] {
  const out: string[] = [];
  for (const token of argv) {
    const m = token.match(/^\{\{([A-Z_]+)\}\}$/);
    if (m && m[1] in vars) {
      const value = vars[m[1]];
      if (Array.isArray(value)) out.push(...value);
      else out.push(value);
      continue;
    }
    let replaced = token;
    for (const [k, value] of Object.entries(vars)) {
      const scalar = Array.isArray(value) ? value.join(' ') : value;
      replaced = replaced.split(`{{${k}}}`).join(scalar);
    }
    out.push(replaced);
  }
  return out;
}

/** Canonical pack-format hash: sha256(canonicalJSON({defines, flags})). */
export function computeFlagsHash(plan: Pick<Plan, 'defines' | 'steps'> & { abiFlags?: string[] }): string {
  const flags = plan.abiFlags ?? abiFlagsFrom(plan.steps.flatMap(s => s.argv));
  return flagsHash({ flags, defines: plan.defines });
}

export function checkFlagsHash(plan: Plan): void {
  const actual = computeFlagsHash(plan);
  if (actual !== plan.flagsHash) throw new FlagsHashMismatch(plan.flagsHash, actual);
}

export function findStep(plan: Plan, id: string): PlanStep {
  const step = plan.steps.find(s => s.id === id);
  if (!step) throw new Error(`plan has no step '${id}'`);
  return step;
}
