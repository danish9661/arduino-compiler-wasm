// PROTOTYPE — see src/compile/README.md. Browser-side toolchain loading:
// fetch clang.wasm + include.tgz through the Cache API, compile ONCE with
// compileStreaming, instantiate a FRESH instance per tool run (a WASI trap must
// not poison the next).
import { CACHE_KEYS, getOrSet } from './cache.ts';
import type { Plan } from './plan.ts';

export interface Toolchain {
  module: WebAssembly.Module;
  includeBytes: Uint8Array;
  instantiate(imports: WebAssembly.Imports): WebAssembly.Instance;
}

export async function loadToolchain(version: string, base: string): Promise<Toolchain> {
  const [includeBytes, wasmBytes] = await Promise.all([
    getOrSet(CACHE_KEYS.includes(version), async () => {
      const r = await fetch(`${base}/toolchain/${version}/include.tgz`);
      if (!r.ok) throw new Error(`include.tgz fetch failed: ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    }),
    getOrSet(CACHE_KEYS.toolchain(version), async () => {
      const r = await fetch(`${base}/toolchain/${version}/clang.wasm`);
      if (!r.ok) throw new Error(`clang.wasm fetch failed: ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    }),
  ]);
  const module = await WebAssembly.compileStreaming(new Response(wasmBytes, {
    headers: { 'Content-Type': 'application/wasm' },
  }));
  return { module, includeBytes, instantiate: (imports) => new WebAssembly.Instance(module, imports) };
}

export function toolSteps(plan: Plan) { return plan.steps; }
