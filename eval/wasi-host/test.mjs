// Tests for the WASI preview1 host prototype (plan.md §6.1).
//   node --test eval/wasi-host/test.mjs
// The guest module is hand-assembled here: no compiler and no network needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WASIHost, createWasiImports, ERRNO, WasiExitError } from './wasi.mjs';

const enc = new TextEncoder();
const u32 = (n) => { const out = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n); return out; };
const nm = (s) => { const b = [...enc.encode(s)]; return [...u32(b.length), ...b]; };
const sec = (id, p) => [id, ...u32(p.length), ...p];

// fd_seek(99,0,0,0,0) -> EBADF (sets stale errno)
// fd_close(1)         -> SUCCESS (clears stale errno)
// fd_write(1, iov@8, 1, n@16) -> writes "ok" to stdout, returns 0
function buildGuest() {
  const type0 = [0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]; // (i32,i32,i32,i32)->i32
  const type1 = [0x60, 1, 0x7f, 1, 0x7f];                    // (i32)->i32
  const type2 = [0x60, 0, 1, 0x7f];                          // ()->i32
  const type3 = [0x60, 5, 0x7f, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f]; // (i32*5)->i32
  const types = sec(1, [4, ...type0, ...type1, ...type2, ...type3]);
  const mod = 'wasi_snapshot_preview1';
  const imports = sec(2, [
    3,
    ...nm(mod), ...nm('fd_seek'), 0x00, 0x03,
    ...nm(mod), ...nm('fd_close'), 0x00, 0x01,
    ...nm(mod), ...nm('fd_write'), 0x00, 0x00,
  ]);
  const funcs = sec(3, [1, 2]);
  const memory = sec(5, [1, 0x00, 0x01]);
  const exports = sec(7, [2, ...nm('memory'), 0x02, 0x00, ...nm('run'), 0x00, 0x03]);
  const body = [
    0x00, // no locals
    0x41, 0x63, 0x41, 0x00, 0x41, 0x00, 0x41, 0x00, 0x41, 0x00, 0x10, 0x00, 0x1a, // fd_seek(99,0,0,0,0); drop
    0x41, 0x01, 0x10, 0x01, 0x1a,                                                   // fd_close(1); drop
    0x41, 0x01, 0x41, 0x08, 0x41, 0x01, 0x41, 0x10, 0x10, 0x02,                     // fd_write(1,8,1,16)
    0x0b,
  ];
  const code = sec(10, [1, ...u32(body.length), ...body]);
  // memory@8: iov {ptr=20,len=2}, nwritten@16=0, "ok"@20
  const data = [20, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0x6f, 0x6b];
  const dataSec = sec(11, [1, 0x00, 0x41, 0x08, 0x0b, ...u32(data.length), ...data]);
  return Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...types, ...imports, ...funcs, ...memory, ...exports, ...code, ...dataSec,
  ]);
}

test('fd_write captures guest output; fd_close clears stale errno', async () => {
  const host = new WASIHost({ errnoAddr: 0 });
  const module = await WebAssembly.compile(buildGuest());
  const instance = await WebAssembly.instantiate(module, createWasiImports(host));
  host.attach(instance);
  const dv = new DataView(instance.exports.memory.buffer);

  // A failed guest call leaves a stale errno in guest-visible memory.
  const imports = createWasiImports(host)['wasi_snapshot_preview1'];
  assert.equal(imports.fd_seek(99, 0n, 0, 0), ERRNO.BADF);
  assert.equal(dv.getUint32(0, true), ERRNO.BADF);

  const ret = instance.exports.run();
  assert.equal(ret, ERRNO.SUCCESS);
  assert.equal(host.output.stdout, 'ok');
  assert.equal(dv.getUint32(16, true), 2, 'nwritten');
  assert.equal(host.errno, ERRNO.SUCCESS, 'errno after clean close');
  assert.equal(dv.getUint32(0, true), 0, 'guest-visible errno after clean close');
});

test('additional production imports: fdstat flags, filestat, pread, readdir, links, poll_oneoff', () => {
  const host = new WASIHost({ files: { '/build/a.o': 'OBJ' }, preopens: ['/build', '/project'] });
  host.mem = new WebAssembly.Memory({ initial: 1 });
  const w = createWasiImports(host)['wasi_snapshot_preview1'];
  const dv = new DataView(host.mem.buffer), b = new Uint8Array(host.mem.buffer);
  const enc = new TextEncoder(), dec = new TextDecoder();
  b.set(enc.encode('a.o'), 100);
  b.set(enc.encode('link'), 120);
  b.set(enc.encode('empty'), 140);

  // fd_fdstat_set_flags: accepted flags stored; unknown bits are EINVAL.
  assert.equal(w.fd_fdstat_set_flags(1, 1), ERRNO.SUCCESS);
  assert.equal(host.fds.get(1).fsFlags, 1);
  assert.equal(w.fd_fdstat_set_flags(1, 0x20), ERRNO.INVAL);

  // path_filestat_get on a regular file: type 4, size 3.
  assert.equal(w.path_filestat_get(3, 0, 100, 3, 200), ERRNO.SUCCESS);
  assert.equal(dv.getUint8(200 + 16), 4);
  assert.equal(dv.getBigUint64(200 + 32, true), 3n);
  assert.equal(w.path_filestat_get(3, 0, 140, 5, 200), ERRNO.NOENT);

  // Opened file: fd_filestat_get and fd_pread do not move the file offset.
  assert.equal(w.path_open(3, 0, 100, 3, 0, 0, 0, 0, 280), ERRNO.SUCCESS);
  const fd = dv.getUint32(280, true);
  // Keep the 64-byte filestat away from the iovec at 300 (an earlier overlap
  // silently zeroed the iovec and made fd_pread look broken).
  assert.equal(w.fd_filestat_get(fd, 700), ERRNO.SUCCESS);
  assert.equal(dv.getBigUint64(700 + 32, true), 3n);
  dv.setUint32(300, 400, true); dv.setUint32(304, 3, true); // iovec -> ptr 400, len 3
  assert.equal(w.fd_pread(fd, 300, 1, 0n, 500), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(500, true), 3);
  assert.equal(dec.decode(b.subarray(400, 403)), 'OBJ');
  assert.equal(host.fds.get(fd).offset, 0, 'pread leaves offset alone');

  // fd_readdir on the preopened /build directory lists a.o.
  const used = w.fd_readdir(3, 800, 256, 0n, 1100);
  assert.equal(used, ERRNO.SUCCESS);
  assert.ok(dv.getUint32(1100, true) > 0, 'dirent bytes written');
  assert.equal(dv.getUint8(800 + 20), 4, 'regular file dirent type');

  // symlink + readlink, then rename/unlink.
  assert.equal(w.path_symlink(100, 3, 4, 120, 4), ERRNO.SUCCESS);
  assert.equal(w.path_readlink(4, 120, 4, 1200, 32, 1300), ERRNO.SUCCESS);
  assert.equal(dec.decode(b.subarray(1200, 1203)), 'a.o');
  assert.equal(dv.getUint32(1300, true), 3);
  assert.equal(w.path_rename(4, 120, 4, 4, 140, 5), ERRNO.SUCCESS);
  assert.equal(w.path_readlink(4, 140, 5, 1200, 32, 1300), ERRNO.SUCCESS);
  assert.equal(w.path_unlink_file(4, 140, 5), ERRNO.SUCCESS);
  assert.equal(w.path_readlink(4, 140, 5, 1200, 32, 1300), ERRNO.INVAL);

  // Directory create/remove and the honest ENOSYS for poll_oneoff.
  assert.equal(w.path_create_directory(4, 140, 5), ERRNO.SUCCESS);
  assert.equal(w.path_remove_directory(4, 140, 5), ERRNO.SUCCESS);
  assert.equal(w.poll_oneoff(0, 0, 0, 0), ERRNO.NOSYS);
});

test('regression: vectored write >64 KB, in-place overwrite after seek, close writeback', () => {
  const host = new WASIHost({ files: { '/build/data.bin': '' }, preopens: ['/build'] });
  host.mem = new WebAssembly.Memory({ initial: 1 });
  host.mem.grow(1); // 128 KiB so a 70 KB vectored write fits
  const w = createWasiImports(host)['wasi_snapshot_preview1'];
  const dv = new DataView(host.mem.buffer), b = new Uint8Array(host.mem.buffer);
  const enc = new TextEncoder(), dec = new TextDecoder();

  b.fill(0x41, 1000, 41000); // 40000 'A'
  b.fill(0x42, 41000, 71000); // 30000 'B'
  dv.setUint32(100, 1000, true); dv.setUint32(104, 40000, true);
  dv.setUint32(108, 41000, true); dv.setUint32(112, 30000, true);
  b.set(enc.encode('/build/data.bin'), 700);
  b.set(enc.encode('XXXXX'), 80000);
  dv.setUint32(400, 80000, true); dv.setUint32(404, 5, true);

  assert.equal(w.path_open(3, 0, 700, 15, 9, 0, 0, 0, 600), ERRNO.SUCCESS); // O_CREAT|O_TRUNC
  const fd = dv.getUint32(600, true);
  assert.equal(w.fd_write(fd, 100, 2, 200), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(200, true), 70000);
  assert.equal(host.fds.get(fd).data.length, 70000);

  // Seek into the middle and overwrite five bytes: file must stay 70000 B.
  assert.equal(w.fd_seek(fd, 100n, 0, 300), ERRNO.SUCCESS);
  assert.equal(dv.getBigUint64(300, true), 100n);
  assert.equal(w.fd_write(fd, 400, 1, 200), ERRNO.SUCCESS);
  assert.equal(host.fds.get(fd).data.length, 70000, 'no truncation on in-bounds overwrite');
  assert.equal(dec.decode(host.fds.get(fd).data.subarray(100, 105)), 'XXXXX');
  assert.equal(host.fds.get(fd).data[69999], 0x42, 'trailing bytes preserved');

  // close() writes back; reopening sees the exact same bytes.
  assert.equal(w.fd_close(fd), ERRNO.SUCCESS);
  assert.equal(w.path_open(3, 0, 700, 15, 0, 0, 0, 0, 600), ERRNO.SUCCESS);
  const fd2 = dv.getUint32(600, true);
  dv.setUint32(500, 90000, true); dv.setUint32(504, 16, true);
  assert.equal(w.fd_read(fd2, 500, 1, 520), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(520, true), 16);
  assert.equal(dec.decode(b.subarray(90000, 90005)), 'AAAAA', 'start of file untouched');
  assert.equal(w.fd_pread(fd2, 500, 1, 100n, 520), ERRNO.SUCCESS);
  assert.equal(dec.decode(b.subarray(90000, 90005)), 'XXXXX', 'patched bytes written back');
  assert.equal(host.files.get('/build/data.bin').length, 70000);
});

test('remaining §6.1 imports: files, fdstat, read, seek, clock, random, args, env, exit', () => {
  const host = new WASIHost({
    args: ['clang', '-c', 'x.c'], env: { FOO: 'bar' }, stdin: 'hi',
    files: { '/build/a.o': 'OBJ' }, preopens: ['/build'],
  });
  host.mem = new WebAssembly.Memory({ initial: 1 });
  const w = createWasiImports(host)['wasi_snapshot_preview1'];
  const dv = new DataView(host.mem.buffer), buf = new Uint8Array(host.mem.buffer);

  assert.equal(w.fd_seek(1, 0n, 0, 0), ERRNO.NOTCAPABLE);

  // fd 3 is the preopened /build directory; fd 1 is not a directory.
  assert.equal(w.fd_prestat_get(3, 1800), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(1800 + 4, true), 6, 'preopen name length');
  assert.equal(w.fd_prestat_dir_name(3, 1800, 64), ERRNO.SUCCESS);
  assert.equal(new TextDecoder().decode(buf.subarray(1800, 1806)), '/build');
  buf.set(enc.encode('missing.o'), 100);
  assert.equal(w.path_open(3, 0, 100, 9, 0, 0, 0, 0, 200), ERRNO.NOENT);
  assert.equal(w.path_open(1, 0, 100, 9, 0, 0, 0, 0, 200), ERRNO.NOTCAPABLE);
  buf.set(enc.encode('a.o'), 100);
  assert.equal(w.path_open(3, 0, 100, 3, 0, 0, 0, 0, 200), ERRNO.SUCCESS);
  const fd = dv.getUint32(200, true);
  assert.equal(fd, 4);
  assert.equal(w.fd_fdstat_get(fd, 300), ERRNO.SUCCESS);
  assert.equal(dv.getUint8(300), 0, 'regular file');

  buf.set([64, 0, 0, 0, 3, 0, 0, 0], 400); // iov -> ptr 64 len 3
  assert.equal(w.fd_read(fd, 400, 1, 500), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(500, true), 3);
  assert.equal(new TextDecoder().decode(buf.subarray(64, 67)), 'OBJ');

  assert.equal(w.fd_seek(fd, 1n, 0, 600), ERRNO.SUCCESS);
  assert.equal(dv.getBigUint64(600, true), 1n);

  assert.equal(w.clock_time_get(0, 0, 0, 700), ERRNO.SUCCESS);
  assert.ok(dv.getBigUint64(700, true) > 0n);
  assert.equal(w.random_get(800, 16), ERRNO.SUCCESS);
  assert.ok(buf.subarray(800, 816).some(x => x !== 0));

  assert.equal(w.args_sizes_get(900, 904), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(900, true), 3);
  assert.ok(dv.getUint32(904, true) > 0);
  assert.equal(w.args_get(1000, 1200), ERRNO.SUCCESS);
  assert.equal(host._cstr(dv.getUint32(1000, true)), 'clang');

  assert.equal(w.environ_sizes_get(1300, 1304), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(1300, true), 1);
  assert.equal(w.environ_get(1400, 1600), ERRNO.SUCCESS);
  assert.equal(host._cstr(dv.getUint32(1400, true)), 'FOO=bar');

  assert.equal(w.fd_read(0, 400, 1, 500), ERRNO.SUCCESS);
  assert.equal(new TextDecoder().decode(buf.subarray(64, 66)), 'hi');
  assert.equal(w.fd_close(fd), ERRNO.SUCCESS);
  assert.equal(w.fd_close(fd), ERRNO.BADF);
  assert.throws(() => w.proc_exit(7), (e) => e instanceof WasiExitError && e.code === 7);
});
