# Byte-identical parity investigation — STM32 F1 / F411 (measured)

Branch `m0/stm32-fix1`, worktree `/home/danish1075/Pictures/wasm-worktrees/stm32`.
No main/web/upstream edits, no commits, no pushes, no `ready`, no L3, no L2 claim.

**Verdict: byte-identical = NO on both boards. Neither route reproduces the
arduino-cli GCC firmware. All sha256 values below are computed from real bytes.**

Pinned toolchain: `clang.wasm` sha `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`
(80735841 B), `22.1.4 (espressif/llvm-project 3f19539fb25df04eb74664ddf9dc81574953192c)`, host `node:wasi preview1 (full)`.

## Routes tried

1. **arduino-cli with the pinned clang/lld toolchain + harvested flags** (via
   `--build-property` compiler overrides). Compiles all TUs with clang but the
   link fails: clang++'s driver selects `-lc++`, `-lgcc_s`, `-lgloss` and its own
   `clang_rt.crtend.o` instead of GCC's `-lstdc++`/`-lm`/`-lgcc` + newlib crt
   objects. This is a driver/runtime mismatch, not a flag typo — the GCC link
   recipe cannot be driven by the clang driver unchanged.
2. **Reference built through the same wasm clang/lld host**: the exact
   `plan.json` sketch argv fails under WASI (`stdlib.h` missing: the plan relies
   on a bundled sysroot, but GCC's C headers are not in `clang.wasm`'s bundle).
   Adding the harvested host-adapted argv plus one explicit `-isystem<gccRoot>/arm-none-eabi/include`
   produces a real object and a real ELF via `ld.lld` **inside** `clang.wasm`.
   Its sha256 still does not match the GCC reference.
3. **Precise causes** (below): codegen, linker/script layout, ABI defines.

## Measured hashes and deltas

### F1 — STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8

| Artifact | sha256 | bytes |
|---|---|---:|
| GCC reference ELF (arduino-cli) | `f525d38613e4bc86619a8e77dc7ac4362ad52ec7c6895369f157e6d744569713` | 39216 |
| native clang 21 + ld.lld 19 (L1 seam) | `3e9bf7a0f717b1179d236722e9246d5df5f7c69d7a7258a846cf8b76df01836c` | 158940 |
| clang.wasm 22 + ld.lld 22 (route 2b) | `a93e0f3e7500191109265f34196a80a44d007b13d22ad08df4385c625cd665d9` | 159088 |
| ld.lld + ALL-GCC objects (linker-only) | `c170e43fe82134554a44f483c93fd1cc47312218ecf9091482149e8481cba5e5` | 159012 |
| GCC sketch object | `5f45a29b2923693172351a9dbd701042cb160d82cb2877ffc84153ef932a4d24` | 2680 |
| native clang sketch object | `4ee9f62d1907282a19cfd696bd402d6ccb45d63ce4b53ae29be0cc1c6ec0c85f` | 2756 |
| clang.wasm sketch object (route 2b) | `a927434387964310aaa0ab0db84671946fe5a54f6c54ba277206ee99131c026d` | 2816 |

- Byte-identical to GCC reference? native clang **false**; clang.wasm **false**; linker-only **false**.
- First differing ELF byte (GCC vs native clang): 24; (GCC vs clang.wasm): 24.
- Section deltas (native clang − GCC): `.text` +24, `.rodata` -4, `.ARM` +8, `.ARM.attributes` -14, `.comment` +64, `.symtab` +2080, `.strtab` +4440.
- Route 1 (arduino-cli + clang/lld): exit 1, ELF produced **false**. Last diagnostic: "clang++: error: linker command failed with exit code 1 (use -v to see invocation) | Error during build: exit status 1"
- Route 2a (exact plan.json argv under clang.wasm): object produced **false**. Reason: /include/21/wiring.h:24:10: fatal error: 'stdlib.h' file not found
- Route 2b (harvested argv under clang.wasm + one explicit `-isystem` for GCC C headers): object produced **true**, link exit **0**, ELF produced **true**.

### F411 — STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE

| Artifact | sha256 | bytes |
|---|---|---:|
| GCC reference ELF (arduino-cli) | `6561d9c7427c949c6999ebb3944769c8ae6bacf90adca0916aca34467f3f4c21` | 39956 |
| native clang 21 + ld.lld 19 (L1 seam) | `b97f6294e3f57acf80a22ab03349d6c8c1064ba1a5c798cab27d17e30303c0ba` | 159552 |
| clang.wasm 22 + ld.lld 22 (route 2b) | `4ff0929637733770c719572dd75e114b612cef75d0fdacc91ffc79900d63b1ef` | 159696 |
| ld.lld + ALL-GCC objects (linker-only) | `adda6d7b96ac7e59a394620f547c59a0478ebe8930e39646aa0ce54608c43cca` | 159620 |
| GCC sketch object | `8ea0a6643c989ad9d7a57f7fd741282682f3b2f82fbba8d1011c9c5e7dc888f2` | 2704 |
| native clang sketch object | `2d99554f477fe021b1549f9eff3f7d6a73841cb516ba6d2dde50428f71b58164` | 2788 |
| clang.wasm sketch object (route 2b) | `116d8c99ce48af35762dd662f45ac457a7c67a9d83832b011a874b16b4d897ae` | 2848 |

- Byte-identical to GCC reference? native clang **false**; clang.wasm **false**; linker-only **false**.
- First differing ELF byte (GCC vs native clang): 24; (GCC vs clang.wasm): 24.
- Section deltas (native clang − GCC): `.text` +36, `.rodata` -4, `.ARM` +8, `.ARM.attributes` -16, `.comment` +64, `.symtab` +2016, `.strtab` +4356.
- Route 1 (arduino-cli + clang/lld): exit 1, ELF produced **false**. Last diagnostic: "clang++: error: linker command failed with exit code 1 (use -v to see invocation) | Error during build: exit status 1"
- Route 2a (exact plan.json argv under clang.wasm): object produced **false**. Reason: /include/21/wiring.h:24:10: fatal error: 'stdlib.h' file not found
- Route 2b (harvested argv under clang.wasm + one explicit `-isystem` for GCC C headers): object produced **true**, link exit **0**, ELF produced **true**.

## Why parity is impossible here

- **Compiler codegen**: same source + same harvested flags give different object
  bytes (e.g. GCC `push {r3, r4, r5, lr}` / `mov.w r3, #1000` vs clang
  `push {r4, lr}` / `movw r1, #19923`). Disassembly sha256 differs; `.text`
  differs by 24 B (F1) and 36 B (F411).
- **Linker / section layout**: linking the **all-GCC object set** with ld.lld and
  the merged script yields a different ELF (F1 `c170e43fe82134554a44f483c93fd1cc47312218ecf9091482149e8481cba5e5`,
  F411 `adda6d7b96ac7e59a394620f547c59a0478ebe8930e39646aa0ce54608c43cca`). `.comment`, `.ARM.attributes`,
  `.symtab`, `.strtab` all differ; the merged script moved MEMORY above `_estack`,
  stripped `(READONLY)` and dropped `--default-script`.
- **ABI defines**: F411 needs `-D__INT32_TYPE__=long int` / `-D__UINT32_TYPE__=long unsigned int`
  for library mangling parity; clang.wasm redefines these built-ins and warns.
- **Wasm vs native tool version**: `clang.wasm` is LLVM 22.1.4, the native seam
  used clang 21.1.8 / ld.lld 19.0.1 — three distinct codegen/linker versions.

## Honesty scope

- L1 build evidence only. **L2 is not claimed**: no frontend/engine in this
  worktree, and QEMU cannot run the exact-FQBN firmware (RCC ready bits).
- `ready=false`. No `L3` claim. No hash was relabelled or fabricated.
- Reproduce: `node eval/m0/stm32/byte-identical/verify.mjs --board=f1` (then f411),
  `node eval/m0/stm32/byte-identical/summarize.mjs`,
  `node --test eval/m0/stm32/byte-identical/test.mjs`.
