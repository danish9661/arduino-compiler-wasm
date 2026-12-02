# Toolchain notes — AVR LLD path (M0 AVR seam proof)

## The exact lld used for the successful link

This is a **local binary already on the machine**, not something built here:

```text
path:    /home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld
version: LLD 23.1.1 (/checkout/src/llvm-project/llvm 1b9c0d5ff9bbe7634aead059efe6b11a7eeba145) (compatible with GNU linkers)
sha256:  ce0c705ade118b0de51c877112f08b312341a0e4127c057b77302748c7ce424d
file:    ELF 64-bit LSB pie executable, x86-64, dynamically linked, stripped, 371,248 B
source:  llvm/llvm-project, LLVM 23.1.1, shipped by Rust 1.99.1 (rustc commit
         58cf8f9c35b355199727627d07ae34a4e2846d67, 2026-10-13); the path is
         rustup's `gcc-ld/ld.lld`, i.e. upstream lld renamed for GCC-compat use.
licence: Apache-2.0 WITH LLVM-exception (LLVM Project standard licence;
         Rust ships the texts as share/doc/rust/licenses/Apache-2.0.txt and
         LLVM-exception.txt in the same toolchain).
```

It was invoked directly (no clang driver, no subprocess at runtime), as the plan requires:

```bash
ld.lld -T build/link/avr5-lld.xn --gc-sections -Tdata 0x800100 \
  build/link/crtatmega328p.o <clang-sketch.o> build/strip/core-stripped.a \
  -Lbuild/strip --start-group -lgcc -lm -lc -latmega328p --end-group \
  -o app.elf
```

## Version results (all with the adapted script and debug-stripped pack copies)

| lld | exact version | AVR link against real no-LTO `core.a` |
|---|---|---|
| NDK r28 `ld.lld` | LLD 19.0.1 (compatible with GNU linkers) | **FAIL** — `R_AVR_7_PCREL out of range: 66 is not in [-64, 63]` (`Print.cpp.o`), `86` (`wiring.c.o`, `__vector_16`) |
| Rust 1.96 `gcc-ld/ld.lld` | LLD 22.1.2 | **PASS** — `.text` 2,688 B, 0 strong undefined |
| Rust beta `gcc-ld/ld.lld` | LLD 22.1.8 | **PASS** — same |
| Rust stable `gcc-ld/ld.lld` | LLD 23.1.1 | **PASS** — same (used for the report) |

The failure is **not** a missing AVR backend — lld 19 reads AVR ELF and relocates most types fine.
It is an upstream range-check bug: `R_AVR_7_PCREL` is 7 bits in *instruction words*, so the
correct range is `[-128, 126]`, but lld 19 checks byte offsets `[-64, 63]`. Fixed upstream by
[llvm/llvm-project commit 5ae8567 / PR #92695](https://github.com/llvm/llvm-project/pull/92695)
("Fix R_AVR_7_PCREL and R_AVR_13_PCREL range checking", merged 2024-05-23), with related
`R_AVR_13_PCREL` work in [commit 488a62f](https://github.com/llvm/llvm-project/commit/488a62f86e4f1260a2b4667b177679a6eac643c4).
That is why 22.x and 23.x succeed and 19.x does not. No link-time relaxation flag is involved.

## What remains true for *all* lld versions tested

1. **Linker script**: `ld.lld` 19, 22 and 23 all reject the harvested GNU script:
   `avr5.xn:118: ) expected, but got ( >>> KEEP(SORT(*)(.ctors))` (and line 119 `.dtors`).
   The core pack must ship an LLD-compatible script (a new, explicitly translated file), or
   lld must gain support for the GNU `SORT(*)(...)` wildcard form. We used a new file
   `build/link/avr5-lld.xn`; upstream `avr5.xn` was never edited.
2. **Debug relocations**: unstripped GCC objects carry `R_AVR_DIFF16`/`R_AVR_DIFF32`
   (relocations 31/32) in `.debug_*`, which even lld 23 reports as
   `unknown relocation (31)/(32)`. Ship pack objects built `-g0` or stripped with
   `llvm-objcopy --strip-debug` (plan §5.4 already requires this for size).
3. **Correct AVR layout needs `-Tdata 0x800100`** (from `device-specs/specs-atmega328p`)
   plus the device's text/data memory sizes. Without `-Tdata`, lld puts `.data` at
   `0x800060` and the hex has a different load map, even though it links.

## What must be built / published

- One `clang.wasm` with the AVR backend **and** an `ld.lld` built from an LLVM ≥ 22 tree
  that contains the PC-relative range fixes above, with the AVR backend enabled
  (`-DLLVM_TARGETS_TO_BUILD` must include `AVR`) and WASI portability patches applied.
- Core pack carries: the LLD-compatible linker script, `-fno-lto` core objects with debug
  stripped, the GCC `libgcc.a`/`libc.a`/`libm.a`/`libatmega328p.a` and `crtatmega328p.o`,
  and (from item 1) the transformed `avr/pgmspace.h` copy for the clang sketch compile.
- `plan.json` link step must pass `-T <script> --gc-sections -Tdata 0x800100` and the
  explicit library group.

## Conflict / compatibility with the planned Xtensa fork

Plan §5.1 pins `espressif/llvm-project` tag `esp-22.1.4_20260825` (LLVM **22.1.4**) as the
single toolchain source, because it is the only tree with an Xtensa **lld**. Our local
minimum is "lld ≥ 22 with the upstream AVR fixes". Since we measured that **22.1.2 and
22.1.8 already link AVR correctly**, an LLVM 22.1.4-based Espressif fork is very likely to
work for AVR too — *provided* its AVR backend is enabled (the plan's configure line does
include `AVR`) and it has not reverted the 2024 AVR range-check commits.

Consequences:
- **Preferred**: verify AVR on the exact `esp-22.1.4_20260825` lld when building the
  toolchain. If it links the canary, there is one toolchain artifact for all families (D3).
- **If it fails**: either rebase that fork onto a newer LLVM with the AVR fixes, or ship a
  second lld for AVR. The latter breaks "one artifact, one command list" and must be
  recorded as a decision in plan §12/§15, not hidden in the runtime.
- We did **not** build LLVM from source here; no source tree was changed.

## Rollback

Pin the toolchain version string back to the previous one (e.g. `clang-v1` without the
AVR-family `ready` flag). AVR `ready` stays false until L2 runs on the engine.
