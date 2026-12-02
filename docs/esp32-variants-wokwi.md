# ESP32 variant L2 tests in Wokwi (C3, S3, C6, P4)

Scope: L2 execution evidence only. Wokwi is a simulator, so **no L3 / physical-hardware claim** is made here. This document records no ready change and no fabricated pass.

Date: 2026-11-28. Wokwi CLI: `0.29.1 (0aa185144b92)`. Canary needle: `M0_ESP32_CANARY` (from main `eval/m0/esp32/sketch/sketch.ino`). The Wokwi CLI token was supplied per-run through the `WOKWI_CLI_TOKEN` environment variable only; it is not stored in this worktree, in logs, or in this document.

## Method

- One project per board under `eval/wokwi/esp32-<variant>/`, each with `diagram.json`, `wokwi.toml`, the canary firmware (`sketch.ino.bin` + `sketch.ino.elf`), plus `sketch.ino.merged.bin` for the firmware-variant experiments.
- C3/S3/C6 firmware is the real reference firmware copied unchanged from main `eval/m0/esp32/build/{c3,s3,c6}/` (built for FQBNs `esp32:esp32:esp32c3`, `esp32:esp32:esp32s3`, `esp32:esp32:esp32c6` with `esp32:esp32@3.3.10`).
- P4: `arduino-cli 1.5.1` with `esp32:esp32@3.3.10` **does** have an ESP32-P4 FQBN (`esp32:esp32:esp32p4`, board list also shows `esp32p4_core_board`, `dfrobot_firebeetle2_esp32p4`, etc.). The M0 canary was compiled with `arduino-cli compile -b esp32:esp32:esp32p4`; the resulting firmware is at `eval/wokwi/esp32-p4/`. No P4 firmware blocker.
- Each project was linted: `wokwi-cli lint <dir>` → exit 0 for all four. The only diagnostic is the expected info `[unsupported-part] ... uses undocumented type ...` (these board types are internal/undocumented in Wokwi but are listed in the CLI's own board table and in the Wokwi ESP32 guide; bogus part types produce an `[unknown-part-type]` or `[redundant-parts]` diagnostic instead).
- Each run: `WOKWI_CLI_TOKEN=<token> wokwi-cli <dir> --timeout 30000 --serial-log-file <dir>/serial.txt > <dir>/wokwi-run.log 2>&1`. `--expect-text` was deliberately not used, so a passing run exits 42 ("simulation did not finish in 30000ms") by design; the pass criterion is the needle in `serial.txt`. Firmware sha256 was measured immediately before and after each run; it was unchanged in every case.
- Machine-readable evidence: `eval/wokwi/esp32-variants-results.json`; reproduction helper: `eval/wokwi/run-variants.sh` (reads the token from the environment; no token literal).

## Per-board results

| Board | Board part type (lint) | Firmware used | Bytes | sha256 (before = after) | Needle count | L2 result | Blocker |
|---|---|---|---:|---|---:|---|---|
| C3 | `board-esp32-c3-devkitm-1` | `sketch.ino.bin` (ELF also loaded) | 298880 | `0d7edbce62147b1f14a24f5533971bc4472640ed5e789d96dc0c2518696136d6` | 27 | **PASS** | none |
| S3 | `board-esp32-s3-devkitc-1` | `sketch.ino.bin` (ELF also loaded) | 313856 | `f228cd9c6a362ec39b34b6e40abd7a52fa8468305d44a7ec8a59794f050d0688` | 28 | **PASS** | none after diagram wiring fix (see below) |
| C6 | `board-esp32-c6-devkitc-1` | `sketch.ino.bin` (ELF also loaded) | 276272 | `894378ccfbee2e763774b196b37b25d30aab66d4fe31aedb06a39f8ac5a5f49b` | 27 | **PASS** | none |
| P4 | `board-esp32-p4-preview`, attrs `chipRevision="1.0"` | `sketch.ino.bin` (ELF also loaded) | 313984 | `6e297d095d6d2f50b03a01597e009de21a018cd99704d40de922ef1d4281ecab` | 27 | **PASS** | none after chip-revision fix (see below) |

All four simulator runs exited 42 because the canary loops forever; that is expected, not a failure. All four `serial.txt` files contain repeated `M0_ESP32_CANARY` lines and the boot ROM banner for the corresponding chip.

## Exact failures encountered and resolved

- **S3: no serial output at all** with the default part-only diagram, with `sketch.ino.bin`, `sketch.ino.merged.bin`, or the ELF as firmware, and on the other S3 board part types tried (`board-esp32-s3-box`, `board-esp32-s3-box-3`, `board-esp32-s31-function-coreboard-1`). Cause: the CLI's `createDiagram` wiring is required: the monitor is not wired automatically for this board. Fix: add `["esp:TX", "$serialMonitor:RX", ""]` and `["esp:RX", "$serialMonitor:TX", ""]` to `connections` (the `serialInterface: "USB_SERIAL_JTAG"` attribute alone produced no needle). With that wiring the needle appears (28 lines). Diagnostic logs are in `eval/wokwi/esp32-s3/attempts/`.
- **P4: ROM banner but no application output** with either `board-esp32-p4-preview` (default `chipRevision="3.1"`) or `board-esp32-p4-function-ev` (UART pins 37/38), using `sketch.ino.bin`, `sketch.ino.merged.bin`, or the ELF as firmware. The simulator executed instructions (coverage run: ~480M instructions) but never entered the sketch loop; an LED probe on GPIO2 stayed dark. Cause: chip-revision mismatch — Wokwi's P4 default 3.1 is incompatible with this firmware (ROM log `esp32p4-eco5-20250430` versus simulated `eco2` for rev 1.0). Fix: set `attrs.chipRevision = "1.0"` on `board-esp32-p4-preview` and wire `esp:TX`/`esp:RX` to the serial monitor. Needle then appears (27 lines). Diagnostic logs, coverage files and LED screenshots are in `eval/wokwi/esp32-p4/attempts/`.
- Firmware variant check: for C3, S3 and C6 and P4, `sketch.ino.bin` + `sketch.ino.elf` (as used by the classic ESP32 project) works. `sketch.ino.merged.bin` and ELF-as-firmware also load and boot on C3/C6/P4 where tested, but neither fixed the S3 wiring issue or the P4 chip-revision issue. No fabricated firmware was used.

## Interpretation

These are **L2 simulator execution results**: the reference/canary machine code boots and emits the canary on the simulated UART for all four variants. This is not evidence of execution on physical ESP32-C3/S3/C6/P4 hardware (L3), and it does not imply the compiler work is ready.
