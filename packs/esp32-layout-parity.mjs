#!/usr/bin/env node
// Pack-local layout-parity experiment. Upstream is untouched.
// Starting from the transformed C3 scripts, every ASSERT is removed from its
// original (too early for lld) position, explicit adjacency/alignment
// assignments are inserted, and the ASSERTs are re-enabled at the END of
// sections.ld when all symbols are final. Then the exact reference-order link
// is rerun with the INT32-corrected object and section offsets are compared to
// the GNU ld reference map. Semantic parity is NOT claimed unless offsets match.
//
//   node packs/esp32-layout-parity.mjs

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const src = join(evalDir, 'link-lld/c3');
const dst = join(evalDir, 'link-lld/c3-parity');
mkdirSync(dst, { recursive: true });

// Only the 6 ASSERTs that depend on layout finalisation are deferred.
// Position-dependent ASSERTs (e.g. vector alignment) stay in place. The two
// DRAM-fit ASSERTs cannot be made true under lld 19 (the symbol-dependent
// expression is evaluated before the final assignment), so they stay OFF in
// this diagnostic copy — it is NOT shippable.
const DEFER = /beginning of the rodata segment|gap between/;
const STRIP = /DRAM segment data does not fit/;
function extractAsserts(text) {
  let out = '';
  const asserts = [];
  const stripped = [];
  for (let i = 0; i < text.length;) {
    const m = /^[\t ]*ASSERT\s*\(/.exec(text.slice(i));
    if (!m) { out += text[i++]; continue; }
    const start = i + m[0].length - m[0].trimStart().length;
    let j = i + m[0].length - 1;
    let depth = 0, inStr = false;
    for (; j < text.length; j++) {
      const c = text[j];
      if (c === '"' && text[j - 1] !== '\\') inStr = !inStr;
      if (inStr) continue;
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { j++; break; } }
    }
    while (text[j] === ';' || text[j] === ' ' || text[j] === '\t') j++;
    if (text[j] === '\n') j++;
    const block = text.slice(start, j).trim();
    if (DEFER.test(block)) asserts.push(block);
    else if (STRIP.test(block)) stripped.push(block);
    else out += block + '\n';
    i = j;
  }
  return { text: out, asserts, stripped };
}

const allAsserts = [];
let strippedCount = 0;
const files = {};
for (const name of readdirSync(src).filter((f) => f.endsWith('.ld')).sort()) {
  const r = extractAsserts(readFileSync(join(src, name), 'utf8'));
  files[name] = r.text;
  for (const a of r.asserts) allAsserts.push({ file: name, block: a });
  strippedCount += r.stripped.length;
  writeFileSync(join(dst, name), r.text);
}

let s = files['sections.ld'];
const insertBefore = (marker, text) => {
  const i = s.indexOf(marker);
  if (i < 0) throw new Error(`marker not found: ${marker}`);
  s = s.slice(0, i) + text + '\n' + s.slice(i);
};
// Make adjacency explicit before lld aligns/place each section.
s = s.replace('_flash_rodata_dummy_start = .;',
  '. = ORIGIN(default_rodata_seg);\n    _flash_rodata_dummy_start = .;');
insertBefore('  .flash.rodata : ALIGN(0x10)',
  '  /* pack-local: explicit adjacency for lld */\n  . = ADDR(.flash.appdesc) + SIZEOF(.flash.appdesc);');
insertBefore('  .eh_frame_hdr :', '  . = ADDR(.flash.rodata) + SIZEOF(.flash.rodata);');
insertBefore('  .eh_frame :', '  . = ADDR(.eh_frame_hdr) + SIZEOF(.eh_frame_hdr);');
insertBefore('  .flash.tdata :', '  . = ADDR(.eh_frame) + SIZEOF(.eh_frame);');
insertBefore('  .flash.tbss (NOLOAD) :', '  . = ADDR(.flash.tdata) + SIZEOF(.flash.tdata);');
s += '\n/* Pack-local: ASSERTs moved here so lld evaluates them after layout. */\n';
for (const a of allAsserts) s += `/* from ${a.file} */\n${a.block}\n`;
// lld 23 creates an orphan .fini_array and tries to fit it into rtc_reserved_seg;
// the GNU ld reference has these libstdc++ input sections at 0x0 (not in image).
// Add them to the EXISTING DISCARD block (lld does not allow a second one).
s = s.replace('   *(.rela.*)', '   *(.fini_array)\n   *(.dtors)\n   *(.rela.*)');
writeFileSync(join(dst, 'sections.ld'), s);
console.log(`c3-parity: ${allAsserts.length} ASSERTs deferred, ${strippedCount} DRAM-fit ASSERTs kept OFF (diagnostic only)`);

// Rerun the exact link with the corrected object and the parity scripts.
const env = { ...process.env, SCRIPTS_DIR: dst,
  SKETCH_OBJ: 'toolchain-probes/sketch-c3-int32.o', LINK_LOG: 'c3-parity.log' };
const link = spawnSync(process.execPath, [join(root, 'packs/esp32-link-recipe.mjs')],
  { cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
console.log(link.stdout || '');
if (link.status !== 0) console.error(link.stderr || '');

// Numeric comparison of the key sections against the GNU ld reference map.
function keyAddresses(elfPath, mapPath) {
  const sections = spawnSync('/usr/bin/llvm-readelf', ['-S', elfPath], { encoding: 'utf8' }).stdout || '';
  const find = (name) => {
    const line = sections.split('\n').find((l) => l.includes(`] ${name} `));
    if (!line) return null;
    const m = line.match(/\]\s+\S+\s+\S+\s+([0-9a-fA-F]+)\s+([0-9a-fA-F]+)/);
    return m ? { addr: parseInt(m[1], 16), size: parseInt(m[2], 16) } : null;
  };
  const text = readFileSync(mapPath, 'utf8');
  const heapLine = text.split('\n').find((l) => l.includes('_heap_start = ABSOLUTE'));
  const heapM = heapLine && /^\s*(?:0x)?([0-9a-fA-F]{6,})/.exec(heapLine);
  return {
    '.flash.appdesc': find('.flash.appdesc'),
    '.flash.rodata': find('.flash.rodata'),
    '.eh_frame': find('.eh_frame'),
    _heap_start: heapM ? parseInt(heapM[1], 16) : null,
  };
}
const refMap = join(evalDir, 'build/c3/sketch.ino.map');
const candMap = join(evalDir, 'link-lld/c3-parity.map');
let deltas = null;
if (link.status === 0 && readdirSync(join(evalDir, 'link-lld')).includes('c3-parity.map')) {
  const a = keyAddresses(join(evalDir, 'build/c3/sketch.ino.elf'), refMap);
  const b = keyAddresses(join(evalDir, 'link-lld/c3-parity.elf'), candMap);
  deltas = {};
  for (const k of Object.keys(a)) {
    const ref = typeof a[k] === 'object' && a[k] ? a[k].addr : a[k];
    const got = typeof b[k] === 'object' && b[k] ? b[k].addr : b[k];
    deltas[k] = { reference: ref, candidate: got, delta: ref != null && got != null ? got - ref : null };
  }
  writeFileSync(join(evalDir, 'link-lld/c3-parity-deltas.json'), JSON.stringify(deltas, null, 2) + '\n');
  console.log('offset deltas:', JSON.stringify(deltas, null, 2));
}
const exact = deltas && Object.values(deltas).every((d) => d.delta === 0);
console.log(`semantic parity: ${exact ? 'OFFSETS MATCH (still needs L2)' : 'UNVERIFIED — offsets differ; scripts NOT shippable'}`);
