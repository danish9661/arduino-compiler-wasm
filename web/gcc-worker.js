// Dedicated Web Worker for in-browser AVR GCC-WASM compilation.
// Never falls back silently to Clang: errors are returned with GCC's own stderr.

import { loadAvrGccToolchain, AVR_GCC_BOARDS, isAvrGccSupported } from './gcc-toolchain.js';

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
  const { id, fqbn, source, baseUrl = null, archiveUrl = null, sha256: expectedSha = undefined } = msg;
  const t0 = performance.now();

  if (!isAvrGccSupported(fqbn)) {
    const message = `E_GCC_BOARD_UNSUPPORTED: GCC-WASM in the browser currently supports AVR (${Object.keys(AVR_GCC_BOARDS).join(', ')}), got ${fqbn}`;
    progress(id, 'error', message, 100);
    self.postMessage({
      type: 'result', id, ok: false, compilerBackend: 'gcc', fqbn,
      artifact: null, error: { step: 'preflight', message }, totalMs: Math.round(performance.now() - t0),
    });
    return;
  }

  try {
    const loadOpts = baseUrl ? { baseUrl } : { archiveUrl: archiveUrl || undefined, sha256: expectedSha };
    const ctx = await loadAvrGccToolchain(loadOpts, (step, text, pct) => progress(id, step, text, pct));
    progress(id, 'compile', `Compiling ${fqbn} with AVR GCC-WASM…`, 85);

    const src = String(source ?? '');
    const cpp = /^\s*#\s*include\s*[<"]Arduino\.h[">]/m.test(src) ? src : `#include <Arduino.h>\n${src}`;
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
      self.postMessage({
        type: 'result', id, ok: false, compilerBackend: 'gcc', fqbn,
        artifact: null, error: { step: 'gcc', message: log, stderr: log },
        totalMs: Math.round(performance.now() - t0),
      });
      return;
    }

    const hexBytes = enc.encode(buildRes.hex);
    const sha256 = await sha256Hex(hexBytes);
    progress(id, 'done', `AVR GCC-WASM built ${hexBytes.length} bytes (${sha256.slice(0, 12)}…)`, 100);
    self.postMessage({
      type: 'result',
      id,
      ok: true,
      compilerBackend: 'gcc',
      fqbn,
      artifact: {
        name: 'sketch.ino.hex',
        format: 'ihex',
        size: hexBytes.length,
        sha256,
        bytes: hexBytes.buffer,
      },
      steps: [{ tool: 'avr-gcc', ms: Math.round(performance.now() - t0), ok: true }],
      error: null,
      totalMs: Math.round(performance.now() - t0),
    }, [hexBytes.buffer]);
  } catch (err) {
    const message = `${err?.name || 'Error'}: ${err?.message || String(err)}`;
    progress(id, 'error', message, 100);
    self.postMessage({
      type: 'result', id, ok: false, compilerBackend: 'gcc', fqbn,
      artifact: null, error: { step: 'gcc-worker', message },
      totalMs: Math.round(performance.now() - t0),
    });
  }
});
