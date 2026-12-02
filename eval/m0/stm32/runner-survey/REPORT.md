# Offline runner survey — exact-FQBN STM32 F103C8 / F411RE (measured)

Worktree `m0/stm32`, branch `m0/stm32-fix1`. No main/web/upstream edits, no commits,
no secrets requested or stored. Reproduce with `survey.mjs` + the three `*-run.mjs`
drivers and `node --test test-runner-survey.mjs`. **No L1/L2/L3 verdict, no `ready`.**

## Result

| Board | Faithful offline runner found? | Evidence |
|---|---|---|
| F103C8 (`GenF1:pnum=BLUEPILL_F103C8`) | **YES** — `stm32f1-emu` 3.3.0, installed at `/home/danish1075/Documents/simulator/OpenHW-studio-frontend/node_modules/stm32f1-emu`, WASM sha `1ba565aa…9ab4c` | exact-FQBN ELFs run, real USART1 transcript, sha unchanged |
| F411RE (`Nucleo_64:pnum=NUCLEO_F411RE`) | **NO** — installed `stm32f4-emu` 1.6.0 (F411 map, 512 KB/128 KB) runs bare-metal F411 firmware but **not** our Arduino-core ELF: zero UART bytes, SysTick CSR @`0xE000E010` stays 0, `uwTick` stays 0, guest spins in `HAL_GetTick`/`delay()` |

## Real captured needles + hashes

F103C8 in `stm32f1-emu` (`chip:'stm32f103c8'`, flash `0x10000`, RAM `0x5000`,
320,000,000 instructions, ~9 s each run, firmware sha identical before/after):

| Firmware | sha256 | UART bytes | Captured serial |
|---|---|---|---|
| clang/LD candidate `app.elf` | `3e9bf7a0f717b1179d236722e9246d5df5f7c69d7a7258a846cf8b76df01836c` | 83 | `F1SWEEP_TICK boot`, `1`, `2`, `3`, `4` (CRLF) |
| GCC reference `sketch.ino.elf` | `f525d38613e4bc86619a8e77dc7ac4362ad52ec7c6895369f157e6d744569713` | 83 | byte-identical transcript |

Evidence: `evidence/f1-candidate-emu/{serial.txt,telemetry.json,needles.json}`,
`evidence/f1-reference-emu/…`. Driver: `stm32f1-run.mjs`.
**Needle honesty:** the exact fixture vocabulary has no `F1SWEEP_TICK`; STM32 blink's
only approved needle is `F4SWEEP_TICK`, which is correctly `false` here. The bytes
above are real execution evidence, **not** a formal L2 gate pass (§9.4 harness also absent).

F411RE in `stm32f4-emu` (`--chip stm32f411`):

| Firmware | sha256 | UART bytes |
|---|---|---|
| clang/LD candidate | `b97f6294e3f57acf80a22ab03349d6c8c1064ba1a5c798cab27d17e30303c0ba` | 0 |
| GCC reference | `6561d9c7427c949c6999ebb3944769c8ae6bacf90adca0916aca34467f3f4c21` | 0 |

Evidence: `evidence/f411-{candidate,reference}-f4emu/…`; driver `stm32f4-try.mjs`.
Control: owner's bare-metal `blinky_nucleo_f411.bin` prints `=== Blinky Nucleo-F411 ===`
+ `tick 0 LED=ON` on the same chip map, so the emulator transport works; the failure is
the F411 SVD map's missing SysTick model for Arduino-core firmware. A patched SVD
(`svd/stm32f411-systick.svd`, copying the F407 `STK` block) was tried with both npm and
repo-pinned engine bytes; CSR still reads 0 — the built WASM does not register the slot.

## QEMU (task 3, exact workaround cannot count as L2)

`qemu-system-arm` 10.1.5 has exactly four STM32 machines: `netduino2`,
`netduinoplus2`, `olimex-stm32-h405`, `stm32vldiscovery`. `-device help` has **no**
STM32 device; no F103C8/F411RE machine exists. Exact-FQBN ELFs print 0 bytes on all
closest machines with sha unchanged (fresh evidence in `evidence/f411-exact`,
`evidence/f1-exact`). The QEMU-adapted canary (`388d3dd2…`, WEAK `SystemClock_Config`
override to QEMU's fixed 168 MHz, F405 USART map) does print `F4SWEEP_TICK boot/1/2`
on `netduinoplus2` with unchanged sha — but it is **not** the exact FQBN artifact:
different ELF sha, different MCU (F405 vs F411RE), different flash/SRAM map and
different SYSCLK target (168 MHz vs 96 MHz HSE bypass). It cannot count as L2 for
`NUCLEO_F411RE` under §9.1/§9.3 (reference artifact must be the arduino-cli output for
the exact FQBN) or §9.4 (same frontend client path). Driver: `qemu/probe.mjs`.

## Renode / other emulators (tasks 1 & 4)

- Renode: **not installed, not installable offline**. `command -v renode{, -cli}` empty;
  `apt-cache policy`, cached `.deb`, `dpkg`, `dnf --cacheonly list`, pip cache, conda,
  snap/flatpak and filesystem search all empty. Only PlatformIO has a debug-config
  helper `platformio/debug/config/renode.py` (not the emulator).
- Other local emulator packages (path/name only): `stm32f1-emu` 3.3.0 (works, above),
  `stm32f4-emu` 1.6.0 (installed, insufficient for our F411 ELF), `unicorn` 2.1.4
  (CPU-only, no STM32 peripherals), QEMU source trees in `~/unicorn_exp`, `~/qemu-wasm-src`,
  `~/Downloads/stm32F4-emulator-master.zip` (F407 3D-printer emulator, source only,
  unbuilt), `~/Downloads/STM32-Bluepill-emu-master*.zip` (F1 source snapshots).
- Wokwi: no local CLI binary (`/tmp/opencode/wokwi-cli/wokwi-cli` gone); it needs a
  token (never requested) + network, and STM32 is blocked by transport 1006 in main `plan.md` §9.7.

## Tests

- `node --test eval/m0/stm32/runner-survey/test-runner-survey.mjs` → **9/9 pass** (new deterministic suite).
- `node --test eval/m0/stm32/byte-identical/test.mjs` → 7/7 pass;
  `node --test eval/host-reference/test-evidence.mjs` → 15/15 pass.
- Pre-existing `node --test eval/m0/stm32/qemu/test-qemu.mjs` → 4/5: test 4 fails because
  main's `eval/adapters/engine.mjs` has since become a real AVR/RP2040/ESP32 adapter
  (`ADAPTER_PRESENT=true`); it still throws `EngineUnavailable` for STM32, which the new
  suite asserts. My new suite does not depend on that stale stub assertion.

## Required to close F411RE honestly

A rebuilt F4 engine (or equivalent runner) that registers core SysTick/SCB/FPU slots for
the F411 SVD map and runs the **unmodified** `NUCLEO_F411RE` ELF to a matching
`F4SWEEP_TICK` transcript — or real hardware / a working Wokwi STM32 transport — plus
the §9.4 frontend compile-client harness before any L2/`ready` claim.
