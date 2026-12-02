# Flag table — measured M0 translations (GCC → clang/lld)

Generated from `eval/m0/*/REPORT.md` on 2026-11-27. This is **evidence**, not a licence to add
flags by hand: plan §7 is the only sanctioned translation matrix, and invariant §3.5 requires
every ABI-affecting flag to come from the pack's `plan.json`, harvested from
`compile_commands.json`. Regenerate this file when the real pack builders land.

## stm32 — `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` (core 2.12.0)

| Class | Flags |
|---|---|
| Kept verbatim | `-mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -Os -std=gnu++17 -ffunction-sections -fdata-sections -fno-threadsafe-statics -fno-rtti -fno-exceptions -fno-use-cxa-atexit -DNDEBUG -w`, all `-D`/`-I` in original order, `-fmacro-prefix-map` |
| Added from GCC identity | `-fgnuc-version=14.2.1` (headers require `GNUC >= 6.3`; codegen unaffected) |
| Dropped + logged | `--param max-inline-insns-single=500`, `-MMD`, response file expanded (flags kept) |
| Added for direct link | `-isystem` for GCC C++ headers (`include/c++/14.2.1`, `arm-none-eabi/thumb/v7e-m+fp/hard`) |
| Link roots/objects | exact 187 GCC objects + `core.a` + `crt0/crti/crtbegin/crtend/crtn` + `libstdc++_nano/libc_nano/libm_nano/libgcc` |

**Hard float must stay.** F411 is `-mfloat-abi=hard`; forcing soft float would silently corrupt
float arguments against the GCC-built core.

## rp2040 — `rp2040:rp2040:rpipico` (core 6.0.0)

| Class | Flags |
|---|---|
| Kept verbatim | `-march=armv6-m -mcpu=cortex-m0plus -mthumb`, `-Os -std=gnu++23 -ffunction-sections -fdata-sections -fno-exceptions -fno-rtti -Werror=return-type`, all `-D`/`-I`/`-iprefix`/`-iwithprefixbefore` in order (including `@platform_def.txt`, `@platform_inc.txt`, `@core_inc.txt`) |
| Dropped + logged | `-Wno-psabi`, `-MMD`, `-pipe`, `-Wno-volatile`; from link line: `--cref`, `--check-sections`, `--warn-common`, `--no-warn-rwx-segments`; all `-Wl,` prefixes stripped |
| Added for direct invocation | `--target=thumbv6m-none-eabi`, `-mfloat-abi=soft`, six GCC sysroot `-isystem` dirs |
| Link roots | `-u _printf_float -u _scanf_float`, all `--undefined=` runtime-init roots, all `--wrap=` entries. **Omitting the float roots drops ~23 KB and fails L1.** |

## avr — `arduino:avr:uno` (core 1.8.8, rebuilt `-fno-lto`)

| Class | Flags |
|---|---|
| Kept | `-mmcu=atmega328p`, `-Os`, `-std=gnu++11`, all `-D`/`-I` in order |
| Dropped + logged | `-fpermissive`, `-flto`, `-fno-fat-lto-objects`, `-fuse-linker-plugin`; `-Wno-error=narrowing` → `-Wno-narrowing`; `-flto` removed from `compiler.c.elf.flags` |
| Added | `-target avr`, GCC builtin `-isystem` dirs |
| Requirements | **lld ≥ 22** (lld 19 fails `R_AVR_7_PCREL` and `R_AVR_DIFF16/32`; 22.1.2/22.1.8/23.1.1 pass), stripped/`-g0` pack objects, NEW lld-compatible linker script (pack-local copy, upstream untouched) |
| PROGMEM fix | Sanctioned **pack-local header transform**: `__ATTR_PROGMEM__` → `address_space(1)`, `PSTR` returns a generic pointer via integer round-trip. Upstream header untouched; `.data` 42→22 B, RAM 212→192 B, literals moved to flash (0x0068/0x0076). No `-D` flag. L2 `F()` needle still pending. |

## esp32 — `esp32:esp32:esp32` (core 3.3.10)

| Class | Flags |
|---|---|
| Dropped + logged | `-mlongcalls`, `-mtext-section-literals`, `-mdisable-hardware-atomics`, `-mfix-esp32-psram-cache-issue`, `-mfix-esp32-psram-cache-strategy=memw`, `-fstrict-volatile-bitfields`, `-fno-tree-switch-conversion` |
| Added for Xtensa | `-fintegrated-as`; `-Xclang -target-feature -Xclang -fp` for soft float (no `-mfloat-abi` in the Espressif driver) |
| Requirements | espressif/llvm-project `esp-22.1.4_20260825` with Xtensa experimental + two WASI patches; lld with `R_XTENSA_SLOT0_OP` thunks |
| Open blockers | no local Xtensa backend; GNU-ld-only linker script constructs (`REGION_ALIAS` before declaration in C3 `memory.ld:84`); ESP image writer required (`llvm-objcopy -O binary` writes 281 MB) |

## Regeneration rule

When `packs/build-cores.mjs` lands, it must emit `plan.json` with these exact argv lists and a
`flagsHash` over the ABI-affecting subset. This file is then regenerated from the emitted plans,
not from memory. Any flag present in the reference but absent here is a stop-the-line bug
(agent.md §4.3).
