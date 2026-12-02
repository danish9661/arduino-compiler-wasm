#!/usr/bin/env node
// Reference implementation of plan §11: family not ready + failed browser
// build => run the PREBUILT ELF for the same sketch/fqbn and say so honestly.
// This is a reference module only; no UI repository is touched. It NEVER
// relabels a failed build as a pass and NEVER claims L1/L2.

export const FALLBACK_MESSAGE = 'compile not available in browser for this board yet; running prebuilt firmware';
export class FallbackError extends Error {
  constructor(code, detail) {
    super(`[esp32-fallback] ${code}: ${detail}`);
    this.name = 'FallbackError';
    this.code = code;
  }
}
function key(fqbn, sketch) { return `${fqbn}/${sketch}`; }

/**
 * @param {object} o
 * @param {boolean} o.ready                family ready gate from families.json
 * @param {object} o.buildResult           result of the attempted browser build
 * @param {object} o.prebuiltIndex         { "<fqbn>/<sketch>": {elf, sha256} }
 * @param {string} o.fqbn
 * @param {string} o.sketch
 * @returns {{source:'prebuilt'|'candidate', elf:string|null, sha256:string|null,
 *            message:string|null, buildOk:boolean, level:'PREBUILT'|'BROWSER',
 *            claims:{L1:boolean,L2:boolean}}}
 */
export function resolveEsp32Fallback({ ready, buildResult, prebuiltIndex, fqbn, sketch }) {
  if (!fqbn || !sketch) throw new FallbackError('MISSING_KEY', 'fqbn and sketch are required');
  if (!prebuiltIndex || typeof prebuiltIndex !== 'object') {
    throw new FallbackError('NO_INDEX', 'prebuilt ELF index is required');
  }
  const buildOk = !!(buildResult && buildResult.ok === true);

  // A successful browser build is used as-is; no fallback, no message.
  if (buildOk && ready === true) {
    return { source: 'candidate', elf: buildResult.elf ?? null, sha256: buildResult.sha256 ?? null,
      message: null, buildOk: true, level: 'BROWSER', claims: { L1: false, L2: false } };
  }

  // A ready family must NOT silently fall back on a failed build (plan §11).
  if (ready === true && !buildOk) {
    throw new FallbackError('READY_BUILD_FAILED',
      'family is ready; a failed browser build must be reported, never replaced by prebuilt firmware');
  }

  // Not-ready family: prebuilt ELF is the documented path, even if a browser
  // build was attempted and failed. The failure stays visible in buildOk.
  const k = key(fqbn, sketch);
  const entry = prebuiltIndex[k];
  if (!entry || !entry.elf) {
    throw new FallbackError('NO_PREBUILT', `no prebuilt ELF for ${k}`);
  }
  return {
    source: 'prebuilt', elf: entry.elf, sha256: entry.sha256 ?? null,
    message: FALLBACK_MESSAGE,
    buildOk: false, // preserved on purpose: this was NOT a successful compile
    level: 'PREBUILT',
    claims: { L1: false, L2: false },
  };
}

/** Guard used by the UI reference: a fallback is never a pass. */
export function assertNotRelabelled(result) {
  if (result.source === 'prebuilt' && result.buildOk === true) {
    throw new FallbackError('FAKE_PASS', 'a prebuilt fallback cannot be recorded as a successful build');
  }
  if (result.claims?.L1 || result.claims?.L2) {
    throw new FallbackError('FAKE_LEVEL', 'prebuilt fallback must not claim L1 or L2');
  }
  return true;
}
