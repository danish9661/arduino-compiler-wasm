# board-extra — real core packs + L1 seams for ATTiny85, STM32 F401RE, F429ZI

Lane: `m0/board-extra-r1` (permanent worktree). Read-only main:
`/home/danish1075/Pictures/wasm-compiler`. This lane only prepares artifacts and
evidence; **browser wiring is done later by the main collector**. `ready=false`
everywhere; no L2, no engine/runner claim, no upstream/web/main source edits.

## 1. Boards and where the FQBNs came from

| Board | FQBN (exact) | Source of truth |
|---|---|---|
| ATtiny85 | `ATTinyCore:avr:attinyx5:chip=85,clock=8internal,LTO=disable` | `~/.arduino15/packages/ATTinyCore/hardware/avr/1.5.2/boards.txt` lines 305, 317–326, 333–335, 345–347 (`attinyx5.menu.chip.85.build.mcu=attiny85`, `LTO=disable`, `f_cpu=8000000L`). The installed `arduino:avr@1.8.8` has **no** `arduino:avr:attiny85` (`arduino-cli board details -b arduino:avr:attiny85` → `Unknown FQBN`; only `gemma.build.mcu=attiny85`). |
| Nucleo F401RE | `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE` | `STMicroelectronics:stm32@2.12.0/boards.txt` lines 639–652. |
| Nucleo F429ZI | `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI` | same `boards.txt` lines 88–104 (**Nucleo_144**, not GenF4). |

ATTinyCore install (network authorised, pinned; nothing in main was edited):

```bash
# config in this lane: toolchain/arduino-cli-board-extra.yaml
/home/danish1075/bin/arduino-cli --config-file toolchain/arduino-cli-board-extra.yaml \
  core install ATTinyCore:avr@1.5.2
```

`arduino-cli core list` → `ATTinyCore:avr 1.5.2 1.5.2 ATTinyCore`. The config points only
at `http://drazzy.com/package_drazzy.com_index.json`; the two STM32 URLs in main's
config are omitted because one returns 404 and the STM32 core is already installed.

**Float ABI is read, never reused from F411**: `boards.txt` gives both F401RE and
F429ZI `-mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard`. `stm32-seam.mjs` parses
those properties (records `boards.txt` sha256 and the exact lines in each seam JSON)
and refuses to build if the harvested `-mcpu/-mfpu/-mfloat-abi/-mthumb` differ.
GCC's own `-print-libgcc-file-name` probe selected `thumb/v7e-m+fp/hard` for both
boards; the F1 `thumb/v7-m/nofp` was not reused.

## 2. Exact commands (all from this worktree)

```bash
cd /home/danish1075/Pictures/wasm-worktrees/board-extra

SOURCE_DATE_EPOCH=0 node eval/m0/board-extra/avr-seam.mjs
SOURCE_DATE_EPOCH=0 node eval/m0/board-extra/stm32-seam.mjs --board f401
SOURCE_DATE_EPOCH=0 node eval/m0/board-extra/stm32-seam.mjs --board f429
SOURCE_DATE_EPOCH=0 node packs/build-core-extra.mjs --all
SOURCE_DATE_EPOCH=0 node packs/build-manifests-extra.mjs
node packs/test-board-extra.mjs
node /home/danish1075/Pictures/wasm-compiler/packs/verify.mjs dist/packs/cores
```

`packs/pack-format.mjs` is a **verbatim copy of main** (sha256
`f0631fd75cec644384794ef4f9bfbb7755749c11115a486e7fe6a8c8ddc55dba`) and is the
only serializer used. The pack builder uses `abiFlagsFrom()` + `flagsHash()` on the
real `compile_commands.json`; no ABI flag is hand-written. `plan.json` and `meta.json`
contain only pack-relative paths (gate in builder + test).

### Main-lane regression (from read-only main cwd, `TMPDIR/TEMP/TMP=.tmp-vitest`)

| Command | Result |
|---|---|
| `node --test packs/test-f1-seam.mjs` | 5/5 pass |
| `node --test packs/test-f1-families.mjs` | 6/6 pass |
| `node --test packs/test-stm32-library-store.mjs` | 7/7 pass |
| `node --test eval/wasi-host/test.mjs eval/wasi-host/test-errno.mjs eval/wasi-host/test-real-clang.mjs eval/wasi-host/test-node-wasi-control.mjs` | 9/9 pass |
| **Total** | **27/27 pass** |

Note: the first attempt at the library-store test failed only because the
shell assignment `TMPDIR=TEMP=TMP=…` sets `TMPDIR` to the literal string
`TEMP=TMP=…`; with three separate assignments the tamper test passes (7/7).
No main source was edited.

Determinism: two complete pipeline runs (seams → packs → manifests) produced
identical bytes for all three packs. Arduino-cli's `arm-none-eabi-ar` writes
non-deterministic member timestamps, so the pack builder extracts the GCC core
objects, sorts member names and re-archives with `ar rcsD`; **object members are
byte-identical**, only container metadata is normalized (recorded in `meta.coreArchive`).
AVR uses the seam's `avr-ar rcsD` stripped archive.

## 3. Real core packs

| FQBN | pack (repo-relative) | bytes | sha256(pack) | flagsHash | files |
|---|---|---:|---|---|---:|
| `ATTinyCore:avr:attinyx5:chip=85,clock=8internal,LTO=disable` | `dist/packs/cores/avr/1.5.2/ATTinyCore-avr-attinyx5-chip=85,clock=8internal,LTO=disable/ab6c9c651262/pack.tar.br` | 186,257 | `7e01510963d702aa0862ab3abeddbfca6ec171943623086893c2077146787549` | `ab6c9c6512620106feeb681ebcba1a90c7a5f648f0e7e4346e1ae562360550fe` | 40 (30 headers, 1 core archive, 5 syslibs, 2 scripts, 3 steps) |
| `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE` | `dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-Nucleo_64-pnum=NUCLEO_F401RE/76f1d1c5f585/pack.tar.br` | 5,183,569 | `56243250994f55ab2ad48566cda26f0ac0dea5e42d3344abd09e6c7183dcc72e` | `76f1d1c5f585ad77e2aea4761119711e13a84ca37e296db1ef20725097b919c2` | 1,613 (1,409 headers, 187 direct GCC objects, 11 syslibs, 3 scripts, 3 steps) |
| `STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI` | `dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-Nucleo_144-pnum=NUCLEO_F429ZI/815cf0e8cd58/pack.tar.br` | 5,203,310 | `9d3ad3e5f6a5dd542fec0635bdbec3212dca61c39dde16eb7371b621a3f65491` | `815cf0e8cd58c71e9e8cf040aae8606b11de0ddc2d66128e45908f5aed94a88f` | 1,613 (same shape as F401) |

`node packs/verify.mjs dist/packs/cores` → **3/3 packs OK**; every pack also
verifies with `expectedFlagsHash` equal to its own `meta.flagsHash`.

## 4. L1 seams (native clang 21.1.8 + ld.lld, real GCC objects)

Recipe: arduino-cli reference build → harvest `compile_commands.json`, `core.a`,
exact direct object list, GCC syslibs and linker scripts → compile **only** the
sketch with clang → link directly with `ld.lld` against the unmodified GCC
artifacts → compare sections/RAM/unresolved to the GCC reference under plan §9.3
(text −10…+25 %, RAM ±10 %, 0 hard unresolved).

| FQBN | lld | `.text` ref → cand (Δ) | RAM ref → cand (Δ) | `.rodata` Δ | hard unresolved | verdict |
|---|---|---:|---:|---:|---:|---|
| ATTiny85 | 22.1.2 (rust 1.96 `gcc-ld/ld.lld`) | 842 → 850 B (+0.9501 %) | 13 → 13 B (0 %) | n/a | 0 | `L1-build pass` |
| F401RE | 19.0.1 (NDK r28) | 12,424 → 12,452 B (+0.2254 %) | 1,172 → 1,172 B (0 %) | 1,164 → 1,160 B (−0.3436 %) | 0 | `L1-build pass` |
| F429ZI | 19.0.1 (NDK r28) | 13,964 → 13,992 B (+0.2005 %) | 1,256 → 1,256 B (0 %) | 2,236 → 2,232 B (−0.1789 %) | 0 | `L1-build pass` |

Flash (`.text`+`.data`+`.rodata`): F401 13,716 → 13,740 B (+0.175 %);
F429 16,348 → 16,372 B (+0.1468 %). ELF validity: AVR `ELF32 EXEC, Atmel AVR
8-bit microcontroller, flags 0x99 EF_AVR_ARCH_AVR25`; ARM `EXEC`, hard-float ABI
flag set, `Machine: ARM`. `.hex`/`.bin` produced with `llvm-objcopy`.

Evidence:
`eval/m0/board-extra/{attiny85,f401,f429}-seam.json` (sha256 of reference and
candidate ELF, section table, undefined symbols, harvested argv, boards.txt
evidence, clang/lld argv + logs, negative controls). All seams have
`l2Claim:false`, `ready:false`.

## 5. Manifests and hook descriptor

- `data/fqbns-extra.json` — 3 FQBNs, 300 library rows, 0 packed rows; each entry
  carries repo-relative pack path, real sha256/bytes, flagsHash and the L1 verdict
  with deltas. No absolute paths.
- `data/fqbns/<slug>/libraries.json` × 3 — exactly 100 rows each in verbatim
  `data/top-100-libraries.json` order. Statuses: ATTiny85 91 `installable-not-packed`
  + 9 inherited `not-applicable-to-family`; each STM32 82 + 18. **No `packed` row**:
  no library pack was built for these FQBNs, so no sha256/bytes are claimed.
- `packs/families-board-extra.mjs` — lane-local descriptor (main `families.mjs`
  untouched). Exposes the three verified profiles with `ready:false`, pack
  hashes/sizes read from the real pack reports, and a named skip
  (`BOARD-EXTRA-FQBN-NOT-HARVESTED`) for every unharvested FQBN.
- `packs/test-board-extra.mjs` → `eval/board-extra-test.json`: **55/55 cases pass**
  (3 measured L1, 3 verified packs, 0 named blockers needed, 300 manifest rows).

## 6. Blockers / known limits (honest, not hidden)

1. **ATTiny85 core** — `arduino:avr@1.8.8` does not contain the board; pinned
   `ATTinyCore:avr@1.5.2` was installed from the drazzy index. Its default LTO menu
   is `enable`, so the pack uses `LTO=disable`: GCC LTO IR cannot be linked by
   `ld.lld` (plan D4). No LTO flag was added by hand — the menu option is part of
   the FQBN and appears verbatim in the harvested argv.
2. **AVR lld version** — LLD 19.0.1 fails with `R_AVR_7_PCREL out of range: 90/92
   is not in [-64, 63]` on ATtiny85 objects (same upstream bug as main's UNO
   report). LLD 22.1.2 links cleanly; the negative control log is
   `eval/m0/board-extra/attiny85/build/harvest/lld19-link.log`. GNU `avr25.xn`
   `KEEP(SORT(*)(.ctors/.dtors))` is translated into a **pack-local copy**
   (`lnk/avr25-lld.xn`); upstream is untouched. GCC objects are debug-stripped.
3. **AVR `F()`/PROGMEM** — the ATtiny85 canary has no `Serial` and deliberately
   uses no `F()`; the clang-`progmem` path measured in main's UNO slice is
   therefore **not re-measured here**. A pack-local transformed `avr/pgmspace.h`
   would be required before claiming that path on this board. Recorded in the
   pack `plan.notes` and the seam notes.
4. **No library packs** — library manifests are honest statuses only. Wiring a
   library into the browser still needs its own GCC pack under the matching
   flagsHash.
5. **No L2 / no browser** — no engine/runner exists in this lane; `ready` stays
   false in every artifact. The main collector decides exposure after L2 evidence.
6. Other pnums (e.g. `GenF4:pnum=GENERIC_F429ZETX`, `BlackPill F401CC`) are
   **named skips**, not inferred profiles: each needs its own harvest.

## 7. Rollback

Remove `data/fqbns-extra.json`, the three `data/fqbns/<slug>/` manifests, the three
`packs/*-pack-report.json` and the three `dist/packs/cores/**` directories; the
main lane's registries and `families.mjs` are unaffected. Nothing in this lane is
referenced by the browser until the collector imports it.
