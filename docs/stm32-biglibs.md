# STM32F411 "big libs" — NATIVE-ONLY L1 build proof

> **NATIVE-ONLY.** This is L1 (build) evidence only. No L2 execution was measured
> (no engine/runner in this worktree). No family `ready` flag is flipped.

Branch `m0/stm32-fix1`, worktree `/home/danish1075/Pictures/wasm-worktrees/stm32`.
Read-only main: `/home/danish1075/Pictures/wasm-compiler`. No commits/pushes,
no upstream source, `plan.md`, `agent.md` or main-lane edits.

**Verdict: L1-build pass — 10 real libraries at once, 0 unresolved, §9.3 bands pass.**

## Exact setup

- FQBN: `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` (`NUCLEO_F411RE`,
  core 2.12.0, arduino-cli 1.5.1, xpack-arm-none-eabi-gcc 14.2.1-1.1, hard float).
- Sketch: `eval/m0/stm32/biglibs/sketch/sketch.ino` — Blink + Serial + I2C + SPI +
  EEPROM + Servo + SoftwareSerial + NeoPixel + SSD1306 (GFX) + RTC; all prototypes
  declared before use, `BIGLIBS` serial needle.

Commands (run from the worktree root):

```sh
SOURCE_DATE_EPOCH=0 node eval/m0/stm32/biglibs/run.mjs
# report: eval/m0/stm32/biglibs/biglibs.json
```

## Libraries (all from the 18 packed STM32 rows)

Nine are included directly by the sketch; `Adafruit BusIO` is the real SSD1306
dependency. **Every library object on the link line matches its packed row
byte-for-byte (sha256): 29/29 objects across 10 rows.**

| Library | Version (packed row) | Objects matched | Packed pack (main) |
|---|---|---:|---|
| Wire | 1.0.0 | 2/2 | `dist/stm32-libs/stm32/wire/1.0.0/7cea0993/pack.tar.br` |
| SPI | 1.1.0 | 2/2 | `dist/stm32-libs/stm32/spi/1.1.0/7cea0993/pack.tar.br` |
| EEPROM | 2.0.1 | 1/1 | `dist/stm32-libs/stm32/eeprom/2.0.1/7cea0993/pack.tar.br` |
| Servo | 1.1.2 | 1/1 | `dist/stm32-libs/stm32/servo/1.1.2/7cea0993/pack.tar.br` |
| SoftwareSerial | 1.0.0 | 1/1 | `dist/stm32-libs/stm32/softwareserial/1.0.0/7cea0993/pack.tar.br` |
| Adafruit NeoPixel | 1.15.5 | 6/6 | `dist/stm32-libs/stm32/adafruitneopixel/1.15.5/7cea0993/pack.tar.br` |
| Adafruit GFX Library | 2.0.0 | 4/4 | `dist/stm32-libs/stm32/adafruitgfxlibrary/2.0.0/7cea0993/pack.tar.br` |
| Adafruit SSD1306 | 2.5.17 | 1/1 | `dist/stm32-libs/stm32/adafruitssd1306/2.5.17/7cea0993/pack.tar.br` |
| RTClib | 2.1.4 | 7/7 | `dist/stm32-libs/stm32/rtclib/2.1.4/7cea0993/pack.tar.br` |
| Adafruit BusIO (dependency) | 1.17.4 | 4/4 | `dist/stm32-libs/stm32/adafruitbusio/1.17.4/7cea0993/pack.tar.br` |

All rows share the same harvested ABI plan flagsHash
`7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7`
(`-mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -Os -std=gnu++17 …`).

## Method

1. `arduino-cli compile --fqbn <FQBN> --verbose --build-path <REF> <sketch>` with
   `SOURCE_DATE_EPOCH=0`; harvest `compile_commands.json`, `build.options.json`,
   `core/core.a`, the **exact direct object list** from the link line
   (216 GCC-built objects: core + all library objects), linker scripts and 11
   pinned GCC syslibs. arduino-cli emitted **relative** `.o` paths here; they were
   resolved verbatim against `--build-path`, not guessed.
2. Native clang 21 compiled **only** the sketch with the harvested argv plus
   shims: `--target=arm-none-eabi`, `--gcc-toolchain`, `-fgnuc-version=14.2.1`,
   GCC's own `-D__INT32_TYPE__=long int` / `-D__UINT32_TYPE__=long unsigned int`
   (harvested with `gcc -dM -E`; without them `uint32_t` mangling differs from
   the GCC library objects), and the two hard-float libstdc++ `-isystem` paths.
3. `ld.lld` 19 was called **directly** (no clang driver) against those real GCC
   objects, with the two harvested GNU linker scripts merged and the two
   plan §7 R1 syntax fixes applied (MEMORY before `_estack`, `(READONLY)` stripped).

No core/library source was edited, renamed or patched.

## Measured deltas (plan §9.3)

| Metric | Reference (GCC) | Candidate (clang + lld) | Δ |
|---|---:|---:|---:|
| `.text` | 34476 | 34804 | **+0.9514 %** |
| `.data` | 168 | 172 | +2.381 % |
| `.bss` | 10348 | 10496 | +1.4302 % |
| `.rodata` | 4644 | 4644 | 0 % |
| **RAM** (`.data`+`.bss`) | 10516 | 10668 | **+1.4454 %** |
| Flash proxy | 39288 | 39620 | +0.845 % |

- **Unresolved strong symbols: 0** in both ELFs (weak undefined are harmless and
  guarded). §9.3: text within −10…+25 % → pass, RAM within ±10 % → pass.
- Reference ELF sha256 `f40edd164b9ae519651b0ad6e4253345291523ef58504896eeb1606e534b97fd`;
  candidate ELF sha256 `29aa324abf634bf37f82d5d4aa1d3119881539f5b3ed039a1bd020317177d316`;
  section-scoped `app.bin` 40100 B, sha256 `9f6dcbe69ff02c7d5a6345ba8621916e131474f38389d3555d138ccf174cf48`.
- ELF validity: ARM, EXEC, `0x5000400, Version5 EABI, hard-float ABI`.

## Re-run tests (from main-lane cwd `/home/danish1075/Pictures/wasm-compiler`)

| Suite | Result |
|---|---|
| worktree `packs/test-f1-seam.mjs` | **5/5** |
| worktree `packs/test-f1-families.mjs` | **6/6** |
| main `packs/test-stm32-library-store.mjs` | **7/7** |
| main `eval/wasi-host/test.mjs` + `test-errno.mjs` | **7/7** |

Total **25/25**. No regressions; no fixes were needed.

## Blockers / open items

- **L2 unclaimed**: no frontend repo, runner or engine; serial transcript/timing
  parity for the `BIGLIBS` needle is not measured. `ready=false` throughout.
- `gcc-ar` ar-index mtime still prevents byte-identical archives across two clean
  builds (see `docs/stm32-f1.md`); not faked here.
- The ABI macro shims are harvested from this pinned GCC; a different toolchain
  must be re-harvested, not assumed.
- M1 still needs the same argv under `clang.wasm` + WASI; these are host clang/lld.
