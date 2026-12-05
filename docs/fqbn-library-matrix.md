# FQBN × 100-library matrix

Evaluation data, generated from **real artifacts in read-only main** (`data/top-100-libraries*.json`,
`dist/packs`, `eval/m0`, `docs`). No network, no runtime server, no browser execution, no L2 or
`ready` claim. Regenerate with `node packs/build-fqbn-libraries.mjs`; verify with
`node packs/test-fqbn-libraries.mjs` → `eval/fqbn-libraries-test.json`.

## Rule: 100 rows, every time

- `data/fqbns.json` lists **14 FQBNs** — every board family/option supported by the project.
- Each `data/fqbns/<slug>/libraries.json` has **exactly 100 rows**, using the canonical
  `data/top-100-libraries.json` names **in the same order**. Ranks 1–50 are the old top-50 list.
- The first 14 FQBN rows are not padded: an absent pack is reported as an honest status, never
  as a fabricated pack, and never as a missing row.
- The four ESP32 manifests additionally carry an optional `extensions` array (ranks 101–102:
  NimBLE-Arduino and ESP32 HID Keyboard). It is real packed data kept **outside** `rows`, so
  `count`/`counts` and every 100-row invariant below are unchanged; see
  `packs/esp32-extensions.mjs --check`.

## Status vocabulary

| Status | Meaning |
|---|---|
| `packed` | A real `pack.tar.br` exists for this **name/version/FQBN/flagsHash**. The test re-opens it, recomputes `bytes`/`sha256`, and reads its embedded `meta.json`/`plan.json`; all must agree with the row. |
| `installable-not-packed` | The library is installed or resolvable from the Library Manager index, but **no verified pack exists for this FQBN's flags**. A pack built for a different board (e.g. Uno, Pico) is explicitly *not* claimed here. No sha256/bytes are invented. |
| `not-applicable-to-family` | The library does not apply to this chip family (wrong architecture, radio/peripheral absent, exact name not available). This is a deliberate, named status — **not a missing row and not a failure**. Every manifest still has 100 rows. |

## Matrix

`not-packed` below is `installable-not-packed`. Core `flagsHash` is read from the real core pack
itself; `— (no core pack)` means exactly that, with the reason below.

| FQBN | Rows | packed | not-packed | not-applicable | Core flagsHash | Notes |
|---|---:|---:|---:|---:|---|---|
| `arduino:avr:uno` | 100 | 41 | 50 | 9 | `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03` | Only AVR board with library packs; all 41 pack metas say `arduino:avr:uno`. Core pack 950,205 B. |
| `arduino:avr:nano:cpu=atmega328old` | 100 | 0 | 91 | 9 | `7ea73029e8b29ab6a38e3c0608f7a51585aad666e8c7c371c792ec30724510e8` | Real core pack (951,384 B); no library pack with this flagsHash — Uno packs are not reused. |
| `arduino:avr:mega:cpu=atmega2560` | 100 | 0 | 91 | 9 | `1f9bcfad6ab7c543a0926243b096e95e7530884d7dde172ecf13834564d47110` | Real core pack (960,675 B); no library pack with this flagsHash. |
| `arduino:avr:leonardo` | 100 | 0 | 91 | 9 | `5556439be5b84f94857f6704d230021112903aea80b952d995288f21f0bdb284` | Real core pack (968,415 B); no library pack with this flagsHash. |
| `rp2040:rp2040:rpipico` | 100 | 5 | 72 | 23 | `608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035` | Stepper, SD, Adafruit GFX Library, Adafruit BusIO, OneWire have real verified packs. |
| `rp2040:rp2040:rpipicow` | 100 | 0 | 77 | 23 | `eda4c5910afee1ddd1bd2058b213206f681b70f4b0f556cd8531c0ef140bfba7` | Real core pack; no library packs for Pico W flags. |
| `rp2040:rp2040:rpipico2` (ARM) | 100 | 0 | 77 | 23 | `b29d72771a850c510c1e3f9bd81ddce25322c1b6bb5a1254ce60bcdde0ed25e5` | Real core pack (`thumbv8m-none-eabi`); no library packs for its flags. |
| `rp2040:rp2040:rpipico2:arch=riscv` | 100 | 0 | 77 | 23 | — (no core pack) | Firmware-supported, **simulator-limited**: real RISC-V ELF/UF2 compile (`docs/pico2-wokwi.md`), but no core pack was built and Wokwi simulates only ARM Cortex-M33. No L2/ready claim. |
| `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | 100 | 0 | 82 | 18 | `5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377` | Real core pack (3,373,789 B); the 18 GCC-built STM32 library packs were built for `Nucleo_64`, not for these flags. |
| `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | 100 | 18 | 64 | 18 | — (no core pack) | 18 real GCC-built library packs for this exact FQBN carry their own flagsHash `7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7`; no browser core pack exists to link them. |
| `esp32:esp32:esp32` | 100 | 0 | 83 | 17 | `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2` | Canonical core pack selected per `docs/esp32-pack.md`; no ESP32 library pack exists in main. |
| `esp32:esp32:esp32s3` | 100 | 0 | 83 | 17 | `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2` | Core pack only; no library packs. |
| `esp32:esp32:esp32c3` | 100 | 0 | 83 | 17 | `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2` | Core pack only; no library packs. |
| `esp32:esp32:esp32c6` | 100 | 0 | 83 | 17 | `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2` | Core pack only; no library packs. |

**Totals:** 14 FQBNs × 100 rows = **1,400 rows**; **64 `packed`** rows (41 Uno + 5 Pico + 18
Nucleo F411RE), all verified against real files on disk.

## Why some boards have 0 packed rows

A library pack's `meta.json` records the exact FQBN and ABI flags it was built with. Linking a pack
built with another board's flags is unsafe, so a pack is attributed only to the FQBN named in the
pack. The collected artifacts contain packs for only three FQBNs (`arduino:avr:uno`,
`rp2040:rp2040:rpipico`, `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE`). Every other
board keeps its 100 honest rows, with the pack mismatch explained in each row's `reason`.

## Browser behaviour

These manifests are **evaluation/registry data**, not a download queue. The browser downloads only
the packs selected for the board the user picks and the libraries actually used by that sketch —
not all 100 rows, and not packs belonging to other FQBNs. A board with `packed: 0` simply has no
prebuilt library packs to select; nothing is silently substituted, and no compile result is faked.

## Verified evidence

`eval/fqbn-libraries-test.json` records the run of `packs/test-fqbn-libraries.mjs`: 14 FQBNs,
exactly 100 rows each, canonical order, no duplicates, first 50 = old top-50, every packed row's
`bytes`/`sha256`/`flagsHash` matched a real pack (including the pack's embedded meta/plan), and no
row claiming L2 or ready.
