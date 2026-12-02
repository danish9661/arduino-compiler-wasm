# Hash identity: research findings (2026-11-29)

The replacement system checks a SHA-256, so the local reference and the browser
artifact must be byte-identical. Research result:

- **GCC vs clang byte equality is not achievable in practice.**
  reproducible-builds.org defines bit-for-bit identity only for the *same*
  source, build environment and build instructions (which include the exact
  compiler/linker versions): https://reproducible-builds.org/docs/definition/
  and https://reproducible-builds.org/docs/deterministic-build-systems/
  LLVM's guidance explicitly scopes determinism to "everyone uses the same
  compiler, and linker binaries, and the same SDK":
  https://blog.llvm.org/2019/11/deterministic-builds-with-clang-and-lld.html
  Cross-compiler symbol-kind and DWARF differences are documented:
  https://github.com/llvm/llvm-project/issues/22655 and
  https://maskray.me/blog/dwarf-in-reproducible-builds
- **No published GCC-to-WASM build yields byte-identical Arduino AVR/ARM/RISC-V
  firmware to the installed native GCC.** Inventories checked: WebAssembly/wasi-sdk
  (clang only, https://github.com/WebAssembly/wasi-sdk), Emscripten, YoWASP
  (clang only, repo archived 2026-03, https://yowasp.org), `@wasm-idle/gcc`
  (real GCC 13.3/16.2, no byte-identity claim, https://github.com/seo-rii/wasm-idle),
  `@horang-corp/avr-gcc-wasm` (links prebuilt native-GCC core objects, no
  byte-identity claim, https://github.com/horang-corp/avr-gcc-wasm), and
  `monteslu/gba_lua_web` (ARM GCC→WASM byte-identical to CLI, but not Arduino
  AVR/RISC-V, and only with the same GCC build on both sides).
- **The achievable path is same-toolchain, different host.** Run the exact same
  pinned `clang.wasm`/`lld` 22.1.4 (sha `7546c54c…`) locally through `node:wasi`
  preview1 with the same argv, in-memory FS layout, `SOURCE_DATE_EPOCH`, and
  file order as the browser. Node WASI supports preview1, args, env and preopens:
  https://nodejs.org/api/wasi.html. Use one shared command-plan module
  (`plan.json`) and change only the host. Hash equality then holds by
  construction. This is already proven for Pico, Pico 2, C3 and C6 in
  `eval/byte-identity/{rp2040,esp32}/`.
- **Keep arduino-cli GCC parity as a separate non-byte check** (L1 size/RAM
  bands, L2 serial needles) as `plan.md` §9 defines. Never gate GCC-vs-clang
  on hash equality. Gating on SHA-256 is valid only for the wasm-vs-wasm path.
- Watch the WASI dialect: jco/WASI-P2 components do not run under `node:wasi`;
  use the preview1 build, or the same jco runtime on both sides. Avoid host
  clock/random/`__TIME__` and absolute paths.

No L1/L2/L3 verdict or `ready` follows from this research.

## Direct check of `philberty/gcc-wasm` (2026-11-29)

The GitHub repo the user pointed to was fetched and inspected:
https://github.com/philberty/gcc-wasm — description "GCC project to add a WASM
target", 10 stars, 0 forks, last push 2022-12-29, 197,655 commits, GPL-2.0,
contents are a full GCC source tree with `gcc/`, `libgcc/`, `libstdc++-v3/`, etc.

This is a GCC **back end that emits WebAssembly** from C/C++ source. It is NOT
GCC compiled to *run as* WebAssembly while cross-compiling AVR/ARM/RISC-V
Arduino firmware. It therefore cannot produce byte-identical Arduino firmware
to the installed arduino-cli GCC, and it is inactive/incomplete (later GCC
WASM back-end work is still early and lacks debug info, tables, exceptions,
etc.). `@wasm-idle/gcc` does run real GCC in a browser Worker (GCC 13.3/16.2)
but targets x86_64 ELF or wasm32/WASI, not Arduino AVR/ARM/RISC-V, and claims
no byte identity with the installed native GCC.

Conclusion unchanged: no GCC-to-WASM path exists that would let arduino-cli GCC
serve as a hash oracle for our firmware. The hash gate uses the same pinned
clang.wasm toolchain on both sides instead.

## Correction (2026-11-29): AVR GCC-to-WASM projects DO exist

An earlier statement in this document ("no GCC-to-WASM build exists for Arduino
targets") was too broad and is corrected here. Web search found real projects
that compile AVR GCC + binutils to WebAssembly and run Arduino AVR builds in
the browser:

- `horang-corp/avr-gcc-wasm` / npm `@horang-corp/avr-gcc-wasm` (GCC 7.3-style
  AVR, prebuilt Arduino core/library objects, ~16 MB tools + ~38 MB assets,
  248 weekly downloads at time of search):
  https://github.com/horang-corp/avr-gcc-wasm
- `startabit/avr-gcc-wasm` — Arduino's GCC 7.3.0-atmel3.6.1-arduino7 + binutils
  2.42 as WebAssembly, with Arduino AVR core 1.8.8 and pinned source archives:
  https://github.com/startabit/avr-gcc-wasm
- PCBKit `avr-gcc-15.2.0-pcbkit-2` with public recipe `pcbkit-io/toolchain`,
  GCC 15.2.0 / binutils 2.45 as WASM:
  https://pcbkit.io/blog/an-open-toolchain-repository
- `Shubin123/arduino-web` — GCC 7.3 + binutils as WASM with AVR core 1.8.8:
  https://github.com/Shubin123/arduino-web

None of these claims byte-identical output to the installed native arduino-cli
GCC; all are AVR-only (no STM32 ARM, RP2040 RISC-V/ARM, or ESP32 Xtensa). They
confirm the *architecture* is viable for AVR, not that arduino-cli GCC can be
used as a hash oracle across our fleet. The hash gate therefore still uses the
same pinned clang.wasm toolchain on both sides.
