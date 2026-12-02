# Pico 2 Wokwi L2 evidence (ARM + RISC-V)

Scope: **L2 simulator execution evidence only**. Nothing here is L3 (physical hardware), and no board is marked ready. Generated 2026-11-28 UTC in worktree `pico2-wokwi` (branch `m0/pico2-wokwi-r1`). No commits were made.

Tooling: Wokwi CLI `0.29.1 (0aa185144b92)`, Simulation API `1.0.0-20261126-gb061761c`; `arduino-cli 1.5.1 (01f3d4f2b)` with `rp2040:rp2040@6.0.0`. The Wokwi CLI token was passed only as an environment variable to the CLI invocations; it is not stored in any file in this worktree.

## Per-variant result

| Variant | FQBN | Wokwi board part type | Firmware bytes | Firmware SHA-256 (before → after) | Needle `M0-HIGH`/`M0-LOW` | CLI exit | L2 result | Blocker |
|---|---|---|---:|---|---|---|---|---|
| ARM (Cortex-M33) | `rp2040:rp2040:rpipico2` (default `arch=arm`) | `board-pi-pico-2` | 2,443,504 (`firmware.elf`) | `abeaec0afeba8ceda2bbdb69a35ba4a4a76ebdabdf244604859d5596f6c2181a` → same | present: 59 × `M0-HIGH`, 60 × `M0-LOW` | `42` (CLI timeout after 30000 ms; sketch loops forever) | **PASS** (needle in serial log; firmware unchanged) | none |
| RISC-V (Hazard3) | `rp2040:rp2040:rpipico2:arch=riscv` | `board-pi-pico-2` (only Pico 2 part; no RISC-V part/attribute exists) | 1,744,124 (`firmware.elf`), 183,808 (`firmware.uf2`) | ELF `f11e54b7e738959283eabcd7948d2a8144bc801642ca3f585d9787607182a927` → same; UF2 `4de251413f2baa01b295b405811e2e72a35174acedba7b8a8fe64fdb40cacd16` → same | absent: 0 × `M0-HIGH`, 0 × `M0-LOW` (0-byte serial log) | `143` (initial harness SIGTERM), `124` (bounded shell `timeout 60s`) | **FAIL** | Wokwi's RP2350 emulator runs only the ARM Cortex-M33 configuration; the Hazard3 RISC-V cores are not simulated. No Wokwi board type or diagram attribute selects RISC-V. RISC-V ELF/UF2 images start the simulation but produce no serial output and hang until the CLI is terminated. |

Exit `42` on the ARM row is the CLI's normal `--timeout 30000` result for this never-ending blink sketch, not a failure: the needle is present and the firmware hash is unchanged.

## ARM run

Project: `eval/wokwi/pico2-arm/` (`diagram.json`, `wokwi.toml`, `firmware.elf` copied from read-only main `eval/m0/rp2040/boards/pico2/candidate/app.elf`).

- `wokwi-cli lint eval/wokwi/pico2-arm` → exit 0, `✓ No issues found`.
- `wokwi-cli <dir> --timeout 30000 --serial-log-file <dir>/serial.txt` → exit 42, serial log 1,011 bytes; `M0-HIGH` ×59, `M0-LOW` ×60.
- Firmware SHA-256 before/after identical; evidence: `wokwi-run.log`, `serial.txt`.

## RISC-V compile + run

The FQBN is real and the firmware is genuinely RISC-V — this is not a failed build:

- `arduino-cli board details -b rp2040:rp2040:rpipico2:arch=riscv` reports board `Raspberry Pi Pico 2`, platform `rp2040:rp2040@6.0.0`, option `CPU Architecture` with `RISC-V` = `arch=riscv`, and tool `rp2040:pqt-gcc-riscv 5.0.0-9576866` (installed).
- `boards.txt` sets `build.chip=rp2350-riscv`, `build.toolchain=riscv32-unknown-elf`, `-march=rv32imac_zicsr_zifencei_zba_zbb_zbs_zbkb -mabi=ilp32`, `build.uf2family=--family rp2350-riscv`.
- `arduino-cli compile -b rp2040:rp2040:rpipico2:arch=riscv --build-path build sketch/sketch` → exit 0 (`compile.log`). Same canary source as the ARM candidate (`sketch/sketch/sketch.ino`), with `M0-HIGH`/`M0-LOW` strings confirmed in the ELF.
- `file build/sketch.ino.elf` → `ELF 32-bit LSB executable, UCB RISC-V, RVC, soft-float ABI, ... statically linked`.
- Build outputs copied to `eval/wokwi/pico2-riscv/firmware.elf` and `firmware.uf2`; `wokwi-cli lint eval/wokwi/pico2-riscv` → exit 0.

Run attempts (all token passed via environment only; none of these commands' output contains the token):

| Attempt | Project / firmware | Lint | CLI result | Serial |
|---|---|---|---|---|
| Baseline ELF | `eval/wokwi/pico2-riscv/`, `firmware.elf` | exit 0 | connected, `Starting simulation...`, then no progress; harness SIGTERM (exit 143); bounded rerun `timeout 60s` → exit 124 with `SIGTERM: stopping the simulation` | 0 bytes, no needle (`serial.txt`, `serial-timeout60.txt`) |
| UF2 instead of ELF | `eval/wokwi/pico2-riscv-uf2/`, `firmware.uf2` | exit 0 | exit 124 after 60 s; same log lines | 0 bytes, no needle |
| Attribute probe `{"arch": "riscv"}` on `board-pi-pico-2` | `eval/wokwi/pico2-riscv-attr/`, same RISC-V ELF | exit 0 (lint does not validate firmware architecture) | exit 124 after 45 s; same log lines | 0 bytes, no needle |

Exact repeated CLI log body for every RISC-V attempt:

```
Wokwi CLI v0.29.1 (0aa185144b92)
Connected to Wokwi Simulation API 1.0.0-20261126-gb061761c
Starting simulation...

SIGTERM: stopping the simulation
```

## Why RISC-V cannot pass in Wokwi

- Official part reference: <https://docs.wokwi.com/parts/board-pi-pico-2> — "The RP2350 is simulated with Wokwi's RP2350 emulator, which runs the ARM (Cortex-M33) configuration of the chip"; processor core row: "One Cortex-M33 core is simulated; the second core and the Hazard3 RISC-V cores are not".
- Supported-hardware list: <https://docs.wokwi.com/getting-started/supported-hardware> — RP2350 Pico 2 / Pico 2 W are listed as ARM Cortex-M33 boards; RISC-V is listed for ESP32-C3/C5/C6/C61/H2/P4/S31, not RP2350.
- Upstream board definition <https://raw.githubusercontent.com/wokwi/wokwi-boards/main/boards/pi-pico-2/board.json> declares `"mcu": "rp2350"`, `"fqbn": "rp2040:rp2040:rpipico2"`, and no architecture attribute. `board-pi-pico-2w` is the same board family (wireless variant), not a RISC-V option.
- Empirical result above: lint accepts a RISC-V image and even an `arch` attribute, but the server never emits serial data; the simulator hangs. No Wokwi project can therefore demonstrate the `M0-HIGH`/`M0-LOW` canary on RP2350 RISC-V. This row is recorded as a fail with blocker, not as a pass and not as an ARM substitution.

## Evidence files

- `eval/wokwi/pico2-arm/`: `diagram.json`, `wokwi.toml`, `firmware.elf`, `serial.txt`, `wokwi-run.log`.
- `eval/wokwi/pico2-riscv/`: `diagram.json`, `wokwi.toml`, `firmware.elf`, `firmware.uf2`, `sketch/sketch/sketch.ino`, `compile.log`, `build/`, `serial.txt`, `serial-timeout60.txt`, `wokwi-run.log`, `wokwi-run-timeout60.log`.
- `eval/wokwi/pico2-riscv-uf2/` and `eval/wokwi/pico2-riscv-attr/`: attribute/format probes with their own serial logs.
- No L3 run, no ready marker, no fake pass.
