#!/usr/bin/env node
// ROUTE 1 / WHY-NOT-PARITY — precise diff between the arduino-cli GCC+esptool
// reference and the browser-built clang/lld+JS-writer firmware (C3 and C6).
// Also proves the JS writer is byte-exact with esptool when fed the SAME
// clang-built ELF, so the writer is NOT the source of the hash difference.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const OUT = path.resolve('eval/byte-identity/out');
const ESP = '/home/danish1075/.arduino15/packages/esp32/tools/esptool_py/5.3.0/esptool';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function sections(elf) {
  const dv = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  const shoff = dv.getUint32(0x20, true), shent = dv.getUint16(0x2e, true);
  const shnum = dv.getUint16(0x30, true), shstrndx = dv.getUint16(0x32, true);
  const raw = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * shent;
    raw.push({ nameOff: dv.getUint32(o, true), type: dv.getUint32(o + 4, true),
      addr: dv.getUint32(o + 12, true), off: dv.getUint32(o + 16, true), size: dv.getUint32(o + 20, true) });
  }
  const st = raw[shstrndx];
  const cstr = (off) => { let e = off; while (e < elf.length && elf[e]) e++; return new TextDecoder().decode(elf.subarray(off, e)); };
  const out = {};
  for (const s of raw) {
    s.name = cstr(st.off + s.nameOff);
    if (s.name && !out[s.name]) out[s.name] = { addr: s.addr, size: s.size, off: s.off, type: s.type };
  }
  return out;
}

// esptool 0xE9 image: 24-byte header (+ optional SHA256 descriptor at 0xb0)
// then [len(2)|addr(3)|type(1)|data] segments, checksum + appended digest.
function imageSegments(app) {
  const dv = new DataView(app.buffer, app.byteOffset, app.byteLength);
  const segs = [];
  let pos = 24; // 0xE9 image header is 24 bytes; segment headers are addr(4 LE)+len(4 LE)
  while (pos + 8 <= app.length) {
    const addr = dv.getUint32(pos, true), len = dv.getUint32(pos + 4, true);
    if (len === 0 || pos + 8 + len > app.length) break;
    segs.push({ addr: `0x${addr.toString(16)}`, len, total: len + 8, dataSha256: sha(app.subarray(pos + 8, pos + 8 + len)) });
    pos += 8 + len;
  }
  return { header: Array.from(app.subarray(0, 24)).map((b) => b.toString(16).padStart(2, '0')).join(''),
    segmentCountInHeader: app[1], entry: `0x${dv.getUint32(4, true).toString(16)}`,
    elfSha256DescriptorAt0xb0: Buffer.from(app.subarray(0xb0, 0xd0)).toString('hex'), segments: segs };
}

function byteDiff(a, b) {
  const n = Math.min(a.length, b.length);
  let first = -1, last = -1, count = 0;
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) { if (first < 0) first = i; last = i; count++; }
  return { lengthA: a.length, lengthB: b.length, firstDifference: first, lastDifference: last,
    differingBytes: count, percent: Math.round(count / n * 10000) / 100 };
}

const boards = {
  c3: {
    ref: { elf: `${MAIN}/eval/m0/esp32/build/c3/sketch.ino.elf`, app: `${MAIN}/eval/wokwi/esp32-c3/sketch.ino.bin`,
      merged: `${MAIN}/eval/wokwi/esp32-c3/sketch.ino.merged.bin` },
    cand: { elf: `${OUT}/route2-c3-app.elf`, app: `${OUT}/route2-c3-app.bin`, merged: `${OUT}/route2-c3-merged.bin` },
  },
  c6: {
    ref: { elf: `${MAIN}/eval/m0/esp32/build/c6/sketch.ino.elf`, app: `${MAIN}/eval/wokwi/esp32-c6/sketch.ino.bin`,
      merged: `${MAIN}/eval/wokwi/esp32-c6/sketch.ino.merged.bin` },
    cand: { elf: `${OUT}/route2-c6-app.elf`, app: `${OUT}/route2-c6-app.bin`, merged: `${OUT}/route2-c6-merged.bin` },
  },
};

const report = { banner: 'VERIFIED DIFF — GCC reference vs clang/wasm browser pipeline. No L3, no ready.',
  writerParity: {}, boards: {} };

// Writer parity on the clang-built ELF: esptool vs JS writer, same bytes in.
for (const chip of ['c3', 'c6']) {
  const elf = path.join(OUT, `route2-${chip}-app.elf`);
  const esptoolApp = path.join(OUT, `diff-${chip}-esptool.bin`);
  const r = spawnSync(ESP, ['--chip', `esp32${chip}`, 'elf2image', '--flash-mode', 'dio',
    '--flash-freq', '80m', '--flash-size', '4MB', '--elf-sha256-offset', '0xb0', '-o', esptoolApp, elf],
    { encoding: 'utf8' });
  const jsApp = fs.readFileSync(path.join(OUT, `route2-${chip}-app.bin`));
  const esptoolBytes = fs.existsSync(esptoolApp) ? fs.readFileSync(esptoolApp) : null;
  report.writerParity[chip] = { exit: r.status, esptoolOutput: (r.stdout + r.stderr).slice(-300),
    esptoolSha256: esptoolBytes ? sha(esptoolBytes) : null, jsWriterSha256: sha(jsApp),
    byteIdentical: !!esptoolBytes && esptoolBytes.equals(jsApp) };
}

for (const [chip, b] of Object.entries(boards)) {
  const ref = Object.fromEntries(Object.entries(b.ref).map(([k, p]) => [k, fs.readFileSync(p)]));
  const cand = Object.fromEntries(Object.entries(b.cand).map(([k, p]) => [k, fs.readFileSync(p)]));
  const rs = sections(ref.elf), cs = sections(cand.elf);
  const wanted = ['.flash.text', '.iram0.text', '.dram0.data', '.dram0.bss', '.flash.rodata', '.flash.appdesc', '.eh_frame'];
  const layout = {};
  for (const n of wanted) {
    layout[n] = {
      gcc: rs[n] ? { addr: `0x${rs[n].addr.toString(16)}`, size: rs[n].size, bytesSha256: sha(ref.elf.subarray(rs[n].off, rs[n].off + rs[n].size)) } : null,
      clang: cs[n] ? { addr: `0x${cs[n].addr.toString(16)}`, size: cs[n].size, bytesSha256: sha(cand.elf.subarray(cs[n].off, cs[n].off + cs[n].size)) } : null,
    };
    const g = layout[n].gcc, c = layout[n].clang;
    layout[n].sameBytes = !!(g && c && g.size === c.size && g.bytesSha256 === c.bytesSha256);
    layout[n].addrDelta = (g && c) ? c.addr.localeCompare(g.addr) : null;
  }
  report.boards[chip] = {
    hashes: Object.fromEntries(['elf', 'app', 'merged'].map((k) => [k, { gcc: sha(ref[k]), clang: sha(cand[k]), equal: ref[k].equals(cand[k]) }])),
    elfSectionLayout: layout,
    imageHeaders: { gcc: imageSegments(ref.app), clang: imageSegments(cand.app) },
    appByteDiff: byteDiff(ref.app, cand.app),
    mergedByteDiff: byteDiff(ref.merged, cand.merged),
  };
}
fs.writeFileSync(path.join(OUT, 'diff-gcc-vs-clang.json'), JSON.stringify(report, null, 2) + '\n');
for (const [chip, b] of Object.entries(report.boards)) {
  console.log(`${chip}: app ${b.hashes.app.gcc} (GCC) vs ${b.hashes.app.clang} (clang)`);
  console.log(`  app diff: ${JSON.stringify(b.appByteDiff)}`);
  console.log(`  .flash.text gcc ${JSON.stringify(b.elfSectionLayout['.flash.text'].gcc)}`);
  console.log(`  .flash.text clang ${JSON.stringify(b.elfSectionLayout['.flash.text'].clang)}`);
  console.log(`  image segments gcc=${b.imageHeaders.gcc.segmentCountInHeader} clang=${b.imageHeaders.clang.segmentCountInHeader}`);
}
for (const [chip, p] of Object.entries(report.writerParity)) console.log(`${chip} writer parity (clang ELF -> esptool vs JS): ${p.byteIdentical} (exit ${p.exit})`);
