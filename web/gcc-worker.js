// Dedicated Web Worker for in-browser AVR GCC-WASM compilation.
// Never falls back silently to Clang: errors are returned with GCC's own stderr.

import {
  loadAvrGccToolchain,
  loadGccToolchainArchive,
  unpackSysrootArchive,
  buildNonAvrGccSketch,
  AVR_GCC_BOARDS,
  isAvrGccSupported,
} from './gcc-toolchain.js';
import { resolveGccLibraries } from './gcc-resolver.js';
import { gccLibCacheKey, getCachedGccLib } from './gcc-lib-cache.js';
import { normalizeBackendResult } from './backends/interface.js';

const enc = new TextEncoder();

async function sha256Hex(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function progress(id, step, message, pct) {
  self.postMessage({ type: 'progress', id, step, message, pct });
}

self.addEventListener('message', async (ev) => {
  const msg = ev.data || {};
  if (msg.type !== 'build-gcc') return;
  const {
    id, fqbn, source, baseUrl = null, archiveUrl = null, sha256: expectedSha = undefined,
    libraries = [], preferredNames = [], flagsHash = 'default',
    toolchainKey = null, plan = null, sysrootBytes = null, sysrootUrl = null, sysrootGzip = true,
  } = msg;
  const t0 = performance.now();

  // Non-AVR full browser linking path (uses exported plan.json + sysroot.tar[.gz]).
  if (!isAvrGccSupported(fqbn) && plan && toolchainKey && (sysrootBytes || sysrootUrl)) {
    try {
      progress(id, 'load', `Loading ${toolchainKey} GCC-WASM toolchain…`, 10);
      const tc = await loadGccToolchainArchive(toolchainKey, {}, (step, text, pct) => progress(id, step, text, pct));
      let rawSysroot = sysrootBytes ? new Uint8Array(sysrootBytes) : null;
      if (!rawSysroot && sysrootUrl) {
        progress(id, 'sysroot', `Downloading ${fqbn} sysroot archive…`, 18);
        const r = await fetch(sysrootUrl);
        if (!r.ok) throw new Error(`HTTP ${r.status} fetching sysroot ${sysrootUrl}`);
        rawSysroot = new Uint8Array(await r.arrayBuffer());
      }
      const sysrootFiles = await unpackSysrootArchive(rawSysroot, {
        gzip: sysrootGzip,
        expectedSha256: plan.sysroot?.sha256 || null,
      });
      const built = await buildNonAvrGccSketch(
        tc, plan, sysrootFiles, String(source ?? ''),
        (step, text, pct) => progress(id, step, text, pct),
      );
      if (!built.ok) {
        const log = String(built.stderr || built.stdout || `${built.step} failed`);
        self.postMessage(normalizeBackendResult({
          id, ok: false, compilerBackend: 'gcc', compilerVersion: toolchainKey, fqbn,
          error: { step: built.step, message: log, stderr: log },
          totalMs: Math.round(performance.now() - t0),
        }));
        return;
      }
      const outBytes = built.bin || built.elf;
      const sha256 = await sha256Hex(outBytes);
      const transfer = outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength);
      self.postMessage(normalizeBackendResult({
        id,
        ok: true,
        compilerBackend: 'gcc',
        compilerVersion: toolchainKey,
        fqbn,
        artifact: {
          name: `sketch.ino.${built.ext}`,
          format: built.ext,
          size: outBytes.length,
          sha256,
          bytes: transfer,
        },
        steps: [
          { tool: 'cc1plus', ok: true },
          { tool: `${plan.wasmPrefix || plan.prefix}-as`, ok: true },
          { tool: `${plan.wasmPrefix || plan.prefix}-ld`, ok: true },
          ...(built.bin ? [{ tool: `${plan.wasmPrefix || plan.prefix}-objcopy`, ok: true }] : []),
        ],
        totalMs: Math.round(performance.now() - t0),
      }), [transfer]);
    } catch (err) {
      const message = `${err?.name || 'Error'}: ${err?.message || String(err)}`;
      progress(id, 'error', message, 100);
      self.postMessage(normalizeBackendResult({
        id, ok: false, compilerBackend: 'gcc', compilerVersion: toolchainKey, fqbn,
        error: { step: 'gcc-non-avr', message }, totalMs: Math.round(performance.now() - t0),
      }));
    }
    return;
  }

  if (!isAvrGccSupported(fqbn)) {
    const message = `E_GCC_BOARD_UNSUPPORTED: GCC-WASM full browser linking currently supports AVR (${Object.keys(AVR_GCC_BOARDS).join(', ')}); pass { toolchainKey, plan, sysrootUrl|sysrootBytes } for ${fqbn}`;
    progress(id, 'error', message, 100);
    self.postMessage(normalizeBackendResult({
      id, ok: false, compilerBackend: 'gcc', compilerVersion: null, fqbn,
      error: { step: 'preflight', message }, totalMs: Math.round(performance.now() - t0),
    }));
    return;
  }

  try {
    const loadOpts = baseUrl ? { baseUrl } : { archiveUrl: archiveUrl || undefined, sha256: expectedSha };
    const ctx = await loadAvrGccToolchain(loadOpts, (step, text, pct) => progress(id, step, text, pct));
    progress(id, 'compile', `Compiling ${fqbn} with AVR GCC-WASM…`, 85);

    const src = String(source ?? '');
    const cpp = /^\s*#\s*include\s*[<"]Arduino\.h[">]/m.test(src) ? src : `#include <Arduino.h>\n${src}`;
    let resolvedLibraries = [];
    let missingHeaders = [];
    if (Array.isArray(libraries) && libraries.length > 0) {
      const resolved = resolveGccLibraries({
        sketchSources: [cpp],
        libraries,
        preferredNames: new Set(preferredNames),
      });
      resolvedLibraries = await Promise.all(resolved.used.map(async (lib) => {
        let cached = false;
        if (lib.name && lib.version) {
          try {
            const spec = { name: lib.name, version: lib.version, gccVersion: '7.3.0', flagsHash };
            gccLibCacheKey(spec);
            cached = Boolean(await getCachedGccLib(spec));
          } catch {}
        }
        return { name: lib.name, version: lib.version || null, cached };
      }));
      missingHeaders = resolved.missing;
    }

    const boardCfg = AVR_GCC_BOARDS[fqbn];
    const buildRes = ctx.buildSketch(ctx.tc, {
      sketch: cpp,
      arduino: ctx.arduino,
      board: boardCfg,
      cache: ctx.coreCache,
    });

    if (!buildRes.ok) {
      const log = String(buildRes.log || 'AVR GCC-WASM compilation failed');
      progress(id, 'error', log.slice(0, 400), 100);
      self.postMessage(normalizeBackendResult({
        id, ok: false, compilerBackend: 'gcc', compilerVersion: '7.3.0', fqbn,
        error: { step: 'gcc', message: log, stderr: log },
        resolvedLibraries, missingHeaders,
        totalMs: Math.round(performance.now() - t0),
      }));
      return;
    }

    const hexBytes = enc.encode(buildRes.hex);
    const sha256 = await sha256Hex(hexBytes);
    progress(id, 'done', `AVR GCC-WASM built ${hexBytes.length} bytes (${sha256.slice(0, 12)}…)`, 100);
    self.postMessage(normalizeBackendResult({
      id,
      ok: true,
      compilerBackend: 'gcc',
      compilerVersion: '7.3.0',
      fqbn,
      artifact: {
        name: 'sketch.ino.hex',
        format: 'ihex',
        size: hexBytes.length,
        sha256,
        bytes: hexBytes.buffer,
      },
      steps: [{ tool: 'avr-gcc', ms: Math.round(performance.now() - t0), ok: true }],
      resolvedLibraries,
      missingHeaders,
      totalMs: Math.round(performance.now() - t0),
    }), [hexBytes.buffer]);
  } catch (err) {
    const message = `${err?.name || 'Error'}: ${err?.message || String(err)}`;
    progress(id, 'error', message, 100);
    self.postMessage(normalizeBackendResult({
      id, ok: false, compilerBackend: 'gcc', compilerVersion: null, fqbn,
      error: { step: 'gcc-worker', message }, totalMs: Math.round(performance.now() - t0),
    }));
  }
});
