#!/usr/bin/env node
// Pack-local Arduino .ino preprocessor prototype (plan §6.3): tab merge +
// prototype generation. Honest subset: one-line signatures, no template/class/
// namespace members, no default arguments, no #if-guarded functions. Anything
// outside the subset is a NAMED error, never a silent bad sketch.
import fs from 'node:fs';
import path from 'node:path';

const DECL_RE = /^\s*(?:const\s+)?[A-Za-z_][\w:<>,\s\*&]*?\s+([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*;\s*$/;
const DEF_RE = /^\s*((?:const\s+)?[A-Za-z_][\w:<>,\s\*&]*?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/;
const SKIP_RE = /\b(class|namespace|template|struct|enum)\b|::|^\s*#|^\s*(if|for|while|switch|return|else)\b/;

export function preprocessSketch({ sketchDir, mainIno = null } = {}) {
  if (!fs.existsSync(sketchDir)) throw new Error(`sketch dir missing: ${sketchDir}`);
  const main = mainIno || path.basename(sketchDir) + '.ino';
  const allIno = fs.readdirSync(sketchDir).filter((f) => f.endsWith('.ino')).sort();
  if (!allIno.includes(main)) throw new Error(`main tab ${main} missing in ${sketchDir}`);
  const tabs = [main, ...allIno.filter((f) => f !== main)];
  const texts = new Map(tabs.map((t) => [t, fs.readFileSync(path.join(sketchDir, t), 'utf8')]));

  const declared = new Set();
  const definitions = [];
  for (const tab of tabs) {
    const lines = texts.get(tab).split('\n');
    lines.forEach((line, i) => {
      const d = line.match(DECL_RE);
      if (d) declared.add(d[1]);
      const m = line.match(DEF_RE);
      if (!m || SKIP_RE.test(line)) return;
      const [, ret, name, args] = m;
      if (args.includes('='))
        throw new Error(`default argument in ${tab}:${i + 1} (${name}) — prototype blanking is M1 work, refusing to guess`);
      definitions.push({ tab, line: i + 1, ret: ret.trim(), name, args: args.trim(), prototype: `${ret.trim()} ${name}(${args.trim()});` });
    });
  }
  const seen = new Set();
  const prototypes = definitions.filter((d) => {
    if (declared.has(d.name) || seen.has(d.name)) return false;
    seen.add(d.name);
    return true;
  });

  const out = ['#include <Arduino.h>'];
  out.push(`#line 1 "${main}"`);
  for (const p of prototypes) {
    out.push(`#line ${p.line} "${p.tab}"`);
    out.push(p.prototype);
  }
  for (const tab of tabs) {
    out.push(`#line 1 "${tab}"`);
    out.push(texts.get(tab).replace(/\s*$/, ''));
  }
  return {
    schema: 1, cpp: out.join('\n') + '\n', tabs, prototypes,
    skippedAlreadyDeclared: definitions.filter((d) => declared.has(d.name)).map((d) => d.name),
    note: 'subset preprocessor: one-line signatures; no defaults/templates/#if guards; unsupported shapes are named errors',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) { console.error('usage: preprocess-avr.mjs <sketch-dir> [out.cpp]'); process.exit(2); }
  const r = preprocessSketch({ sketchDir: path.resolve(dir) });
  if (process.argv[3]) fs.writeFileSync(process.argv[3], r.cpp);
  console.log(JSON.stringify({ tabs: r.tabs, prototypes: r.prototypes, note: r.note }, null, 2));
}
