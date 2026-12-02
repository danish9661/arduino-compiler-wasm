# Hash gate explained: two compilers, three artifacts

This document answers the recurring question: *why do we compare against something
other than arduino-cli GCC, and when will a hash match or differ?*

## The three artifacts

| Artifact | Built by | Compiler / linker | Purpose |
|---|---|---|---|
| **arduino-cli reference** | `arduino-cli compile -b <fqbn>` on this machine | the core's GCC (avr-gcc, arm-none-eabi-gcc, Xtensa/RISC-V GCC) | mature *semantic* reference: size/RAM bands, needle transcript (plan §9) |
| **browser candidate** | the web app at `http://127.0.0.1:8791/` | hash-pinned `clang.wasm` 22.1.4 (`7546c54c…`) + `ld.lld` | the firmware under test |
| **local same-toolchain reference** | `eval/host-reference/build.mjs` on this machine | the *same* pinned `clang.wasm`/`ld.lld` as the browser | *byte-identity* reference for the hash gate |

There is only **one** arduino-cli compile. "Comparing against arduino-cli GCC
output" means comparing row 2 to row 1. The hash gate compares row 2 to row 3.

## Why two comparisons exist

- **GCC vs clang byte identity is impossible in practice.** Different codegen,
  symbol kinds, DWARF volume and section/layout; GNU ld vs LLD differ too.
  Measured on all four families in `docs/BYTE-IDENTITY.md`. Research citations
  are in `docs/HASH-IDENTITY-RESEARCH.md`.
- The arduino-cli build is therefore used for **behaviour parity**, not hash
  equality: `.text`/RAM within bands and the same serial needle under an
  emulator (`eval/report/**`).
- The hash gate uses the **same-toolchain replay** so SHA-256 equality holds by
  construction. Only the host differs (browser WASI shim vs Node WASI host).
  Any mismatch is real drift, never compiler noise.

## When the hash matches

It matches when *every* build input is identical:

- sketch bytes **after browser preprocessing** (prototypes, `#line`, injected `Arduino.h`),
- same FQBN, same board options/default option tokens,
- same library selection and the same library pack files/hashes from the real
  100-row per-FQBN manifest,
- same core pack, sysroot and pinned toolchain files,
- same expanded `plan.json` argv and VFS paths,
- same JS packaging writer, fixed timestamps/order (no `__DATE__`/`__TIME__`).

With those fixed, rebuilds are deterministic and the hash matches every time.
Verified on Uno, F1, F411, Pico, Pico 2, C3 and C6, including a sketch using the
real `Wire.h` library (`eval/host-reference/README.md`, section
"Library-using firmware hash check"; captures `capture/avr-uno-wire.json` and
`capture/f411-wire.json`).

## When it differs (and that is correct)

A mismatch means an input drifted, not that the user wrote different code:

| Change | Effect |
|---|---|
| sketch edit (including changes that alter preprocessing) | new hash |
| library added/removed or library pack regenerated | new hash |
| board option changed (clock, flash size, partition scheme, USB mode) | new hash |
| toolchain or pack hash updated | new hash |
| packaging writer revision changed | new packaged hash |
| new board not covered by `eval/host-reference/` (currently ESP32 classic/S3) | no reference yet |
| arduino-cli GCC output compared to browser clang output | never equal, by design |

## Operational rule

Build one validated same-toolchain reference per
`(sketch + library set + board options + toolchain version)`, record its
SHA-256, and accept identical rebuilds by hash equality. Rebuild the reference
whenever any of those inputs changes. Keep L2 as the one-time validation of the
reference's behaviour, not a per-build gate. No L3, no `ready` claim follows.

Gate CLI: `node eval/hash-gate/check.mjs --reference <f> --candidate <f> --board <id>`
— exit 0 only when the two SHA-256 digests are equal; exact digests are printed
on mismatch. Tests: `node --test eval/hash-gate/check.test.mjs` (13/13).

## Low-level source gaps found by adversarial testing (2026-11-29)

Evidence: `eval/m0/lowlevel-matrix.json`. Three real gaps, two inherent to the
pinned toolchain and one now a named UI refusal:

- `stm32yyxx_hal.h` does not exist in the installed STM32 core 2.12.0 (it ships
  `stm32f1xx_hal.h` / `stm32f4xx_hal.h`). The literal include fails on F1/F411;
  using the real family header compiles AND links with zero undefined HAL
  symbols. Not a compiler bug — wrong header name in the test sketch.
- AVR `<util/delay.h>` `_delay_ms()` fails at link: clang emits a call to
  `__builtin_avr_delay_cycles(unsigned long)` which GCC provides as a builtin
  but our AVR core pack has no C++ ABI/builtin runtime archive for. The ordinary
  `delay()` API links fine. Named inherent toolchain gap; no fake shim added.
- `.S` tabs are unsupported by the UI tab validator. Previously this threw an
  unhandled promise rejection leaving status `idle`; now `runFullBuild()`
  catches `preprocess()` and shows a named `E_UNSUPPORTED_TAB` refusal with no
  page error. GCC inline asm in `.ino/.cpp` compiles and links on AVR/F1/F411.

RP2040 SDK direct includes (`hardware/gpio.h`, `pico/stdlib.h`) and GCC inline
asm all pass on the boards tested.

## ArduinoJson AVR gap (2026-11-29)

The AVR ArduinoJson 7.4.3 pack originally lacked nested `include/ArduinoJson/**`
headers; those were restored verbatim from the real pinned ZIP
(`packs/fix-avr-arduinojson-full.mjs`, 134 headers, pack sha
`415449e3…`). A genuine toolchain divergence remains: ArduinoJson's real
`DeserializationError.hpp` puts string literals into a PROGMEM array typed
`const char *__attribute__((address_space(1)))`. GCC accepts this; clang 22
rejects it (`cannot initialize an array element of type 'const char *const
__attribute__((address_space(1)))' with ... char[N]`). Fixing it would require
editing upstream library source, which is forbidden. The RP2040 and ESP32
ArduinoJson rows build fine. No shim or fake object was added.
