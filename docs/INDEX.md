# Documentation index

Start with [README.md](../README.md) for the claim boundary and commands, then
[HOW-IT-WORKS.md](HOW-IT-WORKS.md) for the pipeline and
[DEVICE-MATRIX.md](DEVICE-MATRIX.md) for measured coverage. Everything below is an
existing design/evidence document; each line says what it actually establishes.

## New reader's path

| Document | One-line description |
|---|---|
| [README.md](../README.md) | What the project is, the build + L2-simulator claim boundary (no L3, no `ready`), and the exact commands for the website, 58/58 gate, 39/40 browser matrix and 5-board L2 matrix. |
| [HOW-IT-WORKS.md](HOW-IT-WORKS.md) | End-to-end path: FQBN registry → 100-row manifests → engine library policy/catalog → hash-pinned packs → `clang.wasm`/`lld` worker → harvested `plan.json`/ABI defines → mounted packs → ELF → family packager or ESP32 image writer → downloads, plus ZIP object caching and the honesty rules. |
| [engine-api.md](engine-api.md) | `createEngine()` options and methods, intent/resolved request shapes, compile-host contract and named errors. |
| [DEVICE-MATRIX.md](DEVICE-MATRIX.md) | 14-FQBN registry table, 8×5 = 39/40 browser build matrix (known ESP32 classic `ssd1306` overflow), 5-board L2 table, and the STM32/ESP32/Pico-2-RISC-V blockers with no-L3 note. |

## Project contracts and master design

| Document | One-line description |
|---|---|
| [plan.md](../plan.md) | Master design/roadmap, draft v1 amended 2026-11-27 (lane `md`); §9 defines the L1/L2/`ready` evidence rules and §14 the M0 go/no-go. |
| [agent.md](../agent.md) | Working contract for the repo: read `plan.md` first; this file is the rules, not the design. |
| [eval/m0/README.md](../eval/m0/README.md) | M0 seam proof scope: native clang + real GCC-built core; explicitly no browser compile and no L2 claim. |
| [eval/m0/SUMMARY.md](../eval/m0/SUMMARY.md) | Collected native seam verdicts per family (stm32 L1-build pass, rp2040 pass, avr L1 pass + progmem fix, esp32 blocked) with blockers/notes. |

## Pack format, ABI and family fixes

| Document | One-line description |
|---|---|
| [docs/packaging.md](packaging.md) | Measured rp2040 pack format: deterministic tar/brotli layout, harvested `plan.json` steps and the `flagsHash` recipe. |
| [docs/esp32-abi.md](esp32-abi.md) | GCC→clang integer-ABI (R8) drift found in the C3 mixed-toolchain link and the locally measured fix — not an L1/L2 claim. |
| [docs/rp2040-core-overlay.md](rp2040-core-overlay.md) | Native-only deterministic Wire/SPI/SSD1306 core-pack header overlays; no WASM/engine, no serial trace, no L2. |
| [docs/S3-SSD1306-LINK.md](S3-SSD1306-LINK.md) | ESP32-S3 SSD1306 browser `ld.lld` link proof via a byte-exact pack-local `sections.ld` overlay; L1 artifact only. |
| [docs/s3-c6-image.md](s3-c6-image.md) | ESP32-S3/C6 real image + merge path offline proof with harvested values; no web/upstream edits, no L1/L2/ready. |
| [docs/esp32-global-ctors.md](esp32-global-ctors.md) | Making clang's ESP32 global constructors actually run; offline static evidence only, no L1/L2/ready. |
| [docs/pico2-native-runner.md](pico2-native-runner.md) | Native `picoemu` L2 runner for Pico 2 ARM; QEMU 10.1.5 has no RP2040 machine; no hardware L3 and no `ready`. |
| [docs/esp32-classic-lld-init-array.md](esp32-classic-lld-init-array.md) | ESP32 classic `.init_array` / `rtc_slow_reserved_seg` `lld` link fix; offline evidence with the pinned Xtensa-capable `ld.lld`, no L1/L2/ready. |

## Gate and execution evidence

| Document | One-line description |
|---|---|
| [eval/m0/VERIFY.md](../eval/m0/VERIFY.md) | Main-lane **58/58** gate result table: build/evidence verification only, no engine run, no L1→L2 upgrade, no `ready` flag. |
| [eval/wokwi/L2-REPORT.md](../eval/wokwi/L2-REPORT.md) | Wokwi CLI 0.29.1 L2 serial evidence for avr, rp2040 and esp32 reference firmware — simulator only, explicitly not physical-hardware L3. |
| [eval/l2-esp-emu/README.md](../eval/l2-esp-emu/README.md) | Offline `esp-emu` 0.39.0 runner for RISC-V C3/C6 canaries; classic ESP32/S3 (Xtensa) have no offline runner. |
| [docs/esp32-variants-wokwi.md](esp32-variants-wokwi.md) | Wokwi L2 for ESP32 C3/S3/C6/P4 on reference firmware; simulator only, no L3 and no `ready`. |
- `docs/HASH-GATE-EXPLAINED.md` — two compilers / three artifacts, when SHA-256 matches or differs.

## CI / publishing notes

- `.github/workflows/pages.yml` builds the static site, fetches and verifies the
  hash-pinned reference toolchain, and deploys via GitHub Pages.
- Deploy is protected and only allowed from `main`; pushing `md` builds but the
  deploy job is rejected by environment protection rules.
- `node_modules` is a symlink (`node_modules -> web/node_modules`); the ignore
  rule is `node_modules` (no trailing slash) plus `**/node_modules/`.
- The 402 MB STM32 flat binary is ignored and removed from pushed history.
