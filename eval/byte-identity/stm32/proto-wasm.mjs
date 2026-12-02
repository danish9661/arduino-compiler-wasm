// Prototype (not the final harness): run the EXACT harvested clang argv under
// the hash-pinned clang.wasm using node:wasi preview1 with real host dirs mounted
// at their absolute guest paths. Nothing is faked; exit + stderr + object sha are
// reported verbatim.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { WASI } from 'node:wasi';

const TC = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const HAR = '/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/f1/build/harvest';
const ROOT = '/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/byte-identical/build/wasmroot';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const enc = new TextEncoder(), dec = new TextDecoder();

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of ['usr/include', 'build', 'project']) fs.mkdirSync(path.join(ROOT, d), { recursive: true });
const put = (p, bytes) => {
  const t = path.join(ROOT, p.replace(/^\//, ''));
  fs.mkdirSync(path.dirname(t), { recursive: true });
  fs.writeFileSync(t, bytes);
};
// clang builtin resource headers at /usr/include
const tar = zlib.gunzipSync(fs.readFileSync(path.join(TC, 'include.tgz')));
let off = 0;
while (off + 512 <= tar.length) {
  const h = tar.subarray(off, off + 512);
  if (h.every(b => b === 0)) break;
  const name = h.subarray(0, 100).toString('latin1').replace(/\0.*$/, '').replace(/^\.\//, '');
  const prefix = h.subarray(345, 500).toString('latin1').replace(/\0.*$/, '');
  const full = (prefix ? `${prefix}/${name}` : name).replace(/^\/?/, '/');
  const size = parseInt(h.subarray(124, 136).toString('latin1').replace(/\0/g, '').trim(), 8) || 0;
  if (String.fromCharCode(h[156]) === '0' && size) put(full, Uint8Array.from(tar.subarray(off + 512, off + 512 + size)));
  off += 512 + Math.ceil(size / 512) * 512;
}

const wasmBytes = fs.readFileSync(path.join(TC, 'clang.wasm'));
console.log('clang.wasm sha256:', sha(wasmBytes), 'bytes', wasmBytes.length);
const module = await WebAssembly.compile(wasmBytes);

function run(tool, args, preopens) {
  const wasi = new WASI({ version: 'preview1', args: [tool, ...args], env: {}, preopens });
  const imports = { wasi_snapshot_preview1: wasi.wasiImport };
  let mem = null, out = '', err = '';
  const fdWrite = imports.wasi_snapshot_preview1.fd_write;
  imports.wasi_snapshot_preview1.fd_write = (fd, iovs, len, nw) => {
    const rc = fdWrite(fd, iovs, len, nw);
    if (rc === 0 && mem && (fd === 1 || fd === 2)) {
      const b = new Uint8Array(mem.buffer), dv = new DataView(mem.buffer);
      for (let i = 0; i < len; i++) {
        const p = dv.getUint32(iovs + i * 8, true), n = dv.getUint32(iovs + i * 8 + 4, true);
        const t = dec.decode(b.subarray(p, p + n));
        if (fd === 1) out += t; else err += t;
      }
    }
    return rc;
  };
  let exit = null, error = null;
  try {
    const instance = new WebAssembly.Instance(module, imports);
    mem = instance.exports.memory ?? null;
    try { wasi.start(instance); exit = 0; }
    catch (e) {
      const msg = String(e.message ?? e);
      const m = msg.match(/exit(?:ed)? with code (\d+)|code (\d+)/i);
      exit = m ? Number(m[1] ?? m[2]) : null;
      error = msg + (e.name ? ` [${e.name}]` : '');
    }
  } catch (e) { error = String(e.stack ?? e); }
  return { exit, error, stdout: out, stderr: err };
}

// Preopens: each absolute dir from the harvest, plus /usr and /build.
const ca = JSON.parse(fs.readFileSync(path.join(HAR, 'clang-argv.json'), 'utf8')).argv;
const includeDirs = [...new Set(ca.filter(a => a.startsWith('-I')).map(a => a.slice(2)))];
const isystemDirs = [...new Set(ca.filter(a => a.startsWith('-isystem')).map(a => a.slice(8)))];
const sourceDir = path.dirname(ca.find(a => a.endsWith('sketch.ino.cpp')));
const preopens = { '/usr': path.join(ROOT, 'usr'), '/build': path.join(ROOT, 'build') };
// GCC root (for --gcc-toolchain detection) and its C header dir must be visible.
const gccRoot = '/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1';
const gccExtra = [gccRoot, path.join(gccRoot, 'bin'), path.join(gccRoot, 'arm-none-eabi', 'include'),
  path.join(gccRoot, 'arm-none-eabi', 'lib'), path.join(gccRoot, 'lib', 'gcc')];
for (const d of [...includeDirs, ...isystemDirs, sourceDir, ...gccExtra]) {
  if (d && fs.existsSync(d)) preopens[d] = d;
}
console.log('preopens:', Object.keys(preopens).length);

const v = run('clang', ['--version'], preopens);
console.log('clang --version exit', v.exit, 'stdout:', (v.stdout || '').slice(0, 140), 'err:', (v.stderr || '').slice(0, 140));

// exact argv, but write object to guest /build/sketch.o
const argv = ca.map(a => a);
const oi = argv.indexOf('-o');
if (oi >= 0) argv[oi + 1] = '/build/sketch.o';
const r = run('clang', argv, preopens);
const objPath = path.join(ROOT, 'build/sketch.o');
const obj = fs.existsSync(objPath) ? fs.readFileSync(objPath) : null;
console.log('compile exit', r.exit, 'error', r.error);
console.log('compile stderr (tail):', (r.stderr || '').slice(-1500));
console.log('object:', obj ? `${obj.length} B sha256=${sha(obj)}` : 'MISSING');
