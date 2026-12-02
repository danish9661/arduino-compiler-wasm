# Attribution — `clang.wasm` / `include.tgz` (clang-v3)

This project redistributes two unmodified third-party files as the reference
toolchain for the browser compiler. It did **not** build them.

## `clang.wasm`

- **File:** `clang.wasm`
- **Size:** 80,735,841 bytes
- **SHA-256:** `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`
- **What it is:** a WebAssembly build of LLVM/Clang/LLD 22.1.4. The module
  reports `clang version 22.1.4` and
  `LLD 22.1.4 (https://github.com/espressif/llvm-project 3f19539fb25df04eb74664ddf9dc81574953192c)`.
  It is a single multi-call module: `clang`, `ld.lld` and `llvm-objcopy`
  behaviour is selected by the program name in `argv[0]`.
- **Upstream source:** <https://github.com/espressif/llvm-project> at commit
  `3f19539fb25df04eb74664ddf9dc81574953192c` (tag `esp-22.1.4_20260825`), a
  fork of <https://github.com/llvm/llvm-project>.
- **Build inputs reported by the project recipe:** wasi-sdk 34.0
  (`wasi-sdk-34.0-x86_64-linux.tar.gz`, SHA-256
  `b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4`). This
  describes the upstream lineage; it is not a claim that this project built
  the published bytes.
- **Publisher of the bytes:** the upstream clang-v3 reference project. This
  project mirrors the same bytes unmodified at
  <https://danish9661.github.io/arduino-compiler-wasm/toolchain/clang-v3/>.
- **License:** Apache License 2.0 with LLVM Exceptions. Full text:
  [`LICENSE-LLVM.txt`](LICENSE-LLVM.txt).
- **Copyright:** LLVM Project contributors. Legacy portions are
  © 2003–2019 University of Illinois at Urbana-Champaign. Changes in the
  Espressif fork are by Espressif Systems contributors.
- **Changes by this project:** none. The bytes are redistributed as published.
- **Runtime:** the module imports only `wasi_snapshot_preview1`. It contains
  no sockets, HTTP client, telemetry or calls to the publisher. The browser
  fetches it from our own mirror and executes it locally.

## `include.tgz`

- **File:** `include.tgz`
- **Size:** 1,111,224 bytes
- **SHA-256:** `0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d`
- **What it is:** 286 Clang resource headers mounted at `/usr/include`.
- **Licenses:** 270 files carry the LLVM Apache-2.0-with-LLVM-exceptions
  notice ([`LICENSE-LLVM.txt`](LICENSE-LLVM.txt)); 10 carry MIT-style terms
  ([`LICENSE-MIT-clang-headers.txt`](LICENSE-MIT-clang-headers.txt)); 6 are
  header fragments with no separate notice and are covered by the LLVM
  license.
- **Changes by this project:** none.

## wasi-libc

`clang.wasm` is a `wasm32-wasi` binary and statically links
[wasi-libc](https://github.com/WebAssembly/wasi-libc) through wasi-sdk. wasi-libc
is multi-licensed under Apache-2.0 with LLVM Exceptions, Apache-2.0 and MIT,
with small third-party portions under CC0, MIT, BSD-2-Clause and BSD-3-Clause.
The notices and full texts are in
[`LICENSE-wasi-libc.txt`](LICENSE-wasi-libc.txt).

No zlib or libxml2 is linked: the binary itself reports
`LLVM was not built with LLVM_ENABLE_ZLIB` and `no libxml2`.

## `bundle.json` — removed

The reference set previously included `bundle.json`
(SHA-256 `1e44a685e60a73119c9ee33b4b547f7216877470485ac8cc47e93be1ef905bbd`).
It is no longer fetched, mounted or published:

- its 286 `/usr/include` headers are byte-identical to `include.tgz`;
- its 25 `/firmware/**` files (`crt0.S`, `link.ld`, …) carry no
  license grant and are not referenced by any plan, pack or worker;
- its sketches and prebuilt RISC-V ELF are unused.

Removing it changes no compiler output. The same reference builds of the Uno,
STM32 F1 and STM32 F411 produced identical ELF hashes with and without it.

## Verifying the published bytes

```bash
curl -fsSLO https://danish9661.github.io/arduino-compiler-wasm/toolchain/clang-v3/clang.wasm
curl -fsSLO https://danish9661.github.io/arduino-compiler-wasm/toolchain/clang-v3/include.tgz
sha256sum clang.wasm include.tgz
# 7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5  clang.wasm
# 0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d  include.tgz
```

The browser and the Pages workflow refuse any other size or hash.
