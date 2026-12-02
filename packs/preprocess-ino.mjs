#!/usr/bin/env node
// Arduino .ino preprocessing for MULTIPLE tabs (plan.md §6.3).
// Main tab first, other tabs alphabetical, each behind #line 1 "tab.ino".
// One #include <Arduino.h>. Function prototype pass over functions defined in
// tabs, each prototype behind #line pointing at its definition. Templates,
// class members and functions already declared are skipped.
//
//   node packs/preprocess-ino.mjs --sketch <dir> --main sketch.ino --out out.cpp
//
// The arduino-cli generated sketch is the ORACLE; this tool does not claim
// byte equality unless measured separately.
import fs from 'node:fs';
import path from 'node:path';

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) continue;
  const eq = a.indexOf('=');
  if (eq > 0) { args[a.slice(2, eq)] = a.slice(eq + 1); continue; }
  const k = a.slice(2);
  args[k] = k === 'help' ? true : argv[++i];
}
if (args.help) {
  console.log('Usage: node packs/preprocess-ino.mjs --sketch <dir> --main <name.ino> --out <file>');
  process.exit(0);
}
for (const k of ['sketch', 'main', 'out']) if (!args[k]) throw new Error(`--${k} required`);

const sketchDir = path.resolve(args.sketch);
const mainName = path.basename(args.main);
const tabs = [mainName, ...fs.readdirSync(sketchDir)
  .filter(f => f.endsWith('.ino') && f !== mainName).sort()];

const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/\/\/[^\n]*/g, ' ').replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''");

const CONTROL = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'else', 'do']);
const DECL_RE = /^\s*((?:[A-Za-z_][\w:<>,*\s&]*?))\s+([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*;\s*$/;
const DEF_RE = /^\s*((?:[A-Za-z_][\w:<>,*\s&]*?))\s+([A-Za-z_]\w*)\s*\(([^;{}]*)\)\s*\{\s*$/;

function scan(tab) {
  const txt = fs.readFileSync(path.join(sketchDir, tab), 'utf8');
  const clean = strip(txt).split('\n');
  const declared = new Set(), defs = [];
  let depth = 0;
  for (let i = 0; i < clean.length; i++) {
    const line = clean[i];
    const d = line.match(DECL_RE);
    if (d && depth === 0 && !CONTROL.has(d[2])) declared.add(d[2]);
    const f = line.match(DEF_RE);
    if (f && depth === 0 && !CONTROL.has(f[2]) && !/^\s*template\s*</.test(line)) {
      defs.push({ name: f[2], signature: `${f[1].trim()} ${f[2]}(${f[3].trim()})`, line: i + 1, tab });
    }
    for (const c of line) { if (c === '{') depth++; if (c === '}') depth--; }
  }
  return { txt, declared, defs };
}

const scanned = tabs.map(scan);
const declared = new Set(scanned.flatMap(s => [...s.declared]));
const seen = new Set();
const prototypes = [];
for (const s of scanned) {
  for (const f of s.defs) {
    if (declared.has(f.name) || seen.has(f.name)) continue;
    seen.add(f.name);
    prototypes.push(`#line ${f.line} "${f.tab}"\n${f.signature};`);
  }
}

const out = ['#include <Arduino.h>'];
if (prototypes.length) out.push(prototypes.join('\n'));
scanned.forEach((s, i) => out.push(`#line 1 "${tabs[i]}"\n${s.txt.replace(/\n$/, '')}`));
const body = out.join('\n') + '\n';
fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
fs.writeFileSync(path.resolve(args.out), body);
fs.writeFileSync(path.resolve(args.out) + '.prototypes.json',
  JSON.stringify({ tabs, prototypes, skippedAlreadyDeclared: [...declared].sort() }, null, 2) + '\n');
console.log(`${tabs.length} tabs, ${prototypes.length} prototypes -> ${args.out}`);
