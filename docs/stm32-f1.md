# STM32F1 (Blue Pill F103C8) harvest / pack / native L1 — measured record

Branch `m0/stm32-fix1`, worktree `/home/danish1075/Pictures/wasm-worktrees/stm32`.
Read-only main: `/home/danish1075/Pictures/wasm-compiler`. No upstream source,
`plan.md`, `agent.md` or main-lane file was edited. No commits/pushes.

**Verdict: L1-build pass (native, measured). L2 NOT claimed. `ready=false`.**

## 1. Harvest (no guessed flags)

Target: `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` (verified with
`arduino-cli board details`). Core 2.12.0, arduino-cli 1.5.1,
xpack-arm-none-eabi-gcc 14.2.1-1.1. Canary: `eval/m0/stm32/f1/sketch/sketch.ino`
(Blink + Serial, `F1SWEEP_TICK` needle, integer-only transcript, prototypes declared).

Reproducer: `SOURCE_DATE_EPOCH=0 node eval/m0/stm32/f1/f1-seam.mjs`.

Harvested into `eval/m0/stm32/f1/build/harvest/`:
- `compile_commands.json`, `build.options.json` (copies of the reference build outputs),
  `plan.json` (ABI plan built with the **canonical** `abiFlagsFrom` extractor),
  `link-line.txt` (raw GNU driver link line), `clang-argv.json`, `lld-argv.json`,
  `libs.json`, `reference-compile.log`, `commands.log`.
- `core/core.a` from the reference build, and the **exact direct object list**
  from the link line: **191** unmodified GCC-built objects (SrcWrapper HAL/LL/port,
  requiredLibraries, F1 core/variant objects). `core.a` alone does not link.
- All harvested `-I` directories (24; the user sketch dir is excluded, leaving
  23 pack dirs / 1346 headers) mapped to pack-relative `include/<index>` paths.
  The plan stores **no absolute host paths**; the absolute dirs are read from
  `compile_commands.json` at build time only.
- Linker scripts: variant `…/variants/STM32F1xx/F103C8T_F103CB(T-U)/ldscript.ld`
  (`--default-script`) + `…/system/ldscript.ld` (`--script`). Pack-local
  `lnk/combined.ld` merges them for ld.lld: MEMORY block moved above `_estack`,
  `(READONLY)` attributes stripped, `INSERT AFTER .bss` kept.
- GCC syslibs discovered with the pinned GCC's own
  `arm-none-eabi-gcc -mcpu=cortex-m3 -mthumb -print-libgcc-file-name` →
  **`thumb/v7-m/nofp`** (soft float). 11 archives/CRT objects harvested with
  paths, bytes and sha256 in `eval/m0/stm32/f1-seam.json` → `libs`:
  `libgcc.a`, `libc.a`, `libm.a`, `libc_nano.a`, `libm_nano.a`,
  `libstdc++_nano.a`, `crt0.o`, `crti.o`, `crtbegin.o`, `crtend.o`, `crtn.o`.

ABI flags harvested verbatim (soft float — **no** `-mfpu`, **no**
`-mfloat-abi=hard`, no F411 `cortex-m4`/`v7e-m+fp/hard` reuse):

```
-mcpu=cortex-m3 -mthumb -Os -std=gnu++17 -ffunction-sections -fdata-sections
-fno-threadsafe-statics -fno-rtti -fno-exceptions
```

`flagsHash` (canonical `sha256(canonicalJSON({defines, flags}))`):
`5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377`

## 2. Deterministic core pack

Builder: `packs/build-core-f1.mjs`. Serializer: `packs/pack-format.mjs`, a
**verbatim copy** of main's canonical serializer
(sha256 `f0631fd75cec644384794ef4f9bfbb7755749c11115a486e7fe6a8c8ddc55dba`).
Verifier: `packs/verify.mjs`, verbatim copy of main's verifier
(sha256 `f1ba38b7c6f5f8ba40ce27c3990eebbd5c9f03b884e42af8067a541d50bdbcff`).

| Field | Value |
|---|---|
| Pack | `dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-GenF1-pnum=BLUEPILL_F103C8/5509950b606e/pack.tar.br` |
| **bytes** | **3373834** |
| **sha256** | `8ed7121555716d366c58aaf44d4ebe19044aa05d8814fb90438f0fc21e0a5422` |
| **flagsHash** | `5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377` (unchanged — ABI flags/defines unchanged) |
| files | 1554 (1346 headers + 1 core.a + 191 direct objects + 11 syslibs + 3 scripts + meta/plan) |
| builtAt | `1970-01-01T00:00:00.000Z` (`SOURCE_DATE_EPOCH=0`, fixed tar mtimes/modes) |
| verify | `node packs/verify.mjs dist/packs/cores/stm32 --flags-hash <hash>` → **1/1 PASS** (also passes with main's verifier) |

Report: `packs/f1-pack-report.json`. No header/object is omitted (`meta.omitted`
all empty); no core or library source was patched.

The regenerated `plan.json` fixes the browser blocker (`web/BIGFIRMWARE.md`):
it now has explicit `steps[]` — `sketch:clang`, `link:ld.lld`, `objcopy:llvm-objcopy`
— whose argv are harvested verbatim from `compile_commands.json` and the GCC
verbose link line, using `{{IN}}/{{OUT}}/{{INCLUDES}}/{{DEFINES}}/{{OBJS}}/
{{LIBS}}/{{SKETCH_OBJ}}/{{LINK_SCRIPT}}` placeholders. `includes[]` are now
pack-relative (`include/<index>`), `directObjects[]`/`libraries[]` are
`/obj/...` and `/lnk/...`, and no absolute machine path is stored in the pack.
Guard: `packs/test-f1-plan-browser.mjs` (5/5). Consumer contract:
`docs/stm32-browser-contract.md`.

## 3. Native L1 seam (plan §9.3)

Only the sketch is compiled by native clang 21.1.8 with the harvested plan
(shims: `--target=arm-none-eabi`, `--gcc-toolchain`, `-fgnuc-version=14.2.1`,
two `-isystem` paths into the pinned GCC's `thumb/v7-m/nofp` C++ headers).
`ld.lld` 19.0.1 is called **directly** against the real GCC objects and syslibs.
Evidence: `eval/m0/stm32/f1-seam.json`; full argv in `build/harvest/`.

| Metric | Reference (GCC) | Candidate (clang + lld) | Δ |
|---|---:|---:|---:|
| `.text` | 11336 | 11360 | +0.2117 % |
| `.data` | 124 | 124 | 0 % |
| `.bss` | 1024 | 1024 | 0 % |
| `.rodata` | 1132 | 1128 | −0.3534 % |
| **RAM** (`.data`+`.bss`) | 1148 | 1148 | **0 %** |
| Flash proxy | 12592 | 12612 | +0.1588 % |

- **Unresolved strong symbols: 0** (required); weak undefined are harmless.
- §9.3 bands: `.text` −10…+25 % → **pass**; RAM ±10 % → **pass**; ELF valid
  (magic, ARM, EXEC, **`soft-float ABI`**: `0x5000200, Version5 EABI, soft-float ABI`).
- `llvm-objcopy -O binary` section-scoped: 12920 B; ihex also produced.
- L1 **only**: L2 not measured (no frontend/repo/engine/runner in this worktree).

## 4. Determinism (two clean builds, `SOURCE_DATE_EPOCH=0`)

Reproducer: `SOURCE_DATE_EPOCH=0 node eval/m0/stm32/f1/determinism.mjs`;
evidence `eval/m0/stm32/f1/determinism.json`. Two clean dirs `det-a`/`det-b`.

| Artifact | Equal? | Note |
|---|---|---|
| `sketch.ino.elf`, `.bin`, `.hex` | **yes** | firmware bytes byte-identical |
| `build.options.json`, `sketch/sketch.ino.cpp` | yes | |
| `compile_commands.json`, `sketch.ino.map` | no | absolute build dir `det-a` vs `det-b` embedded (first diff at byte 405 / 137) |
| `core/core.a` | **no** | 2 differing bytes: GNU **ar symbol-table member header mtime** field (offsets 24–35; zero-based offsets 32–33: `…62` vs `…71`). All real object members have mtime 0. |
| pack built from each dir | no | `obj/core.a` differs by those 2 bytes; `meta.json` differs because it stores `core.a`'s sha256 |

**Honest verdict: PARTIALLY deterministic.** The firmware output is fully
deterministic; the archive/pack is not byte-identical across two clean
arduino-cli builds because `gcc-ar` writes wall-clock time into the ar index,
ignoring `SOURCE_DATE_EPOCH`. No upstream command/flag was edited to hide this;
no fake-pass claim is made.

## 5. Families/hook descriptor and tests

`packs/families-stm32-f1.mjs`: implemented harvest hook for the single verified
F1 profile; `ready=false`, `l1=true`, `l2Claim=false`. Profile values are read
from the seam/pack reports (no guessed flags). Named skip
`F1-PNUM-NOT-HARVESTED` applies to **every** other `GenF1:pnum=*` (examples
`BLUEPILL_F103C6`, `BLUEPILL_F103CB`, `BLACKPILL_F103C8`, `BLACKPILL_F103CB`,
`MAPLEMINI_F103CB`, `GENERIC_F103C8TX`, `GENERIC_F103CBTX`, plus the rule) with
the reason that defines/includes/linker script/objects/syslibs must be
re-harvested, never inferred. Out-of-scope boards (e.g. F411) get a separate
named skip. Hooks: identity include tree, real pack-local `f1-link/combined.ld`,
empty boot artifacts, no ESP image.

Test totals (this lane): F1 seam `5/5`, F1 descriptor `6/6`,
browser-plan guard `5/5`, pack verify `1/1` → **17/17**. Main-lane re-run
(read-only, no writes to main):
`packs/test-stm32-library-store.mjs` **7/7**,
`node --test eval/wasi-host/test.mjs eval/wasi-host/test-errno.mjs` **7/7**
(4 + 3). Combined reported total: **31/31** checks pass.

## 6. Blockers / open items

- **L2 unclaimed**: no engine/runner exists in this worktree; transcript/timing
  parity and the `ready` flip remain for a later lane.
- **Pack/archive determinism** blocked by `gcc-ar` ar-index mtime (§4); a
  pack-local normalization would be a new transform, not claimed here.
- **Other F1 pnums** are named skips, not guessed profiles; each needs its own
  arduino-cli harvest.
- **M1 pending**: the same argv must be re-run under `clang.wasm` + WASI and the
  linker-script transforms re-checked; native clang/lld here are host builds.
- Packaging note: section-scoped bin/ihex only; a plain `llvm-objcopy -O binary`
  on the lld ELF would span the FLASH→RAM gap (stm32 consumes the ELF).
