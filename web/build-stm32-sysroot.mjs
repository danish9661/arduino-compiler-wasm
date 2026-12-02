#!/usr/bin/env node
// Build a deterministic, hash-pinned sysroot overlay for the STM32F1 browser
// build. The F1 pack deliberately stores no libc headers (docs/stm32-browser-
// contract.md assumes clang ships them; the reference include.tgz only has
// clang builtins). This copies the EXACT pinned GCC/newlib headers the
// pack was harvested against — no header is authored or edited here.
//
// Output: stm32-sysroot.tar.br, mounted at /usr/include in the browser VFS.
//   node build-stm32-sysroot.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const WEB = path.dirname(fileURLToPath(import.meta.url));
const ROOT = '/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1';
const NEWLIB = path.join(ROOT, 'arm-none-eabi/include');
const GCCINC = path.join(ROOT, 'lib/gcc/arm-none-eabi/14.2.1/include');
const CXXINC = path.join(NEWLIB, 'c++/14.2.1');
const CXXMULTI = path.join(CXXINC, 'arm-none-eabi/thumb/v7-m/nofp'); // pack's thumb/v7-m/nofp multilib
// GCC 14.2.1's <cstdlib>/<cmath>/<bits/std_abs.h> use #include_next, which
// cannot resolve in a one-directory browser sysroot. Same-version libstdc++
// from the pinned ESP 14.2.0 toolchain uses plain #include <stdlib.h>/<math.h>
// instead; those three wrappers are taken from there, every other header is
// the STM32 pin. No header content is authored or edited by hand.
const CXX_DIRECT = Object.fromEntries(['cstdlib', 'cmath', 'bits/std_abs.h'].map(f =>
  [f, path.join('/home/danish1075/.arduino15/packages/esp32/tools/esp-x32/2601/xtensa-esp-elf/include/c++/14.2.0', f)]));
const OUT = path.join(WEB, 'stm32-sysroot.tar.br');

const files = new Map();
const walk = (dir, base = dir, out = 'usr/include') => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) files.set(out + '/' + path.relative(base, p).split(path.sep).join('/'), fs.readFileSync(p));
  }
};
walk(NEWLIB);
const newlibCount = files.size;
// GCC's own headers take precedence, EXCEPT wrappers using #include_next: in
// the browser VFS GCC and newlib share one /usr/include directory, so such a
// wrapper would have no "next" directory and would loop/fail. The real newlib
// version of those headers is used instead (no header content is edited).
const skipped = [];
for (const e of fs.readdirSync(GCCINC, { withFileTypes: true })) {
  if (!e.isFile() || !e.name.endsWith('.h')) continue;
  const p = path.join(GCCINC, e.name);
  const text = fs.readFileSync(p, 'utf8');
  if (/#\s*include_next/.test(text)) { skipped.push(e.name); continue; }
  files.set('usr/include/' + e.name, fs.readFileSync(p));
}
// libstdc++ headers are mounted flat at /usr/include (clang's only default
// system dir here). C++ wrappers using #include_next are omitted: with a
// single system dir they cannot find a "next" header. The Arduino core uses
// the C headers directly, so no wrapper is needed for this canary.
const beforeCxx = new Map(files); // C/newlib headers must not be shadowed
walk(CXXINC);
walk(CXXMULTI); // soft-float v7-m c++config.h wins among C++ headers
for (const [k, v] of beforeCxx) files.set(k, v); // restore C headers (<stdlib.h> etc.)
for (const [name, file] of Object.entries(CXX_DIRECT)) {
  if (!fs.existsSync(file)) throw new Error(`missing direct-include C++ wrapper: ${file}`);
  files.set('usr/include/' + name, fs.readFileSync(file));
}

const octal = (n, width) => String(n.toString(8)).padStart(width - 1, '0') + '\0';
const split = (name) => {
  if (Buffer.byteLength(name) <= 100) return { prefix: '', name };
  for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
    const prefix = name.slice(0, i), base = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(base) <= 100) return { prefix, name: base };
  }
  throw new Error(`UTAR path too long: ${name}`);
};
const chunks = [];
for (const name of [...files.keys()].sort()) {
  const data = files.get(name);
  const { prefix, name: base } = split(name);
  const h = Buffer.alloc(512);
  h.write(base, 0, 100, 'utf8');
  h.write('0000644\0', 100, 8, 'utf8');
  h.write('0000000\0', 108, 8, 'utf8');
  h.write('0000000\0', 116, 8, 'utf8');
  h.write(octal(data.length, 12), 124, 12, 'utf8');
  h.write('00000000000\0', 136, 12, 'utf8');
  h.fill(0x20, 148, 156);
  h.write('0', 156, 1, 'utf8');
  h.write('ustar\0', 257, 6, 'utf8');
  h.write('00', 263, 2, 'utf8');
  h.write(prefix, 345, 155, 'utf8');
  const sum = h.reduce((a, b) => a + b, 0);
  h.write(octal(sum, 8), 148, 8, 'utf8');
  chunks.push(h, data, Buffer.alloc((512 - data.length % 512) % 512));
}
chunks.push(Buffer.alloc(1024));
const tar = Buffer.concat(chunks);
const br = zlib.brotliCompressSync(tar, {
  params: {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
    [zlib.constants.BROTLI_PARAM_LGWIN]: 20,
  },
});
fs.writeFileSync(OUT, br);
console.log(`sysroot: ${files.size} headers (${newlibCount} newlib + ${files.size - newlibCount} GCC), ` +
  `${tar.length} B tar -> ${br.length} B br; skipped include_next wrappers: ${skipped.join(', ')}`);
console.log(`sha256 ${crypto.createHash('sha256').update(br).digest('hex')}`);
