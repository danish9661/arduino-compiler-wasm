#!/usr/bin/env node
// Rebuild the existing classic-overlay aux pack with ONE documented, proven
// change: add `.init_array` to the __init_array_start/end bracket that the real
// IDF generated sections.ld already defines for `.ctors`. clang.wasm emits
// `.init_array`; without this the constructor is discarded. Every other byte
// (including lnk/libnet80211.a) is copied verbatim from the collected overlay.
//
// Provenance (from packs/test-esp32-global-ctors.mjs / docs/esp32-global-ctors.md):
//   real script  ba7a9d2a5dc1dac3991ace0391a42ea9b1252abdfb89ea39c8c33ead189f895e
//   inserted line 2ee1f826dcafa9448428e4efb3e68cc83446c42a5ea7d6f66ebe118f47fc9f89
//   derived script 423a6b0c0a572160f21d99445bd7901e7921e6f9a18cb27afcd48d46d3f12516
// No upstream edit; pack-local transform only; no L2/ready claim.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(WEB, 'assets/esp32/classic-overlay.tar.br');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();

const ANCHOR = '    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*)))\n';
const INSERT = '    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array))\n';
const REAL_SHA = 'ba7a9d2a5dc1dac3991ace0391a42ea9b1252abdfb89ea39c8c33ead189f895e';

function readTar(bytes) {
  const files = [];
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h[0] === 0) break;
    const str = (a, z) => new TextDecoder('latin1').decode(h.subarray(a, z)).replace(/\0.*$/, '');
    const name = (str(345, 500) ? `${str(345, 500)}/${str(0, 100)}` : str(0, 100));
    const size = parseInt(str(124, 136).trim() || '0', 8);
    if (str(156, 157) === '0' && size) files.push([name, bytes.subarray(off + 512, off + 512 + size)]);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
function tarHeader(name, size, type = '0') {
  const h = new Uint8Array(512);
  const put = (str, off, len) => h.set(enc.encode(str).subarray(0, len), off);
  let n = name.replace(/^\/+/, ''), prefix = '';
  if (n.length > 100) {
    let cut = -1;
    for (let i = 0; i < n.length; i++) if (n[i] === '/' && n.length - i - 1 <= 100) cut = i;
    if (cut < 0 || cut > 155) throw new Error(`cannot ustar-split ${n}`);
    prefix = n.slice(0, cut); n = n.slice(cut + 1);
  }
  put(n, 0, 100); put('0000644\0', 100, 8); put('0000000\0', 108, 8); put('0000000\0', 116, 8);
  put(size.toString(8).padStart(11, '0') + '\0', 124, 12); put('00000000000\0', 136, 12);
  h[148] = 0x20; h[156] = type.charCodeAt(0);
  put('ustar\0', 257, 6); put('00', 263, 2); put('root', 265, 5); put('root', 297, 5);
  if (prefix) put(prefix, 345, 155);
  let sum = 0; for (const b of h) sum += b;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}
function writeTar(files) {
  const chunks = [];
  for (const [name, data] of files) {
    const d = Buffer.isBuffer(data) ? data : Buffer.from(data);
    chunks.push(tarHeader(name, d.length), d, Buffer.alloc((512 - (d.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks);
}

const files = readTar(zlib.brotliDecompressSync(fs.readFileSync(FILE)));
const script = files.find(([n]) => n === 'lnk/sections.ld');
if (!script) throw new Error('classic-overlay has no lnk/sections.ld');
if (sha(script[1]) !== REAL_SHA) throw new Error(`unexpected real script sha ${sha(script[1])}`);
if (sha(Buffer.from(INSERT)) !== '2ee1f826dcafa9448428e4efb3e68cc83446c42a5ea7d6f66ebe118f47fc9f89') {
  throw new Error('inserted line sha mismatch');
}
const text = new TextDecoder('latin1').decode(script[1]);
if (text.split(ANCHOR).length !== 2) throw new Error('ctors anchor must occur exactly once');
const derived = Buffer.from(text.replace(ANCHOR, ANCHOR + INSERT), 'latin1');
if (sha(derived) !== '423a6b0c0a572160f21d99445bd7901e7921e6f9a18cb27afcd48d46d3f12516') {
  throw new Error(`derived script sha mismatch ${sha(derived)}`);
}
const out = files.map(([n, d]) => [n, n === 'lnk/sections.ld' ? derived : d]);
const tar = writeTar(out);
const br = zlib.brotliCompressSync(tar, {
  params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 },
});
fs.writeFileSync(FILE, br);
console.log(JSON.stringify({ bytes: br.length, sha256: sha(br), unpackedBytes: tar.length, unpackedSha256: sha(tar) }, null, 2));
