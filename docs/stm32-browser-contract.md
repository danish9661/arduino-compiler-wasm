# STM32F1 browser plan contract (descriptive only)

This note describes **how a frontend should consume the regenerated F1 core
pack**. It is not a browser build result. It makes no L1/L2 claim and flips no
`ready` flag. The blocker recorded in main `web/BIGFIRMWARE.md` (plan with no
`steps[]` and absolute host includes) is resolved by the pack at
`dist/packs/cores/stm32/2.12.0/STMicroelectronics-stm32-GenF1-pnum=BLUEPILL_F103C8/5509950b606e/pack.tar.br`
(sha `189bf4252a98e491e3a29f55c0020de6c34b4c9a963efd1ae84f4f0727bf9741`,
flagsHash `5509950b606e82383096084c534246b28c5d994fdf2d85110996ea9b3d911377`).

## 1. Mount the pack into the WASI VFS

Deserialize `pack.tar.br` with the canonical `packs/pack-format.mjs` and mount
every member under `/` at its archive path:

| Pack member(s) | WASI path | Used by |
|---|---|---|
| `include/<index>/**` | `/include/<index>/**` | `{{INCLUDES}}` |
| `obj/core.a`, `obj/direct/**` | `/obj/...` | `{{OBJS}}` |
| `lnk/combined.ld` | `/lnk/combined.ld` | `{{LINK_SCRIPT}}` |
| `lnk/libc_nano.a`, `lnk/libm_nano.a`, `lnk/libstdc++_nano.a`, `lnk/libgcc.a`, `lnk/crt*.o` | `/lnk/...` | `{{LIBS}}` |
| `lnk/variant-ldscript.ld`, `lnk/system-ldscript.ld` | `/lnk/...` | provenance only |

Stage the user's preprocessed sketch TU at `/build/sketch.cpp`. Outputs are
`/build/sketch.o`, `/build/app.elf`, `/build/app.bin` (`plan.artifacts` uses
`/build/app.elf` and `/build/app.bin`).

## 2. Check the contract before running anything

- `verifyPackFile(pack, { expectedFlagsHash: plan.flagsHash })` must pass.
- `meta.flagsHash === plan.flagsHash === flagsHash({ flags: plan.abiFlags,
  defines: plan.defines })`. Never recompute flags from another family.
- Refuse with a named error if the plan, meta or any path contains an absolute
  host path (`/home/`, `/tmp/`, `.arduino15`, `wasm-worktrees`); these packs are
  path-clean by construction (`packs/test-f1-plan-browser.mjs` enforces it).

## 3. Run `plan.steps` in order, expanding tokens only

The step `argv` arrays are the authority: **do not add, drop or rewrite flags**.

1. `sketch` / `clang`
   - `{{INCLUDES}}` → `plan.includes.map(d => '-I/' + d)` (entries are already
     pack-relative, e.g. `include/1` → `-I/include/1`).
   - `{{DEFINES}}` → `plan.defines` (verbatim harvested `-D` strings).
   - `{{IN}}` → `/build/sketch.cpp`; `{{OUT}}` → `/build/sketch.o`.
   - The plan deliberately carries **no** host `--gcc-toolchain` or `-isystem`
     paths: `clang.wasm`'s own bundled sysroot supplies the C++ headers.
2. `link` / `ld.lld` (called directly, never through the clang driver)
   - `{{LINK_SCRIPT}}` → `/lnk/combined.ld` (`plan.linkerScript`).
   - `{{OBJS}}` → `plan.directObjects`, replacing the token `{{SKETCH_OBJ}}`
     with `/build/sketch.o`. This list is in the harvested GCC link order
     (`crt0/crti/crtbegin`, direct objects, sketch, `core.a`).
   - `{{LIBS}}` → `plan.libraries` (nano libc/libm/libstdc++, libgcc,
     `crtend/crtn`), in the harvested order.
   - `{{OUT}}` → `/build/app.elf`.
3. `objcopy` / `llvm-objcopy`
   - `{{IN}}` → `/build/app.elf`, `{{OUT}}` → `/build/app.bin`.

## 4. Honest scope

This contract only makes the pack *drivable* by a browser WASI runner. It does
not assert that the browser build has been executed, that the ELF matches the
native reference, or that L2 works. `ready` stays `false`. Any browser result
must be measured and reported separately, with its own steps/exit codes/stderr,
before any family-level claim is made.
