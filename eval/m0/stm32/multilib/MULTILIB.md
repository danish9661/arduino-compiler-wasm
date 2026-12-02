# Multi-library seam proof — stm32 / NUCLEO_F411RE (hard float)

**Verdict: L1-build pass — L1 (build) only. No L2 claim.**

## What was proved

The multi-library sketch (`eval/m0/stm32/multilib/sketch/sketch.ino`) exercises
**three real STM32 core libraries at once: Wire + SPI + EEPROM** (GCC-built object
counts: `Wire`=2, `SPI`=2, `EEPROM`=1).
Only the sketch was recompiled by native clang 21 using flags harvested verbatim
from the reference `compile_commands.json`, then linked by calling `ld.lld` 19
**directly** (no clang driver spawn) against the **real, unmodified GCC-built**
Arduino STM32 core + Wire/SPI/EEPROM objects and the pinned GCC's newlib-nano/libgcc.
No core or library source was edited, renamed or patched.

## Commands

```sh
cd /tmp/opencode/wasm-m0/stm32
node eval/m0/stm32/multilib/run.mjs
```

Exact argv for every step is in `build/harvest/{clang-argv.json,lld-argv.json,commands.log}`;
the raw reference link line is in `build/harvest/link-line.txt`.

## Measured results

| Metric | Reference (GCC) | Candidate (clang + lld) | Delta | Delta % |
|---|---:|---:|---:|---:|
| `.text` | 21916 | 21944 | 28 | 0.1278% |
| `.data` | 160 | 160 | 0 | 0% |
| `.bss` | 9584 | 9580 | -4 | -0.0417% |
| `.rodata` | 1840 | 1840 | 0 | 0% |
| `.isr_vector` | 408 | 408 | 0 | —% |

Flash proxy (`.text`+`.data`+`.rodata`): 23916 → 23944 bytes (0.1171%).
RAM (`.data`+`.bss`): 9744 → 9740 bytes (-0.0411%).

- Unresolved **strong** symbols: **0** (0 required). Weak undefined: `__deregister_frame_info`, `initVariant`, `__register_frame_info`, `_Z12serialEvent2v`.
- ELF valid: magic true, ARM true, EXEC true, **hard-float ABI true**.
- `.init_array`: 24 B reference / 24 B candidate — both contain `premain`, `frame_dummy` and the two `_GLOBAL__sub_I_*` constructors.
- sha256 reference: `a073b69d41494611e19c3c9d22d27886cbc4f5153afdb7b41a9ed333d2b29df3`
- sha256 candidate: `2230bb8101e8ea02bdfa034f969a0d045019e8c744cb09f8a093a75f84a68ac1`
- `llvm-objcopy -O binary`/ ihex both succeeded (24404 B binary).

## Flags

- Compiler from `compile_commands.json`: `/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/bin/arm-none-eabi-g++`
- **Kept verbatim (ABI):** `-mcpu=cortex-m4 -mfpu=fpv4-sp-d16 -mfloat-abi=hard -mthumb -Os -std=gnu++17 -ffunction-sections -fdata-sections -fno-threadsafe-statics -fno-rtti -fno-exceptions -fno-use-cxa-atexit -DNDEBUG -w`, all harvested `-D`/`-I` in order, and `-fmacro-prefix-map`.
- **Dropped/logged:** `@/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multilib/build/reference/sketch/build.opt (response file expanded; flags kept verbatim)`, `--param max-inline-insns-single=500`, `-MMD`, `/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multilib/build/reference/sketch/sketch.ino.cpp (source re-added explicitly)`.
- **Added clang shims:** `--target=arm-none-eabi`, `--gcc-toolchain=/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1`, `-fgnuc-version=14.2.1`, `-isystem/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/arm-none-eabi/include/c++/14.2.1`, `-isystem/home/danish1075/.arduino15/packages/STMicroelectronics/tools/xpack-arm-none-eabi-gcc/14.2.1-1.1/arm-none-eabi/include/c++/14.2.1/arm-none-eabi/thumb/v7e-m+fp/hard`. `-fgnuc-version` is compiler identity only (core headers require GCC ≥ 6.3); the two `-isystem` paths are the pinned GCC's libstdc++ headers, which clang does not ship for ARM.
- **Linker-script transforms required by ld.lld:** Moved MEMORY block above _estack (ld.lld rejects forward ORIGIN(RAM)). Stripped (READONLY) output-section attributes (ld.lld: "symbol not found: READONLY"). Merged variant --default-script + system --script (ld.lld has no --default-script); kept INSERT AFTER .bss.
- **Dropped link flags:** `--specs=nano.specs -> explicit libc_nano.a/libm_nano.a/libstdc++_nano.a`; `--default-script=<variant> (ld.lld has no such option; scripts merged)`; `--no-warn-rwx-segments (not supported by ld.lld; not required)`; `-Wl,--start-group/--end-group (explicit ordered object/archive list used)`; `-L<build> (all libraries named by absolute path)`; `-l{c,m,gcc,stdc++} (expanded to pinned-toolchain archive paths)`; `-mcpu/-mfpu/-mfloat-abi/-mthumb/-Os/-DNDEBUG at link (target inferred from objects)`.

## Pack-recipe findings for M2

1. `core/core.a` alone does **not** link this board: 192 additional unmodified GCC-built objects (SrcWrapper HAL/LL/port and the per-variant core objects) plus `crt0/crti/crtbegin/crtend/crtn` are on the reference link line. The core pack must carry them.
2. `--specs=nano.specs` makes GCC link `libc_nano.a`, `libm_nano.a` and `libstdc++_nano.a`, not the plain `libc.a`/`libm.a`; all are harvested with sha256 in `build/harvest/libs.json`.
3. The harvested GNU linker scripts need the two syntax fixes above before `ld.lld` accepts them (plan §7 risk R1).

## Rollback

Delete `eval/m0/stm32/build/` and re-run `node eval/m0/stm32/run.mjs`. No family `ready` flag is touched by this proof.

## Open issues

- **L2 not measured.** There is no frontend repo, runner or engine in this worktree; the seam is proven at L1 only. The next lane must execute the candidate ELF and compare the `F4SWEEP_TICK` serial transcript before flipping `ready`.
- Packaging: plain `llvm-objcopy -O binary` on the lld ELF measured 402,655,896 B (gap to the RAM PT_LOAD at 0x20000000); use section-scoped `-j` copies (24404 B here) or consume the ELF directly. ESP32's merged-bin path needs this fixed before M5.
- clang/lld 21/19 here are host builds; M1 must re-run the same argv under `clang.wasm` + WASI and check that the linker-script transforms still hold.
- `frame_dummy`'s `__register_frame_info` call is a guarded weak reference (address 0) in both ELFs because lld does not pull archive members for weak symbols; harmless with `-fno-exceptions`, recorded for L2 review.
