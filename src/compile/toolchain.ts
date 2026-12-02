// PROTOTYPE — see src/compile/README.md. Browser-side toolchain loading:
// fetch brotli payload through the Cache API, compile ONCE with compileStreaming,
// instantiate a FRESH instance per tool run (a WASI trap must not poison the next).
//
// NOTE: this prototype targets the planned clang-v1 manifest layout, which
// includes bundle.json. The production clang-v3 path (web/toolchain.js) uses
// the two-file reference set (clang.wasm + include.tgz) and never fetches it.
import { CACHE_KEYS, getOrSet } from './cache.ts';
import type { Plan } from './plan.ts';

export interface ToolchainBundle {
  version: string;
  tools: Record<string, string>;
  includeArchive: string;
}

export interface Toolchain {
  module: WebAssembly.Module;
  bundle: ToolchainBundle;
  instantiate(imports: WebAssembly.Imports): WebAssembly.Instance;
}

export async function loadToolchain(version: string, base: string): Promise<Toolchain> {
  const bundleBytes = await getOrSet(CACHE_KEYS.bundle(version), async () => {
    const r = await fetch(`${base}/toolchain/${version}/bundle.json`);
    if (!r.ok) throw new Error(`bundle.json fetch failed: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  });
  const bundle = JSON.parse(new TextDecoder().decode(bundleBytes)) as ToolchainBundle;

  const wasmBytes = await getOrSet(CACHE_KEYS.toolchain(version), async () => {
    // The static origin serves `Content-Encoding: br`; fetch() transparently
    // decompresses, so the cache holds the uncompressed module bytes.
    const r = await fetch(`${base}/toolchain/${version}/${bundle.tools.clang}`);
    if (!r.ok) throw new Error(`clang.wasm fetch failed: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  });
  const module = await WebAssembly.compileStreaming(new Response(wasmBytes, {
    headers: { 'Content-Type': 'application/wasm' },
  }));
  return { module, bundle, instantiate: (imports) => new WebAssembly.Instance(module, imports) };
}

export function toolSteps(plan: Plan) { return plan.steps; }
