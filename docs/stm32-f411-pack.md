# STM32F411 (NUCLEO_F411RE) real core pack — exact recipe

> **NATIVE-ONLY.** This pack is L1 (build) evidence. No L2 execution was measured
> and no `ready` flag is flipped. The registry (`main data/fqbns.json`) is NOT
> edited here — the parent session points it at this pack.

Branch `m0/stm32-fix1`, worktree `/home/danish1075/Pictures/wasm-worktrees/stm32`.
Read-only main: `/home/danish1075/Pictures/wasm-compiler`. The F411 flags are
hard-float Cortex-M4 **harvested from a real reference build**; F1 soft-float
flags (`cortex-m3`, `nofp`) are never reused.

## Commands (from worktree root)

```sh
SOURCE_DATE_EPOCH=0 node eval/m0/stm32/f411/f411-seam.mjs
SOURCE_DATE_EPOCH=0 node packs/build-core-f411.mjs
node /home/danish1075/Pictures/wasm-compiler/packs/verify.mjs \
  dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-Nucleo_64-pnum=NUCLEO_F411RE \
  --flags-hash 7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7
node --test packs/test-f411-core.mjs
```

## Harvest (all from the clean reference build)

- FQBN `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE`, core 2.12.0,
  arduino-cli 1.5.1, xpack-arm-none-eabi-gcc 14.2.1-1.1.
- Canary: `eval/m0/stm32/f411/sketch/sketch.ino` (Blink + Serial, `F4SWEEP_TICK`,
  float print — exercises the hard-float ABI; all prototypes declared).
- `compile_commands.json` + `build.options.json` copied verbatim into
  `eval/m0/stm32/f411/build/harvest/`; the GCC verbose link line is in
  `link-line.txt`.
- Exact direct object list: **187** unmodified GCC-built objects (SrcWrapper
  HAL/LL/port, requiredLibraries, F4 variant objects), plus `core/core.a`.
- Syslibs discovered with the pinned GCC's own `-mcpu=cortex-m4
  -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -print-libgcc-file-name` →
  `thumb/v7e-m+fp/hard`: 11 archives/CRT objects with sha256 in
  `f411-pack.json` → `libs`.
- Linker scripts: variant `…/STM32F4xx/F411R(C-E)T/ldscript.ld`
  (`--default-script`) + `…/system/ldscript.ld` (`--script`), merged into the
  pack-local, ld.lld-compatible `lnk/combined.ld` (MEMORY before `_estack`,
  `(READONLY)` stripped).
- Harvested ABI flags (canonical `abiFlagsFrom`):
  `-mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -Os -std=gnu++17
  -ffunction-sections -fdata-sections -fno-threadsafe-statics -fno-rtti
  -fno-exceptions`. Plus 12 harvested `-D` defines and 2 harvested GCC
  integer-type macros (`__INT32_TYPE__=long int`,
  `__UINT32_TYPE__=long unsigned int`) for library symbol mangling parity.
- **flagsHash** `7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7`
  (canonical over the harvested flags + defines).

## Pack

| Field | Value |
|---|---|
| Path | `dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-Nucleo_64-pnum=NUCLEO_F411RE/7cea09935768/pack.tar.br` |
| **bytes** | **5175892** |
| **sha256** | `d0df3218f4e5985d2c25585545d7910d138d37c4c44ed65c5fe8f07696f7356f` |
| **flagsHash** | `7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7` |
| files | 1613 (1409 headers + 1 core.a + 187 direct objects + 11 syslibs + 3 scripts + meta/plan) |
| builtAt | `1970-01-01T00:00:00.000Z` (`SOURCE_DATE_EPOCH=0`, fixed tar mtimes/modes) |
| verify | main `packs/verify.mjs` → **PASS** (2/2 with F1 pack, no flags filter) |

`plan.json` carries explicit `steps[]` (`sketch:clang`, `link:ld.lld`,
`objcopy:llvm-objcopy`) whose argv come from the harvested compile command and
link line, using `{{IN}}/{{OUT}}/{{INCLUDES}}/{{DEFINES}}/{{OBJS}}/{{LIBS}}/
{{SKETCH_OBJ}}/{{LINK_SCRIPT}}` placeholders. All 23 `includes[]` are pack-relative
`include/<index>`; objects/libraries are `/obj/...` and `/lnk/...`; **plan and
meta contain no absolute host path**. Serializer is read read-only from main
(`packs/pack-format.mjs`); no flag was hand-written.

## Native L1 seam (`eval/m0/stm32/f411-pack.json`)

Only the sketch is compiled by clang 21 using the pack plan (host native proof
expands pack-relative `-I` back to the harvested dirs and adds host
`--gcc-toolchain`/`-isystem` shims); ld.lld 19 is invoked directly against the
real GCC objects.

| Metric | Reference | Candidate | Δ |
|---|---:|---:|---:|
| `.text` | 12408 | 12444 | **+0.2901 %** |
| `.data` | 128 | 128 | 0 % |
| `.bss` | 1044 | 1044 | 0 % |
| `.rodata` | 1192 | 1188 | −0.3356 % |
| RAM | 1172 | 1172 | **0 %** |
| Flash proxy | 13728 | 13760 | +0.2331 % |

- **Unresolved strong symbols: 0**; ELF valid, `0x5000400, Version5 EABI, hard-float ABI`.
- §9.3 bands: text −10…+25 % pass, RAM ±10 % pass → **L1-build pass**.
- Reference sha `6561d9c7427c949c6999ebb3944769c8ae6bacf90adca0916aca34467f3f4c21`;
  candidate sha `b97f6294e3f57acf80a22ab03349d6c8c1064ba1a5c798cab27d17e30303c0ba`
  (matches main's earlier F411 L1 report byte-for-byte).

## Guards

`packs/test-f411-core.mjs` (6/6): F411 hard-float identity, steps/placeholders,
no absolute paths, pack-relative members, flagsHash parity + main verify, and
L1 evidence.

## Blockers / open items

- **L2 unclaimed** — no engine/runner in this worktree; `ready=false`.
- No browser run is asserted here; a frontend must consume the plan per
  `docs/stm32-browser-contract.md` and report its own measured result.
- The `gcc-ar` ar-index mtime still prevents byte-identical archives across two
  clean builds (see `docs/stm32-f1.md`); not faked.
- M1 under `clang.wasm`+WASI still pending; native clang/lld are host builds.
