# RP2040 core-pack header overlays — deterministic Wire/SPI/SSD1306 fix

> **NATIVE ONLY — no WASM/engine, no serial trace, no L2, `ready` unchanged.**

## 1. Two pack gaps, both measured

**Gap A (ArduinoCore-API):** clang failed at the core shim with
`include/cores/rp2040/api/HardwareI2C.h:2:10: fatal error:
'../../../ArduinoCore-API/api/HardwareI2C.h' file not found`. The pack harvests
only `-I` dirs from `compile_commands.json`; `ArduinoCore-API/api` is reached
by *relative* includes, so 38 real headers (including
`deprecated-avr-comp/avr/*.h` and `variants/generic/common.h`) were absent.
These were overlaid earlier from the pinned rp2040@6.0.0 core; the user has
collected that fix into the main-tree packs (with the `meta.json` self-hash
fix), and those collected packs are the read-only inputs for this rebuild.

**Gap B (GCC 16.1.0 C++ stdlib):** browser SSD1306 then failed at
`/include/SPI/src/SPIHelper.h:22:10: fatal error: 'map' file not found`.
The core pack's `plan.json` already carries
`/include/gcc/5.0.0-9576866/arm-none-eabi/include/c++/16.1.0` (and `bits/`
subroots), and the pack had 643 of those files from the canary harvest, but
top-level headers such as `map`, `tuple` and `vector` were never copied.
Mounting the STM32 GCC 14.2.1 sysroot was tried elsewhere and failed with
`redefinition of '_Swallow_assign'` (14.2.1 top-level headers mixed with the
pack's 16.1.0 `bits/`); that workaround is **rejected here**.

## 2. Fix

`packs/rp2040-core-overlay.mjs` now overlays two verbatim source trees into
worktree-only pack copies:

| group | source (pinned, read-only) | pack path |
|---|---|---|
| core shims | `…/rp2040/hardware/rp2040/6.0.0/ArduinoCore-API/api/**` + `variants/generic/common.h` | `include/ArduinoCore-API/api/...`, `include/variants/generic/common.h` |
| C++ stdlib | `…/rp2040/tools/pqt-gcc/5.0.0-9576866/arm-none-eabi/include/c++/16.1.0/**` (905 files, 14,667,367 B source) | `include/gcc/5.0.0-9576866/arm-none-eabi/include/c++/16.1.0/...` — exactly the path in the existing plan |

No invented headers, no upstream edits, no ABI flags, no `-I` changes:
`plan.json` bytes and `flagsHash` are identical to the input packs. Existing
members are never overwritten: if a target already exists with different
bytes the script fails loudly. All 643 already-present C++ members matched
byte-for-byte; 262 top-level headers were added for pico/pico-w/pico2. The
RV32 pack uses a different (`riscv32-unknown-elf`) stdlib path that was already
complete, and additionally got the 905 ARM-tree files at the requested common
path (purely additive).

`meta.overlayHeaders` records each added member's `packPath`, absolute
`source`, `sha256`, and byte count (analysable from the pack itself).
Critical browser detail: **`meta.json` is excluded from `meta.files`** — its
own bytes change whenever `meta.files` changes, so a stored self-hash is stale
and the browser rejects it even though the native verifier derives it. This
script deletes `meta.json` before `fileHashes()`; `plan.json` remains covered.
A new test asserts this explicitly for all four packs.

## 3. Commands

```bash
cd /home/danish1075/Pictures/wasm-worktrees/rp2040
node packs/rp2040-core-overlay.mjs          # rebuild 4 worktree packs + manifest
node packs/rp2040-core-overlay.mjs --check  # byte-reproducibility
node packs/test-rp2040-core-overlay.mjs     # 28 native assertions
cd /home/danish1075/Pictures/wasm-compiler
node packs/verify.mjs /home/danish1075/Pictures/wasm-worktrees/rp2040/dist/packs
```

`test-rp2040-core-overlay.mjs` does **no external header gap filling**. It
unpacks each overlaid core pack as-is, compiles the arduino-cli-generated full
SSD1306 sketch (`Wire.h`, `SPI.h`, `Adafruit_GFX.h`, `Adafruit_SSD1306.h`,
BusIO transitively, with `SPI.transfer()` so `SPIHelper.h`'s `<map>` is really
included) using only pack plan includes plus five real library packs (Wire,
SPI, GFX, BusIO, SSD1306 — verbatim installed headers and real arduino-cli GCC
objects), and links with ld.lld. Evidence:
`eval/m0/rp2040/ssd1306/overlay-evidence.json`.

## 4. New pack hashes (sha256) and sizes

| board / pack | input (main, collected) sha256 | worktree sha256 | bytes | files | flagsHash (unchanged) |
|---|---|---|---|---|---|
| pico `rpipico` | `f7348fdfe73e788bf781e5b0803111441bfba4b6de85e9b566d0ccc4f61482db` | `f7348fdfe73e788bf781e5b0803111441bfba4b6de85e9b566d0ccc4f61482db` | 15,760,329 | 2,614 | `608479fd…` |
| pico W `rpipicow` | `ebdb26e3f2210e67502b03aff3343491d074e2b5d2873bc0a501d2b4264018b3` | `ebdb26e3f2210e67502b03aff3343491d074e2b5d2873bc0a501d2b4264018b3` | 15,896,094 | 2,616 | `eda4c591…` |
| pico 2 ARM `rpipico2` | `5e437dd70098c628c4c9637435a6e20c4217040129772b99a998475de8fe0a66` | `5e437dd70098c628c4c9637435a6e20c4217040129772b99a998475de8fe0a66` | 15,981,844 | 2,644 | `b29d7277…` |
| pico 2 RV32 `…arch-riscv` | `d87ec4ed4d9d28f0ce651249c5f58c3c5686c2c51c13de734c1f9335f2802709` | `d87ec4ed4d9d28f0ce651249c5f58c3c5686c2c51c13de734c1f9335f2802709` | 48,806,932 | 7,703 | `4eb5501e…` |

Full flagsHash values: `dist/packs/pack.manifest.json`. Main-tree packs were
not modified by this lane (asserted by input hash in the test).

Wire + SPI + GFX + SSD1306 + BusIO link evidence (clang/ld.lld, 0 strong
undefined):

| board | ELF sha256 | bytes |
|---|---|---|
| pico | `6a366d855b9355c7d44ce1247ce94c4932bfb140e19037199f9d35920a36a9eb` | 3,254,412 |
| pico2 | `1754de3aa1faed811c640543867726111a1332f4bb17034dde4be6abf13ccf12` | 3,250,424 |

## 5. Remaining causes / notes

- Separate ABI seam (not a header gap): GCC and clang disagree on ARM
  `uint32_t` mangling (`unsigned long` vs `unsigned int`), so the sketch uses
  SSD1306's all-small-int constructor to keep this test about headers.
- The 14.2.1 STM32 sysroot is not used anywhere in this lane.
- No browser runtime in this worktree: no browser timing, no L2, no `ready`
  change. Native compile/link is the only claim here.
