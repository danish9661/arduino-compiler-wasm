#!/usr/bin/env node
// PACKSPEC §5.1 hygiene: every packed row must have pack objects > 0 or be
// explicitly headerOnly. Verified against actual pack contents:
//   * pack has obj/**.o members            -> ok
//   * pack has zero objects and zero compilable sources -> headerOnly=true
//   * allowlisted libraries whose upstream build is header-only by design
//     (AVR EnableInterrupt: no .cpp upstream, one example .cpp rides along
//     in the pack; RP2040 ArduinoJson: sources are optional explicit-
//     instantiation TUs, library works fully header-only as in ESP packs)
//     -> headerOnly=true
//   * anything else with sources but zero objects -> FAIL (must be fixed
//     or marked installable-not-packed, see mark-zero-object-rows.mjs)
import fs from 'node:fs';
import path from 'node:path';
import { deserializePack } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ALLOW = new Set([
  'arduino-avr-uno:EnableInterrupt', 'arduino-avr-nano-cpu-atmega328old:EnableInterrupt',
  'arduino-avr-mega-cpu-atmega2560:EnableInterrupt', 'arduino-avr-leonardo:EnableInterrupt',
  'rp2040-rp2040-rpipico:ArduinoJson', 'rp2040-rp2040-rpipicow:ArduinoJson',
  'rp2040-rp2040-rpipico2:ArduinoJson', 'rp2040-rp2040-rpipico2w:ArduinoJson',
  'rp2040-rp2040-rpipico2-arch-riscv:ArduinoJson',
  'arduino-renesas-uno-minima:ArduinoJson', 'arduino-renesas-uno-unor4wifi:ArduinoJson',
]);
const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const reg = readJSON(path.join(ROOT, 'data/fqbns.json'));
const cache = new Map();
const problems = [];
let marked = 0;
for (const b of reg.fqbns) {
  const mfPath = path.join(ROOT, b.libraryManifest);
  const mf = readJSON(mfPath);
  let dirty = false;
  for (const r of [...(mf.rows || []), ...(mf.extensions || [])]) {
    if (r.status !== 'packed' || !r.pack) continue;
    const p = r.pack.repoPath || r.pack.path;
    const abs = path.isAbsolute(p) ? p : path.join(ROOT, p);
    if (!cache.has(abs)) cache.set(abs, deserializePack(fs.readFileSync(abs)));
    const pack = cache.get(abs);
    const objs = Object.keys(pack.files).filter(x => x.startsWith('obj/') && x.endsWith('.o')).length;
    if (objs > 0) continue;
    const srcs = Object.keys(pack.files).filter(x => /^include\/.*\.(cpp|cxx|cc|c|S|s)$/i.test(x)).length;
    if (srcs === 0 || ALLOW.has(`${b.slug}:${r.name}`)) {
      if (r.pack.headerOnly !== true) { r.pack.headerOnly = true; marked++; dirty = true; }
    } else {
      problems.push(`${b.slug} ${r.name}: pack ships ${srcs} source files but 0 objects and is not header-only by design`);
    }
  }
  if (dirty) fs.writeFileSync(mfPath, JSON.stringify(mf, null, 2) + '\n');
}
console.log(`headerOnly marked: ${marked}`);
if (problems.length) {
  console.log(`PROBLEMS (${problems.length}):`);
  for (const p of problems) console.log(' ', p);
  process.exit(1);
}
console.log('all packed rows have objects>0 or headerOnly:true (verified against pack contents)');
