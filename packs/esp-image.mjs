#!/usr/bin/env node
// ESP32 app image writer — byte-compatible with `esptool elf2image`.
// Port of esptool 5.3.0 bin_image.py (ESP32FirmwareImage.save + ELFFile).
// No upstream source is modified; this consumes unmodified ELF files.
//
// Usage:
//   node packs/esp-image.mjs --elf app.elf --out app.bin \
//     --meta meta.json --flags-hash <expected-from-plan.json> \
//     --flash-mode dio --flash-size 4MB --flash-freq 80m \
//     --elf-sha256-offset 0xb0 --oracle reference.bin
//   node packs/esp-image.mjs --app prebuilt.bin --out app.bin ...   # pass-through
//
// Provenance is mandatory: meta.json must carry `flagsHash` matching --flags-hash
// and `elfSha256` (or `appSha256` for --app) matching the input file. Missing or
// mismatched provenance refuses the build before any output is written.
//
// `--oracle` only compares and reports; it never changes the produced bytes.

import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const ESP_CHECKSUM_MAGIC = 0xef;
const SEG_HEADER_LEN = 8;
const IROM_ALIGN = 0x10000;
const SHA256_LEN = 32;
const CHIPS = {
  esp32: { chipId: 0, drom: [0x3f400000, 0x3f800000], irom: [0x400d0000, 0x40400000], workaround: true },
  esp32c3: { chipId: 5, drom: [0x3c000000, 0x3c800000], irom: [0x42000000, 0x42800000], workaround: false },
};
const FLASH_MODE = { qio: 0, qout: 1, dio: 2, dout: 3 };
const FLASH_SIZE = { '1MB': 0x00, '2MB': 0x10, '4MB': 0x20, '8MB': 0x30, '16MB': 0x40, '32MB': 0x50, '64MB': 0x60, '128MB': 0x70 };
const FLASH_FREQ = { '40m': 0x0, '26m': 0x1, '20m': 0x2, '80m': 0xf };
// ESP32ROM.MEMORY_MAP, in esptool order.
const MEMORY_MAP = [
  [0x00000000, 0x00010000, 'PADDING'],
  [0x3f400000, 0x3f800000, 'DROM'],
  [0x3f800000, 0x3fc00000, 'EXTRAM_DATA'],
  [0x3ff80000, 0x3ff82000, 'RTC_DRAM'],
  [0x3ff90000, 0x40000000, 'BYTE_ACCESSIBLE'],
  [0x3ffae000, 0x40000000, 'DRAM'],
  [0x3ffe0000, 0x3ffffffc, 'DIRAM_DRAM'],
  [0x40000000, 0x40070000, 'IROM'],
  [0x40070000, 0x40078000, 'CACHE_PRO'],
  [0x40078000, 0x40080000, 'CACHE_APP'],
  [0x40080000, 0x400a0000, 'IRAM'],
  [0x400a0000, 0x400bfffc, 'DIRAM_IRAM'],
  [0x400c0000, 0x400c2000, 'RTC_IRAM'],
  [0x400d0000, 0x40400000, 'IROM'],
  [0x50000000, 0x50002000, 'RTC_DATA'],
];

const sha256 = (b) => createHash('sha256').update(b).digest();
const hex = (b) => Buffer.from(b).toString('hex');
const isFlashAddr = (a, chip) => (a >= chip.drom[0] && a < chip.drom[1]) || (a >= chip.irom[0] && a < chip.irom[1]);
const memoryType = (a) => MEMORY_MAP.filter(([lo, hi]) => a >= lo && a < hi).map((x) => x[2]);
const pad4 = (b) => {
  const r = b.length % 4;
  return r === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - r)]);
};

function parseArgs(argv) {
  const o = { chip: 'esp32', flashMode: 'dio', flashSize: '4MB', flashFreq: '80m', elfSha256Offset: null, useSegments: false, appendDigest: true, padToSize: 0 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    switch (a) {
      case '--elf': o.elf = v(); break;
      case '--app': o.app = v(); break;
      case '--chip': o.chip = v(); break;
      case '--out': o.out = v(); break;
      case '--oracle': o.oracle = v(); break;
      case '--meta': o.meta = v(); break;
      case '--flags-hash': o.flagsHash = v(); break;
      case '--flash-mode': o.flashMode = v(); break;
      case '--flash-size': o.flashSize = v(); break;
      case '--flash-freq': o.flashFreq = v(); break;
      case '--elf-sha256-offset': o.elfSha256Offset = Number(v()); break;
      case '--use-segments': o.useSegments = true; break;
      case '--no-digest': o.appendDigest = false; break;
      case '--pad-to-size': o.padToSize = Number(v()); break;
      default: throw new Error(`unknown argument ${a}`);
    }
  }
  if (!o.out || (!o.elf && !o.app)) throw new Error('need --elf or --app, and --out');
  if (o.elf && o.app) throw new Error('use either --elf or --app, not both');
  return o;
}

// Mirrors ELFFile: sections (or PT_LOAD segments with --use-segments).
function parseELF(buf, useSegments) {
  if (buf.length < 0x34 || buf.toString('ascii', 1, 4) !== 'ELF') throw new Error('not an ELF file');
  const machine = buf.readUInt16LE(0x12);
  if (machine !== 0x5e && machine !== 0xf3) throw new Error(`not Xtensa/RISCV ELF (e_machine=${machine})`);
  const entry = buf.readUInt32LE(0x18);
  const phoff = buf.readUInt32LE(0x1c);
  const shoff = buf.readUInt32LE(0x20);
  const phnum = buf.readUInt16LE(0x2c);
  const shentsize = buf.readUInt16LE(0x2e);
  const shnum = buf.readUInt16LE(0x30);
  const shstrndx = buf.readUInt16LE(0x32);
  if (shentsize !== 0x28) throw new Error(`bad e_shentsize ${shentsize}`);

  const sh = [];
  for (let i = 0; i < shnum; i++) {
    const o = shoff + i * 0x28;
    sh.push({
      nameOff: buf.readUInt32LE(o), type: buf.readUInt32LE(o + 4), flags: buf.readUInt32LE(o + 8),
      addr: buf.readUInt32LE(o + 12), off: buf.readUInt32LE(o + 16), size: buf.readUInt32LE(o + 20),
      align: buf.readUInt32LE(o + 32),
    });
  }
  const str = sh[shstrndx];
  if (!str || str.type !== 3) throw new Error('no STRTAB');
  const strtab = buf.subarray(str.off, str.off + str.size);
  const nameAt = (n) => {
    const end = strtab.indexOf(0, n);
    return strtab.toString('utf8', n, end < 0 ? strtab.length : end);
  };
  if (useSegments) {
    const out = [];
    for (let i = 0; i < phnum; i++) {
      const o = phoff + i * 0x20;
      const type = buf.readUInt32LE(o);
      const off = buf.readUInt32LE(o + 4);
      const lma = buf.readUInt32LE(o + 12);
      const size = buf.readUInt32LE(o + 16);
      if (type !== 1 || lma === 0 || size === 0) continue;
      out.push({ name: 'PHDR', addr: lma, data: pad4(Buffer.from(buf.subarray(off, off + size))), align: buf.readUInt32LE(o + 28) });
    }
    return { entry, segments: out };
  }
  const out = [];
  const PROG = new Set([1, 14, 15, 16]);
  for (const s of sh) {
    if (s.addr === 0 || s.size === 0) continue;
    if (!PROG.has(s.type)) continue;
    out.push({ name: nameAt(s.nameOff), addr: s.addr, data: pad4(Buffer.from(buf.subarray(s.off, s.off + s.size))), align: s.align });
  }
  return { entry, segments: out };
}

// BaseFirmwareImage.merge_adjacent_segments (backward walk, memory-type aware).
function mergeAdjacent(segments) {
  if (!segments.length) return segments;
  const out = [];
  for (let i = segments.length - 1; i > 0; i--) {
    const elem = segments[i - 1];
    const next = segments[i];
    if (JSON.stringify(memoryType(elem.addr)) === JSON.stringify(memoryType(next.addr)) &&
        next.addr === elem.addr + elem.data.length) {
      elem.data = Buffer.concat([elem.data, next.data]);
    } else {
      out.unshift(next);
    }
  }
  out.unshift(segments[0]);
  return out;
}

function makeImage(elfBuf, opt) {
  const chip = CHIPS[opt.chip];
  if (!chip) throw new Error(`unknown chip ${opt.chip} (expected esp32 or esp32c3)`);
  const { entry, segments: all } = parseELF(elfBuf, opt.useSegments);
  const segments = mergeAdjacent(all);
  if (segments.length > 16) throw new Error(`segment count ${segments.length} > 16`);

  const flashMode = FLASH_MODE[opt.flashMode];
  const flashSizeFreq = FLASH_SIZE[opt.flashSize] + FLASH_FREQ[opt.flashFreq];
  if (flashMode === undefined || flashSizeFreq === undefined) throw new Error('bad flash mode/size/freq');

  const header = Buffer.alloc(24);
  header[0] = 0xe9;
  header[1] = segments.length; // patched after padding segments are added
  header[2] = flashMode;
  header[3] = flashSizeFreq;
  header.writeUInt32LE(entry, 4);
  // Extended header: wp_pin=0xee, 4 drive nibbles=0, chip_id=0, min_rev=0,
  // min_rev_full=0, max_rev_full=0xffff, 4 reserved=0, append_digest=1.
  header[8] = 0xee;
  header.writeUInt16LE(chip.chipId, 12); // IMAGE_CHIP_ID: 0=ESP32, 5=ESP32-C3
  // Extended header defaults: min_rev_full=0, max_rev_full=0xffff at 0x11.
  header.writeUInt16LE(0xffff, 17);
  header[23] = opt.appendDigest ? 1 : 0;

  let chunks = [header];
  let pos = header.length;
  let checksum = ESP_CHECKSUM_MAGIC;
  let totalSegments = 0;
  const add = (b) => { chunks.push(b); pos += b.length; };
  const elfSha = sha256(elfBuf);
  const patchAt = opt.elfSha256Offset;

  function maybePatch(data) {
    if (patchAt == null || !(pos <= patchAt && patchAt < pos + data.length)) return data;
    const patchOffset = patchAt - pos;
    if (patchOffset < SEG_HEADER_LEN || patchOffset + SHA256_LEN > data.length) {
      throw new Error('cannot place SHA256 digest on segment boundary');
    }
    const o = patchOffset - SEG_HEADER_LEN;
    const slice = data.subarray(o, o + SHA256_LEN);
    if (slice.compare(Buffer.alloc(SHA256_LEN)) !== 0) throw new Error('ELF SHA256 target is not zero');
    const out = Buffer.from(data);
    elfSha.copy(out, o);
    return out;
  }
  function saveSegment(addr, data, inChecksum = true) {
    data = maybePatch(data);
    const h = Buffer.alloc(SEG_HEADER_LEN);
    h.writeUInt32LE(addr >>> 0, 0);
    h.writeUInt32LE(data.length, 4);
    add(h); add(data);
    if (inChecksum) for (const b of data) checksum ^= b;
    totalSegments++;
  }
  function saveFlashSegment(seg) {
    let data = seg.data;
    // ESP32-only 2nd-stage bootloader workaround: don't end < 0x24 into an MMU page.
    if (chip.workaround) {
      const endPos = pos + data.length + SEG_HEADER_LEN;
      const remainder = endPos % IROM_ALIGN;
      if (remainder < 0x24) data = Buffer.concat([data, Buffer.alloc(0x24 - remainder)]);
    }
    saveSegment(seg.addr, data);
  }
  function alignmentPad(addr) {
    const alignPast = (addr % IROM_ALIGN) - SEG_HEADER_LEN;
    let pad = (IROM_ALIGN - (pos % IROM_ALIGN)) + alignPast;
    if (pad === 0 || pad === IROM_ALIGN) return 0;
    pad -= SEG_HEADER_LEN;
    if (pad < 0) pad += IROM_ALIGN;
    return pad;
  }

  let flash = segments.filter((s) => isFlashAddr(s.addr, chip)).map((s) => ({ ...s })).sort((a, b) => a.addr - b.addr);
  let ram = segments.filter((s) => !isFlashAddr(s.addr, chip)).map((s) => ({ ...s })).sort((a, b) => a.addr - b.addr);
  const appdesc = flash.findIndex((s) => s.name.includes('.flash.appdesc'));
  if (appdesc > 0) flash.unshift(flash.splice(appdesc, 1)[0]);
  const bootdesc = ram.findIndex((s) => s.name.includes('.dram0.bootdesc'));
  if (bootdesc > 0) ram.unshift(ram.splice(bootdesc, 1)[0]);
  for (let i = 1; i < flash.length; i++) {
    if (Math.floor(flash[i].addr / IROM_ALIGN) === Math.floor(flash[i - 1].addr / IROM_ALIGN)) {
      throw new Error(`two flash segments in the same 64KB mapping: ${flash[i - 1].addr.toString(16)} / ${flash[i].addr.toString(16)}`);
    }
  }

  while (flash.length) {
    const seg = flash[0];
    const pad = alignmentPad(seg.addr);
    if (pad > 0) {
      if (ram.length && pad > SEG_HEADER_LEN) {
        const first = ram[0];
        // ImageSegment.split_image() copies the segment with its own addr;
        // the padding segment is the *front* of a RAM segment, not addr 0.
        const padAddr = first.addr;
        const piece = first.data.subarray(0, pad);
        first.addr += pad;
        first.data = first.data.subarray(pad);
        if (first.data.length === 0) ram.shift();
        saveSegment(padAddr, piece);
      } else {
        saveSegment(0, Buffer.alloc(pad));
      }
    } else {
      if ((pos + SEG_HEADER_LEN) % IROM_ALIGN !== seg.addr % IROM_ALIGN) {
        throw new Error(`flash segment alignment failed at ${seg.addr.toString(16)}`);
      }
      saveFlashSegment(seg);
      flash.shift();
    }
  }
  for (const seg of ram) saveSegment(seg.addr, seg.data);

  // append_checksum: esptool's align_file_position uses (size-1)-(pos%size);
  // at pos%16==0 it still seeks forward 15 bytes. Mirror it exactly.
  const align = 15 - (pos % 16);
  if (align) { add(Buffer.alloc(align)); }
  add(Buffer.from([checksum]));
  const imageLength = pos;

  const image = Buffer.concat(chunks);
  image[1] = totalSegments; // header segment count; not checksummed
  if (opt.appendDigest) {
    const digest = sha256(image.subarray(0, imageLength));
    const withDigest = Buffer.concat([image, digest]);
    if (opt.padToSize) {
      const rem = withDigest.length % opt.padToSize;
      if (rem) return Buffer.concat([withDigest, Buffer.alloc(opt.padToSize - rem, 0xff)]);
    }
    return withDigest;
  }
  if (opt.padToSize) {
    const rem = image.length % opt.padToSize;
    if (rem) return Buffer.concat([image, Buffer.alloc(opt.padToSize - rem, 0xff)]);
  }
  return image;
}

function diffBytes(a, b) {
  const n = Math.min(a.length, b.length);
  const ranges = [];
  let start = -1;
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) { if (start < 0) start = i; }
    else if (start >= 0) { ranges.push([start, i - 1]); start = -1; }
  }
  if (start >= 0) ranges.push([start, n - 1]);
  return { ranges: ranges.slice(0, 20), count: ranges.length, differentBytes: ranges.reduce((s, [a0, b0]) => s + b0 - a0 + 1, 0), lengthA: a.length, lengthB: b.length };
}

const opt = parseArgs(process.argv);

// Mandatory provenance binding (plan §5.4: refuse on flagsHash mismatch).
if (!opt.meta || !opt.flagsHash) {
  throw new Error('provenance required: pass --meta <meta.json> and --flags-hash <expected>; refusing to build');
}
const meta = JSON.parse(readFileSync(opt.meta, 'utf8'));
if (typeof meta.flagsHash !== 'string') throw new Error('meta.json has no flagsHash; refusing to build');
if (meta.flagsHash.toLowerCase() !== opt.flagsHash.toLowerCase()) {
  throw new Error(`flagsHash mismatch: meta=${meta.flagsHash} expected=${opt.flagsHash}; refusing to build`);
}
const inputPath = opt.elf ?? opt.app;
const inputBuf = readFileSync(inputPath);
const expectedSha = opt.elf ? meta.elfSha256 : (meta.appSha256 ?? meta.elfSha256);
if (typeof expectedSha !== 'string') {
  throw new Error('meta.json has no provenance hash (elfSha256/appSha256); refusing to build');
}
const actualSha = sha256(inputBuf).toString('hex');
if (expectedSha.toLowerCase() !== actualSha.toLowerCase()) {
  throw new Error(`provenance sha256 mismatch: meta=${expectedSha} actual=${actualSha}; refusing to build`);
}

const elfBuf = opt.elf ? inputBuf : null;
const image = elfBuf ? makeImage(elfBuf, opt) : Buffer.from(inputBuf);
writeFileSync(opt.out, image);
console.log(`wrote ${opt.out}: ${image.length} bytes sha256=${hex(sha256(image))}`);
console.log(`header: ${hex(image.subarray(0, 24))}`);
if (opt.elf && opt.elfSha256Offset != null) {
  console.log(`elf sha256: ${hex(sha256(elfBuf))} (patch target 0x${opt.elfSha256Offset.toString(16)})`);
}
if (opt.oracle) {
  const ref = readFileSync(opt.oracle);
  const same = ref.equals(image);
  console.log(`oracle ${opt.oracle}: ${same ? 'PASS (byte-identical)' : 'FAIL'}`);
  if (!same) console.log(JSON.stringify(diffBytes(ref, image), null, 2));
  process.exitCode = same ? 0 : 1;
}
