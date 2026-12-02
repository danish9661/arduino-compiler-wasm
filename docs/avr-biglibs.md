# AVR big-libraries firmware seam — L1 only

> **HONESTY BANNER — L1 BUILD EVIDENCE ONLY.** This lane compiles and links a
> real firmware with published packs and measures it. It does **not** run an
> engine, emulator, serial link or browser. **L2 is explicitly NOT claimed:**
> no native/wasm parity, no telemetry, no browser timing was measured here.
> **No family or board `ready` flag was changed; `ready=false` throughout.**
> Browser timing is the web lane's responsibility, not this one's.

## Scope

One sketch (`eval/m0/avr/biglibs/biglibs.ino`) exercises **nine real libraries
at once**, plus **two genuine transitive dependencies** consumed from verified
packs. Eleven library packs and the Uno core pack are consumed; nothing upstream
is edited. All pack headers/objects are byte-for-byte copies from the
41-library store and the published core pack.

- **FQBN:** `arduino:avr:uno` (ATmega328p, 16 MHz)
- **Core pack:** `dist/packs/cores/avr/1.8.8/arduino-avr-uno`, flagsHash
  `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03`, verified.
- **CLI:** `arduino-cli  Version: 1.5.1 Commit: 01f3d4f2b Date: 2026-06-05T10:22:17Z`
- **Candidate compiler/linker:** `/usr/bin/clang++`, Rust toolchain
  `ld.lld` 23, `/usr/bin/llvm-objcopy`; sizes/symbols from avr-gcc 7.3.0
  `avr-size`/`avr-nm`.
- **Producer:** `node eval/m0/avr/biglibs.mjs` → `eval/m0/avr/biglibs.json`.
  Optional `AVR_ROOT` selects the lane root (defaults to this worktree).

### Libraries under test (9)

| Library | Version | Objects | Store pack sha256 (first 16) |
|---|---|---:|---|
| Wire | 1.0 | 2 | `8d89a590cd057051` |
| SPI | 1.0 | 1 | `1418069cd9fd948f` |
| EEPROM | 2.0 | 0 | `8b1d03cf47ef7b7b` |
| SoftwareSerial | 1.0 | 1 | `042f4e3e8fda6a81` |
| Servo | 1.3.0 | 1 | `e0683c885eef3270` |
| Stepper | 1.1.3 | 1 | `da3a5e496b8edb0c` |
| LiquidCrystal | 1.0.7 | 1 | `83827d13cc4896c7` |
| Adafruit NeoPixel | 1.15.5 | 1 | `58b2af97ee36b42b` |
| Adafruit SSD1306 | 2.5.17 | 1 | `29edcbd16e859f13` |

### Dependencies consumed (2, not counted above)

| Library | Version | Objects | Why |
|---|---|---:|---|
| Adafruit GFX Library | 1.12.6 | 3 | `Adafruit_SSD1306.h` inherits from it |
| Adafruit BusIO | 1.17.4 | 4 | GFX includes `Adafruit_I2CDevice.h` |

**HID was deliberately substituted.** In Arduino AVR 1.8.8 the HID API sits
behind `#if defined(USBCON)` (32u4 / Leonardo), so it is *not applicable* to the
Uno FQBN. Stepper and LiquidCrystal were used instead; no inapplicable library
is claimed to be "used".

## Commands (exact, as recorded in `biglibs.json`)

```sh
# 1. arduino-cli 1.5.1 reference build (normal LTO) and -fno-lto build
arduino-cli -b arduino:avr:uno <lane>/eval/m0/avr/biglibs --build-path <lane>/eval/m0/avr/build/biglibs/reference
arduino-cli compile -b arduino:avr:uno <lane>/eval/m0/avr/biglibs --build-path <lane>/eval/m0/avr/build/biglibs/nolto \
  --build-property 'compiler.c.flags=-c -g -Os -w -std=gnu11 -ffunction-sections -fdata-sections -MMD' \
  --build-property 'compiler.cpp.flags=-c -g -Os -w -std=gnu++11 -fno-exceptions -ffunction-sections -fdata-sections -fno-threadsafe-statics -Wno-error=narrowing -MMD' \
  --build-property 'compiler.S.flags=-c -g -x assembler-with-cpp -MMD' \
  --build-property 'compiler.c.elf.flags=-w -Os -g -Wl,--gc-sections'
```

`<lane>` here is `AVR_ROOT` (default
`/home/danish1075/Pictures/wasm-worktrees/avr`). The clang and lld invocations
are emitted verbatim into `biglibs.json.commands.clang` / `.lld`; their shape is:

```sh
/usr/bin/clang++ -target avr -mmcu=atmega328p -c <lane>/eval/m0/avr/build/biglibs/nolto/sketch/biglibs.ino.cpp \
  -o <lane>/eval/m0/avr/build/biglibs/candidate/sketch.o -Os -std=gnu++11 -fno-exceptions \
  -ffunction-sections -fdata-sections -fno-threadsafe-statics \
  -DF_CPU=16000000L -DARDUINO=10607 -DARDUINO_AVR_UNO -DARDUINO_ARCH_AVR \
  -I <core-pack>/include/core -I <core-pack>/include/variant -isystem <core-pack>/include/system \
  -I <build>/include-shim \
  -I <each of the 11 verified pack header dirs>

<lld23> -T <core-pack>/link/avr5.xn --gc-sections -Tdata 0x800100 \
  <core-pack>/link/crtatmega328p.o \
  <lane>/eval/m0/avr/build/biglibs/candidate/sketch.o \
  <all 17 verified library-pack objects> \
  <core-pack>/obj/core.a <core-pack>/link/lib{m,c,gcc,atmega328p}.a \
  -o <lane>/eval/m0/avr/build/biglibs/candidate/biglibs.elf

/usr/bin/llvm-objcopy -O ihex <...>/biglibs.elf <...>/biglibs.hex
```

A build-local shim (`<build>/include-shim/avr/*.h`) re-creates the `avr/`
namespace that the pack builder flattened (notably `avr/ServoTimers.h`). It
contains only forwarding `#include "<pack header>"` lines; no upstream source
is modified.

## Measured L1 deltas

| Metric | GCC no-LTO reference | clang + ld.lld candidate | Delta |
|---|---:|---:|---:|
| `.text` | 20,224 B | 19,674 B | **−550 B (−2.72%)** |
| `.data` | 162 B | 154 B | −8 B (−4.94%) |
| `.bss` | 503 B | 497 B | −6 B (−1.19%) |
| RAM (data+bss) | 665 B | 651 B | **−14 B (−2.11%)** |
| Intel HEX | 57,360 B | 55,789 B | −1,571 B |

- Hex sha256 (candidate):
  `88a1fde1c346966ec7741dc4057aa730c287253e9ae2fbd725f24497fe3dc833`
- Hex sha256 (GCC reference):
  `175eabbb0722d88de2b92569717eada23f279fdeb648c68b5c3dc283aed920ff`
- Flash: **19,828 / 32,256 B** used (within Uno limit).
- Unresolved symbols: **1 weak, 0 strong**.
- Exit codes: GCC reference 0, GCC no-LTO 0, clang 0, ld.lld 0, objcopy 0.
- **L1 verdict: `pass`** — band: strong unresolved = 0; `.text` +25%/−10%;
  RAM ±10%; flash ≤ 32,256 B.
- **L2: `not_claimed (no engine)`; `ready=false`.**

## Run.sh regression fix (worktree only)

The published `eval/m0/avr/run.sh` hard-coded
`ROOT=/tmp/opencode/wasm-m0/avr`, so the canary rebuild failed after that
temporary worktree was cleared. In this worktree the root is now resolved from
the script's own lane with explicit overrides instead of a hard-coded path:

- `AVR_ROOT` — lane root containing `eval/`, `packs/`, `dist/`, `data/`.
- `AVR_EVAL` — eval directory (default `$ROOT/eval/m0/avr`).
- `AVR_MAIN` — read-only main lane used as a fallback if an artifact is absent.

`packs/test-avr-all.mjs` and `packs/test-avr-progmemo.mjs` also honour
`AVR_ROOT`, so the run.sh under test is the one in the lane being verified.

Verified from a **main-lane cwd** with an explicit override:

```sh
cd /home/danish1075/Pictures/wasm-compiler
AVR_ROOT=/home/danish1075/Pictures/wasm-worktrees/avr \
  node /home/danish1075/Pictures/wasm-worktrees/avr/packs/test-avr-all.mjs
# 10/10 suites passed; 77/77 checks; 24 packs verified
```

It also passes with no override when run inside this worktree. The exact
unmodified main-lane command still invokes main's original hard-coded run.sh;
that file is outside this worktree and was deliberately not edited.
