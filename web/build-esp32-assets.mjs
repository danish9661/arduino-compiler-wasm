#!/usr/bin/env node
// Build the deterministic, hash-pinned AUXILIARY assets needed to compile the
// REAL ESP32 core packs in the browser:
//   * x32-sysroot / rv32-sysroot: pinned GCC toolchain headers (newlib + GCC
//     internal + libstdc++). The core pack has IDF/core headers but NO libc or
//     C++ standard headers; include.tgz only carries clang's own builtins.
//   * classic-overlay: lld-22-friendly copy of libnet80211.a (rebuilt with the
//     pinned xtensa `ar`, exactly as packs/esp32-native-seam.mjs does — the
//     published archive has one trailing byte lld 22 rejects) + the pack-local
//     lld-friendly sections.ld from main eval/m0/esp32/link-lld/esp32-l1.
//   * c3-overlay: pack-local lld-friendly memory.ld + sections.ld from
//     main eval/m0/esp32/link-lld/c3-parity.
// No upstream/core file is edited; every byte is a copy or a deterministic
// re-pack of a pinned input. Writes web/assets/esp32/* and web/esp32-assets.js.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(WEB, 'assets', 'esp32');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const TOOLS = '/home/danish1075/.arduino15/packages/esp32/tools';
fs.mkdirSync(OUT, { recursive: true });

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder();

function tarHeader(name, size, type = '0') {
  const h = new Uint8Array(512);
  const put = (str, off, len) => { const b = enc.encode(str); h.set(b.subarray(0, len), off); };
  let n = name.replace(/^\/+/, ''), prefix = '';
  if (n.length > 100) {
    // ustar split at the last '/' that leaves <=100 chars for the name.
    let cut = -1;
    for (let i = 0; i < n.length; i++) if (n[i] === '/' && n.length - i - 1 <= 100) cut = i;
    if (cut < 0 || cut > 155) throw new Error(`cannot ustar-split ${n}`);
    prefix = n.slice(0, cut); n = n.slice(cut + 1);
  }
  put(n, 0, 100);
  put('0000644\0', 100, 8);
  put('0000000\0', 108, 8);
  put('0000000\0', 116, 8);
  put(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  put('00000000000\0', 136, 12); // mtime = 0
  h[148] = 0x20; // checksum filled with spaces
  h[156] = type.charCodeAt(0);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  put('root', 265, 5);
  put('root', 297, 5);
  if (prefix) put(prefix, 345, 155);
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

function collectSysroot(gccRoot, arch, gccVersion = '14.2.0') {
  const files = [];
  const seen = new Set();
  const dirs = [
    path.join(gccRoot, arch, 'include'),
    path.join(gccRoot, arch, 'include', 'c++', gccVersion),
    path.join(gccRoot, arch, 'include', 'c++', gccVersion, arch),
    path.join(gccRoot, 'lib', 'gcc', arch, gccVersion, 'include'),
    path.join(gccRoot, 'lib', 'gcc', arch, gccVersion, 'include-fixed'),
  ];
  const visit = (d) => {
    if (!fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) visit(p);
      else if (e.isFile()) {
        const name = `sysroot/${p.slice(gccRoot.length + 1).split(path.sep).join('/')}`;
        if (seen.has(name)) return;
        seen.add(name);
        files.push([name, new Uint8Array(fs.readFileSync(p))]);
      }
    }
  };
  for (const d of dirs) visit(d);
  return files;
}

function normalizeArchive(archive, ar) {
  const listed = execFileSync(ar, ['t', archive], { encoding: 'utf8' })
    .split(/\r?\n/).filter(Boolean);
  const tmp = fs.mkdtempSync('/tmp/opencode/esp32-ar-normalize-');
  const members = [];
  const instance = new Map();
  listed.forEach((m, i) => {
    const n = (instance.get(m) || 0) + 1;
    instance.set(m, n);
    const dir = path.join(tmp, String(i));
    fs.mkdirSync(dir, { recursive: true });
    execFileSync(ar, ['xN', String(n), archive, m], { cwd: dir });
    members.push(path.join(dir, m));
  });
  const rebuilt = path.join(tmp, 'rebuilt.a');
  execFileSync(ar, ['rcsD', rebuilt, ...members]);
  const out = new Uint8Array(fs.readFileSync(rebuilt));
  fs.rmSync(tmp, { recursive: true, force: true });
  return out;
}

function classicOverlay() {
  const packPath = path.join(MAIN,
    'dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br');
  const bytes = zlib.brotliDecompressSync(fs.readFileSync(packPath));
  // Extract lnk/libnet80211.a from the real pack with the same USTAR reader.
  let off = 0;
  let net = null;
  const dec = new TextDecoder('latin1');
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every(b => b === 0)) break;
    const str = (a, b) => dec.decode(h.subarray(a, b)).replace(/\0.*$/, '');
    const name = str(0, 100), prefix = str(345, 500);
    const full = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (full === 'lnk/libnet80211.a') net = bytes.slice(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  if (!net) throw new Error('libnet80211.a not found in classic pack');
  const tmpA = path.join(OUT, '.libnet80211.a.tmp');
  fs.writeFileSync(tmpA, net);
  const ar = path.join(TOOLS, 'esp-x32/2601/bin/xtensa-esp-elf-ar');
  const normalized = normalizeArchive(tmpA, ar);
  fs.rmSync(tmpA);
  return [
    ['lnk/libnet80211.a', normalized],
    ['lnk/sections.ld', new Uint8Array(fs.readFileSync(
      path.join(MAIN, 'eval/m0/esp32/link-lld/esp32-l1/sections.ld')))],
  ];
}

function c3Overlay() {
  return ['memory.ld', 'sections.ld'].map((name) => [
    `lnk/${name}`,
    new Uint8Array(fs.readFileSync(path.join(MAIN, `eval/m0/esp32/link-lld/c3-parity/${name}`))),
  ]);
}

const ASSETS = {};
function emit(name, files) {
  const tar = writeTar(files);
  const br = zlib.brotliCompressSync(tar, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 },
  });
  const file = path.join(OUT, `${name}.tar.br`);
  fs.writeFileSync(file, br);
  ASSETS[name] = { url: `/packs/esp32/${name}.tar.br`, bytes: br.length, sha256: sha(br),
    files: files.length, unpackedBytes: tar.length, unpackedSha256: sha(tar) };
  console.log(`${name}: ${br.length} B br, ${tar.length} B tar, ${files.length} files, sha ${ASSETS[name].sha256.slice(0, 16)}`);
}

/** Re-index an overlay built by packs/pack100-esp-ledc-lib.mjs or
 *  eval/esp32/build-s3-overlay.mjs. Its bytes are already deterministic and
 *  shipped; this script must not rewrite or regenerate them. */
function emitExisting(name) {
  const file = path.join(OUT, `${name}.tar.br`);
  const br = fs.readFileSync(file);
  const tar = zlib.brotliDecompressSync(br);
  let off = 0, count = 0;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const size = parseInt(h.subarray(124, 136).toString('latin1').replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') count++;
    off += 512 + Math.ceil(size / 512) * 512;
  }
  ASSETS[name] = { url: `/packs/esp32/${name}.tar.br`, bytes: br.length, sha256: sha(br),
    files: count, unpackedBytes: tar.length, unpackedSha256: sha(tar) };
  console.log(`${name}: ${br.length} B br, ${tar.length} B tar, ${count} files, sha ${ASSETS[name].sha256.slice(0, 16)} (existing)`);
}

emit('x32-sysroot', collectSysroot(path.join(TOOLS, 'esp-x32/2601'), 'xtensa-esp-elf'));
emit('rv32-sysroot', collectSysroot(path.join(TOOLS, 'esp-rv32/2601'), 'riscv32-esp-elf'));
emit('classic-overlay', classicOverlay());
emit('c3-overlay', c3Overlay());
// ESP32-S31 (core 4.0.0) uses GCC 15.2.0 with a nested sysroot. The archive
// layout stays sysroot/riscv32-esp-elf/...; only the version directory differs.
emit('rv32-s31-sysroot', collectSysroot(
  '/tmp/opencode/a15/packages/esp32/tools/esp-rv32/2512', 'riscv32-esp-elf', '15.2.0'));
// LEDC and S3 overlays are generated by their own pinned proofs (see the
// comments in packs/pack100-esp-ledc-lib.mjs and eval/esp32/build-s3-overlay.mjs).
// Preserve their exact shipped bytes.
for (const name of ['esp32-ledc-overlay', 'esp32s3-ledc-overlay',
  'esp32c3-ledc-overlay', 'esp32c6-ledc-overlay', 's3-overlay']) emitExisting(name);
const assetObject = JSON.stringify(ASSETS, null, 2)
  .replace(/"url": "([^"]+)"/g, (_, url) => `"url": assetUrl("${url}")`);
fs.writeFileSync(path.join(WEB, 'esp32-assets.js'),
  "import { assetUrl } from './base-url.js';\n"
  + '// GENERATED by web/build-esp32-assets.mjs — hash-pinned auxiliary assets.\n'
  + '// Deterministic copies/re-packs of pinned toolchain and main-lane inputs.\n'
  + `export const ESP32_ASSETS = Object.freeze(${assetObject});\n`);
console.log('wrote web/esp32-assets.js');
