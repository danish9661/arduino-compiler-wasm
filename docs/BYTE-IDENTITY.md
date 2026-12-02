# Byte identity: browser (clang/lld) vs arduino-cli (GCC)

Four parallel investigations (one per family) answered the user's question:
**can the browser-built firmware be made byte-identical to the local
arduino-cli GCC firmware?** The honest answer is **no**, for every family.
No hash was fabricated or relabeled; no L1/L2/L3 verdict or `ready` follows
from this work.

## What was actually measured

| Family | GCC reference | Browser clang/wasm artifact | GCC-equal? | Same-wasm replay equal? | Evidence |
|---|---|---|---|---|---|
| AVR Uno | ELF `32dd5291…`, hex `e8ed8104…` | ELF `793059d9…`, hex `dc745201…` | no | n/a (full 26-TU replay blocked by VFS `-I` resolution) | `eval/byte-identity/avr/` (20/20) |
| Pico / Pico 2 | ELF `c1908394…` / `3e026d80…`; UF2 `0346c8c8…` / `4388427c…` | ELF `f2489eb1…` / `c3c7cf04…`; UF2 `ed93f20c…` / `bc1492d6…` | no | **yes**, ELF + UF2 both boards | `eval/byte-identity/rp2040/` (8/8) |
| ESP32 C3 / C6 | app `0d7edbce…` / `894378cc…` | app `a794dbd1…` / `d27d885f…`; merged `69c97308…` / `eed0ec3a…` | no | **yes**, ELF + app + merged + downloaded merged | `eval/byte-identity/esp32/` (4/4) |
| STM32 F1 / F411 | ELF `f525d386…` / `6561d9c7…` | `a93e0f3e…` / `4ff09296…` | no | n/a (exact plan argv lacks GCC C headers under WASI; harvested argv + one `-isystem` works but still differs) | `eval/byte-identity/stm32/` (7/7) |

## Why equality is impossible

- **Compiler codegen:** GCC 7.3/14.2/16.1 vs clang 22.1.4 emit different
  instructions (e.g. STM32 `push {r3,r4,r5,lr}` vs `push {r4,r5,lr}`),
  different weak-symbol handling (AVR `_Z11serialEventv`), and different
  DWARF volume.
- **Linker/layout:** GNU ld vs LLD differ in section GC, ordering, relocations,
  transformed linker scripts (AVR `avr5.xn`) and `.comment`/`.ARM.attributes`.
  With STM32, even linking **all-GCC objects through lld** changes the hash.
- **Packaging:** ESP32 JS image writer is **byte-identical to esptool 5.3.0
  when given the same ELF** — the writer is *not* the blocker; the ELF is.
- **Determinism is real:** with the same pinned `clang.wasm` plus the exact
  preprocessed source and harvested plan, the host replay reproduces the
  browser artifact byte-for-byte (RP2040, ESP32). That proves our compiler
  path is honest and deterministic — it does not make it GCC output.

## What remains the parity criterion

Byte equality was never the right target: the two producers are different
toolchains by design. The meaningful evidence is in `eval/report/**`: real
emulator execution with matching needle transcript (`serialMatch: true`) and
unchanged firmware SHA-256 before/after each run, for Uno, Pico, Pico 2, C3
and C6. STM32 exact-FQBN and ESP32 classic/S3 remain blocked by the lack of a
faithful offline runner. No hardware L3, no `ready` flag.
