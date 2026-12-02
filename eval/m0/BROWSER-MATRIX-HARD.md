# Hard browser build matrix — 5 difficult firmware cases × 9 named boards

Companion to the existing `browser-matrix.mjs` / `browser-matrix-extra.mjs`
matrices. These cases are deliberately harder than blink, float-math,
string-heap, timer-interrupt, eeprom-spi, pwm-analog, multifile and wire-only.

| case | what it exercises |
|---|---|
| `large-const-table` | 2048 × `uint32_t` = 8192-byte sorted `static const` lookup table (flash-resident data), binary search, checksum, Serial output |
| `nested-templates` | `std::array`-like `FixedArray<T,N>`, `constexpr` Fibonacci recursion with specialisations, nested template metafunctions, three `static_assert`s; brace-on-next-line avoids the documented prototype-extractor template gap |
| `multi-tu-3files` | `sketch.ino` + `helper.cpp` + `helper.h`; `extern volatile` global defined in the second TU, cross-TU function calls, static accumulator |
| `five-libraries` | five packed rows selected in the real 100-row UI table on every board (`EEPROM`, `SPI`, `Wire`, `Time`, `Streaming`) with one API call from each, including platform-conditional `EEPROM.begin/commit` signatures |
| `interrupt-timer` | `attachInterrupt` ISR with a `volatile` tick counter plus `millis()` scheduling state, ESP32 `IRAM_ATTR` variant |

The request says "8 boards" but names nine. All nine named boards were run:
`uno`, `pico`, `pico2`, `f411`, `f1`, `esp32`, `c3`, `s3`, `c6` — 45 real browser builds.

## Run

The long-lived server at `http://127.0.0.1:8791/` was started by another lane
before `main/web/esp32-assets.js` gained the LEDC overlay entries. It returns
HTTP 404 for `/packs/esp32/*-ledc-overlay.tar.br`, so all four ESP32 boards
failed before compiling. Evidence was therefore collected against a byte-pinned
copy of `main/web` (`/tmp/opencode/web-snapshot-hard`, web-tree sha256
`a82bc31caffea00edc8fcf1073265564ba33e1f1c711200d39a730c5a74a9cbc`, identical
to `main/web` at copy time) served on `http://127.0.0.1:8795/` with the same
unmodified dev-server. Packs, cores, manifests and data stay read-only in main;
nothing in `main`, `web` or upstream was edited.

```
node eval/m0/browser-matrix-hard.mjs --url http://127.0.0.1:8795/
node --test eval/m0/browser-matrix-hard.test.mjs
```

Optional probes: `--board uno --case nested-templates`, `--out <file>`.

## Results (ELF bytes; full sha256 in the JSON)

| board | large-const-table | nested-templates | multi-tu-3files | five-libraries | interrupt-timer |
|---|---|---|---|---|---|
| uno | ok 27844 | ok 19508 | ok 24040 | ok 25828 | ok 24092 |
| pico | ok 2458964 | ok 2458304 | ok 2459528 | ok 2607056 | ok 2527880 |
| pico2 | ok 2449616 | ok 2375088 | ok 2376460 | ok 2619416 | ok 2446824 |
| f411 | ok 156748 | ok 156664 | FAIL | FAIL | ok 159888 |
| f1 | ok 156280 | ok 156196 | FAIL | FAIL | ok 159428 |
| esp32 | ok 12640588 | ok 12631700 | FAIL | ok 12980324 | ok 12671664 |
| c3 | ok 10353276 | ok 10343052 | FAIL | ok 11430892 | ok 10743164 |
| s3 | ok 8067336 | ok 8058448 | FAIL | ok 8856864 | ok 8428460 |
| c6 | ok 10575948 | ok 10565692 | FAIL | ok 11599080 | ok 10961388 |

**37/45 ok, 8 real failures, 0 harness retries, 0 console errors.**

## Real failures (exact first stderr line)

1. `multi-tu-3files` on all six non-AVR/RP2040 boards — `f411`, `f1`, `esp32`,
   `c3`, `s3`, `c6`: `ld.lld: error: undefined symbol: gCounter`. Full stderr
   also lists `compute(int)`, `bump(int)` and `accumulate(int)`. The UI injects
   three tabs and `pre.tus` contains `helper.cpp`, but `stmBuild()` and
   `espBuild()` in `web/full-worker.js` never consume `cfg.tus` (only
   `planBuild()` does, for AVR/RP2040), so the second TU is never compiled and
   its object is never linked. Build steps show only `clang:0`, `ld.lld:1`.
2. `five-libraries` on `f411` and `f1`:
   `ld.lld: error: undefined symbol: setTime(int, int, int, int, int, int)`
   (also `hour()`, `minute()`, `second()`). The STM32 `Time@1.6.1` pack contains
   `obj/Time/Time.cpp.o` and `obj/Time/DateStrings.cpp.o` but no
   `plan.artifacts.objects`, so `stmBuild()` cannot link the library objects.
   No symbol or object was invented; the failure is kept verbatim.

These are compile/link artifacts from real cores and packs through
clang.wasm/lld in the browser UI. No engine run, no L2 verification, no
family-ready claim.

## Evidence / honesty

- `eval/m0/browser-matrix-hard.json` — 45 cells with board/FQBN, case, `ok`,
  exact first stderr line, first `error:` line, full stderr, ELF bytes + sha256,
  merged bytes, build steps, status, selected library rows, tabs, console errors,
  elapsed time and attempt count.
- `eval/m0/browser-matrix-hard.test.mjs` — 7 deterministic tests pinning the
  45-cell coverage, the 37 passing artifacts, the exact 8 failures with their
  exact stderr lines, the five selected packed rows on every board, and the
  three-tab layout. `node --test` → 7/7 pass.
- `eval/m0/browser-matrix-hard.mjs` — reproducible runner; exits 1 on any
  failure and never retries a compiler/linker error away.
