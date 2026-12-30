// Shared compiler backend contract for Clang and GCC-WASM.
// Matches the target architecture:
//   - An unsupported backend throws; it never falls back silently.
//   - Results record the backend id and compiler version that actually ran.
//   - Cache keys include the backend id so Clang and GCC artifacts never collide.

export function validateBackend(backend) {
  if (!backend || typeof backend !== 'object') {
    throw new TypeError('Backend must be an object');
  }
  if (backend.id !== 'clang' && backend.id !== 'gcc') {
    throw new TypeError(`Backend id must be 'clang' or 'gcc', got ${backend.id}`);
  }
  for (const fn of ['supports', 'load', 'build']) {
    if (typeof backend[fn] !== 'function') {
      throw new TypeError(`Backend '${backend.id}' is missing required function '${fn}'`);
    }
  }
  return backend;
}

export function normalizeBackendResult({
  id,
  ok,
  compilerBackend,
  compilerVersion = null,
  fqbn,
  artifact = null,
  steps = [],
  error = null,
  resolvedLibraries = [],
  missingHeaders = [],
  totalMs = 0,
}) {
  return {
    type: 'result',
    id,
    ok: Boolean(ok),
    compilerBackend,
    compilerVersion,
    fqbn,
    artifact,
    steps,
    error,
    resolvedLibraries,
    missingHeaders,
    totalMs,
  };
}
