# AVR core pack — build, verify, immutability (M0/M1)

## Result (measured in this worktree)

| Field | Value |
|---|---|
| Pack | `dist/packs/cores/avr/1.8.8/arduino-avr-uno/c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br` |
| bytes | **950,205** (0.906 MiB) |
| sha256 | `c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224` |
| flagsHash | `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03` |
| files | 420 |
| verify | `node packs/verify.mjs dist/packs` → `PASS … 1/1 packs OK` |
| deterministic | four builds (CLI ×2, family hook ×2) produced the identical sha256 — `packs/test-avr-pack-determinism.mjs` 14/14 |

### Board coverage (same canonical serializer)

| FQBN | slug | bytes | sha256 | flagsHash | MCU / script / data start | bootloader |
|---|---|---:|---|---|---|---|
| `arduino:avr:uno` | `arduino-avr-uno` | 950,205 | `c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224` | `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03` | atmega328p / avr5.xn / `0x800100` | `optiboot_atmega328.hex` |
| `arduino:avr:nano:cpu=atmega328old` | `arduino-avr-nano-cpu-atmega328old` | 951,384 | `384ec62a3c9eb36e14a51bb917b312049a7a29aaa3436c4e9294463a5649be72` | `7ea73029e8b29ab6a38e3c0608f7a51585aad666e8c7c371c792ec30724510e8` | atmega328p / avr5.xn / `0x800100` | `ATmegaBOOT_168_atmega328.hex` |
| `arduino:avr:mega:cpu=atmega2560` | `arduino-avr-mega-cpu-atmega2560` | 960,675 | `f09e455fc01c5535c51e12d0ec0f56c4f8fddf013e2fc99f7c85f676b074eceb` | `1f9bcfad6ab7c543a0926243b096e95e7530884d7dde172ecf13834564d47110` | atmega2560 / avr6.xn / `0x800200` | `stk500boot_v2_mega2560.hex` |
| `arduino:avr:leonardo` | `arduino-avr-leonardo` | 968,415 | `68c53f0bceac9007db3c49ae3e41b78a1b441163bf764f1097e2774b36617eb3` | `5556439be5b84f94857f6704d230021112903aea80b952d995288f21f0bdb284` | atmega32u4 / avr5.xn / `0x800100` | `Caterina-Leonardo.hex` |

These hashes supersede the earlier `bccf5395…`/`c3e43fbc…`/`8d5f68fb…`/`50419535…` set:
the plan's sketch step was missing `{{DEFINES}}`, which made `F_CPU` undefined when the
browser-side argv was expanded, and Nano's variant forwards to `../standard/pins_arduino.h`.
Both are pack-content fixes (new immutable hashes), not flag changes; `flagsHash` is unchanged.

`arduino:avr:attiny85` has **no pack**: `arduino-cli compile -b arduino:avr:attiny85 …`
exits 1 with `Error during build: Invalid FQBN: board arduino:avr:attiny85 not found`
(and `arduino-cli board details -b …` → `Error getting board details: Unknown FQBN: board
arduino:avr:attiny85 not found`). It is absent from `boards.txt` (ATTinyCore is a separate
package). The hook leaves a named stub; no flags are guessed.

All four: `node packs/verify.mjs dist/packs` → **4/4 packs OK**. Board identity is
harvested from `boards.txt` (`build.mcu`, `build.f_cpu`, `build.variant`, board define and
`bootloader.file`); the linker script and `-Tdata` come from the pinned avr-gcc device spec
(`avr-gcc -mmcu=… -Wl,--verbose` selected `avr5.xn`/`avr6.xn`). avr6 raw script sha
`d23fc3f99d99594d8ff774fab7a9d306431134478640960f1b7ae5d0e45a6145`, transformed
`be6705a0028a1c3fee41c99fa27a8d2785f749af5120f918b4f1342e3e09e969`. Library/crt paths
switch with the MCU arch (`avr5` → `avr6`). Leonardo is fully harvested (its USB defines
`USB_VID`/`USB_PID`/`USB_MANUFACTURER`/`USB_PRODUCT` come from `boards.txt`). Only attiny85
remains a **named stub** with the exact CLI error above — no flags guessed.

`flagsHash` inputs (canonical JSON of `defines` + `abiFlags`, from the harvested
`compile_commands.json`, plan §5.4):

- `defines`: `-DF_CPU=16000000L`, `-DARDUINO=10607`, `-DARDUINO_AVR_UNO`, `-DARDUINO_ARCH_AVR`
- `abiFlags`: `-Os`, `-std=gnu++11`, `-fno-exceptions`, `-ffunction-sections`, `-fdata-sections`, `-fno-threadsafe-statics`

No flag was hand-added. `-fno-lto` (and removal of `-flto`/`-fuse-linker-plugin` from the
link recipe) comes from the harvested strings; `-fpermissive`, `-MMD`, `-g` are not ABI flags
and are dropped/translated per plan §7.

## Exact commands

```bash
cd /tmp/opencode/wasm-m0/avr
node packs/build-cores-avr.mjs                 # harvest + transform + strip + pack + self-verify
node packs/verify.mjs dist/packs               # canonical offline gate
node packs/verify.mjs dist/packs --flags-hash c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03
```

`packs/pack-format.mjs` and `packs/verify.mjs` are verbatim copies of the main lane's
canonical contract (sha256 `6b329fa2…` and `f1ba38b7…`); the main folder was only read.

## Determinism audit (new finding, fixed)

Two builds with the *same* `flagsHash` `c258fcb9…` had different bytes:

| Build | bytes | sha256 | Cause |
|---|---:|---|---|
| before (earlier local build) | 950,255 | `a4972739fea6c7e7f1152e4b6fb7737db38ab9ca090f95caa89173aa0364b486` | `meta.cliArgs[3]` held the **absolute** canary sketch path (`/tmp/opencode/wasm-m0/avr/eval/m0/avr/sketch`), which changes with the worktree; a differently sized path yields different pack bytes |
| hook build reported from the main lane | 950,283 | `eacdb3d7…` | same class of machine-specific provenance (different absolute checkout path) |
| after (canonical provenance) | 950,204 | `bccf539592eb0d83d3d76c94d7aaffc110565390dcf021421451f02d6840f136` | logical worktree-relative sketch path `eval/m0/avr/sketch`; `builtAt` from `SOURCE_DATE_EPOCH` (default 0 → `1970-01-01T00:00:00.000Z`) with `sourceDateEpoch` recorded |
| **current (plan `{{DEFINES}}` + Nano variant fix)** | **950,205** | `c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224` | same deterministic provenance rules; only `plan.json` and one extra Nano header changed |

`meta.json` had no wall-clock timestamp before the fix (`builtAt` was already a fixed
string), but it **did** carry machine-specific paths. Both problems are now closed:
`builtAt` is derived only from `SOURCE_DATE_EPOCH`, and `cliArgs` is path-independent.
`packs/test-avr-pack-determinism.mjs` asserts four identical shas, fixed epoch,
no absolute path in `cliArgs`, sorted tar members, mode `0644`, mtime 0, type `0`, and
`verify.mjs` 1/1. A rebuild under a *different* `SOURCE_DATE_EPOCH` intentionally produces
a new hash (visible via `meta.sourceDateEpoch`).

Negative controls exercised:
- `--flags-hash 000…0` → `FAIL … flagsHash collision with caller` (stop-the-line rule).
- one flipped byte in a copy of the pack → `FAIL … Decompression failed`.
- first implementation used `ar rcs` (member mtimes) → different sha on rebuild; changed to
  `ar rcsD` and rebuild is now byte-identical. **No pack was published until this was fixed.**

## What is in the pack

```
meta.json       provenance, flagsHash, sha256 of all 420 other files
plan.json       schema-1 steps with {{IN}}, {{OUT}}, {{INCLUDES}}, {{LINK_SCRIPT}},
                {{CRT}}, {{OBJS}}, {{CORE}}, {{LIBS}}, {{BUILD}} placeholders
include/core/   45 Arduino AVR core headers, original layout
include/variant/pins_arduino.h
include/system/ 363 avr-gcc/avr-libc headers incl. TRANSFORMED avr/pgmspace.h
obj/core.a      plain (non-LTO) GCC objects, debug stripped
link/avr5.xn    TRANSFORMED LLD-accepted linker script
link/{libgcc,libc,libm,libatmega328p}.a, link/crtatmega328p.o  (debug stripped)
link/optiboot_atmega328.hex
NOTICE          licence + transform provenance
```

Transform provenance (both operate on pack-local copies; upstream hashes unchanged):

- `avr/pgmspace.h` `5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45` →
  `d3308d89895f616571188180f59ca6c539dc05b85221d7510c2c7b23a7b5d9c6`
  (`packs/avr-progmemo.mjs`)
- `avr5.xn` `064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954` →
  `e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422`
  (`packs/avr-linker-script.mjs`)

## Cold-budget comparison (plan §10)

Plan §10 target: first build ever ≤ 12 s desktop; the cold cost is dominated by the
~80 MB `clang.wasm`, not the core pack. This AVR core pack is **950,205 B (0.906 MiB)**,
versus the rp2040 pack's measured **14,679,678 B (14.002 MiB)**: **6.47 % of the size,
~15.4× smaller**.

Arithmetic only, at **20 Mbit/s = 2,500,000 B/s**: AVR pack **0.380 s** vs rp2040 **5.872 s**
of transfer, a **5.492 s** difference. This is *not* a browser measurement: no browser run
exists in this lane, so **cold/warm/edit latency for AVR is UNVERIFIED**. The §10
`eval/bench-first-run.mjs` equivalent must measure it when the toolchain and engine exist;
do not turn this arithmetic into a time claim.

## Immutable-pack rule

1. A pack is identified by `(family, coreVersion, fqbn, flagsHash)` and its content sha256.
   The directory name is the `flagsHash`; never rename a pack under an existing hash.
2. Every byte is covered: `meta.files` holds the sha256 of each member (including
   `plan.json`); `meta.json` is self-hashed from its canonical bytes. `verify.mjs` rejects
   missing, modified or **unreferenced** files, schema drift, and any flagsHash mismatch.
3. Reproducibility: deterministic USTAR headers (fixed mtime), `ar rcsD`, no wall-clock
   `builtAt`, brotli quality 5 / LGWIN 20. A rebuild with identical inputs must reproduce
   `c4c2bd78…` exactly (`SOURCE_DATE_EPOCH` unset); if it does not, stop and find the
   nondeterminism before publishing.
4. Changing any flag, header transform, core version or toolchain version changes the hash
   and requires a **new** pack, a new `plan.json` reference and a fresh M0/M1 measurement.
5. Runtime must refuse a pack whose `flagsHash` differs from the project's plan. There is no
   in-place update and no mutation after publication.

## Rollback

Delete the AVR pack directory (or point the family at a previous `flagsHash` directory).
No family `ready` flag is flipped by pack creation; L2 remains pending (no engine here).
