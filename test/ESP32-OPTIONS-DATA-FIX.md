# ESP32 board-option DATA fixes (bugs 1–3 of `esp32-options-fs-audit`)

Scoped to data/plan only. No UI runtime, no main/web, no commits, no fabricated blobs.

## What changed

Source data file: `pinned-web/board-options.json` (identical to main `web/board-options.json`
before the fix, sha256 `dacddfd26b858bc73856552ed6c8722d1916af71ffa13a4f5bf38588af41a47f`).
Source builder: `pinned-web/build-board-options.mjs` (was byte-identical to main's).

The builder now derives **all ESP32 argv tokens from the installed core's real
`boards.txt` + `platform.txt`** (file sha256 + line number stored on every token):

- `-DF_CPU={build.f_cpu}` — `platform.txt:150` (`recipe.cpp.o.pattern`)
- `-DCORE_DEBUG_LEVEL={build.code_debug}` — `platform.txt:105` (`build.extra_flags`)
- `{build.defines}` — `platform.txt:105`, literal boards.txt value split into argv elements

Empty property values no longer match arbitrary tokens (the old
`t.value.includes(v)` matched any token when `v === ''`, which is how AVR defines
leaked into default ESP32 builds). Non-ESP32 boards are left byte-identical.

### Exact changed entries (135 option values across 4 boards)

| Menu | Values changed | What changed |
|---|---:|---|
| PartitionScheme | **81** (19 classic + 18 c3 + 22 s3 + 22 c6) | `harvested:true` → `false` + named `reason`: `no harvested partition blob for <partitions> in any ESP32 pack; only default is harvested; no blob was fabricated`. UI refuses before build. No blob fabricated. |
| CPUFreq | 25 | 4× `40`: 6 stale `-DF_CPU=240000000L` tokens → single `-DF_CPU=40000000L` (boards.txt line 1928/913/1370/1532). 21 previously unharvested values now carry the real `-DF_CPU=<boards.txt value>` token. 240/160 deduplicated 6× → 1. |
| DebugLevel | 24 (6 × 4 boards) | AVR tokens (`-DARDUINO_AVR_*`, `link/crtatmega*.o`, `link/avr5.xn`, `-DF_CPU=16000000L`) → single real `-DCORE_DEBUG_LEVEL=<0..5>` from boards.txt + platform.txt. `warn/info/debug/verbose` now link. |
| PSRAM | 5 | AVR tokens removed. classic `enabled`: `-DBOARD_HAS_PSRAM -mfix-esp32-psram-cache-issue -mfix-esp32-psram-cache-strategy=memw` (boards.txt:1860, split into 3 argv elements); s3 `enabled`/`opi`: `-DBOARD_HAS_PSRAM` (boards.txt:1222/1225); `disabled`: no extra token (empty boards.txt defines). |

No AVR token remains in any ESP32 option (`0` matches; regex covers
`-DARDUINO_AVR_`, `-DF_CPU=16000000L`, `atmega*`, `avr5.xn`).

## Hashes

| File | sha256 |
|---|---|
| `pinned-web/board-options.json` (final) | `50d24a72d01d16d278894e4612b2529d7eea49358a2b44a12376f70d0529445d` |
| `pinned-web/build-board-options.mjs` (final) | `ea5a60e9873022a7eb11aa1edd3ec92ef70721844a4adade8ac48c266dcec312` |
| `test/esp32-options-data-fix.test.mjs` | `fe9b1a5e8254869d177262e53f138a0809122ed698884bc9f40ada90631e1003` |
| `test/esp32-options-data-fix-report.json` | `051c4587696c5e5f798eceee2d1ae7cff5ceecacb1936d545f70143133712f07` |
| esp32 `boards.txt` @3.3.10 | `cd9f4d6ebc60cc7764689644db89d77c8ebe05452094255d953d28f3cfa1da72` |
| esp32 `platform.txt` @3.3.10 | `f69b90abdf7b439d068de41f91583eb4c6aedcfdf2efdd7e6835fc0b695d84ae` |

## Test

`node test/esp32-options-data-fix.test.mjs` (`--static-only` skips the browser phase).
Evidence: `test/esp32-options-data-fix-report.json`.

- **483/483 checks pass, 0 fail.**
- 315 static (data vs boards.txt/platform.txt, 0 AVR tokens, 81 named partition
  refusals, 4/4 CPUFreq=40 tokens, 24/24 DebugLevel tokens, builder reproduces
  the 4 ESP32 board objects byte-for-byte).
- 65 harvested non-default options built in the real pinned browser UI (distinct
  sketch per case defeats result caching), 16/16 DebugLevel link checks pass,
  81/81 unharvested options refused by name before a build, 2 setup checks.
- Live phase ran against a byte-pinned copy of the UI on its own dev server and
  port; no main/web edits during the run.

Residual (not a data bug): the harvested base plan still carries the default
`-DF_CPU=<240|160>000000L`; the selected boards.txt token is appended after it
and is therefore the effective value (verified with native clang `-dM`). No
runtime change was made.

## Main-side recipe (parent applies)

1. `cp <worktree>/pinned-web/board-options.json <main>/web/board-options.json`
2. `cp <worktree>/pinned-web/build-board-options.mjs <main>/web/build-board-options.mjs`
3. `cp <worktree>/test/esp32-options-data-fix.test.mjs <main>/test/`
   and `cp <worktree>/test/esp32-options-data-fix-report.json <main>/test/`
4. `cd <main> && node test/esp32-options-data-fix.test.mjs`
   (uses `web/` automatically when `pinned-web/` is absent; `OPTIONS_WEB=...` overrides)

Caveat: running the builder on current main refreshes non-ESP32 `planInputs`
because `dist/packs` has changed since the pinned snapshot (10 non-ESP32 board
objects differ). The delivered JSON deliberately preserves those 10 boards
byte-for-byte; if you regenerate on main, restore non-ESP32 boards from the old
file to keep this change scoped (the test compares only ESP32 boards).

## Blockers

None for bugs 1–3. Bugs 4–6 of the original audit (stale named error, non-ESP32
FS silence, ZIP missing FS image) are UI-runtime issues and were not touched.
