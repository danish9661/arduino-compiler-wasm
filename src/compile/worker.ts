// PROTOTYPE — see src/compile/README.md. This is NOT the frontend worker and
// is not wired to any runner. It refuses to fake a build: without the real
// toolchain + packs it returns a named compile-unavailable error, never an old ELF.
import { checkFlagsHash, substitute, findStep, type Plan } from './plan.ts';

export interface BuildRequest { plan: Plan; files: Record<string, string>; toolchainReady: boolean }

export interface BuildResult {
  ok: boolean;
  steps: Array<{ id: string; argv: string[] }>;
  error?: { kind: 'flagsHash' | 'compile-unavailable' | 'not-implemented'; message: string };
}

export class CompileUnavailableError extends Error {
  constructor(reason: string) {
    super(`compile-unavailable: ${reason}`); this.name = 'CompileUnavailableError';
  }
}

export function planBuild(req: BuildRequest): BuildResult {
  checkFlagsHash(req.plan);
  const steps = req.plan.steps.map(step => ({
    id: step.id,
    argv: substitute(step.argv, {
      IN: req.files[step.id] ?? '/project/sketch.cpp',
      OUT: `/build/${step.id}.o`,
      INCLUDES: req.plan.includes,
      OBJS: req.plan.steps.filter(s => s.tool === 'clang' || s.tool === 'clang++')
        .map(s => `/build/${s.id}.o`),
      LIBS: ['/link/libc.a', '/link/libgcc.a'],
    }),
  }));
  return { ok: true, steps };
}

export function handleBuild(req: BuildRequest): BuildResult {
  try {
    checkFlagsHash(req.plan);
    if (!req.toolchainReady) throw new CompileUnavailableError('toolchain/packs not cached; no compiled artifact is available');
    const planned = planBuild(req);
    // Execution of clang/ld.lld inside WASI belongs to the real worker (M1).
    // This prototype never claims a build happened.
    throw new Error(`not-implemented: ${planned.steps.length} planned step(s), no WASI execution in this prototype`);
  } catch (e) {
    const err = e as Error;
    const kind = err.name === 'FlagsHashMismatch' ? 'flagsHash'
      : err.name === 'CompileUnavailableError' ? 'compile-unavailable' : 'not-implemented';
    return { ok: false, steps: [], error: { kind, message: err.message } };
  }
}

export const linkStep = (plan: Plan) => findStep(plan, 'link');
