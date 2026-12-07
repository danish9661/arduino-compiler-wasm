#!/usr/bin/env node
// Tests for web/elf-analysis.js (pure-JS ELF size analysis + DWARF
// backtrace decoding). Run: node --test tests/elf-analysis.test.mjs
//
// Fixture choice (documented per task): REAL ELF fixtures already in the
// repo DO have .symtab and .debug_line, so tests assert against them
// with expectations cross-checked by actually running binutils during
// development (not re-run at test time):
//
//   * dist/.golden-ref/uno/blink-serial-f/sketch.ino.elf — AVR ELF32 LE,
//     .symtab (121 entries) + .debug_line (DWARF v2, 8 units).
//     `readelf -S`/`readelf -sW` gave the symbol size/value pairs and
//     section layout hardcoded below; summing the sized .symtab entries
//     per section with readelf independently gives .text 2098 B/32 syms,
//     .bss 170 B/5, .data 18 B/1 (totalFlash 2098, totalRam 188).
//     `readelf --debug-dump=decodedline` + addr2line give
//     0x122 -> wiring_digital.c:140, 0x128 -> wiring_digital.c:141,
//     0x600 -> HardwareSerial0.cpp:50.
//   * eval/m0/rp2040/boards/pico/candidate/app.elf — RP2040 ELF32 with
//     PT_LOAD at 0x10000000 (278 UF2 blocks via uf2Image). Its
//     .debug_line MIXES DWARF versions (readelf --debug-dump=line:
//     256 v3 units + 27 v5 units, the first unit being v5), and the
//     ESP32 reference ELF mixes v2/v4/v5 units (99 v5). Per spec the
//     parser rejects v5 with E_DWARF_VERSION instead of guessing, so
//     those sections throw even though some units are v2-v4 — that is
//     the DWARF-v5 limitation in the real fixtures, asserted below.
//   * eval/m0/stm32/f1/build/reference/sketch.ino.elf — has .symtab but
//     NO .debug_line (readelf -S), for the E_NO_DEBUG_LINE case.
//
// A generated host ELF64 fixture (compiled into os.tmpdir() at test
// time, never committed) supplements the real ELF32 fixtures to cover
// the 64-bit symbol layout; it is skipped with a named reason when no
// cc is available or the tiny program fails to compile.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  parseElfSections, parseElfSymbols, analyzeElfSizes,
  uf2ImageWithFs, parseDebugLine, decodeBacktrace,
} from '../web/elf-analysis.js';
import { parseELF, uf2Image } from '../web/elf-package.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UNO = 'dist/.golden-ref/uno/blink-serial-f/sketch.ino.elf';
const RP2040 = 'eval/m0/rp2040/boards/pico/candidate/app.elf';
const ESP32 = 'eval/m0/esp32/build/reference/sketch.ino.elf';
const STM32 = 'eval/m0/stm32/f1/build/reference/sketch.ino.elf';

function loadFixture(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  return new Uint8Array(fs.readFileSync(p));
}
const bytesEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

test('parseElfSections resolves names/fields on the real AVR ELF32', (t) => {
  const bytes = loadFixture(UNO);
  if (!bytes) return t.skip(`fixture missing: ${UNO}`);
  const sections = parseElfSections(bytes);
  assert.equal(sections.length, 17);
  const byName = Object.fromEntries(sections.map((s) => [s.name, s]));
  for (const name of ['.text', '.data', '.bss', '.symtab', '.debug_line', '.shstrtab']) {
    assert.ok(byName[name], `section ${name} present`);
  }
  // readelf -S: .text PROGBITS AX addr 0 off 0x94 size 0x8b8
  assert.deepEqual(
    { ...byName['.text'] },
    { name: '.text', type: 1, flags: 6, addr: 0, offset: 0x94, size: 0x8b8, link: 0, entsize: 0 },
  );
  // readelf -S: .symtab SYMTAB off 0x5cfc size 0x790 ES 16 Lk 16 (.strtab)
  assert.equal(byName['.symtab'].type, 2);
  assert.equal(byName['.symtab'].entsize, 16);
  assert.equal(byName['.symtab'].size, 0x790);
  assert.equal(sections[byName['.symtab'].link].name, '.strtab');
  // readelf -S: .debug_line size 0xc20 ; .bss NOBITS (8) WA
  assert.equal(byName['.debug_line'].size, 0xc20);
  assert.equal(byName['.bss'].type, 8);
});

test('parseElfSymbols matches readelf -sW spot checks on the AVR ELF', (t) => {
  const bytes = loadFixture(UNO);
  if (!bytes) return t.skip(`fixture missing: ${UNO}`);
  const symbols = parseElfSymbols(bytes);
  assert.equal(symbols.length, 38); // sized entries in readelf -sW output
  assert.ok(symbols.every((s) => s.size > 0));
  // [name, value, size, type, bind, sectionName] — from readelf -sW.
  const expected = [
    ['main', 0x60a, 512, 'FUNC', 'GLOBAL', '.text'],
    ['Serial', 0x800123, 157, 'OBJECT', 'LOCAL', '.bss'],
    ['digitalWrite.constprop.9', 0x122, 144, 'FUNC', 'LOCAL', '.text'],
    ['__vector_16', 0x4c6, 148, 'FUNC', 'GLOBAL', '.text'],
    ['micros', 0x1b2, 74, 'FUNC', 'LOCAL', '.text'],
    ['__udivmodsi4', 0x864, 68, 'NOTYPE', 'GLOBAL', '.text'],
    ['_ZTV14HardwareSerial', 0x800100, 18, 'OBJECT', 'LOCAL', '.data'],
    ['timer0_overflow_count', 0x80011f, 4, 'OBJECT', 'LOCAL', '.bss'],
  ];
  const bySymName = Object.fromEntries(symbols.map((s) => [s.name, s]));
  for (const [name, value, size, type, bind, sectionName] of expected) {
    const sym = bySymName[name];
    assert.ok(sym, `symbol ${name} present`);
    assert.deepEqual(
      { value: sym.value, size: sym.size, type: sym.type, bind: sym.bind, sectionName: sym.sectionName },
      { value, size, type, bind, sectionName },
      `readelf spot check for ${name}`,
    );
  }
  assert.deepEqual(
    Object.keys(bySymName.main).sort(),
    ['bind', 'name', 'sectionIndex', 'sectionName', 'size', 'type', 'value'],
  );
});

test('analyzeElfSizes totals match an independent readelf sum (AVR)', (t) => {
  const bytes = loadFixture(UNO);
  if (!bytes) return t.skip(`fixture missing: ${UNO}`);
  const result = analyzeElfSizes(bytes);
  // Independent readelf -sW sum: .text 2098/32 -> flash; .bss 170/5 +
  // .data 18/1 -> ram (.data counted RAM only, not double-counted).
  assert.equal(result.totalFlash, 2098);
  assert.equal(result.totalRam, 188);
  assert.equal(result.symbolCount, 38);
  assert.deepEqual(result.bySection, [
    { name: '.text', flashBytes: 2098, ramBytes: 0, symbolCount: 32 },
    { name: '.bss', flashBytes: 0, ramBytes: 170, symbolCount: 5 },
    { name: '.data', flashBytes: 0, ramBytes: 18, symbolCount: 1 },
  ]);
  assert.equal(result.topFlash[0].name, 'main');
  assert.equal(result.topFlash[0].size, 512);
  assert.equal(result.topFlash[1].name, '_ZN14HardwareSerial5writeEh');
  assert.equal(result.topFlash[1].size, 154);
  assert.equal(result.topRam[0].name, 'Serial');
  assert.equal(result.topRam[0].size, 157);
  for (const list of [result.topFlash, result.topRam]) {
    for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].size >= list[i].size);
  }
  const symSum = parseElfSymbols(bytes).reduce((acc, s) => acc + s.size, 0);
  assert.equal(result.totalFlash + result.totalRam, symSum);
});

test('parseDebugLine + decodeBacktrace decode known PCs (AVR DWARF v2)', (t) => {
  const bytes = loadFixture(UNO);
  if (!bytes) return t.skip(`fixture missing: ${UNO}`);
  const rows = parseDebugLine(bytes);
  assert.ok(rows.length > 100);
  assert.ok(rows.some((r) => r.endSequence));
  // readelf --debug-dump=decodedline: 0x122 has rows at lines 138 and
  // 140 (addr2line picks 140); 0x128 -> 141.
  const at122 = rows.filter((r) => r.address === 0x122);
  assert.deepEqual(at122.map((r) => r.line), [138, 140]);
  assert.ok(at122[0].file.endsWith('/cores/arduino/wiring_digital.c'));

  const text = [
    'backtrace:',
    ' #0 0x128 in loop',
    ' #1 0x122 in digitalWrite',
    ' #2 0x600 in main',
    ' #3 0xdeadbeef in nowhere',
  ].join('\n');
  const decoded = decodeBacktrace(text, rows);
  assert.equal(decoded.length, 4);
  assert.deepEqual(decoded.map((d) => d.pc), ['0x128', '0x122', '0x600', '0xdeadbeef']);
  assert.equal(decoded[0].line, 141);
  assert.ok(decoded[0].file.endsWith('/cores/arduino/wiring_digital.c'));
  assert.equal(decoded[1].line, 140); // addr2line agrees: 0x122 -> :140
  assert.equal(decoded[2].line, 50); // addr2line: 0x600 -> HardwareSerial0.cpp:50
  assert.ok(decoded[2].file.endsWith('/HardwareSerial0.cpp'));
  assert.deepEqual(decoded[3], { pc: '0xdeadbeef', file: null, line: null });
  assert.deepEqual(decodeBacktrace('no hex here', rows), []);
});

test('decodeBacktrace honours end_sequence boundaries on hand-made rows', () => {
  const rows = [
    { address: 0x100, file: 'a.c', line: 1, endSequence: false },
    { address: 0x110, file: 'a.c', line: 2, endSequence: false },
    { address: 0x120, file: 'a.c', line: 3, endSequence: true },
    { address: 0x200, file: 'b.c', line: 9, endSequence: false },
  ];
  assert.deepEqual(decodeBacktrace('0x119 0x120 0x1ff 0x200 0x99', rows), [
    { pc: '0x119', file: 'a.c', line: 2 },
    { pc: '0x120', file: null, line: null }, // == end_sequence address: past the sequence
    { pc: '0x1ff', file: null, line: null }, // before the next sequence starts
    { pc: '0x200', file: 'b.c', line: 9 },
    { pc: '0x99', file: null, line: null },
  ]);
});

test('real RP2040/ESP32 fixtures: mixed DWARF v5 units are rejected, not guessed', (t) => {
  const rp = loadFixture(RP2040);
  if (rp) {
    assert.throws(
      () => parseDebugLine(rp),
      (e) => e instanceof Error && e.code === 'E_DWARF_VERSION' && /version 5/.test(e.message),
    );
  }
  const esp = loadFixture(ESP32);
  if (esp) {
    // ESP32 .debug_line mixes v2/v4 units with 99 v5 units; the whole
    // section is rejected when a v5 unit is reached.
    assert.throws(() => parseDebugLine(esp), (e) => e.code === 'E_DWARF_VERSION');
  }
  if (!rp && !esp) t.skip(`fixtures missing: ${RP2040}, ${ESP32}`);
});

test('allowPartial skips DWARF v5 units and keeps v2-v4 rows (RP2040 fixture)', (t) => {
  const rp = loadFixture(RP2040);
  if (!rp) return t.skip(`fixture missing: ${RP2040}`);
  // Fixture census (readelf --debug-dump=line): 256 v3 units + 27 v5 units.
  const rows = parseDebugLine(rp, { allowPartial: true });
  assert.ok(rows.length > 1000, `expected many v3 rows, got ${rows.length}`);
  assert.equal(rows.skippedUnits, 27);
  assert.equal(rows.partial, true);
  // Rows are actually decodable: a mid-table PC resolves to some file:line
  // (exact-address ties across units are resolved by the decoder's
  // documented latest-row rule, so equality with the probe row is not
  // asserted here — the Uno fixture test covers exact addr2line parity).
  const probe = rows[Math.floor(rows.length / 2)];
  const decoded = decodeBacktrace(`pc 0x${probe.address.toString(16)}`, rows);
  assert.equal(decoded.length, 1);
  assert.ok(decoded[0].file && decoded[0].file.endsWith('.c'), `unexpected file: ${decoded[0].file}`);
  assert.ok(decoded[0].line >= 1, `unexpected line: ${decoded[0].line}`);
});

test('real STM32 fixture without .debug_line throws E_NO_DEBUG_LINE', (t) => {
  const bytes = loadFixture(STM32);
  if (!bytes) return t.skip(`fixture missing: ${STM32}`);
  const sections = parseElfSections(bytes);
  assert.ok(sections.some((s) => s.name === '.symtab'));
  assert.ok(!sections.some((s) => s.name === '.debug_line'));
  assert.throws(
    () => parseDebugLine(bytes),
    (e) => e instanceof Error && e.code === 'E_NO_DEBUG_LINE',
  );
});

test('uf2ImageWithFs appends FS blocks and rewrites totalBlocks only (RP2040)', (t) => {
  const bytes = loadFixture(RP2040);
  if (!bytes) return t.skip(`fixture missing: ${RP2040}`);
  const fw = uf2Image(parseELF(bytes));
  assert.equal(fw.blocks, 278); // observed from uf2Image on this golden ELF

  const fsBytes = new Uint8Array(300);
  for (let i = 0; i < fsBytes.length; i++) fsBytes[i] = i & 0xff;
  const fsAddress = 0x10100000;
  const out = uf2ImageWithFs(bytes, { fsBytes, fsAddress });
  assert.equal(out.fsBlocks, 2);
  assert.equal(out.blocks, fw.blocks + 2);
  assert.equal(out.fsAddress, fsAddress);
  assert.equal(out.bytes.length, out.blocks * 512);

  const dv = new DataView(out.bytes.buffer, out.bytes.byteOffset, out.bytes.byteLength);
  // Every block: totalBlocks updated; firmware blocks otherwise identical.
  for (let b = 0; b < out.blocks; b++) {
    assert.equal(dv.getUint32(b * 512 + 24, true), out.blocks, `block ${b} totalBlocks`);
  }
  for (let b = 0; b < fw.blocks; b++) {
    const o = b * 512;
    assert.ok(bytesEqual(out.bytes.subarray(o, o + 24), fw.bytes.subarray(o, o + 24)), `block ${b} header pre-total`);
    assert.ok(bytesEqual(out.bytes.subarray(o + 28, o + 512), fw.bytes.subarray(o + 28, o + 512)), `block ${b} post-total identical`);
  }
  // FS blocks: sequential numbers continuing from the firmware count.
  for (let i = 0; i < out.fsBlocks; i++) {
    const o = (fw.blocks + i) * 512;
    assert.equal(dv.getUint32(o, true), 0x0a324655);
    assert.equal(dv.getUint32(o + 4, true), 0x9e5d5157);
    assert.equal(dv.getUint32(o + 12, true), fsAddress + i * 256);
    assert.equal(dv.getUint32(o + 16, true), 256);
    assert.equal(dv.getUint32(o + 20, true), fw.blocks + i);
    assert.equal(dv.getUint32(o + 28, true), 0xe48bff56);
    assert.equal(dv.getUint32(o + 508, true), 0x0ab16f30);
    assert.ok(bytesEqual(
      out.bytes.subarray(o + 32, o + 32 + 44),
      fsBytes.subarray(i * 256, i * 256 + 44),
    ));
  }
  // Second FS block holds 44 payload bytes, then zero padding.
  const last = fw.blocks * 512 + 512;
  assert.equal(out.bytes[last + 32 + 43], 43);
  assert.equal(out.bytes[last + 32 + 44], 0);

  // Empty/absent FS: firmware UF2 unchanged, fsBlocks 0.
  const plain = uf2ImageWithFs(bytes, {});
  assert.equal(plain.blocks, fw.blocks);
  assert.equal(plain.fsBlocks, 0);
  assert.ok(bytesEqual(plain.bytes, fw.bytes));

  // boot2 is forwarded to uf2Image.
  const boot2 = new Uint8Array(256).fill(0x5a);
  const withBoot = uf2ImageWithFs(bytes, { boot2, fsBytes: new Uint8Array(10), fsAddress });
  const fwBoot = uf2Image(parseELF(bytes), { boot2 });
  assert.equal(withBoot.blocks, fwBoot.blocks + 1);
  assert.equal(withBoot.fsBlocks, 1);

  assert.throws(() => uf2ImageWithFs(bytes, { fsBytes }), /fsAddress/);
});

test('malformed ELF inputs throw instead of returning garbage', () => {
  assert.throws(() => parseElfSections('not bytes'), /Uint8Array/);
  assert.throws(() => parseElfSections(new Uint8Array(64)), /bad magic/);
  assert.throws(() => parseDebugLine(new Uint8Array(64)), /bad magic/);
});

test('generated host ELF64 fixture covers the 64-bit layout (skip if no cc)', (t) => {
  const version = spawnSync('cc', ['--version'], { encoding: 'utf8' });
  if (version.error || version.status !== 0) {
    return t.skip('E_NO_CC: cc not available to generate the ELF64 fixture');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'elf-analysis-'));
  let bytes = null;
  try {
    const src = path.join(dir, 'probe.c');
    const exe = path.join(dir, 'probe');
    fs.writeFileSync(src, [
      'int big_global[4] = {1,2,3,4};',
      'static int hidden_counter;',
      'int helper(int x){ hidden_counter += x; return x*3 + hidden_counter; }',
      'int main(void){ return helper(big_global[0]); }',
      '',
    ].join('\n'));
    // Prefer DWARF v4 (supported); fall back to the compiler default.
    let built = spawnSync('cc', ['-g', '-gdwarf-4', '-O0', '-o', exe, src], { encoding: 'utf8' });
    if (built.status !== 0) {
      built = spawnSync('cc', ['-g', '-O0', '-o', exe, src], { encoding: 'utf8' });
    }
    if (built.error || built.status !== 0 || !fs.existsSync(exe)) {
      return t.skip(`E_CC_FAILED: tiny fixture did not compile here (${(built.stderr || '').trim().slice(0, 200)})`);
    }
    bytes = new Uint8Array(fs.readFileSync(exe));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(bytes && bytes.length > 0);

  const sections = parseElfSections(bytes);
  assert.ok(sections.some((s) => s.name === '.symtab'));
  assert.ok(sections.some((s) => s.name === '.debug_line'));

  // Sizes cross-checked with readelf -sW / nm --print-size on this exact
  // source with host gcc: big_global OBJECT 16 in .data, helper FUNC in
  // .text, hidden_counter OBJECT 4 in .bss.
  const symbols = parseElfSymbols(bytes);
  const bySymName = Object.fromEntries(symbols.map((s) => [s.name, s]));
  assert.equal(bySymName.big_global.size, 16);
  assert.equal(bySymName.big_global.type, 'OBJECT');
  assert.equal(bySymName.big_global.sectionName, '.data');
  assert.equal(bySymName.hidden_counter.size, 4);
  assert.equal(bySymName.hidden_counter.type, 'OBJECT');
  assert.equal(bySymName.hidden_counter.sectionName, '.bss');
  assert.equal(bySymName.helper.type, 'FUNC');
  assert.equal(bySymName.helper.sectionName, '.text');
  assert.ok(bySymName.helper.size > 0);
  assert.ok(bySymName.main.size > 0);

  const result = analyzeElfSizes(bytes);
  const dataEntry = result.bySection.find((s) => s.name === '.data');
  assert.ok(dataEntry && dataEntry.flashBytes === 0 && dataEntry.ramBytes >= 16);
  const textEntry = result.bySection.find((s) => s.name === '.text');
  assert.ok(textEntry && textEntry.flashBytes >= bySymName.helper.size && textEntry.ramBytes === 0);

  let rows;
  try {
    rows = parseDebugLine(bytes);
  } catch (e) {
    // Compilers defaulting to DWARF v5 exercise the documented
    // limitation instead of the happy path.
    assert.equal(e.code, 'E_DWARF_VERSION');
    return;
  }
  assert.ok(rows.some((r) => r.file && r.file.endsWith('/probe.c')));
  const decoded = decodeBacktrace(`crash at 0x${bySymName.helper.value.toString(16)}`, rows);
  assert.equal(decoded.length, 1);
  assert.ok(decoded[0].file.endsWith('/probe.c'));
  assert.equal(decoded[0].line, 3); // helper is defined on line 3 of probe.c
});
