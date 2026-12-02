# All browser suites — merged STM32 + ESP32 worktree

Generated 2026-11-28 · worktree `m0/esp32-browser-r1` · Chrome `/usr/bin/google-chrome` via playwright-core.
Every suite spawns its own static `dev-server.mjs` and writes its own report in `web/`.

## Suite totals

| Suite | Command | Result | Report |
|---|---|---|---|
| Minimal / freestanding smoke | `node web/test-browser.mjs` | **19/19 passed, 0 failed** | `web/TEST.md` |
| Big firmware (AVR Uno + 8 real library packs) + RP2040 Pico | `node web/test-bigfirmware.mjs` | **20/20 passed, 0 failed** | `web/BIGFIRMWARE.md` |
| STM32F1 Blue Pill (real core pack) | `node web/test-stm32-browser.mjs` | **13/13 passed, 0 failed** | `web/STM32-BROWSER.md` |
| ESP32 classic + C3 (real core packs) | `node web/test-esp32-browser.mjs` | **21/21 passed, 0 failed** | `web/ESP32-BROWSER.md` |
| **Total** | | **73/73 passed, 0 failed** | |

No browser console errors, no page errors in any suite. Failed builds in every suite show the
exact tool stderr and drop the previous artifact.

## Per-family cold / warm / edit

Worker time / wall time (including the UI round-trip), in ms. "Warm" means unchanged source:
0 compile steps and no new clang.wasm or pack requests. "Edit" means a real source change
recompiled in the same worker (module cached, no new module fetch).

| Family / workload | Cold | Warm (0 compiles) | Edit + Run |
|---|---|---|---|
| Minimal freestanding AVR (`-cc1` smoke) | 1312 / 1390 | 0 / 79 | 150 / 214 |
| Big firmware AVR Uno (core + 8 real library packs) | 1246 / 1313 | 0 / 72 | 223 / 265 |
| RP2040 Pico (real full + pruned core packs) | 1035 / 1133 | 1 / 114 | 520 / 651 |
| STM32F1 Blue Pill (real core pack, plan.steps[] verbatim) | 2519 / 2577 | 0 / 69 | 792 / 867 |
| ESP32 classic (25.3 MB real core pack + sysroot + overlay, ELF + 0xE9 + merged.bin) | 3308 / 3719 | 5 / 367 | 1443 / 1836 |
| ESP32-C3 (27.5 MB real core pack, module already cached) | 1955 / 2308 | n/a (not measured in this suite) | n/a (not measured in this suite) |

Cold includes the one clang.wasm fetch and `WebAssembly.compileStreaming` for the first suite
run in each browser context; later families reuse the same module in the worker. ESP32-C3 is
measured after classic in the same page, so its module fetch count is 0 and its cold number is
pack verification + compile + link only.

## Merge summary

Copied from current main `web/` (STM32 lane): `index.html`, `app.js`, `worker.js`,
`toolchain.js`, `dev-server.mjs`, `bigfirmware.js`, `test-browser.mjs`, `test-bigfirmware.mjs`,
`test-stm32-browser.mjs`, `STM32-BROWSER.md`, `BIGFIRMWARE.md`, `TEST.md`,
`build-stm32-sysroot.mjs`, `stm32-sysroot.tar.br`.

Re-applied on top of those files without dropping STM32 checks or the honesty banner:
- `index.html` — kept the STM32 mode and sysroot cache row; added both ESP32 mode options and the
  merged-image artifact card.
- `app.js` — kept STM32 sketch/label/cache handling; added ESP32 imports, labels, sketch switch,
  board dispatch, ELF machine display and merged-image rendering.
- `bigfirmware.js` — kept `STM32_SKETCH`; added `ESP32_SKETCH`.
- `toolchain.js` — kept `STM32_SYSROOT`, `STM32_F1`, `getStm32Sysroot()` and the `cleanPaths`
  verification; added `ESP32` pack specs, `ESP32_ASSETS` import and `getAuxPack()`.
- `worker.js` — kept `buildStm32()` and its state; added `buildEsp32()` (plan-driven
  compile/link/0xE9 image/merge), its per-board reuse state, extra preopens and the two ESP32
  dispatch modes.
- `dev-server.mjs` — kept the STM32 sysroot route and F1 pack; added the two ESP32 core packs,
  the four hash-pinned auxiliary packs and `esp32Aux` health info.

ESP32-specific files were not overwritten: `test-esp32-browser.mjs`, `ESP32-BROWSER.md`,
`build-esp32-assets.mjs`, `esp32-assets.js`, `esp32-image.js` and `assets/esp32/*.tar.br`.

## Honesty

The toolchain is the hash-pinned clang-v3 **reference** artifact, NOT our build. All core packs
are real CI packs from main `dist/packs`, also NOT our build. These are compile/images artifacts
only: **no engine run, no L2 verification, no board/family `ready` claim**. Auxiliary sysroot and
lld-overlay packs are deterministic copies/re-packs of pinned inputs; no upstream core source was
edited. STM32 `llvm-objcopy` packaging failure is reported verbatim as a warning; ESP32 image
packaging is JS-side and byte-parity with native golden artifacts is not asserted here.
