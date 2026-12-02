// Browser-facing alias for the engine's core-library policy.
//
// The policy itself lives in src/engine/libraries.js and the defaults are data
// in data/core-libraries.json. Keeping one implementation means the UI, a Node
// adapter and the future npm package cannot disagree about what is built in.
// Browser import: on Pages the app is served under /arduino-compiler-wasm/,
// so the engine is at ./src/engine, not ../src/engine.
import {
  DEFAULT_CORE_POLICY,
  isBuiltinLibrary as engineIsBuiltinLibrary,
} from './src/engine/libraries.js';

export const BUILTIN_LIBRARY_NAMES = DEFAULT_CORE_POLICY.builtin;

/** @param {string} name @param {any} [policy] */
export function isBuiltinLibrary(name, policy = DEFAULT_CORE_POLICY) {
  return engineIsBuiltinLibrary(name, policy);
}
