# AVR M0 lane — artifact index

Everything in this lane was produced under `/tmp/opencode/wasm-m0/avr` (branch `m0/avr`).
**L2 execution, browser pack consumption and the wasm toolchain are UNVERIFIED** — there is
no engine, browser or `clang.wasm` here. No `ready` flag is set for any board.

## Reproduce everything

```bash
cd /tmp/opencode/wasm-m0/avr
node packs/build-cores-avr.mjs --fqbn arduino:avr:uno          # repeat for nano/mega/leonardo
node packs/build-libs-avr.mjs --all
node packs/build-catalog-avr.mjs
node packs/build-golden-avr.mjs
bash eval/m0/avr/run.sh                                        # native seam + reports
node eval/m0/avr/seam-other-boards.mjs
node eval/m0/avr/libs-consumption.mjs
node packs/test-avr-all.mjs                                    # aggregate gate
```

## Harness and reports

| Artifact | Purpose |
|---|---|
| `run.sh` | Clean rebuild: reference/no-LTO GCC builds, clang compiles, lld links, probe libs, report generation |
| `report.mjs`, `report.json`, `REPORT.md` | Machine-readable + human report of every measured gate; `L2: not_claimed` |
| `all-tests.json` | Per-suite exit codes/totals from `packs/test-avr-all.mjs` |
| `seam-other-boards.mjs/.json` | clang+lld L1 seam for nano/mega/leonardo with exact commands and deltas |
| `libs-consumption.mjs`, `libs.json` | five library packs consumed with the Uno core pack, L1 only |
| `fpermissive.mjs`, `build/fpermissive.json` | `-fpermissive`/clang diagnostics enumeration for five bundled libraries |
| `library-resolve.json`, `evidence-check.json`, `golden-test.json`, `release-gate.json` | test summaries for resolver / evidence checker / golden / gate auditor |

## Canaries and probes

| Artifact | Purpose |
|---|---|
| `sketch/sketch.ino` | F() Blink+Serial canary (Uno) |
| `sketch-noprogmem/sketch-noprogmem.ino` | plain-string control |
| `sketch-wide/sketch-wide.ino` | F() + `sprintf_P(PSTR())` + static PROGMEM table + `String` |
| `probe-libs/{EEPROM,HID,SoftwareSerial,SPI,Wire}/*.ino` | GCC canaries used for library pack harvesting and L1 consumption |
| `progmem-fix/` | original pack-local `avr/pgmspace.h` transform prototype + README |
| `toolchain-notes.md` | lld 22.1.2/23.1.1 hashes, licence, Xtensa-fork compatibility |

## Builders / hooks (`packs/`)

| Script | Purpose |
|---|---|
| `pack-format.mjs`, `verify.mjs` | canonical pack contract copied verbatim from the main lane |
| `avr-progmemo.mjs`, `test-avr-progmemo.mjs` | idempotent copy-only `pgmspace.h` transform (12/12) |
| `avr-linker-script.mjs`, `test-avr-linker-script.mjs` | idempotent copy-only `avr5/avr6.xn` transform (15/15) |
| `build-cores-avr.mjs`, `avr-family-hook.mjs` | deterministic core packs for 4 boards; registry hook (17/17) |
| `build-libs-avr.mjs`, `test-avr-pack-determinism.mjs` | five library packs, `--all`/`--only` named skip, 14/14 determinism |
| `build-catalog-avr.mjs`, `test-catalog.mjs` | catalog.json from verified packs (41/41) |
| `library-resolve.mjs`, `test-library-resolve.mjs` | plan §6.4 resolver prototype (14/14) |
| `build-golden-avr.mjs`, `test-golden-avr.mjs` | 9 hash/size golden vectors (146/146) |
| `avr-evidence-check.mjs`, `test-avr-evidence-check.mjs` | evidence shape/needle-vocabulary checker, never an engine (10/10) |
| `avr-release-gate.mjs`, `test-avr-release-gate.mjs` | audits §1/§9/§14, refuses forged `ready=true` (9/9) |
| `test-avr-all.mjs` | runs all 9 suites; no fake pass |

## Statically generated outputs

| Path | Purpose |
|---|---|
| `dist/packs/cores/avr/1.8.8/<board>/<flagsHash>/pack.tar.br` | 4 verified core packs |
| `dist/packs/libs/<name>/<version>/avr/<flagsHash>/pack.tar.br` | 5 verified library packs |
| `dist/packs/catalog.json` | catalog rows, all `verified.avr:false` |
| `eval/golden/avr/<board>/<sketch>/{sha256.json,sizes.json}` | reference identity only; no binaries, no serial evidence |
| `eval/corpus/avr/**` | 7 fixtures, all `status:"pending"`; `README.md` maps them to §9.2 |
| `eval/fixtures/needles.json` | canonical needle vocabulary copied verbatim from the main lane |

## Documentation

| File | Purpose |
|---|---|
| `../../docs/avr-pack.md` | pack sizes/hashes, provenance, immutability |
| `../../docs/avr-progmemo.md`, `avr-linker-script` notes in `progmem-fix/` | transform algorithms |
| `../../docs/avr-m1.md`, `avr-m2.md`, `avr-family.md` | M1/M2 gates and per-board verdict matrix |
| `../../docs/avr-libs.md`, `avr-catalog.md`, `avr-library-tiers.md` | library packs, resolver contract, D5 tiers |
| `../../docs/avr-golden.md`, `avr-evidence-check` notes in REPORT | golden rules, checker limits |
| `../../docs/avr-release-gate.md` | release audit and forgery refusal |

## Explicitly unverified here

- **L2**: no engine, no `serial.txt`/`telemetry.json`, no needle run; every corpus fixture is pending.
- **Browser pack consumption**: no wasm toolchain/WASI host/browser; `packs/verify.mjs` is only offline.
- **Runtime**: no `src/compile` edit (owned by another lane); resolver is a prototype only.
- **Hardware**: no physical board (§9.3 L3).
