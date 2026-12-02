# WASI preview1 host prototype — `wasi.mjs`

Prototype for `OpenHW-studio-frontend/src/compile/wasi.ts` (plan.md §6.1).
Own WASI host over an in-memory FS; behaviour and fd/clock conventions are
modelled on `@bjorn3/browser_wasi_shim` (`PreopenDirectory`, `File`, fd 0/1/2,
clock ids), but the code is ours.

```
node --test eval/wasi-host/test.mjs
```

The test hand-assembles a tiny WASM module (no compiler, no network). It proves:

- `fd_write` from a guest captures stdout byte-for-byte (`ok`, `nwritten=2`);
- a failed `fd_seek` leaves stale errno `8` (`BADF`) in guest memory, then a clean
  `fd_close` resets it to `0` — this is the behaviour patch #2 must restore in
  LLVM (`raw_fd_ostream::close()` reads errno after close);
- `clock_time_get` and `random_get` return real values;
- `path_open` works on **preopened in-memory directories**: fd 3 is `/build`,
  `a.o` resolves to `/build/a.o`, a missing name gives `ENOENT`, a non-dir fd
  gives `NOTCAPABLE`, and `fd_prestat_get` / `fd_prestat_dir_name` expose the
  directory;
- `fd_fdstat_get`, `fd_read`, `fd_seek`, `args_*`, `environ_*` and `proc_exit`
  behave as specified.

## Implemented preview1 imports (final host table)

All **30 imports** the reference `clang.wasm` asks for are now bound in
`createWasiImports(host)` under `wasi_snapshot_preview1`:

| Import group | Behaviour |
|---|---|
| `args_get`, `args_sizes_get` | UTF-8 NUL-terminated argv from `opts.args` |
| `environ_get`, `environ_sizes_get` | UTF-8 NUL-terminated `KEY=VALUE` from `opts.env` |
| `clock_time_get`, `clock_res_get` | `process.hrtime.bigint()` ns, 1 µs nominal resolution |
| `random_get` | `webcrypto.getRandomValues` |
| `fd_close` | closes file fds; std fds stay open; **clears errno on success** |
| `fd_fdstat_get`, `fd_fdstat_set_flags` | 24-byte stat struct; APPEND/DSYNC/NONBLOCK/RSYNC/SYNC accepted, other bits `EINVAL` |
| `fd_filestat_get`, `fd_filestat_set_size`, `fd_filestat_set_times` | 64-byte filestat; truncate/extend in-memory file; timestamps stored |
| `fd_read`, `fd_write`, `fd_seek`, `fd_pread` | in-memory files, stdin queue, stdout/stderr sinks; `pread` does not move the offset |
| `fd_prestat_get`, `fd_prestat_dir_name`, `fd_readdir` | preopened dirs; WASI dirent records (`d_next`, `d_ino`, namelen, type) |
| `path_open`, `path_filestat_get`, `path_create_directory` | relative to a preopened dir fd; `O_CREAT`, dirs and files in the same in-memory FS |
| `path_link`, `path_readlink`, `path_symlink`, `path_unlink_file` | hard links, symlinks (correct `EINVAL` when path is not a symlink), unlink removes symlinks |
| `path_remove_directory`, `path_rename` | `ENOTEMPTY`/`ENOENT` as appropriate; rename handles files, dirs and symlinks |
| `poll_oneoff` | honest `ENOSYS` (54) — deliberately unsupported, no fabricated events |
| `proc_exit` | throws `WasiExitError(code)`; never returns |

Not currently imported (would be `ENOSYS` or a named error if added):
`fd_pwrite`, `fd_renumber`, `fd_tell`, `fd_datasync`, `fd_sync`,
`path_filestat_set_times`, `sched_yield`, the `sock_*` family and all
`wasi_snapshot_preview0` symbols. `fd_seek` on std streams returns
`NOTCAPABLE` (76), and `path_open` on a non-directory fd also returns
`NOTCAPABLE` (76). All errno numbers follow `wasi/wasip1.h`.

Errno values are preview1 constants exported as `ERRNO`; a failing call records
`host.errno` and, if `errnoAddr` is set, writes it into guest memory. Successful
calls leave errno unchanged **except** `fd_close`, which deliberately clears it
(the stale-errno mitigation).

## Validation against the real reference clang.wasm (2026-11-28)

Two tests, both reading the same hash-verified artifact read-only:

| Test | Host | Report | Verdict |
|---|---|---|---|
| `test-real-clang.mjs` | **our** `wasi.mjs` | `real-clang.json` | `host-version-pass-compile-partial` |
| `test-node-wasi-control.mjs` | Node built-in `node:wasi` (full preview1) | `node-wasi-control.json` | `driver-works-under-node-wasi` |

Both mount `/usr/include` from `include.tgz` (the reference set no longer
includes `bundle.json`), preopen `/project` and `/build`, and dispatch by
`argv[0]`. Neither uses our own `clang.wasm`.

**Root cause found by the control experiment:** under `node:wasi`,
`clang --version` works. Diffing traces showed our `ERRNO` constants were off by
1–2 (`BADF` 9 instead of **8**, std-stream `fd_seek` 73 instead of
**`NOTCAPABLE` 76**). These are the authoritative preview1 values from
`wasi-libc`'s `wasi/wasip1.h`. We also fixed i64 signatures (`fd_seek`,
`fd_pread`, `fd_filestat_set_size/times` take **one BigInt**, not two i32s) and
`fd_close` now persists fd writes back into the in-memory FS. After these
fixes, `clang --version` works through **our** host too — no fabricated result.

Real output through our host:

| Invocation | Exit | stdout |
|---|---:|---|
| `clang --version` | 0 | `clang version 22.1.4 (espressif/llvm-project 3f19539…) / Target: riscv32-unknown-unknown-elf …` |
| `clang -cc1 -version` | 0 | `LLVM version 22.1.4` |
| `ld.lld --version` | 0 | `LLD 22.1.4 (espressif/llvm-project 3f19539…)` |
| `llvm-objcopy --version` | 0 | `llvm-objcopy … LLVM version 22.1.4` |

**Compiles:** the `node:wasi` control compiled all four 3-line C targets and
linked each object directly with `ld.lld` (ELF magic `7f454c46`):

| Target | object B | SHA-256 prefix | ELF B |
|---|---:|---|---:|
| avr | 672 | `be14cb79ea42…` | 768 |
| thumbv6m | 780 | `b364e2916112…` | 760 |
| riscv32 | 668 | `47016c0f6425…` | 808 |
| xtensa | 512 | `7ba3cbb1c226…` | 636 |

`llvm-objcopy -O binary` returned 0 but produced **0-byte .bin** files (no
`PT_LOAD` without a target linker script) — recorded, not papered over.

Through **our** host the four compiles now produce **byte-identical** objects
to the control (same sizes and sha256) and all four link with direct `ld.lld`
(ELF magic `7f454c46`); `real-clang.json` verdict is
`host-validation-pass`. Root cause of the earlier 50-byte objects: `fd_write`
allocated exactly `offset + len`, so clang's in-bounds patch at offset 32
truncated the 672-byte file. Fixed to POSIX semantics (preserve the whole
buffer, extend only past EOF, persist on close). A regression test covers a
70 KB vectored write, seek+overwrite and close/reopen; WASI suite is **7/7**.
`llvm-objcopy -O binary` still emits 0-byte `.bin` without a target linker
script (no `PT_LOAD`) — recorded.

This validates **our WASI host**, not our own `clang.wasm` build. 9/9 CI
acceptance for `clang-v1` is still pending and no L2 execution was measured.

## Why not just ship `@yowasp/clang`

See `toolchain/README.md`: that package is built to *target* wasm32 and does
not carry AVR/ARM/Xtensa backends. We need those backends plus Xtensa `ld.lld`
from Espressif's fork. It remains a useful reference for the WASI shim only.
