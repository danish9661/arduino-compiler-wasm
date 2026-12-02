#!/usr/bin/env node
// Diagnostic-only proposal: strip ASSERT(...) checks from the PACK-LOCAL
// transformed C3 scripts to see whether lld's remaining errors are purely
// these assertions. Upstream files are untouched. A stripped ASSERT is NOT a
// shippable pack edit — it removes the image-format guarantee until L2 parity
// is proven with the real Espressif lld.
//
//   node packs/propose-ld-edits.mjs

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const src = join(root, 'eval/m0/esp32/link-lld/c3');
const dst = join(root, 'eval/m0/esp32/link-lld/c3-proposed');
mkdirSync(dst, { recursive: true });

// Remove one balanced ASSERT(...) call starting at index i; strings are skipped.
function stripAssert(text) {
  let out = '';
  let removed = 0;
  for (let i = 0; i < text.length;) {
    const m = /^\s*ASSERT\s*\(/.exec(text.slice(i));
    if (!m) { out += text[i++]; continue; }
    let j = i + m[0].length - 1; // at '('
    let depth = 0;
    let inStr = false;
    for (; j < text.length; j++) {
      const c = text[j];
      if (c === '"' && text[j - 1] !== '\\') inStr = !inStr;
      if (inStr) continue;
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { j++; break; } }
    }
    while (text[j] === ';' || text[j] === ' ' || text[j] === '\t') j++;
    if (text[j] === '\n') j++;
    i = j;
    removed++;
  }
  return { text: out, removed };
}

let total = 0;
for (const name of readdirSync(src).filter((f) => f.endsWith('.ld')).sort()) {
  const r = stripAssert(readFileSync(join(src, name), 'utf8'));
  writeFileSync(join(dst, name), r.text);
  if (r.removed) { console.log(`${name}: ${r.removed} ASSERT(s) stripped`); total += r.removed; }
}
console.log(`diagnostic-only proposal: ${total} ASSERTs stripped into ${dst}`);
