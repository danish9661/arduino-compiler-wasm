// JS-host model of the stale-errno bug fixed by patches/llvm-wasi-close-errno.patch.
//   node --test eval/wasi-host/test-errno.mjs
//
// This models the C fix at the WASI boundary: a failed syscall leaves errno set;
// a clean close() must reset it so LLVM's raw_fd_ostream::close() does not turn
// a successful write into "IO failure on output stream". It does NOT claim that
// LLVM was rebuilt or that L2 execution was measured.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WASIHost, createWasiImports, ERRNO } from './wasi.mjs';

function hostWithErrnoSlot() {
  const host = new WASIHost({ errnoAddr: 0 });
  host.mem = new WebAssembly.Memory({ initial: 1 });
  return { host, w: createWasiImports(host)['wasi_snapshot_preview1'],
           dv: new DataView(host.mem.buffer), buf: new Uint8Array(host.mem.buffer) };
}

test('stale errno from a failed fd_seek is cleared by a clean fd_close', () => {
  const { host, w, dv } = hostWithErrnoSlot();

  // 1. A failing call leaves errno = 9 (BADF) in guest-visible memory.
  assert.equal(w.fd_seek(99, 0n, 0, 0), ERRNO.BADF);
  assert.equal(host.errno, ERRNO.BADF);
  assert.equal(dv.getUint32(0, true), ERRNO.BADF);

  // 2. Equivalent of the C fix: errno = 0 before close, then read after close.
  //    Our host implements that rule inside fd_close().
  assert.equal(w.fd_close(1), ERRNO.SUCCESS);
  assert.equal(host.errno, ERRNO.SUCCESS, 'errno must be 0 after a clean close');
  assert.equal(dv.getUint32(0, true), 0, 'guest-visible errno slot must be 0');
});

test('close with reset does not report failure on the following write', () => {
  const { host, w, dv, buf } = hostWithErrnoSlot();

  // iovec: ptr=64, len=4 ; nwritten at 80 ; payload at 64.
  buf.set([64, 0, 0, 0, 4, 0, 0, 0], 100);
  const enc = new TextEncoder();
  buf.set(enc.encode('ok!\n'), 64);

  // Poison errno first, as an earlier failed syscall would.
  assert.equal(w.fd_seek(99, 0n, 0, 0), ERRNO.BADF);
  assert.equal(host.errno, ERRNO.BADF);

  // resetErrno() is the JS counterpart of `errno = 0;` in the C patch.
  assert.equal(host.resetErrno(), ERRNO.SUCCESS);
  assert.equal(w.fd_write(1, 100, 1, 80), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(80, true), 4, 'nwritten');
  assert.equal(host.output.stdout, 'ok!\n');
  assert.equal(host.errno, ERRNO.SUCCESS, 'no false IO failure after the reset');
});

test('without the reset the stale errno would still be visible', () => {
  const { host, w, dv } = hostWithErrnoSlot();
  assert.equal(w.fd_seek(99, 0n, 0, 0), ERRNO.BADF);
  const before = dv.getUint32(0, true);
  assert.equal(before, ERRNO.BADF);
  // A successful write deliberately does NOT clear errno (only close does).
  assert.equal(w.fd_write(1, 0, 0, 200), ERRNO.SUCCESS);
  assert.equal(dv.getUint32(0, true), before, 'stale errno persists until reset');
});
