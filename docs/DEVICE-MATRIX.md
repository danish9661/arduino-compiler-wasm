# Device matrix — what is actually measured

Every number in this file is read from the cited evidence file. Anything not in a table is
**not** claimed. There is **no hardware L3** and **no `ready` board** here; all L2 rows are
simulator evidence.

## 1. FQBN registry (70 boards)

Source: `data/fqbns.json` (`fqbnCount: 70`, `canonicalLibraryCount: 100`,
`totalLibraryRows: 7000`, `totalPackedRows: 4860`, `totalExtensionRows: 570`, `libraries/index.json`: `5,342` packed entries).
Each FQBN has a 100-row canonical library manifest (`rows`); the "packed" column counts
canonical rows with a real hash-pinned library pack. Family- and board-specific core-bundled
libraries (plus ESP32 `NimBLE-Arduino` and `ESP32 HID Keyboard` on the four cb661e boards;
ESP32-H2/P4 carry no extension rows) live in each board's
`extensions` array outside `rows`, so the canonical 100-row counts stay exact.

| # | FQBN | Family / board | Core version | Core pack bytes | Library rows (packed / installable / n-a) | Extensions (packed / total) |
|---:|---|---|---|---:|---|---|
| 1 | `arduino:avr:uno` | avr / uno | 1.8.8 | 950,205 | 80 / 11 / 9 | — |
| 2 | `arduino:avr:nano:cpu=atmega328old` | avr / nano (ATmega328 old bootloader) | 1.8.8 | 951,384 | 80 / 11 / 9 | — |
| 3 | `arduino:avr:mega:cpu=atmega2560` | avr / mega (ATmega2560) | 1.8.8 | 960,675 | 82 / 9 / 9 | — |
| 4 | `arduino:avr:leonardo` | avr / leonardo | 1.8.8 | 968,415 | 81 / 10 / 9 | — |
| 5 | `rp2040:rp2040:rpipico` | rp2040 / Raspberry Pi Pico | 6.0.0 | 2,426,725 | 67 / 9 / 24 | 51 / 69 |
| 6 | `rp2040:rp2040:rpipicow` | rp2040 / Raspberry Pi Pico W | 6.0.0 | 3,905,917 | 66 / 10 / 24 | 65 / 69 |
| 7 | `rp2040:rp2040:rpipico2` | rp2040 / Raspberry Pi Pico 2 (ARM) | 6.0.0 | 2,626,740 | 67 / 9 / 24 | 51 / 69 |
| 8 | `rp2040:rp2040:rpipico2w` | rp2040 / Raspberry Pi Pico 2W | 6.0.0 | 4,094,885 | 64 / 12 / 24 | 65 / 69 |
| 9 | `rp2040:rp2040:rpipico2:arch=riscv` | rp2040 / Raspberry Pi Pico 2 (RISC-V Hazard3) | 6.0.0 | 48,806,932 | 62 / 14 / 24 | 59 / 76 |
| 10 | `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | stm32 / Blue Pill F103C8 (GenF1) | 2.12.0 | 3,373,834 | 66 / 16 / 18 | 6 / 9 |
| 11 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | stm32 / NUCLEO_F411RE (Nucleo_64) | 2.12.0 | 5,175,892 | 66 / 16 / 18 | 6 / 9 |
| 12 | `STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG` | stm32 / DISCO_F407VG (Disco) | 2.12.0 | 5,201,346 | 63 / 19 / 18 | — |
| 13 | `esp32:esp32:esp32` | esp32 / ESP32 (Xtensa) | 3.3.10 | 32,519,944 | 73 / 9 / 18 | 37 / 39 |
| 14 | `esp32:esp32:esp32s3` | esp32 / ESP32-S3 (Xtensa) | 3.3.10 | 41,096,165 | 73 / 9 / 18 | 36 / 39 |
| 15 | `esp32:esp32:esp32c3` | esp32 / ESP32-C3 (RISC-V) | 3.3.10 | 40,508,185 | 73 / 9 / 18 | 36 / 39 |
| 16 | `esp32:esp32:esp32c6` | esp32 / ESP32-C6 (RISC-V) | 3.3.10 | 43,264,720 | 70 / 12 / 18 | 36 / 39 |
| 17 | `arduino:renesas_uno:minima` | renesas / MINIMA (Uno R4 Minima) | 1.6.0 | 5,691,913 | 69 / 31 / 0 | 17 / 22 |
| 18 | `arduino:renesas_uno:unor4wifi` | renesas / UNOWIFIR4 (Uno R4 WiFi) | 1.6.0 | 5,671,580 | 70 / 30 / 0 | 21 / 22 |
| 19 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI` | stm32 / NUCLEO_F429ZI (Nucleo_144) | 2.12.0 | 5,203,310 | 70 / 30 / 0 | — |
| 20 | `STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE` | stm32 / BLACKPILL_F401CE (GenF4) | 2.12.0 | 2,946,017 | 70 / 30 / 0 | — |
| 21 | `STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE` | stm32 / BLACKPILL_F411CE (GenF4) | 2.12.0 | 2,944,955 | 70 / 30 / 0 | — |
| 22 | `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX` | stm32 / GENERIC_F407VETX (GenF4) | 2.12.0 | 2,967,187 | 70 / 30 / 0 | — |
| 23 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE` | stm32 / NUCLEO_F401RE (Nucleo_64) | 2.12.0 | 5,183,569 | 70 / 30 / 0 | — |
| 24 | `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX` | stm32 / GENERIC_F401RETX (GenF4) | 2.12.0 | 2,954,042 | 70 / 30 / 0 | — |
| 25 | `STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC` | stm32 / BLACKPILL_F401CC (GenF4) | 2.12.0 | 2,946,084 | 70 / 30 / 0 | — |
| 26 | `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX` | stm32 / GENERIC_F411RETX (GenF4) | 2.12.0 | 2,954,011 | 70 / 30 / 0 | — |
| 27 | `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX` | stm32 / GENERIC_F407VGTX (GenF4) | 2.12.0 | 2,968,273 | 70 / 30 / 0 | — |
| 28 | `STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE` | stm32 / BLACK_F407VE (GenF4) | 2.12.0 | 2,964,431 | 70 / 30 / 0 | — |
| 29 | `STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI` | stm32 / DISCO_F429ZI (Disco) | 2.12.0 | 2,968,184 | 70 / 30 / 0 | — |
| 30 | `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX` | stm32 / GENERIC_F429ZITX (GenF4) | 2.12.0 | 2,968,608 | 70 / 30 / 0 | — |
| 31 | `STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX` | stm32 / GENERIC_WB55CEUX (GenWB) | 2.12.0 | 2,765,047 | 69 / 31 / 0 | — |
| 32 | `STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX` | stm32 / GENERIC_WB55CCUX (GenWB) | 2.12.0 | 2,766,331 | 69 / 31 / 0 | — |
| 33 | `STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX` | stm32 / GENERIC_G474RETX (GenG4) | 2.12.0 | 2,955,280 | 69 / 31 / 0 | — |
| 34 | `STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE` | stm32 / WEACT_G474CE (GenG4) | 2.12.0 | 2,953,872 | 69 / 31 / 0 | — |
| 35 | `STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX` | stm32 / GENERIC_L476RGTX (GenL4) | 2.12.0 | 3,104,539 | 69 / 31 / 0 | — |
| 36 | `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB` | stm32 / BLUEPILL_F103CB (GenF1) | 2.12.0 | 2,602,490 | 70 / 30 / 0 | — |
| 37 | `STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB` | stm32 / BLACKPILL_F103CB (GenF1) | 2.12.0 | 2,602,466 | 70 / 30 / 0 | — |
| 38 | `STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX` | stm32 / GENERIC_F103CBTX (GenF1) | 2.12.0 | 2,603,165 | 70 / 30 / 0 | — |
| 39 | `STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC` | stm32 / BLACKPILL_F303CC (GenF3) | 2.12.0 | 2,811,047 | 70 / 30 / 0 | — |
| 40 | `STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX` | stm32 / GENERIC_F303CCTX (GenF3) | 2.12.0 | 2,811,470 | 70 / 30 / 0 | — |
| 41 | `STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC` | stm32 / DISCO_F303VC (Disco) | 2.12.0 | 2,810,559 | 70 / 30 / 0 | — |
| 42 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2` | stm32 / NUCLEO_H743ZI2 (Nucleo_144) | 2.12.0 | 3,472,156 | 69 / 31 / 0 | — |
| 43 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI` | stm32 / NUCLEO_H743ZI (Nucleo_144) | 2.12.0 | 3,471,497 | 69 / 31 / 0 | — |
| 44 | `STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX` | stm32 / GENERIC_H745ZITX (GenH7) | 2.12.0 | 3,470,883 | 69 / 31 / 0 | — |
| 45 | `STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX` | stm32 / GENERIC_H745ZGTX (GenH7) | 2.12.0 | 3,471,362 | 69 / 31 / 0 | — |
| 46 | `STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX` | stm32 / GENERIC_F207VGTX (GenF2) | 2.12.0 | 2,631,699 | 70 / 30 / 0 | — |
| 47 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI` | stm32 / NUCLEO_F767ZI (Nucleo_144) | 2.12.0 | 2,946,007 | 70 / 30 / 0 | — |
| 48 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH` | stm32 / NUCLEO_F413ZH (Nucleo_144) | 2.12.0 | 2,967,362 | 70 / 30 / 0 | — |
| 49 | `STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC` | stm32 / NUCLEO_L432KC (Nucleo_32) | 2.12.0 | 3,091,345 | 69 / 31 / 0 | — |
| 50 | `STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB` | stm32 / NUCLEO_G431KB (Nucleo_32) | 2.12.0 | 2,947,875 | 69 / 31 / 0 | — |
| 51 | `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX` | stm32 / GENERIC_F405RGTX (GenF4) | 2.12.0 | 2,958,894 | 70 / 30 / 0 | — |
| 52 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE` | stm32 / NUCLEO_WB09KE (Nucleo_64) | 2.12.0 | 2,579,538 | 69 / 31 / 0 | — |
| 53 | `STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX` | stm32 / GENERIC_WB05KZVX (GenWB0) | 2.12.0 | 2,579,910 | 69 / 31 / 0 | — |
| 54 | `STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX` | stm32 / GENERIC_G491RETX (GenG4) | 2.12.0 | 2,951,942 | 69 / 31 / 0 | — |
| 55 | `STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX` | stm32 / GENERIC_G431KBTX (GenG4) | 2.12.0 | 2,948,170 | 69 / 31 / 0 | — |
| 56 | `STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX` | stm32 / GENERIC_F765IITX (GenF7) | 2.12.0 | 2,945,642 | 70 / 30 / 0 | — |
| 57 | `STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX` | stm32 / GENERIC_H742IITX (GenH7) | 2.12.0 | 3,473,421 | 64 / 36 / 0 | — |
| 58 | `STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX` | stm32 / WeActMiniH750VBTX (GenH7) | 2.12.0 | 3,465,386 | 64 / 36 / 0 | — |
| 59 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q` | stm32 / NUCLEO_U575ZI_Q (Nucleo_144) | 2.12.0 | 3,384,812 | 67 / 33 / 0 | — |
| 60 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI` | stm32 / NUCLEO_H563ZI (Nucleo_144) | 2.12.0 | 3,315,294 | 66 / 34 / 0 | — |
| 61 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q` | stm32 / NUCLEO_L552ZE_Q (Nucleo_144) | 2.12.0 | 2,975,451 | 67 / 33 / 0 | — |
| 62 | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG` | stm32 / NUCLEO_F756ZG (Nucleo_144) | 2.12.0 | 2,946,539 | 68 / 32 / 0 | — |
| 63 | `STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX` | stm32 / GENERIC_F042F6PX (GenF0) | 2.12.0 | 2,605,235 | 68 / 32 / 0 | — |
| 64 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB` | stm32 / NUCLEO_F072RB (Nucleo_64) | 2.12.0 | 2,609,031 | 68 / 32 / 0 | — |
| 65 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB` | stm32 / NUCLEO_G071RB (Nucleo_64) | 2.12.0 | 2,751,427 | 67 / 33 / 0 | — |
| 66 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8` | stm32 / NUCLEO_F030R8 (Nucleo_64) | 2.12.0 | 2,602,463 | 68 / 32 / 0 | — |
| 67 | `esp32:esp32:esp32h2` | esp32 / ESP32H2 (RISC-V) | 3.3.10 | 40,611,842 | 68 / 15 / 17 | — |
| 68 | `esp32:esp32:esp32p4` | esp32 / ESP32P4 (RISC-V) | 3.3.10 | 46,277,068 | 68 / 15 / 17 | — |
| 69 | `esp32:esp32:esp32c5` | esp32 / ESP32C5 (RISC-V) | 3.3.10 | 44,011,408 | 71 / 12 / 17 | — |
| 70 | `esp32:esp32:esp32s31` | esp32 / ESP32S31 (RISC-V) | 4.0.0 | 57,368,213 | 69 / 14 / 17 | — |
| | | | | | **70 × 100 =** | **7,000 canonical rows** | **570 extension rows (5,342 total packed)** |

## 2. Cross-board browser firmware matrix — 39/40

Source: `eval/m0/browser-matrix.json` (generated `2026-12-02T13:22:31.198Z`,
`base: http://127.0.0.1:8791/`, `results.length: 40`, `ok: 39`). Eight boards × five sketch
types. This is **build evidence only**: every cell's `targetNote` says *"compile artifact
only — no engine run, no L2, no ready claim."*

| Board label | FQBN | blink | serial-math | wire-only | multifile | ssd1306 |
|---|---|:-:|:-:|:-:|:-:|:-:|
| pico1 | `rp2040:rp2040:rpipico` | ok | ok | ok | ok | ok |
| pico2 | `rp2040:rp2040:rpipico2` | ok | ok | ok | ok | ok |
| f411 | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | ok | ok | ok | ok | ok |
| f1 | `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | ok | ok | ok | ok | ok |
| esp32 | `esp32:esp32:esp32` | ok | ok | ok | ok | **fail** |
| c3 | `esp32:esp32:esp32c3` | ok | ok | ok | ok | ok |
| s3 | `esp32:esp32:esp32s3` | ok | ok | ok | ok | ok |
| c6 | `esp32:esp32:esp32c6` | ok | ok | ok | ok | ok |

Totals: **39 results `ok: true`, 1 failure, 8 boards, 5 cases**. Each result records the
ELF bytes and SHA-256; ESP32-family cells also record a 4,194,304-byte `merged` image. No
cell declares a simulator verdict. The S3/C6 cells additionally note that no board-specific
`lld` overlay was built and that a link failure would be reported with exact stderr, never
hidden.

The one failure is the ESP32 classic (`esp32:esp32:esp32`) `ssd1306` case. `ld.lld`
reports `section '.init_array' will not fit in region 'rtc_slow_reserved_seg': overflowed
by 4 bytes`. The cell keeps that exact stderr and produces no artifact; it is a known,
unresolved 4-byte region overflow, not a silent pass. All other 39 cells build.

## 3. L2 matrix — 5 boards (simulator only)

Source: `eval/m0/l2-matrix.json` (5 rows, all `pass`) and the five reports in
`eval/report/{avr/uno,rp2040/pico,rp2040/pico2,esp32/c3,esp32/c6}/*.json`. The harness
compiles a canary with both `arduino-cli` (reference) and the real browser UI (candidate),
downloads the app's artifact, and requires captured serial + needles + `serialMatch: true`.

| Board | FQBN | Matrix status | Needle | `serialMatch` | Verdict / level | Report |
|---|---|---|---|:-:|---|---|
| uno | `arduino:avr:uno` | ok · 19468 B | `AVR-M0-CANARY` | true | `pass` / L2 | `eval/report/avr/uno.json` |
| pico | `rp2040:rp2040:rpipico` | ok · 2457976 B | `PICOSWEEP_TICK` | true | `pass` / L2 | `eval/report/rp2040/pico.json` |
| pico2 | `rp2040:rp2040:rpipico2` | ok · 2374608 B | `PICOSWEEP_TICK` | true | `pass` / L2 | `eval/report/rp2040/pico2.json` |
| c3 | `esp32:esp32:esp32c3` | ok · 10340716 B | `M0_ESP32_CANARY` | true | `pass` / L2 | `eval/report/esp32/c3.json` |
| c6 | `esp32:esp32:esp32c6` | ok · 10559220 B | `M0_ESP32_CANARY` | true | `pass` / L2 | `eval/report/esp32/c6.json` |

Notes from the reports: `uno` used *"browser clang.wasm/lld + avr8js"*; the other four used
*"browser clang.wasm/lld"*. For c3/c6 the text/RAM deltas are `null` (no size telemetry in
that runner) but the serial transcript and needle matched. All five reports include
`"blocked": false`, `"level": "L2"` and the note *"L2 pass from captured
serial/telemetry/needles"*. This is **simulator execution, not L3 physical hardware**.

Additional simulator evidence (not part of the 5-row automated matrix): `eval/wokwi/L2-REPORT.md`
records Wokwi L2 for avr, rp2040 and esp32 reference firmware, and
`docs/esp32-variants-wokwi.md` records C3/S3/C6/P4 Wokwi L2 on **reference** firmware. The
Wokwi report states: *"Wokwi is a simulator. This is L2 execution evidence only, not
physical-hardware L3."*

## 4. Blockers — why the other boards have no L2 claim

### STM32 F1 and F411 — exact-FQBN firmware cannot run on installed QEMU

Source: `eval/m0/stm32/qemu/blocker.json`, banner: *"BLOCKER EVIDENCE — exact FQBN firmware
cannot run on installed QEMU; NO L2, NO L3, NO ready"*. Runner: `/usr/bin/qemu-system-arm`
10.1.5. The only STM32 machines available are `netduino2` (Cortex-M3 / STM32F205),
`netduinoplus2` (Cortex-M4F / STM32F405, SYSCLK fixed 168 MHz),
`stm32vldiscovery` (Cortex-M3 / STM32F100) and `olimex-stm32-h405` (STM32F405) — **none is
the exact F411RE or F103C8**.

| Exact-FQBN firmware | SHA-256 | Target SYSCLK | QEMU case | Serial bytes | Needle |
|---|---|---|---|---:|---|
| `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | `b97f6294…c0ba` | 96 MHz from HSE bypass | f411 on `netduinoplus2` / `olimex-stm32-h405` | 0 | `F4SWEEP_TICK` false |
| `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | `3e9bf7a0…836c` | 72 MHz from 8 MHz HSE+PLL | f1 on `netduino2` / `stm32vldiscovery` | 0 | needle false |

F411 spins at `SystemClock_Config+0x6e` after `HAL_RCC_OscConfig` returned
`HAL_TIMEOUT=3` (RCC CR `0x00050001`, HSE not ready); on F1 the RCC/USART registers are at
different addresses on QEMU's STM32F205. A *QEMU-only adapted canary* was built with an
overridden `SystemClock_Config`, but its own evidence is labelled *"QEMU-ONLY CANARY — NOT
the unmodified F411RE firmware — NO L2 claim"*. Therefore the browser-matrix results
for `f1` and `f411` are build-only; **no L2 is claimed for STM32**.

### ESP32 classic and S3 — no offline emulator with an Xtensa runner

Source: `eval/l2-esp-emu/README.md` and `eval/l2-esp-emu/test-canary.mjs` (test:
*"classic ESP32 and ESP32-S3 are unsupported by esp-emu (Xtensa, no runner)"*).

- `esp-emu` **0.39.0** is found and works offline, but supports only
  `esp32c3, esp32c6, esp32h2, esp32p4, esp32s31`.
- `esp-emu --chip esp32` and `--chip esp32s3` both reject:
  `Unknown --chip … Supported: esp32c3, esp32c6, esp32h2, esp32p4, esp32s31`. Classic and
  S3 are Xtensa; `esp32s31` is a different RISC-V chip.
- The offline canary covers C3/C6 only, and the earlier Wokwi C3/S3/C6/P4 evidence used
  reference firmware with an operator-supplied token, not a browser-built candidate. The
  README states classic/S3 additionally need an Xtensa backend plus parity `lld`, and that
  *"no Xtensa emulator is installed"*.
- Consequently `eval/m0/l2-matrix.py` has board entries only for `uno`, `pico`, `pico2`,
  `c3`, `c6` — **classic ESP32 and S3 are absent**. Their browser-matrix build cells
  are compile artifacts only. The earlier Wokwi runs for S3 used **reference** firmware
  built by `arduino-cli`, not a browser-built candidate, and are recorded as reference
  simulator evidence in `docs/esp32-variants-wokwi.md` — they are not an L2 claim for the
  compiler output. **No L2 is claimed here for the browser-built artifact on classic ESP32
  or S3.**

### Pico 2 RISC-V — firmware builds, simulator unsupported

`data/fqbns.json` marks `rp2040:rp2040:rpipico2:arch=riscv` as `simulatorSupported: false`.
`docs/pico2-wokwi.md` records that Wokwi's RP2350 emulator runs only the ARM Cortex-M33
configuration and the Hazard3 RISC-V cores are not simulated (0 needles, CLI terminated).
The L2 matrix covers only the ARM `rp2040:rp2040:rpipico2`. **No L2 is claimed for Pico 2
RISC-V.**

### No hardware L3 anywhere

`eval/wokwi/L2-REPORT.md`: *"L3 note: Wokwi is a simulator. This is L2 execution evidence
only, not physical-hardware L3."* No report in this repo records a physical board run, and
every gate report states `ready` stays false. L1 build success, L2 simulator success, and
`ready` are three different things; only the first two have evidence here, for the boards
listed above.
