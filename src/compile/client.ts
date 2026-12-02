// PROTOTYPE — see src/compile/README.md. No frontend repo, no worker endpoint,
// no compile server. This module never runs a compile and never returns an ELF.
import type { Plan } from './plan.ts';
import { handleBuild, type BuildRequest, type BuildResult } from './worker.ts';

export interface CompileRequest {
  fqbn: string;
  files: Record<string, string>;
  plan: Plan;
  toolchainReady: boolean;
}

export class CompileUnavailableError extends Error {
  constructor(msg: string) { super(`compile-unavailable: ${msg}`); this.name = 'CompileUnavailableError'; }
}

/** Prototype entry point. The real client will postMessage to a module worker. */
export async function compileCode(req: CompileRequest): Promise<BuildResult> {
  const workerReq: BuildRequest = {
    plan: req.plan, files: req.files, toolchainReady: req.toolchainReady,
  };
  return handleBuild(workerReq);
}

export function isNodeRuntime(): boolean {
  return typeof (globalThis as any).window === 'undefined';
}
