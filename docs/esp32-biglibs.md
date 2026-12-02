# ESP32 big-firmware canary (8 real core libraries) — NATIVE-ONLY

Branch `m0/esp32-det2`, 2026-11-28. **NATIVE arduino-cli reference evidence only.**
**No L1-in-browser claim, no L2, no serial trace, all boards remain `ready=false`.**

## Sketch and libraries

`eval/m0/esp32/biglibs/sketch/sketch.ino` includes and actually calls **eight** libraries
shipped by the installed, unmodified `esp32:esp32@3.3.10` core:

| # | Library | Exercised by |
|---|---|---|
| 1 | `WiFi` | `WiFi.mode(WIFI_STA)`, `WiFi.begin(...)`, `WiFi.status()` |
| 2 | `HTTPClient` | `http.begin(url)`, `http.GET()`, `http.end()` |
| 3 | `WebServer` | route registration, `server.begin()`, `server.handleClient()` |
| 4 | `SPI` | `SPI.begin()`, `SPI.transfer(0x5A)` |
| 5 | `Wire` | `Wire.begin()`, `beginTransmission/write/endTransmission` |
| 6 | `SD` | `SD.begin(5)`, `SD.open(...)`, `SD.cardType()` |
| 7 | `FS` | `File f = SD.open(...)` (FS `File` type) |
| 8 | `Preferences` | `prefs.begin/putInt/getInt/end` |

No library or core source was edited. A `volatile uint32_t biglibsSink` prevents the
compiler from optimising the calls away.

## Commands

```bash
cd /home/danish1075/Pictures/wasm-worktrees/esp32
node eval/m0/esp32/biglibs/build-biglibs.mjs
```

The two builds use the **same deterministic `-g0` build properties** as
`packs/esp32-deterministic.mjs` (cloned SDK response files with only `-gdwarf-4 -ggdb`
removed, applied via `arduino-cli --build-property`), `SOURCE_DATE_EPOCH=0`, FQBN
`esp32:esp32:esp32`. Two clean builds produced identical bytes.

## Measured reference (from `eval/m0/esp32/biglibs/biglibs.json`)

| Item | Value |
|---|---|
| `.text` (`.flash.text` + `.iram0.text` + `.iram0.vectors`) | 912,711 B |
| `.data` (`.dram0.data`) | 25,397 B |
| `.bss` (`.dram0.bss`) | 25,160 B |
| RAM (`.data` + `.bss`) | 50,557 B |
| compileExit / linkExit | 0 / 0 |
| unresolved references | **0** |
| two-build reproducibility | byte-identical ELF, app.bin and merged.bin |
| ELF sha256 | `cfbbc4d1828e1038205b54b602a333ab23a50de492e3e2cf2a67f009b4cc9388` |
| app.bin sha256 | `c3786218be87cad71345e70afa9dd2dd6aee17397dc8339558927d4d734b0620` |
| merged.bin sha256 | `fe21784fe74bf9c9675f36e7ce3ecee9c1665abd65c34aee703e377e2c6bd96e` |

Delta vs the deterministic small Blink reference on the same board
(`.text` 196,499 B, RAM 22,081 B): **+716,212 B text (+364.5 %)** and **+28,476 B RAM
(+129.0 %)**. These are native measurements, not a §9.3 pass/fail gate.

## Clang / lld status (honest)

- `clang -print-targets` does **not** list `xtensa`; system clang 21 cannot compile the
  sketch for classic ESP32. The verified Espressif fork clang is no longer resident.
  Probe log: `eval/m0/esp32/biglibs/clang-probe.log` (`xtensaListedByPrintTargets=false`).
- NDK lld 19 on the GCC-built sketch object emits exactly
  `ld.lld: error: unsupported e_machine value: 94`. The fork lld 22.1.4 is the only
  Xtensa-capable linker and is absent.

Therefore **no clang-compiled / lld-linked biglibs ELF exists**, and **L1 is explicitly NOT
CLAIMED in the browser**. Only the native arduino-cli reference is verified (valid ELF,
0 unresolved, repeatable hashes). No L2 is claimed; there is no engine or serial trace here.
This is the same browser-compile blocker already documented for ESP32 (e_machine 94,
CALL8 veneer gap), and eight libraries do not change it.

## Aggregate test regression fixes (worktree only)

The regenerated deterministic golden hashes broke main-lane aggregate tests because
artifact paths/meta still pointed at stale debug-build references. Worktree copies now
resolve the collected deterministic artifacts under `eval/m0/esp32/`:

- `packs/test-esp32-golden.mjs` — resolves each golden artifact relative to the golden
  directory; regenerates `sizes.json` from the deterministic ELF; reads the plan from the
  read-only main lane. **ALL PASS** from a main-lane cwd.
- `packs/test-esp-image.mjs` — uses `eval/m0/esp32/determinism/build/esp32-1` as reference
  and regenerates `meta.json` from those bytes. **ALL PASS**.
- `packs/test-esp32-all.mjs` — uses the two fixed copies; plan regeneration, thunk probes
  and final-decision are **named SKIPs** (absent harvested path / absent fork toolchain /
  absent script), never silent passes. Totals in `eval/m0/esp32/all-tests-worktree.json`.

No main-lane script, plan, agent or upstream source was modified.
