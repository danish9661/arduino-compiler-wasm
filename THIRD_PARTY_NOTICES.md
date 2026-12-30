# Third-party notices

This project does not relicense third-party artifacts. All downloaded/pinned
assets keep their upstream licenses and are used unmodified.

| Component | Provenance | License / note |
|---|---|---|
| `clang.wasm` (`clang-v3`) | Hash-pinned WebAssembly build of LLVM/Clang/LLD 22.1.4 (Espressif fork, commit `3f19539f…`), mirrored unmodified by this project; sha256 `7546c54c…` | Apache-2.0 WITH LLVM Exceptions. Full text: [`toolchain/LICENSE-LLVM.txt`](toolchain/LICENSE-LLVM.txt). Attribution: [`toolchain/ATTRIBUTION-clang-wasm.md`](toolchain/ATTRIBUTION-clang-wasm.md) |
| `include.tgz` (`clang-v3`) | 286 Clang resource headers; sha256 `0298d7c9…` | 270 headers Apache-2.0 WITH LLVM Exceptions ([`toolchain/LICENSE-LLVM.txt`](toolchain/LICENSE-LLVM.txt)); 10 headers MIT-style ([`toolchain/LICENSE-MIT-clang-headers.txt`](toolchain/LICENSE-MIT-clang-headers.txt)) |
| wasi-libc (statically linked into `clang.wasm`) | Linked through wasi-sdk 34.0 | Multi-licensed Apache-2.0 WITH LLVM Exceptions / Apache-2.0 / MIT, with CC0/MIT/BSD-2/BSD-3 portions. Notices: [`toolchain/LICENSE-wasi-libc.txt`](toolchain/LICENSE-wasi-libc.txt) |
| Arduino AVR core 1.8.8, RP2040 core 6.0.0, STM32 core 2.12.0, ESP32 core 3.3.10 | installed `~/.arduino15` packages, pinned and hashed in `dist/packs` | upstream core licenses (LGPL/GPL/BSD as applicable per package) |
| Arduino/社区 libraries (Wire, SPI, Adafruit GFX/SSD1306/BusIO, etc.) | unmodified sources compiled into hash-verified packs | each library keeps its own upstream license |
| `avr8js` 0.21.0 | local offline module used only by L2 test evidence | MIT (Wokwi) |
| `picoemu` | native offline emulator used only by L2 test evidence | upstream project license |
| `esp-emu` 0.39.0 | native offline emulator used only by L2 test evidence | upstream project license |
| `stm32f1-emu` | local JS/WASM core used only by L2 test evidence (Blue Pill F103C8) | upstream project license |
| QEMU 10.1.5 | used only for negative/blocked STM32 evidence | GPL (separate binary, not distributed here) |
| GCC & binutils WASM toolchains (`avr`, `rp2040-arm`, `rp2350-riscv`, `stm32`, `renesas`, `esp32`) | Cross-compiled GCC/binutils to WebAssembly (`gcc-wasm-v1` release + bundled inside `v0.1.2+` `gcc-<family>.zip`). AVR full `.hex` linking runs in Chrome (`web/gcc-worker.js`); non-AVR toolchains verified for `cc1plus` + `as` in Chrome (full browser linking in progress). See [`docs/gcc-wasm-gpl-notice.md`](docs/gcc-wasm-gpl-notice.md) and [`data/gcc-wasm-toolchain-manifest.json`](data/gcc-wasm-toolchain-manifest.json) | GPL-3.0-or-later ([official GPL-3.0 text](https://www.gnu.org/licenses/gpl-3.0.txt); matching source tarballs required alongside binary releases) |
| `repath-sim/avr-toolchain-wasm` v1.1.0 | Prebuilt AVR GCC 7.3.0 / binutils WASM bundle used in CI and browser AVR GCC-WASM (`web/gcc-worker.js`) | GPL-3.0-or-later (upstream `repath-sim/avr-toolchain-wasm`) |

The reference toolchain contains exactly `clang.wasm` and `include.tgz`.

The two pinned files are vendored under `toolchain/clang-v3/` to feed the Pages
mirror. They remain unmodified third-party artifacts under the licenses above;
vendoring does not relicense them. The Pages workflow verifies their pinned
size/sha256 before publishing, and the npm package excludes the directory.

The web app serves only the hash-pinned artifacts it fetches at runtime; no
runtime compile server is included. The toolchain is executed locally in the
browser and imports only `wasi_snapshot_preview1` — no network, telemetry or
calls to the original publisher. Before publishing a package or site that
bundles the toolchain/packs, review the upstream licenses and provide the
corresponding sources/notices required by those licenses.
