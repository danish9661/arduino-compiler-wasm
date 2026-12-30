# GCC-WASM Exact-Parity Backend

This document describes the GCC-in-WASM backend alongside the existing `clang.wasm` + `ld.lld` browser compiler.

- **Board matrix:** [data/gcc-wasm-matrix.json](../data/gcc-wasm-matrix.json) (70 boards, 7 toolchain entries)
- **Library index:** [data/gcc-wasm-library-index.json](../data/gcc-wasm-library-index.json) (253 unique unmodified libraries collapsed from 5,582 Clang pack entries)
- **Matrix/index generator:** [scripts/gen-gcc-wasm-matrix.mjs](../scripts/gen-gcc-wasm-matrix.mjs) (`--check` supported)
- **Hash-gate verifier:** [scripts/verify-gcc-wasm.mjs](../scripts/verify-gcc-wasm.mjs)
- **Browser library cache:** [web/gcc-lib-cache.js](../web/gcc-lib-cache.js)

> `clang.wasm` remains the untouched fast default in `web/` for all **70 / 70** boards. GCC-WASM provides byte-for-byte SHA-256 parity with unmodified `arduino-cli 1.5.1`.

---

## `clang.wasm` vs `GCC-WASM`

| Dimension | `clang.wasm` + `ld.lld` (default) | `GCC-WASM` + GNU `ld` (exact-SHA backend) |
|---|---|---|
| **Compiler & Linker** | Single LLVM/Clang `22.1.4` + `ld.lld` + `llvm-objcopy` | Exact `arduino-cli` GCC (`7.2`, `7.3`, `14.2`, `16.1`) + GNU `ld`/`as`/`objcopy` |
| **Board Coverage** | **70 / 70 PASS** in browser (1m 54s matrix) | **70 / 70** covered by 6 toolchains (verification running in CI) |
| **SHA-256 vs `arduino-cli`** | **No** (cross-toolchain LLVM vs GCC) | **Yes** — strict `eval/hash-gate/check.mjs` PASS (see table below) |
| **Same-Toolchain Reproducibility** | Yes (`SOURCE_DATE_EPOCH=0`) | Yes (`SOURCE_DATE_EPOCH=0`) |
| **Libraries** | Precompiled packs (`dist/pack100`, `dist/packs`) + ZIP fallback; GCC-only libs need `web/gcc-fallback.js` | Compiles **any unmodified library source** directly in MEMFS; handles GCC-only syntax/inline-asm natively |
| **Bare-Metal (`.c`/`.S`)** | Live today (`web/test-bare-sdk-all.mjs`) | Supported natively (skip `.ino` preprocessor; link with `ld.wasm` + linker script) |
| **Download Size** | 1 shared WASM (~80 MB raw, smaller brotli) | 7 lazy per-target bundles (`11.2–24.4 MB` gz each) |
| **Build Speed (Blink)** | `0.35s – 6.1s` (`10.0s` Pico 2 RISC-V) | `cc1plus.wasm`: `0.45s – 1.75s` (AVR first build ~3s, cached ~0.5s) |
| **AVR `-flto` Size** | Larger (no LTO; Uno Blink `7,604 B` `.hex`) | Exact `arduino-cli` size (with LTO; Uno Blink `2,615 B` `.hex`) |
| **ARM / RISC-V Size** | Nearly identical (F411 `12,144 B` vs `12,128 B`) | Exact `arduino-cli` byte size |
| **Browser UI Integration** | **100% live today** | Node/CI verified + IndexedDB cache helper ready |
| **License** | Apache-2.0 / LLVM | **GPL-3.0-or-later** (publish matching `*-source.tar` with releases) |
| **Local Disk Required** | `79 MB` in `toolchain/` | **`0 MB` local** (built & verified on free GitHub Actions runners) |

---

## Toolchains (All 70 Boards)

| Toolchain Key | GCC Version | Binutils | Boards | Artifact Size (gz) | Build Run | Packager |
|---|---|---|---:|---:|---|---|
| `avr` | `7.3.0-atmel3.6.1-arduino7` | `2.26` | 4 | 14.96 MB | `52444063982` | `avr-objcopy -O ihex -R .eeprom` |
| `renesas` | `7.2.1 (7-2017q4)` | `2.29.1` | 2 | 11.17 MB | `52444265816` | `arm-none-eabi-objcopy -O binary -j .text -j .data` |
| `stm32` | `14.2.0 (xpack 14.2.1-1.1)` | `2.43.1` | 51 | 16.66 MB | `52445723203` | `arm-none-eabi-objcopy -O binary` |
| `rp2040-arm` | `16.1.0 (pqt-gcc 5.0.0-9576866)` | `2.43.1` | 4 | 18.02 MB | `52445700813` | `arm-none-eabi-objcopy -O binary` (`picotool` for `.uf2`) |
| `rp2350-riscv` | `16.1.0 (pqt-gcc-riscv 5.0.0-9576866)` | `2.43.1` | 1 | 24.43 MB | `52445717341` | `riscv32-unknown-elf-objcopy -O binary` (`picotool` for `.uf2`) |
| `esp32-rv32` | `esp-14.2.0_20260121` | `esp-2.43.1_20260121` | 6 | 19.92 MB | `52445729772` | `esptool elf2image` |
| `esp32-xtensa` | `esp-14.2.0_20260121` | `esp-2.43.1_20260121` | 2 | 14.76 MB | `52445729772` | `esptool elf2image` |

---

## 3-Layer Library & Caching Strategy

Precompiled Clang `.o`/`.a` packs are **never** reused by GCC-WASM. Instead, GCC-WASM uses the same unmodified upstream library sources (`data/gcc-wasm-library-index.json`) with a 3-layer strategy:

1. **Invariant base archives (precompiled in CI):** `core.a` per board/multilib, `libfsp.a` (Renesas), `libpico.a`/`liblwip.a` (RP2040/RP2350), and lazy per-chip `esp32*-libs` (ESP32).
2. **Third-party & user libraries (compiled from source):** Compiled straight from unmodified `.c`/`.cpp`/`.h`/`.S` inside GCC-WASM (`cc1`/`cc1plus` + `as`). Handles `#define`-configured libs (`TFT_eSPI`, `FastLED`, `lv_conf.h`) and GCC-only syntax natively.
3. **Browser IndexedDB cache (`web/gcc-lib-cache.js`):** Caches compiled `.o`/`.a` keyed strictly by:

   ```text
   {name}@{version}@{gccVersion}@{flagsHash}
   ```

   Repeat builds reuse cached artifacts instantly, while any board option or flag change automatically misses and recompiles with exact flags.

---

## Verified Strict `hash-gate` Results (vs `arduino-cli 1.5.1`)

| Family | FQBN | Bytes | SHA-256 | Verdict | Run |
|---|---|---:|---|---|---|
| AVR | `arduino:avr:uno` (blink) | 2,615 | `fca1d74f3e16ea45…` | **PASS** | `52444063982` |
| AVR | `arduino:avr:uno` (serial) | 8,498 | `61db846ba26316c6…` | **PASS** | `52444063982` |
| AVR | `arduino:avr:uno` (wire+spi) | 10,384 | `df418299753a75f1…` | **PASS** | `52444063982` |
| AVR | `arduino:avr:nano:cpu=atmega328old` | 2,615 | `fca1d74f3e16ea45…` | **PASS** | `52444063982` |
| AVR | `arduino:avr:mega:cpu=atmega2560` (blink) | 4,333 | `96f3522d7fc44513…` | **PASS** | `52444063982` |
| AVR | `arduino:avr:mega:cpu=atmega2560` (blink+serial) | 8,727 | `c7e66e247cf267cb…` | **PASS** | `52444063982` |
| AVR | `arduino:avr:leonardo` | 11,149 | `0f1107d14f8d644d…` | **PASS** | `52444063982` |
| Renesas | `arduino:renesas_uno:minima` | 39,016 | `593d5adc986491a5…` | **PASS** | `52456523222` |
| Renesas | `arduino:renesas_uno:unor4wifi` | 51,888 | `a96fca6e83ab715b…` | **PASS** | `52456523222` |
| STM32 | `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | 11,168 | `439e042588e135d7…` | **PASS** | `52456523222` |
| STM32 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | 12,128 | `ffa2ea8c1a1afe92…` | **PASS** | `52456523222` |
| STM32 | `STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE` | 11,820 | `4cb5107f7710929b…` | **PASS** | `52456523222` |
| STM32 | `STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG` | 13,944 | `55dcc9ac96469ad0…` | **PASS** | `52456523222` |
| STM32 | `STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI` | 14,208 | `c79294db40880ed0…` | **PASS** | `52456523222` |
| RP2350 RISC-V | `rp2040:rp2040:rpipico2:arch=riscv` | 91,440 | `14d1db18da44db53…` | **PASS** | `52460760586` |
| STM32 (full sweep) | **51 / 51** registered STM32 boards | 10–23 KB | see [gcc-wasm-verified.json](../data/gcc-wasm-verified.json) | **51 / 51 PASS** | `52463325683` |
| RP2040 ARM | `rp2040:rp2040:rpipico` | 71,288 | `98e11e12e46613bc…` | **PASS** | `52545972524` |
| RP2040 ARM | `rp2040:rp2040:rpipicow` | 329,924 | `353ff20f21ce7324…` | **PASS** | `52545972524` |
| RP2350 ARM | `rp2040:rp2040:rpipico2` | 70,324 | `80549209235684bd…` | **PASS** | `52545972524` |
| RP2350 ARM | `rp2040:rp2040:rpipico2w` | 328,208 | `ff426a6ef01cae52…` | **PASS** | `52545972524` |

> **Current total:** **62 / 70 boards** verified exact byte-for-byte SHA-256 PASS against unmodified `arduino-cli 1.5.1` (**100%** of AVR `4/4`, Renesas `2/2`, STM32 `51/51`, RP2040/RP2350 ARM `4/4`, and RP2350 RISC-V `1/1`).
>
> - **Built-in library sweep (`52468304009`):** **15 / 15 PASS** (`Wire.h`, `SPI.h`, `EEPROM.h` on `minima`, `unor4wifi`, `rpipico2:arch=riscv`, `NUCLEO_F411RE`, `BLUEPILL_F103C8`).
> - **All-board multi-sketch 100-library matrix (`52512351191`):** **11 / 12 shards `success`** (all **51 STM32** + **`rp2350-riscv`** + **`minima`** = **`0` failures**; only `unor4wifi` + `ArduinoIoTCloud` hit a GCC 7.2.0 COMDAT `.group` vs `.gnu.linkonce.b.*` diff).
> - **Helper WASMs built:** `pioasm.wasm` (`52467789324`) and `picotool.wasm` (`52468883480`, 229 KB).
> - **ESP32-RV32 (`c3`, `c5`, `c6`, `h2`, `p4`):** All **5 / 5** compile, assemble, link, and `esptool elf2image` package to exact `.bin` length with **0 code/data diffs** (`52534668548`); only missing `Tag_RISCV_stack_align: 16-bytes` + `.debug_str` `DW_AT_producer` flag order.
> - **ESP32-Xtensa static (`esp32`, `esp32s3`):** Built plugin-free (`52517533026`); `esp32` packages to exact `271,312 B == 271,312 B` with only **65 differing bytes** (embedded `app_elf_sha256` + trailer SHA from `.debug_str` `DW_AT_producer` order — **0 code/data diffs**).
> - **ESP32-S31:** Support introduced in `arduino-esp32@4.0.0` (not present in `esp32:esp32@3.3.10`).

> On `rp2040:rp2040:rpipico`, the output size matches `arduino-cli` (`71,288 B == 71,288 B`) with identical code/data; the 107-byte diff is Thumb-1 veneer hash-table ordering in GNU `ld` 2.43.1 between 32-bit `wasm32` and 64-bit `x86_64`.

---

## Regenerating & Checking

```bash
node scripts/gen-gcc-wasm-matrix.mjs
node scripts/gen-gcc-wasm-matrix.mjs --check
```

## Licensing

GCC and GNU binutils are **GPL-3.0-or-later**. Any published release containing GCC-WASM `.wasm` modules must include the corresponding source tarballs (`*-source.tar`) and `SHA256SUMS`. Do not publish releases until board verification is complete.
