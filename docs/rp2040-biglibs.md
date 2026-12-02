# RP2040 big-firmware L1 seam (8 direct libraries) — NATIVE ONLY

> **NATIVE ONLY — not browser.** This is an arduino-cli reference vs.
> clang + ld.lld comparison against the real pico core pack. No WASM runner,
> no engine execution, no serial/telemetry trace, no browser timing, **no L2
> claim**, `ready` stays `false`. Browser timing is out of scope in this
> worktree (no frontend repo/engine/runner here).

Board: **Pico 1** `rp2040:rp2040:rpipico` (family `rp2040`, core 6.0.0).
Evidence: `eval/m0/rp2040/biglibs/biglibs.json` (`"l1Verdict": "pass"`).

## 1. What was built

`eval/m0/rp2040/biglibs/biglibs.ino` (61 lines) instantiates and calls **eight
direct real libraries** in one sketch:

| # | library | version | origin | pack slug |
|---|---|---|---|---|
| 1 | Wire | 1.0 | rp2040 core | `wire` |
| 2 | SPI | 1.0 | rp2040 core | `spi` |
| 3 | Servo(rp2040) | 1.0.0 | rp2040 core | `servo` |
| 4 | SD | 2.0.0 | rp2040 core | `sd` |
| 5 | Adafruit NeoPixel | 1.15.5 | installed contributed | `neopixel` |
| 6 | Stepper | 1.1.3 | installed contributed | `stepper` |
| 7 | OneWire | 2.3.8 | installed contributed | `onewire` |
| 8 | Adafruit GFX Library | 2.0.0 | installed contributed | `gfx` |

Three more libraries are pulled in by real dependencies and also get real
packs: **SdFat 2.3.1** (`sdfat`), **SDFS 0.1.0** (`sdfs`), **Adafruit BusIO
1.17.4** (`busio`). Total: **11 immutable library packs, 66 real GCC objects
at link**. No upstream core or library source was edited.

The sketch uses real APIs: I2C request/read, SPI transfer, NeoPixel pixel
output, Servo write, Stepper step, OneWire search, SD file write, and a
GFXcanvas16 draw. `setup()` and `loop()` both exercise all eight.

## 2. Commands (from this worktree)

```bash
# reference (two clean deterministic builds) + library packs + clang/ld.lld seam
node packs/rp2040-biglibs.mjs
# determinism regression (pico first, then pico2, pico-w)
node packs/test-rp2040-deterministic.mjs
# main lane, from /home/danish1075/Pictures/wasm-compiler:
node packs/test-family-all.mjs && node packs/test-prune-pack.mjs \
  && node packs/test-rp2040-library-store.mjs
```

Provenance: all compile/link flags come verbatim from the pinned pico core
pack `plan.json` (`steps[id=sketch].argv`, `steps[id=link].argv`, `includes`,
`defines`, `libraries`); `-Map` is evidence-only. The only extra flags are the
determinism flags from `packs/rp2040-deterministic.mjs`
(`SOURCE_DATE_EPOCH=0`, `-ffile-prefix-map`, `-frandom-seed`) — debug metadata
only, and the reference build was confirmed reproducible across two different
build paths (ELF, BIN and UF2 hashes all match; recorded under
`determinism` in `biglibs.json`).

## 3. L1 deltas (candidate clang/ld.lld vs. arduino-cli GCC reference)

| metric | reference | candidate | delta |
|---|---|---|---|
| `.text` | 104,036 B | 104,584 B | **+548 B (+0.5267%)** |
| `.data` | 6,332 B | 6,168 B | −164 B |
| `.bss` | 5,104 B | 5,496 B | +392 B |
| RAM (`.data`+`.bss`+vectors/uninit) | 11,628 B | 11,856 B | **+228 B (+1.9608%)** |
| FLASH (boot2+text+rodata+exidx) | 111,796 B | 112,256 B | +460 B |
| UF2 bytes | 260,608 | 261,120 | +0.1965% |
| strong unresolved symbols | — | **0** | (11 weak) |
| ELF bytes | 3,764,760 | 5,906,060 | +57% — clang DWARF only, not firmware |

Hashes (sha256):

| artifact | reference | candidate |
|---|---|---|
| ELF | `5fdf42c15c280152608bd623c50fee12eecb595edcd2a5356960d627fff7070f` | `c7e6e3fdea3f777ff787dcf1fd3947639aed9dc27eedfcd81c833f98b70f7f4c` |
| UF2 | `453e79c3d8c11403e96738da1333cd2186e0fc0cd216ab623325fced4df525b1` | `04e8b0e7db0a3195a47b17ff6fea5b14247f0209a46fabafb6294803d146b3a3` |

The UF2 hashes differ between reference and candidate: clang and GCC are
different compilers and L1 is a **structural/delta band**, not byte identity.
Both UF2 files are valid (`picotool uf2 convert`), ARM/ELF32/soft-float are
confirmed on the candidate, and there are zero strong unresolved symbols.

**Verdict:** `l1Verdict: "pass"` under the `plan.md §9.3` band (text within
[−10%, +25%], |RAM| ≤ 10%, zero strong unresolved). Actual: +0.5267% text,
+1.9608% RAM, 0 unresolved. `l2Claimed: false`, `ready: false`.

## 4. Test totals (re-run from main-lane cwd)

| suite | result |
|---|---|
| `test-family-all.mjs` | 15 checks passed; no L2 verdict emitted |
| `test-prune-pack.mjs` | 7 tests passed |
| `test-rp2040-library-store.mjs` | 7 tests passed |
| `test-rp2040-deterministic.mjs` | 8 tests passed, 0 failed |

## 5. Blockers / remaining causes

- **Browser timing not performed**: this worktree has no frontend/engine/runner
  and no serial trace, so no L2 and no browser measurement is claimed. The
  task's "then browser timing" step belongs to a lane that owns the runtime.
- The 11 library packs carry real GCC objects from this reference build; the
  candidate only compiles the sketch TU with clang. That is the established
  L1 seam (same as `bigfirmware-seam.mjs` / `multilib`), not an in-page compile.
- Core-pack header gaps (ArduinoCore-API, deprecated AVR shims,
  `variants/generic/common.h`) are filled verbatim from the unmodified
  installed core and every such copy is recorded in `packGaps`.
- Determinism flags are debug-metadata-only: BIN/UF2 content is unchanged vs.
  an unflagged build (proven by `test-rp2040-deterministic.mjs`).
