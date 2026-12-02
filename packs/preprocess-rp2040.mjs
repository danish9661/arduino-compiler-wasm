#!/usr/bin/env node
// Arduino-style .ino preprocessing for rp2040 (plan §6.3): join tabs with
// #line markers, include <Arduino.h> once, insert prototypes for every
// top-level function ahead of the first definition. Templates, class members
// and namespaced functions are skipped (never invented).
//
// Reference-quality claim is SYMBOL-LEVEL: this module does not promise byte
// equality with arduino-cli's generated .cpp.

import fs from 'node:fs';
import path from 'node:path';

/** Top-level function definitions -> {name, prototype, line}. */
export function functionDefs(text) {
  const re = /^([A-Za-z_][\w:<>,\s*\*&]*?)\s+([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*\{/gm;
  const out = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const before = text.slice(0, m.index);
    const line = before.split('\n').length;
    const prefix = m[1].trim();
    const name = m[2];
    // Skip class members, templates and namespaced definitions.
    if (/\b(class|struct|template|namespace)\b/.test(prefix)) continue;
    if (/\S::\S/.test(prefix)) continue;
    out.push({
      name,
      prototype: `${prefix} ${name}(${m[3].trim()});`,
      line,
    });
  }
  return out;
}
export function definedSymbols(text) {
  return functionDefs(text).map(f => f.name).sort();
}

/** Merge a sketch folder into one C++ TU. */
export function mergeSketch(sketchDir) {
  const dir = path.resolve(sketchDir);
  const mainName = path.basename(dir) + '.ino';
  const main = path.join(dir, mainName);
  if (!fs.existsSync(main)) throw new Error(`main tab missing: ${main}`);
  const tabs = [main, ...fs.readdirSync(dir).filter(f => f.endsWith('.ino') && f !== mainName).sort().map(f => path.join(dir, f))];

  const joined = [];
  for (const tab of tabs) {
    joined.push(`#line 1 ${JSON.stringify(tab)}`);
    joined.push(fs.readFileSync(tab, 'utf8').replace(/\r\n/g, '\n').trimEnd());
  }
  const body = joined.join('\n') + '\n';
  const defs = functionDefs(body);
  if (!defs.length) throw new Error('no top-level functions found in sketch tabs');

  // Arduino emits prototypes just before the first function definition, each
  // behind a #line pointing at its definition.
  // Locate the first definition line robustly via its function name.
  const lines = body.split('\n');
  let insertAt = lines.findIndex(l => new RegExp(`\\b${defs[0].name}\\s*\\(`).test(l) && l.includes('{'));
  if (insertAt < 0) insertAt = lines.length - 1;
  const tabOf = def => {
    // Find the closest preceding #line directive.
    for (let i = def.line - 1; i >= 0; i--) {
      const m = lines[i].match(/^#line\s+(\d+)\s+"([^"]+)"$/);
      if (m) return { file: m[2], line: Number(m[1]) + def.line - 1 - i };
    }
    return { file: path.basename(main), line: def.line };
  };
  const prototypes = [];
  for (const def of defs) {
    const where = tabOf(def);
    prototypes.push(`#line ${where.line} ${JSON.stringify(where.file)}`);
    prototypes.push(def.prototype);
  }
  const outLines = ['#include <Arduino.h>', ...lines.slice(0, insertAt), ...prototypes, ...lines.slice(insertAt)];
  return outLines.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ---- CLI: node packs/preprocess-rp2040.mjs <sketchDir> <out.cpp> -------------
if (process.argv[1] && path.basename(process.argv[1]) === 'preprocess-rp2040.mjs') {
  const [dir, out] = process.argv.slice(2);
  if (!dir || !out) {
    console.error('usage: node packs/preprocess-rp2040.mjs <sketchDir> <out.cpp>');
    process.exit(2);
  }
  const text = mergeSketch(dir);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, text);
  console.log(`preprocessed ${dir}: ${functionDefs(text).length} prototypes -> ${out}`);
}
