// Recursive `#include` -> library resolver for GCC-WASM source builds.
// Mirrors arduino-cli's recursive library discovery: scans the preprocessed sketch
// and every resolved library's sources/headers for `#include <...>` / `"..."`
// directives until fixed point, returning the ordered list of libraries to mount
// and compile from unmodified upstream source.
//
// Intended to pair with `web/preprocess.js` and `web/gcc-lib-cache.js`.

const INCLUDE_RE = /^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm;

/** Extract raw header names referenced by `#include` directives in a text buffer. */
export function extractIncludes(source) {
  const out = new Set();
  if (!source) return out;
  const text = typeof source === 'string' ? source : new TextDecoder().decode(source);
  let m;
  INCLUDE_RE.lastIndex = 0;
  while ((m = INCLUDE_RE.exec(text)) !== null) {
    out.add(m[1].trim());
  }
  return out;
}

/**
 * Index available libraries by the headers they expose.
 * Each library entry has `{ name, version, headers: string[], files: Map<string, Uint8Array | string> }`.
 */
export function buildHeaderIndex(libraries) {
  const byHeader = new Map();
  for (const lib of libraries) {
    const addHeader = (h) => {
      if (!byHeader.has(h)) byHeader.set(h, []);
      const list = byHeader.get(h);
      if (!list.includes(lib)) list.push(lib);
    };
    for (const h of lib.headers || []) addHeader(h);
    if (lib.canaryHeader) addHeader(lib.canaryHeader);
    if (lib.files) {
      const keys = lib.files instanceof Map ? lib.files.keys() : Object.keys(lib.files);
      for (const p of keys) {
        if (!/\.(h|hpp|hh|hxx)$/i.test(p)) continue;
        const norm = p.replace(/^\/+/, '');
        const parts = norm.split('/');
        const srcIdx = parts.indexOf('src');
        if (srcIdx >= 0 && srcIdx + 1 < parts.length) {
          addHeader(parts.slice(srcIdx + 1).join('/'));
        }
        addHeader(parts[parts.length - 1]);
      }
    }
  }
  return byHeader;
}

/**
 * Recursively resolve all libraries required by `sketchSources` (array of strings
 * or Uint8Arrays). Prefers exact header matches over basename matches.
 *
 * @returns {{ used: object[], missing: string[] }}
 */
export function resolveGccLibraries({ sketchSources, libraries, preferredNames = new Set() }) {
  const byHeader = buildHeaderIndex(libraries);
  const used = [];
  const usedNames = new Set();
  const seenHeaders = new Set();
  const missing = [];
  const queue = [...sketchSources];

  const pickCandidate = (candidates) => {
    if (!candidates?.length) return null;
    if (candidates.length === 1) return candidates[0];
    const pref = candidates.find((c) => preferredNames.has(c.name));
    return pref ?? candidates[0];
  };

  while (queue.length > 0) {
    const src = queue.shift();
    for (const inc of extractIncludes(src)) {
      if (seenHeaders.has(inc)) continue;
      seenHeaders.add(inc);
      const exact = pickCandidate(byHeader.get(inc));
      const base = !exact && inc.includes('/') ? pickCandidate(byHeader.get(inc.split('/').pop())) : null;
      const lib = exact ?? base;
      if (!lib) {
        missing.push(inc);
        continue;
      }
      if (usedNames.has(lib.name)) continue;
      usedNames.add(lib.name);
      used.push(lib);
      if (lib.files) {
        const entries = lib.files instanceof Map ? lib.files.entries() : Object.entries(lib.files);
        for (const [p, content] of entries) {
          if (/\.(c|cpp|cc|cxx|h|hpp|hh|hxx|S|ino)$/i.test(p)) {
            queue.push(content);
          }
        }
      }
    }
  }

  return { used, missing };
}
