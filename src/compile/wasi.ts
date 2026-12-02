// PROTOTYPE — see src/compile/README.md. Thin wrapper around the tested
// in-memory WASI host prototype at eval/wasi-host/wasi.mjs. Production worker
// code does not exist in this worktree; no build is performed here.
import { WASIHost, createWasiImports, ERRNO, WasiExitError } from '../../eval/wasi-host/wasi.mjs';

export { WASIHost, ERRNO, WasiExitError };

export interface WasiOptions {
  args?: string[];
  env?: Record<string, string>;
  files?: Record<string, string | Uint8Array>;
  preopens?: string[];
  stdin?: string | Uint8Array;
  errnoAddr?: number | null;
}

export function createWasi(opts: WasiOptions = {}) {
  const host = new WASIHost(opts);
  const imports = createWasiImports(host);
  return {
    host,
    imports,
    attach(instance: WebAssembly.Instance) { return host.attach(instance); },
    output() { return host.output; },
  };
}
