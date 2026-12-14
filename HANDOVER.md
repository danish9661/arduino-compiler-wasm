# HANDOVER — `arduino-compiler-wasm`

**Date:** 2026-12-10  
**Branch:** `main` (includes the Dec-08 consolidation described in §3 below)  
**Remote:** `git@github.com:danish9661/arduino-compiler-wasm.git`  
**Published Site:** <https://danish9661.github.io/arduino-compiler-wasm/>

This document is the complete technical handover for the next agent or maintainer picking up testing, verification, or further development without prior conversation history.

---

## 1. What This Project Is

`arduino-compiler-wasm` is a **100% browser-side Arduino & embedded C/C++ firmware compiler**. It compiles real sketches and bare-SDK projects against real, unmodified Arduino cores and libraries using WebAssembly (`clang.wasm` + `lld` + `llvm-objcopy` in a Web Worker), with **no compile server**.

### Honest Claim Boundary
- **Build evidence (L1):** Compiles sketches/SDK projects into real `.elf`, `.hex`, `.uf2`, and ESP32 `.bin` / `merged.bin` images using `clang.wasm` (`clang-v3`, SHA-256 `7546c54c...`) + `include.tgz` (`0298d7c9...`) and hash-pinned GCC-built core/library packs.
- **Simulator evidence (L2):** Offline simulator traces exist for 5 boards (`uno`, `pico`, `pico2`, `c3`, `c6`).
- **No L3 / No `ready` claim:** Nothing here claims physical hardware (L3) verification or flips `ready: true`. Failed builds discard artifacts and display exact tool `stderr`.

---

## 2. Current Board & Library Coverage (46 FQBNs)

Registry: [data/fqbns.json](data/fqbns.json) | Unified catalog: [libraries/index.json](libraries/index.json) | Docs: [docs/DEVICE-MATRIX.md](docs/DEVICE-MATRIX.md)

| Family | Core / SDK (`coreVersion`) | Boards (15 total) |
|---|---|---|
| **AVR** | Arduino AVR Core `1.8.8` + `avr-libc` | `arduino:avr:uno`, `arduino:avr:nano:cpu=atmega328old`, `arduino:avr:mega:cpu=atmega2560`, `arduino:avr:leonardo` |
| **RP2040 / RP2350** | `arduino-pico` `6.0.0` (on Pico-SDK) | `rp2040:rp2040:rpipico`, `rp2040:rp2040:rpipicow` (BLE `ipbtstack=ipv4btcble`), `rp2040:rp2040:rpipico2`, `rp2040:rp2040:rpipico2w`, `rp2040:rp2040:rpipico2:arch=riscv` |
| **STM32** | `Arduino_Core_STM32` `2.12.0` (CMSIS + HAL) | `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8`, `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE`, `STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG`, `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI`, `STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE`, `STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE`, `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX`, `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE`, `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX`, `STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC`, `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX`, `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX`, `STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE`, `STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI`, `STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX`, `STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX`, `STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX`, `STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX`, `STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE`, `STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX`, `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB`, `STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB`, `STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX`, `STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC`, `STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX`, `STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC`, `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI2`, `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H743ZI`, `STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZITX`, `STMicroelectronics:stm32:GenH7:pnum=GENERIC_H745ZGTX`, `STMicroelectronics:stm32:GenF2:pnum=GENERIC_F207VGTX` |
| **Renesas Uno R4** | `arduino:renesas_uno` `1.6.0` (RA4M1 + FSP; WiFi board adds ESP32-S3 module libs) | `arduino:renesas_uno:minima`, `arduino:renesas_uno:unor4wifi` |
| **ESP32** | `arduino-esp32` `3.3.10` (on ESP-IDF) | `esp32:esp32:esp32`, `esp32:esp32:esp32s3`, `esp32:esp32:esp32c3`, `esp32:esp32:esp32c6` |

- **Canonical library rows:** **4,600** (`46 × 100` in `data/fqbns/<slug>/libraries.json`)
- **Core-bundled & wireless/HID extension rows:** **570** across ESP32 (including `WiFi`, `BLE`, `USB`, `NimBLE-Arduino`, and all core-bundled IDF libraries), RP2040 (`WiFi`, `BLE`, `KeyboardBLE`, `MouseBLE`, `Keyboard`, `Mouse`, and core-bundled libs), and STM32 (`EEPROM`, `SPI`, `Wire`, `SoftwareSerial`, `IWatchdog`, etc.)
- **Total packed entries in `libraries/index.json`:** **1,514** (`pack.tar.br` archives with `meta.json`, `plan.json`, `include/**`, `obj/**`)

---

## 3. Recently Added Features & Fixes (Commit `d74ad036` and preceding `main` commits)

### Dec 08, 2026 consolidation (this commit)

- **Library packing completed for RP2040 RISC-V:** +64 packs for
  `rp2040:rp2040:rpipico2:arch=riscv`; canonical packed rows **1060 → 1124**,
  catalog entries **1513 → 1573** (canonical-wins dedup in
  `packs/build-library-index.mjs`, zero duplicate ids). Remaining
  installable-not-packed rows (188) carry exact inherent reasons in the
  per-FQBN manifests (user secrets, no exact Library Manager entry,
  ISA/platform incompatibility, oversized text section).
- **Family-header dedup:** Phase 1 RP2040 kind-scoped layers (−61.4 % core
  `.tar.br`) and Phase 2a ESP32 pruned family + Xtensa/RISC-V32 subfamily
  layers (−21.2 MB gzip published pruned set); browser ELFs byte-identical
  pre/post on all affected boards. ESP32 full packs remain whole/unpublished.
  See `docs/family-header-dedup-plan.md`.
- **Multi-worker TU pool implemented:** `web/tu-worker.js` +
  `web/run-tool.js`, gated (≥5 uncached TUs, ≥64 KiB uncached source,
  ≤512 KiB single TU, ESP32 ≤2 workers, others ≤3, deviceMemory ≥ 8 unless
  forced via `?tuPool=0|1|2|3`), ZIP loops pooled, pooled objects enter the
  TU object cache, failures fall back sequentially with `poolFallback`
  surfaced. Pinned by `web/test-tu-pool.mjs` (13/13: A/B byte-identity via
  `eval/hash-gate/check.mjs`, failure naming, cache no-spawn, pool-kill,
  8-TU ZIP). See `docs/multiworker-tu-plan.md`.
- **Named-fixes classification regenerated:** 43 inherent reasons updated to
  current manifest evidence (Nov-28 wording superseded; 64 riscv rows are
  now packed and kept historical). `packs/test-named-fixes.mjs` PASS.
- **Full sweep:** engine 36/36; all web suites pass (full-ui 74/74, esp32
  29/29, stm32 13/13, pruned-fallback, pruned-only 87, board-options 33/33,
  multifile 14/14, browser 20/20, bigfirmware 20/20, elf-package 10/10,
  esp32-fs 8/8, zip-upload 17/17, pack-records 165/165, tu-pool 13/13);
  all packs suites pass; M0 merged gate 58/58 (55 suites carried from
  earlier partials, 3 refreshed). Pages size model ~979 MB < 1000 MB ceiling.

### Dec 09–10, 2026 PACKSPEC repack (this commit)

Executed the coordinator PACKSPEC (pack gaps & repack specification) in
priority order. Canonical packed rows **1124 → 1070**, catalog entries
**1573 → 1514** (all changes are honest dispositions with named reasons in
the per-FQBN manifests; every packed row now has objects > 0 or an explicit
`headerOnly: true`, verified against pack contents by
`packs/set-header-only-flags.mjs`).

- **§1.4 rpipicow/rpico2w source-only packs fixed:** both W boards'
  canonical packs regenerated with real GCC objects via
  `packs/build-pack100-rp.mjs --repair-objects` (77 rows each were
  `canaryOk: false` from a broken-config era). Rows that genuinely do not
  compile on RP2040/RP2350 (CapacitiveSensor, EnableInterrupt, WiFiEsp,
  Blynk secrets, lvgl lv_conf, MsTimer2, Encoder, WebSockets clash,
  FastLED-on-W, ArduinoOTA-on-W) are now installable-not-packed with exact
  compiler reasons. The builder now also fails honestly when a canary
  header collides with a core library (WiFiNINA→core WiFi,
  ArduinoBLE→core BLE) instead of shipping zero-object packs.
- **§1.3/§2.3 core-bundled libraries:** already packed as per-board
  extension rows by `packs/pack-core-libs.mjs` (the mechanism this repo's
  builders consume: selected lib packs mount headers+objects). Verified
  complete for the priority sets: RP2040 W boards have WiFi/BLE/BTstack/
  HID/HTTPClient packed with objects; non-W BT-stack rows carry exact
  compile-failure reasons (no BT radio/options). ESP32 priority set
  (WiFi/Network/NCS/HTTPClient/BLE/Preferences/FS/LittleFS/FFat/WebServer/
  DNSServer/ESPmDNS/EEPROM/Hash/AsyncUDP/ESP_NOW/NetBIOS/Insights…) is
  packed with objects on all four chips. **NimBLE-Arduino 2.6.0 is packed
  on all four ESP32 boards** (189 objects each, verified offline +
  browser smoke).
- **§1.5 WiFi impostor rows:** canonical WiFi 1.2.7 (WiFiNINA-shield
  driver) rows on ESP32×4 + RP2040×5 marked `not-applicable-to-family`
  (`packs/mark-wifi-impostor-rows.mjs`); resolution falls through to the
  real core WiFi extension rows (ESP32 3.3.10, RP-W 6.0.0, riscv 1.0.0;
  pico/pico2 named no-CYW43). Browser-verified: ESP32 WiFi and Pico-W
  WiFi sketches compile and link in-browser.
- **§2.3.2 ESP32 IDF archives completed:** every plan-referenced `-l`
  now resolves in the full core packs (`packs/bake-esp32-idf-libs.mjs`:
  +78/+91/+67/+72 archives classic/S3/C3/C6 copied verbatim from the
  installed tools packages; 0 missing on all chips). Pruned packs keep
  byte-identical files; `prunedFromSha256` bumped and omitted
  archiveMembers recorded for the baked archives
  (`packs/bump-esp32-pruned-from.mjs`, family layers rebuilt with proof).
  Two follow-on link fixes in `web/full-worker.js`: dedupe repeated `-l`
  tokens inside `--start-group`, dedupe lib objects by path keep-last
  (RP2040 WiFi pack bundles dependency objects), and unescape `\"` in
  `-DMBEDTLS_CONFIG_FILE=...` tokens. Duplicate generated-protobuf
  globals between libwifi_provisioning.a and
  libespressif__network_provisioning.a are weakened in the latter
  (`packs/strip-esp32-dupe-symbols.mjs`, per-member intersection).
- **§3 AVR ArduinoJson dedupe:** packs regenerated with verbatim upstream
  layout (`packs/rebuild-avr-arduinojson.mjs`), builder flattening bug
  fixed (`packs/build-pack100-avr.mjs` walk preserves relpaths), all AVR
  packs surgically relayouted to upstream paths with objects carried over
  byte-for-byte (`packs/relayout-avr-packs.mjs`, 298 rebuilt; audit in
  `eval/pack100/avr-flattening-audit.json`). All 323 AVR packed rows
  re-verified against manifests.
- **§5.1 hygiene:** zero-object packs with sources were harvested
  (AVR HID ×3 boards) or honestly demoted with named reasons (ESP32
  WiFi101 ×4 — `close()` conflicts with 3.3.10 newlib headers; RP2040
  Adafruit_TinyUSB ext ×5 — requires `usbstack=tinyusb` option absent
  from the core flagsHash). Named-fixes classification regenerated
  (207 rows; `packs/test-named-fixes.mjs` PASS).
- **§5.5 verification:** `web/test-packspec-smoke.mjs` 9/9 (ESP32 WiFi,
  Preferences, HTTPClient, NimBLE, IDF-archive link proof; Pico-W Servo,
  WiFi, HTTPClient) plus engine 36/36, all packs suites, ESP32 browser
  29/29, pruned-fallback/pruned-only/ble/full-ui/browser/bigfirmware
  green. STM32 (§4) unchanged by design; its manifest pack paths were
  repointed from a deleted worktree to identical in-repo files
  (127 rows, sha-verified).

### Dec 12–13, 2026 new boards: Uno R4 (+WiFi) and five STM32 F4 boards

Registry **15 → 22 FQBNs**; canonical rows **1500 → 2200**, packed rows
**1070 → 1552**, extension rows **526 → 570**, catalog entries **1514 → 2034**.

- **Uno R4 Minima + Uno R4 WiFi** (`arduino:renesas_uno:minima` /
  `arduino:renesas_uno:unor4wifi`, core 1.6.0): new dedicated harvester
  `packs/build-core-renesas.mjs` (FSP include layout preserved verbatim —
  generated headers use tree-relative includes; libstdc++ multilib headers
  copied unfiltered; sysroot search order C++-before-C; crt objects added
  explicitly; linker `INCLUDE` inlined for ld.lld). Browser builds route
  through generic `planBuild` (`generic-renesas` mode; directObjects now
  honoured for every planBuild family) with `.bin` packaging. Core-bundled
  libraries packed via `pack-core-libs --family renesas` (**WiFiS3 with
  8 objects on the WiFi board**; correctly not-applicable on Minima) and
  the canonical 100 rows via `packs/build-pack100-renesas.mjs`
  (69–70 packed per board, rest named canary failures). Blink + WiFiS3
  sketches verified in-browser (`web/test-renesas-browser.mjs`).
- **STM32 F407VG (Discovery), F429ZI (Nucleo-144), F401CE + F411CE
  (BlackPill), F407VE (Generic)**: DISCO/F429 core packs pre-existed and
  verified; the three GenF4 packs built by the new self-harvesting
  `packs/build-core-stm32.mjs` (combined.ld via the documented DISCO
  transforms). Canonical libraries via `packs/build-pack100-stm.mjs`
  (63–70 packed per new board). Blink verified in-browser for all five
  (`web/test-stm32-browser.mjs`).
- **Pruned packs** for all seven built with `packs/prune-headers.mjs`
  (STM32 via `--sysroot web/stm32-sysroot.tar.br`).
- **Pages budget**: new boards pushed the model ~215 MB over the 1000 MB
  guard. Trimmed honestly (named failures on Pages only, dev server
  unaffected): the seven new full cores unpublished via
  `web/pages-unpublished.json` (strict pruned packs published), STM32
  U8g2 ×7, RP2040 lvgl, and ESP32 FastLED ×4 omitted on Pages.
  Model: **~965 MB**.

### A. Real In-Browser LittleFS v2.1 Image Builder
- **Files:** [web/littlefs-writer.js](web/littlefs-writer.js), [web/esp32-fs.js](web/esp32-fs.js), [web/full-worker.js](web/full-worker.js)
- **What changed:** Previously, `resolveFSImage()` in `web/esp32-fs.js` only matched pre-harvested `data/` snapshots in `esp32-fs.json` and threw `E_NO_FS_WRITER` for any custom `data/` files.
- Now:
  - If `fileSetSha256` matches a harvested `esp32-fs.json` entry, it uses the pinned `.bin`.
  - Otherwise, `buildLittleFsImage(files, { size, blockSize: 4096 })` builds a real **LittleFS v2.1 (`0x00020001`)** image in pure JS (metadata pair at blocks 0 & 1, IEEE CRC-32 tag chain, inline files for `<= 512 B`, CTZ blocks for larger files) and merges it into `merged.bin` at the partition offset (`0x291000` for default 4 MB).

### B. PlatformIO (`platformio.ini` / `.zip`) Importer & UI
- **Files:** [web/platformio.js](web/platformio.js), [web/index.html](web/index.html), [web/full-ui.js](web/full-ui.js)
- **What changed:**
  - `parsePlatformioIni()` & `resolvePlatformioProject()` parse `[env]` shared config, `[env:*]`, `extends`, `board` → FQBN mapping (`PIO_BOARD_TO_FQBN`), `framework` (`arduino`, `espidf`, `picosdk`, `stm32cube`), `build_flags`, `build_unflags`, `lib_deps`, `lib_ignore`, `board_build.filesystem`, `board_build.partitions`, `board_build.f_cpu`, `board_build.flash_mode`, `board_build.f_flash`, `board_upload.flash_size`, `monitor_speed`, `upload_speed`, nested `src/`/`include/` TUs, and `data/` filesystem files.
  - Known limits handled explicitly: `extra_scripts` (Python) is skipped with a warning; unsupported frameworks (`zephyr`, `mbed`) throw `PlatformioError('E_PIO_UNSUPPORTED_FRAMEWORK', ...)`.
  - Wired into `#pio-file` and `#pio-import` in `web/index.html` / `web/full-ui.js`.

### C. One-Click Web Serial Flasher & UI
- **Files:** [web/flasher.js](web/flasher.js), [web/index.html](web/index.html), [web/full-ui.js](web/full-ui.js)
- **What changed:**
  - Implements `flashResultViaWebSerial(result, onProgress)` using `navigator.serial`:
    - **AVR (`arduino:avr:*`):** Parses Intel `.hex` (`parseIntelHex`) and flashes 128-byte pages via STK500v1 (`0x30 0x20` sync, `0x50` prog mode, `0x55` load addr, `0x64` prog page, `0x51` leave) at 115200 baud.
    - **ESP32 (`esp32:*`):** Enters ROM bootloader via DTR/RTS pulse and flashes `merged.bin` at `0x0` (or `app.bin` at `0x10000`) via SLIP-framed `SYNC`, `SPI_ATTACH`, `FLASH_BEGIN`, `FLASH_DATA`, `FLASH_END`.
    - **RP2040 / STM32:** Throws a descriptive message directing the user to copy the downloaded `.uf2` / `.bin` to the USB bootloader.
  - Wired into `#flash-serial` button in `web/index.html` / `web/full-ui.js`.

### D. ESP32 Classic OLED (`.init_array.*` / `.fini_array`) Linker Fix
- **File:** [web/full-worker.js](web/full-worker.js) (`espBuild`, `cfg.board === 'classic'`)
- **What changed:**
  - Previously, ESP32 classic + `Adafruit_SSD1306` failed with a 4-byte `.init_array` overflow in `rtc_slow_reserved_seg`.
  - `espBuild()` now patches `/lnk/sections.ld` in memory to capture prioritized `.init_array.*` constructors inside `__init_array_start`..`__init_array_end` (`KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array SORT(.init_array.*)))`) and adds `/lnk/classic-fini-discard.ld` to `/DISCARD/` `.fini_array` sections (matching ESP32-C6).

### E. Bare-SDK Mode (`pico-sdk` / `ESP-IDF`), `.ino` Preprocessor Parity, Nested Paths & Persistent `.o` Cache
- **Files:** [web/preprocess.js](web/preprocess.js), [web/full-worker.js](web/full-worker.js), [web/asm-check.js](web/asm-check.js), [web/diagnostics.js](web/diagnostics.js), [web/full-ui.js](web/full-ui.js)
- **Details:**
  - **Bare-SDK mode:** When a project has no `.ino` tab (only `.c`/`.cpp`/`.h`/`.S`/`.s`), `preprocess()` returns `framework: 'sdk'` (no `#include <Arduino.h>`). `full-worker.js` accepts `int main()` (`pico-sdk` / `stm32`) and `void app_main()` (`ESP-IDF`), omits Arduino's `main.cpp.o` on RP2040, and links user `tuObjects` ahead of `/obj/core.a` on ESP32.
  - **`.ino` preprocessor parity:** Supports multi-line signatures, default arguments (`processDefaultArgs` strips `= ...` in definitions while keeping them in prototypes), `#if`/`#ifdef`/`#ifndef`/`#elif`/`#else`/`#endif`-guarded prototypes, and relative nested tab paths (`src/motor.cpp`, `src/motor.h`).
  - **Assembly tabs (`.S`/`.s`):** Preprocesses `.S` (`-E -x assembler-with-cpp`) and assembles `.S`/`.s` (`-c -x assembler -g -gdwarf-4`), with AVR operand pre-checks in `web/asm-check.js` (`ldi`, `sbi`/`cbi`, `in`/`out`, `adiw`/`sbiw`).
  - **Persistent `.o` caching:** `cachedCompileStep()` caches user `.o` files in memory (`objectCache`, max 64) and persists across reloads in Cache API (`openhw-user-obj-v1`).
  - **Clickable diagnostics:** `parseDiagnostics()` parses clang/lld stderr into structured `{ file, line, col, severity, message, tab }` records; `jumpToDiagnostic()` in `web/full-ui.js` switches tabs and jumps to `line:col`.
  - **Default library config shim:** Mounts a minimal `/build/lv_conf.h` when `lvgl` is used without a user `lv_conf.h` tab.

### F. Toolchain Streaming Progress, CDN Override & TypeScript Types
- **Files:** [web/toolchain.js](web/toolchain.js), [web/base-url.js](web/base-url.js), [src/compile/toolchain.ts](src/compile/toolchain.ts), [src/compile/cache.ts](src/compile/cache.ts), [src/engine/*.d.ts](src/engine/index.d.ts), [package.json](package.json), [scripts/sync-cdn.mjs](scripts/sync-cdn.mjs), [scripts/build-output.mjs](scripts/build-output.mjs), [docs/HOSTING-AND-FILES.md](docs/HOSTING-AND-FILES.md)
- **Details:**
  - `web/toolchain.js` streams `clang.wasm` through a zero-buffer `TransformStream` for live MB/% download progress on cache miss, and falls back to `localAssetUrl('/toolchain/clang-v3/')` if a custom CDN fails.
  - `web/base-url.js` supports `globalThis.__ASSET_BASE__` / `?assetBase=https://...` for heavy binary assets (`packs/`, `pack100/`, `toolchain/`, `gcc-fallback/`, `stm32-sysroot*`).
  - `src/compile/toolchain.ts` and `src/compile/cache.ts` are aligned with `include.tgz` (no `bundle.json`).
  - TypeScript `.d.ts` declarations added for all `package.json` `exports`; `npm pack --dry-run` produces a 381-file, 10.9 MB tarball (`24.9 MB` unpacked).

---

## 4. Verification Status & What the Next Agent Must Test Thoroughly

### Already Verified (Passing as of `d74ad036`)
- `node --test tests/web-compile-improvements.test.mjs` — **8/8 passed**
- `node --experimental-strip-types --test src/compile/test-cache.mjs` — **5/5 passed**
- `npm run test:engine` — **36/36 passed**
- `npm run test:extensions` — **ALL PASS** (156 ESP32 extension rows across 4 boards; 526 total extension rows)
- `node web/test-esp32-fs.mjs` — **8/8 passed** (including real in-browser LittleFS image generation for custom `data/` files)

### Recommended Thorough Test Plan for the Next Agent
1. **Run full browser UI & multi-file suites:**
   ```bash
   node web/test-full-ui.mjs      # checks across all 22 FQBNs
   node web/test-multifile.mjs     # 14/14 multi-tab & diagnostic checks
   node web/test-ble-extension.mjs
   node web/test-pruned-only-all.mjs
   node web/test-pruned-fallback.mjs
   ```
2. **Verify ESP32 Classic + `Adafruit_SSD1306` OLED in Chromium:**
   - Select `esp32:esp32:esp32`, select `Adafruit SSD1306` (which pulls `Adafruit GFX Library`, `Adafruit BusIO`, `Wire`, `SPI`), build a real SSD1306 sketch in the browser, and confirm **`ok: true`**, `0` `rtc_slow_reserved_seg` overflow, and valid `merged.bin` output.
3. **Verify Bare-SDK mode (`pico-sdk` & `ESP-IDF`) in Chromium:**
   - Test a pure `main.c` (`#include "pico/stdlib.h"\nint main(void) { ... }`) on `rp2040:rp2040:rpipico` and `rpipico2w`.
   - Test a pure `main.c` (`#include "freertos/FreeRTOS.h"\nvoid app_main(void) { ... }`) on `esp32:esp32:esp32` and `esp32:esp32:esp32c3`.
4. **Verify `.ino` preprocessor parity, `.S` assembly, and clickable diagnostics in Chromium:**
   - Test multi-line function signature + default argument + `#ifdef` guard in `main.ino`.
   - Test AVR `.S` assembly tab (valid + invalid `ldi r16, 300` triggering `asm-check`).
   - Trigger a compile error in a nested tab (`src/motor.cpp`), click `[data-testid="diag-item"]`, and confirm tab switch + cursor jump.
5. **Verify PlatformIO `.zip` / `.ini` import in Chromium:**
   - Zip a sample project (`platformio.ini` + `src/main.cpp` + `include/cfg.h` + `data/index.html`), import via `#pio-file` → `#pio-import`, and verify auto-selected FQBN, libraries, tabs, `data/` files, and successful build + `merged.bin` with LittleFS.
6. **Verify `npm pack --dry-run` & TypeScript typecheck:**
   - Run `npm pack --dry-run` and `npx tsc --noEmit` (if `typescript` is installed) against `src/engine/index.d.ts`.
7. **Verify GitHub Pages workflow & site size:**
   - Check `.github/workflows/pages.yml` on GitHub Actions to ensure the deployed `site/` stays under the 1,000 MB limit with all 22 boards and 570 extensions.

---

## 5. Key Repository Paths

- **Core engine & types:** `src/engine/{index,boards,catalog,libraries,request}.{js,d.ts}`
- **Browser compiler & UI:** `web/{index.html,full-ui.js,full-worker.js,toolchain.js,wasi.js,base-url.js,preprocess.js,diagnostics.js,asm-check.js,platformio.js,littlefs-writer.js,esp32-fs.js,esp32-image.js,elf-package.js,flasher.js}`
- **Pack builders & indices:** `packs/`, `data/fqbns.json`, `data/fqbns/*/libraries.json`, `libraries/index.json`
- **Toolchain (`clang-v3`):** `toolchain/clang-v3/{clang.wasm,include.tgz}`, `toolchain/ATTRIBUTION-clang-wasm.md`
- **CDN / Deploy helpers:** `scripts/sync-cdn.mjs`, `scripts/build-output.mjs`, `docs/HOSTING-AND-FILES.md`
- **Docs:** `README.md`, `docs/HOW-IT-WORKS.md`, `docs/DEVICE-MATRIX.md`, `docs/engine-api.md`, `docs/HOSTING-AND-FILES.md`, `docs/INDEX.md`
