#!/usr/bin/env node
// Build a deterministic PACK-LOCAL overlay for esp32:esp32:esp32s3 from the
// REAL pinned IDF sections.ld. Upstream bytes are never edited in place: the
// overlay carries a documented, line-exact transform at the browser's -T path
// /lnk/sections.ld, so ld.lld 22.1.4 (Espressif fork) can parse the vector
// offsets that GNU ld interprets as section-relative.
//
//   node test/build-s3-overlay.mjs
//
// Input (sha256-pinned): the real qio_qspi sections.ld as harvested into the
// S3 Wire pack and as installed at
// ~/.arduino15/packages/esp32/tools/esp32s3-libs/3.3.10/qio_qspi/sections.ld:
//   82fe0db9fd6b0378a5b137bd7ad2b6dbfb2478edd5bd3e4ef6ffcb57793c27b8
// Output: assets/esp32/s3-overlay.tar.br + assets/esp32/s3-overlay.json.
// No main/web/upstream file is modified.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL = '/home/danish1075/.arduino15/packages/esp32/tools/esp32s3-libs/3.3.10/qio_qspi/sections.ld';
const REAL_SHA = '82fe0db9fd6b0378a5b137bd7ad2b6dbfb2478edd5bd3e4ef6ffcb57793c27b8';
const WIRE = '/home/danish1075/Pictures/wasm-compiler/dist/packs/libs/esp32/esp32-esp32-esp32s3/Wire/3.3.10/cb661e7bf54c/pack.tar.br';
const WIRE_SHA = '24e6de490e46cc634ba02bda5009e0fc19d14f9a978c837bbc0a00e9a7d4901e';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();

function tarHeader(name, size) {
  const h = new Uint8Array(512);
  const put = (str, off, len) => h.set(enc.encode(str).subarray(0, len), off);
  put(name, 0, 100);
  put('0000644\0', 100, 8);
  put('0000000\0', 108, 8);
  put('0000000\0', 108 + 8, 8);
  put(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  put('00000000000\0', 136, 12);
  h[148] = 0x20;
  h[156] = '0'.charCodeAt(0);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  put('root', 265, 5);
  put('root', 297, 5);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

function writeTar(files) {
  const chunks = [];
  let total = 0;
  for (const [name, data] of files) {
    const h = tarHeader(name, data.byteLength);
    chunks.push(h, data);
    total += h.length + data.length;
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) { chunks.push(new Uint8Array(pad)); total += pad; }
  }
  chunks.push(new Uint8Array(1024)); total += 1024;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

// Pull the script from the immutable Wire pack rather than trusting the local
// install, then check it against BOTH the installed pinned file and the pack.
const wireBr = fs.readFileSync(WIRE);
if (sha(wireBr) !== WIRE_SHA) throw new Error('Wire pack sha mismatch');
const wireTar = zlib.brotliDecompressSync(wireBr);
let off = 0, packedScript = null;
const dec = new TextDecoder('latin1');
while (off + 512 <= wireTar.length) {
  const h = wireTar.subarray(off, off + 512);
  if (h.every(b => b === 0)) break;
  const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
  const name = str(0, 100), prefix = str(345, 500);
  const full = prefix ? `${prefix}/${name}` : name;
  const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
  if (full === 'lnk/sections.ld') packedScript = wireTar.slice(off + 512, off + 512 + size);
  off += 512 + Math.ceil(size / 512) * 512;
}
const installed = fs.readFileSync(REAL);
if (sha(installed) !== REAL_SHA) throw new Error('installed real sections.ld sha mismatch');
if (!packedScript || sha(packedScript) !== REAL_SHA) throw new Error('Wire pack sections.ld != real pinned script');

const changes = [];
let text = new TextDecoder().decode(packedScript);
const replaceOnce = (from, to, why) => {
  if (text.split(from).length - 1 !== 1) throw new Error(`expected exactly one occurrence of ${JSON.stringify(from)}`);
  text = text.replace(from, to);
  changes.push({ why, from, to });
};

// 1. GNU ld reads ". = 0x180" inside an output section as section-relative;
//    lld 22.1.4 reads it as an absolute VMA and refuses to move the location
//    counter backwards. The upstream symbol _iram_start is already defined at
//    the top of .iram0.vectors, so it expresses the same GNU layout to both
//    linkers. Same transform main already uses for classic Xtensa
//    (eval/m0/esp32/link-lld/esp32-l1/sections.ld).
const vectorOffsets = ['0x0', '0x180', '0x1c0', '0x200', '0x240', '0x280', '0x2c0', '0x300', '0x340', '0x3C0', '0x400'];
for (const off of vectorOffsets) {
  const from = `    . = ${off};`;
  const to = off === '0x0' ? '    . = _iram_start;' : `    . = _iram_start + ${off};`;
  replaceOnce(from, to, 'section-relative vector offset (LLVM issue 40514)');
}

// 2. clang emits .init_array for C++ globals; the real S3 script only keeps
//    GCC's .ctors. Without this the orphan lands in rtc_reserved_seg and
//    overflows. Exact construct copied from the REAL C3 IDF script
//    (eval/m0/esp32/link-lld/c3-parity/sections.ld), never invented.
replaceOnce(
  '    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*)))',
  '    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*)))\n    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array))',
  'keep clang .init_array in __init_array_start (C3 real-script construct)');

// 3. IDF does not consume .dtors; main's classic lld overlay discards it for
//    the same reason (GNU ld placed it at 0x0).
replaceOnce(
  '  /DISCARD/ :\n  {\n   *(.fini)\n   *(.eh_frame_hdr)\n  }',
  '  /DISCARD/ :\n  {\n   *(.fini)\n   *(.dtors)\n   *(.eh_frame_hdr)\n  }',
  'discard .dtors (classic overlay precedent)');

// 4. extern_ram_seg and drom0_0_seg deliberately share a VMA. lld rejects the
//    NOLOAD .ext_ram.dummy overlap even though this build has no extern_ram
//    inputs. Remove only that pure-dot-assignment output section (no input
//    pattern), leaving memory.ld untouched.
replaceOnce(
  '  .ext_ram.dummy (NOLOAD):\n  {\n    . = ORIGIN(extern_ram_seg);\n    . = . + (_rodata_reserved_end - _flash_rodata_dummy_start);\n    . = ALIGN (0x10000);\n  } > extern_ram_seg\n',
  '',
  'remove unused NOLOAD dummy overlapping drom0_0_seg');

// 5. Vector literals must precede the vectors for negative L32R reach; same
//    pack-local fix as main's classic lld overlay (libxtensa.a SLOT0_OP).
//    The pool costs a few hundred bytes, so the vectors must then be re-based
//    to the hardware VECBASE grain: the core masks VECBASE with ~0x3ff
//    (xtensa-lx7/src/exec.rs), and a table at ...0x020 makes every window
//    vector jump 0x20 early (S3: _vector_table 0x40374020 → LOAD_PROHIBITED).
//    . = ALIGN(0x400) keeps _iram_start == the vector table the CPU sees.
replaceOnce(
  '  .iram0.vectors :\n  {',
  '  .vector_literals :\n  {\n    *(.*Vector.literal)\n    . = ALIGN(0x400);\n  } > iram0_0_seg\n  .iram0.vectors :\n  {',
  'vector literal pool before .iram0.vectors + 1 KiB VECBASE padding');
replaceOnce(
  '    KEEP(*(._invalid_pc_placeholder.text));\n    *(.*Vector.literal)\n',
  '    KEEP(*(._invalid_pc_placeholder.text));\n',
  'remove in-section literal input moved to .vector_literals');
const OUT = path.join(ROOT, '..', 'web/assets/esp32');
fs.mkdirSync(OUT, { recursive: true });
const scriptBytes = enc.encode(text);
const tar = writeTar([['lnk/sections.ld', scriptBytes]]);
const br = zlib.brotliCompressSync(tar, {
  params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 },
});
fs.writeFileSync(path.join(OUT, 's3-overlay.tar.br'), br);
const provenance = {
  kind: 'pack-local-lld-overlay', board: 'esp32:esp32:esp32s3', flagsHash: 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2',
  source: {
    installedPath: REAL, installedBytes: installed.length, installedSha256: REAL_SHA,
    packPath: WIRE, packSha256: WIRE_SHA, packMember: 'lnk/sections.ld',
    packMemberBytes: packedScript.length, packMemberSha256: sha(packedScript),
  },
  transform: {
    reason: 'pack-local, deterministic; NOT a real IDF file. Four lld semantic differences: GNU-ld-relative vector offsets, clang .init_array orphan, .dtors orphan, intentional extern_ram/drom VMA overlap, plus vector literal reach.',
    references: [
      'main eval/m0/esp32/link-lld/esp32-l1/sections.ld (classic vector offsets, .dtors, .vector_literals)',
      'main eval/m0/esp32/link-lld/c3-parity/sections.ld (real C3 IDF .init_array construct)',
      'core pack lnk/memory.ld:94-98 (documented shared extern_ram_seg/drom0_0_seg bus)',
    ],
    changeCount: changes.length,
    changes,
  },
  output: {
    packUrl: '/packs/esp32/s3-overlay.tar.br',
    brBytes: br.length, brSha256: sha(br),
    tarBytes: tar.length, tarSha256: sha(tar),
    member: 'lnk/sections.ld', memberBytes: scriptBytes.length, memberSha256: sha(scriptBytes),
  },
};
fs.writeFileSync(path.join(OUT, 's3-overlay.json'), JSON.stringify(provenance, null, 2) + '\n');
console.log(`s3-overlay: br ${br.length} B sha ${sha(br)}; script ${scriptBytes.length} B sha ${sha(scriptBytes)}; ${changes.length} exact line changes`);
