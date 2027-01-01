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
import { parseELF, uf2Image } from './elf-package.js';
import { makeEspImage, mergeEspImage } from './esp32-image.js';
import { buildLittleFsImage } from './littlefs-writer.js';
import { mountZephyrCompatHeaders, usesZephyrHeaders, ZEPHYR_COMPAT_ROOT } from './zephyr-compat.js';
import { applyZephyrUserConfigs } from './zephyr-config.js';
import { decodePackBytes, parsePackTar } from './toolchain.js';
import { matchCachedBundleResponse } from './bundle-manager.js';

const catalogLibCache = new Map();

async function fetchCatalogPackResponse(lib) {
  try {
    const hitGcc = await matchCachedBundleResponse(lib.url, 'gcc', lib.family || null);
    if (hitGcc) return hitGcc;
  } catch {}
  try {
    const hitClang = await matchCachedBundleResponse(lib.url, 'clang', lib.family || null);
    if (hitClang) return hitClang;
  } catch {}
  return fetch(lib.url);
}

/**
 * Fetch, verify, decode, and extract source/header files for non-builtin
 * catalog library packs so GCC-WASM genuinely compiles user-selected catalog
 * libraries alongside uploaded ZIP libraries.
 */
async function loadCatalogLibraries(catalogLibs = [], { includeBuiltins = false } = {}) {
  const loaded = [];
  const report = [];
  for (const lib of catalogLibs) {
    if (!lib?.url || (!includeBuiltins && lib.builtin)) continue;
    const key = `${lib.sha256 || lib.url}`;
    if (catalogLibCache.has(key)) {
      const cached = catalogLibCache.get(key);
      if (cached) loaded.push(cached);
      report.push({ name: lib.name, version: lib.version || null, ok: Boolean(cached), cached: true });
      continue;
    }
    try {
      const resp = await fetchCatalogPackResponse(lib);
      if (!resp.ok) {
        report.push({ name: lib.name, version: lib.version || null, ok: false, error: `HTTP ${resp.status} fetching ${lib.url}` });
        continue;
      }
      const raw = new Uint8Array(await resp.arrayBuffer());
      const tarBytes = await decodePackBytes(raw, lib.name || lib.url);
      if (lib.sha256) {
        const exp = String(lib.sha256).toLowerCase();
        const gotRaw = await sha256Hex(raw);
        const gotTar = gotRaw === exp ? gotRaw : await sha256Hex(tarBytes);
        if (gotRaw !== exp && gotTar !== exp) {
          throw new Error(`SHA-256 mismatch for ${lib.name}: expected ${exp.slice(0, 12)}…, got ${gotRaw.slice(0, 12)}…`);
        }
      }
      const entries = parsePackTar(tarBytes);
      const files = {};
      for (const [p, bytes] of entries) {
        const norm = String(p).replace(/\\/g, '/').replace(/^\/+/, '');
        if (/(^|\/)(examples?|tests?|docs?)\//i.test(norm)) continue;
        if (!/\.(h|hpp|c|cpp)$/i.test(norm)) continue;
        files[norm] = bytes;
      }
      const entryCount = Object.keys(files).length;
      if (entryCount === 0) {
        catalogLibCache.set(key, null);
        report.push({ name: lib.name, version: lib.version || null, ok: false, error: 'pack contains no .h/.hpp/.c/.cpp sources (object-only Clang pack)' });
        continue;
      }
      const item = { name: lib.name, version: lib.version || 'catalog', files };
      catalogLibCache.set(key, item);
      loaded.push(item);
      report.push({ name: lib.name, version: lib.version || null, ok: true, files: entryCount });
    } catch (err) {
      report.push({ name: lib.name, version: lib.version || null, ok: false, error: err?.message || String(err) });
    }
  }
  return { loaded, report };
}

function isBareMetalSource(src) {
  return /\b(?:int|void)\s+(?:main|app_main)\s*\(/.test(src)
    && !/\bvoid\s+setup\s*\(/.test(src);
}

function combineTabsWithSource(source, tabs = []) {
  if (!Array.isArray(tabs) || tabs.length === 0) return String(source ?? '');
  const valid = [];
  const inlinedNames = new Set();
  for (const t of tabs) {
    const name = String(t?.name || '').replace(/^\.\//, '');
    if (!t?.source || !/\.(h|hpp|c|cpp)$/i.test(name)) continue;
    // Skip duplicating the primary sketch tab when its text is already in `source`.
    if (String(t.source) === String(source)) continue;
    valid.push({ name, source: String(t.source) });
    inlinedNames.add(name.toLowerCase());
    const base = name.split('/').pop();
    if (base) inlinedNames.add(base.toLowerCase());
  }
  if (valid.length === 0) return String(source ?? '');

  // Emit headers before sources so declarations precede uses in single-TU GCC builds.
  const isHeader = (n) => /\.(h|hpp)$/i.test(n);
  valid.sort((a, b) => Number(isHeader(b.name)) - Number(isHeader(a.name)));

  const stripInlinedIncludes = (text) => text
    .replace(/^\s*#\s*pragma\s+once\s*$/gm, '')
    .replace(/^\s*#\s*include\s*"(?:\.\/)?([^"]+)"\s*$/gm, (line, inc) => {
      const norm = String(inc).replace(/\\/g, '/').toLowerCase();
      const base = norm.split('/').pop();
      if (inlinedNames.has(norm) || (base && inlinedNames.has(base))) {
        return `// [inlined tab] ${inc}`;
      }
      return line;
    });

  const parts = valid.map((t) => `// --- ${t.name} ---\n${stripInlinedIncludes(t.source)}`);
  parts.push(stripInlinedIncludes(String(source ?? '')));
  return parts.join('\n\n');
}

const enc = new TextEncoder();

function inlineUploadedLibraries(combinedSource, libraries = []) {
  if (!Array.isArray(libraries) || libraries.length === 0) return combinedSource;
  const dec = new TextDecoder();
  const libHeaders = [];
  const libSources = [];
  const inlinedLibNames = new Set();
  for (const lib of libraries) {
    const filesObj = lib?.files;
    if (!filesObj || typeof filesObj !== 'object') continue;
    for (const [rawPath, rawBytes] of Object.entries(filesObj)) {
      const norm = String(rawPath).replace(/\\/g, '/').replace(/^\.\//, '');
      if (/(^|\/)(examples?|tests?)\//i.test(norm)) continue;
      if (!/\.(h|hpp|c|cpp)$/i.test(norm)) continue;
      const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
      const text = dec.decode(bytes);
      const base = norm.split('/').pop();
      if (/\.(h|hpp)$/i.test(norm)) {
        libHeaders.push({ name: norm, source: text });
        inlinedLibNames.add(norm.toLowerCase());
        if (base) inlinedLibNames.add(base.toLowerCase());
      } else {
        libSources.push({ name: norm, source: text });
      }
    }
  }
  if (!libHeaders.length && !libSources.length) return combinedSource;
  const stripLibIncludes = (text) => String(text)
    .replace(/^\s*#\s*pragma\s+once\s*$/gm, '')
    .replace(/^\s*#\s*include\s*[<"](?:\.\/)?([^>"]+)[>"]\s*$/gm, (line, inc) => {
      const norm = String(inc).replace(/\\/g, '/').toLowerCase();
      const base = norm.split('/').pop();
      if (inlinedLibNames.has(norm) || (base && inlinedLibNames.has(base))) {
        return `// [inlined lib] ${inc}`;
      }
      return line;
    });
  return [
    ...libHeaders.map((f) => `// --- lib:${f.name} ---\n${stripLibIncludes(f.source)}`),
    ...libSources.map((f) => `// --- lib:${f.name} ---\n${stripLibIncludes(f.source)}`),
    stripLibIncludes(combinedSource),
  ].join('\n\n');
}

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
    id, fqbn, source, baseUrl = null, archiveUrl = null, archiveBytes = null, sha256: expectedSha = undefined,
    libraries = [], catalogLibs = [], preferredNames = [], flagsHash = 'default',
    toolchainKey = null, plan = null, sysrootBytes = null, sysrootUrl = null, sysrootGzip = true,
    tabs = [], dataFiles = [], esp32Blobs = null,
  } = msg;
  const t0 = performance.now();
  const combinedSource = combineTabsWithSource(source, tabs);
  const bareMetal = isBareMetalSource(combinedSource);
  const { loaded: loadedCatalog, report: catalogLibReport } = catalogLibs.length > 0
    ? await loadCatalogLibraries(catalogLibs)
    : { loaded: [], report: [] };
  const allLibraries = loadedCatalog.length > 0 ? [...loadedCatalog, ...libraries] : libraries;

  // Non-AVR full browser linking path (uses exported plan.json + sysroot.tar[.gz]).
  if (!isAvrGccSupported(fqbn) && plan && toolchainKey && (sysrootBytes || sysrootUrl)) {
    try {
      progress(id, 'load', `Loading ${toolchainKey} GCC-WASM toolchain…`, 10);
      const tcOpts = {};
      if (archiveUrl) tcOpts.archiveUrl = archiveUrl;
      if (archiveBytes) tcOpts.archiveBytes = archiveBytes;
      const tc = await loadGccToolchainArchive(toolchainKey, tcOpts, (step, text, pct) => progress(id, step, text, pct));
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
      rawSysroot = null; // Free compressed archive buffer before MEMFS compilation.
      let effectivePlan = plan;
      if (plan.schema === 'zephyr-wasm-plan-v1') {
        const prjConfTab = (tabs ?? []).find((t) => /(^|\/)prj\.conf$/i.test(t.name || ''));
        const overlayTab = (tabs ?? []).find((t) => /\.overlay$/i.test(t.name || ''));
        if (prjConfTab || overlayTab) {
          const zRes = applyZephyrUserConfigs(sysrootFiles, {
            prjConf: prjConfTab?.source || '',
            overlay: overlayTab?.source || '',
          }, enc);
          if (zRes.overlayHeaderPath) {
            effectivePlan = {
              ...plan,
              cc1Argv: Array.isArray(plan.cc1Argv)
                ? [...plan.cc1Argv, '-include', zRes.overlayHeaderPath]
                : plan.cc1Argv,
            };
          }
        }
      } else if (usesZephyrHeaders(combinedSource)) {
        mountZephyrCompatHeaders(sysrootFiles, enc);
        const extraInc = [`-I${ZEPHYR_COMPAT_ROOT}`];
        effectivePlan = {
          ...plan,
          cc1Argv: Array.isArray(plan.cc1Argv) ? [...plan.cc1Argv, ...extraInc] : plan.cc1Argv,
        };
      }
      const nonAvrWithLibs = inlineUploadedLibraries(combinedSource, allLibraries);
      const nonAvrCpp = bareMetal || /^\s*#\s*include\s*[<"]Arduino\.h[">]/m.test(nonAvrWithLibs)
        ? nonAvrWithLibs
        : `#include <Arduino.h>\n${nonAvrWithLibs}`;
      const built = await buildNonAvrGccSketch(
        tc, effectivePlan, sysrootFiles, nonAvrCpp,
        (step, text, pct) => progress(id, step, text, pct),
      );
      sysrootFiles.clear(); // Free unpacked sysroot buffers immediately after linking.
      if (!built.ok) {
        const log = String(built.stderr || built.stdout || `${built.step} failed`);
        self.postMessage(normalizeBackendResult({
          id, ok: false, compilerBackend: 'gcc', compilerVersion: toolchainKey, fqbn,
          error: { step: built.step, message: log, stderr: log },
          totalMs: Math.round(performance.now() - t0),
        }));
        return;
      }

      // Build companion outputs (.elf, .uf2 for RP2040/RP2350, merged.bin + LittleFS for ESP32).
      const outputs = [];
      const transferList = [];
      const pushOut = (name, u8) => {
        const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
        outputs.push({ name, bytes: ab, size: u8.length });
        transferList.push(ab);
      };
      if (built.elf) pushOut('sketch.ino.elf', built.elf);
      if (built.bin) pushOut(`sketch.ino.${built.ext}`, built.bin);

      let uf2Bytes = null;
      if (built.elf && String(fqbn).startsWith('rp2040:')) {
        try {
          const parsedElf = parseELF(built.elf);
          const isRiscv = String(fqbn).includes('arch=riscv');
          const uf2Res = uf2Image(parsedElf, {
            familyId: isRiscv ? 0xe48bff5a : 0xe48bff56,
            flashBase: 0x10000000,
          });
          uf2Bytes = uf2Res?.bytes instanceof Uint8Array ? uf2Res.bytes : null;
          if (uf2Bytes) pushOut('sketch.ino.uf2', uf2Bytes);
        } catch {}
      }

      let mergedBytes = null;
      if (built.elf && String(fqbn).startsWith('esp32:')) {
        try {
          const appImg = await makeEspImage(built.elf, { chipName: fqbn.split(':')[2] || 'esp32' });
          if (appImg?.bytes) pushOut('sketch.ino.bin', appImg.bytes);
          if (esp32Blobs && appImg?.bytes) {
            mergedBytes = mergeEspImage({ ...esp32Blobs, app: appImg.bytes }, fqbn.split(':')[2] || 'esp32');
            if (mergedBytes) pushOut('sketch.ino.merged.bin', mergedBytes);
          }
        } catch {}
      }

      if (Array.isArray(dataFiles) && dataFiles.length > 0 && String(fqbn).startsWith('esp32:')) {
        try {
          const fsBytes = buildLittleFsImage(
            dataFiles.map((f) => ({ name: f.name, bytes: new Uint8Array(f.bytes) })),
          );
          if (fsBytes) pushOut('littlefs.bin', fsBytes);
        } catch {}
      }

      const outBytes = mergedBytes || uf2Bytes || built.bin || built.elf;
      const primaryExt = mergedBytes ? 'merged.bin' : (uf2Bytes ? 'uf2' : built.ext);
      const sha256 = await sha256Hex(outBytes);
      const transfer = outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength);
      transferList.push(transfer);
      const result = normalizeBackendResult({
        id,
        ok: true,
        compilerBackend: 'gcc',
        compilerVersion: toolchainKey,
        fqbn,
        artifact: {
          name: `sketch.ino.${primaryExt}`,
          format: primaryExt,
          size: outBytes.length,
          sha256,
          bytes: transfer,
        },
        steps: [
          { tool: 'cc1plus', ok: true, bareMetal },
          { tool: `${plan.wasmPrefix || plan.prefix}-as`, ok: true },
          { tool: `${plan.wasmPrefix || plan.prefix}-ld`, ok: true },
          ...(built.bin ? [{ tool: `${plan.wasmPrefix || plan.prefix}-objcopy`, ok: true }] : []),
        ],
        totalMs: Math.round(performance.now() - t0),
      });
      result.outputs = outputs;
      result.bareMetal = bareMetal;
      result.catalogLibReport = catalogLibReport;
      self.postMessage(result, transferList);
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

    let resolvedLibraries = [];
    let missingHeaders = [];
    let sketchWithLibs = combinedSource;
    if (Array.isArray(allLibraries) && allLibraries.length > 0) {
      sketchWithLibs = inlineUploadedLibraries(combinedSource, allLibraries);
      const resolved = resolveGccLibraries({
        sketchSources: [sketchWithLibs],
        libraries: allLibraries,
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

    const cpp = bareMetal || /^\s*#\s*include\s*[<"]Arduino\.h[">]/m.test(sketchWithLibs)
      ? sketchWithLibs
      : `#include <Arduino.h>\n${sketchWithLibs}`;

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
      catalogLibReport,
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
