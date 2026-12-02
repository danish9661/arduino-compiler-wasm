# M0 seam proof — rp2040 (ARM / thumbv6m / soft float)

**Verdict: PASS — L1 build seam proven. L2 is NOT claimed.**

Family rp2040, board `rpipico`, FQBN `rp2040:rp2040:rpipico`, core `rp2040:rp2040@6.0.0`.
A Blink+Serial sketch was compiled by **native clang 21.1.8**, then linked with
**ld.lld 19 (NDK)** directly against the **real arduino-cli/GCC-built** `core.a`,
`boot2.o`, `ota.o`, `libpico.a`, `liblwip.a`, `libbearssl.a` and the pinned
GCC 16.1.0 thumb soft-float `libm/libc/libstdc++/libgcc`.

## Why no L2

This worktree has no frontend repo, engine or runner. No serial transcript or
peripheral telemetry was produced, so no execution claim is made (plan §9.3).
The gate below is **L1 only**: link success, unresolved symbols, section sizes,
ELF validity, and artifact packaging.

## L1 gate

| Check | Result |
|---|---|
| Candidate strong (GLOBAL) undefined symbols | **0** (pass) |
| GNU ld reference strong undefined symbols | 5 (all `-u __pre_init_*` artifacts retained by GNU ld; lld resolves them) |
| `.text` within −10 % / +25 % | pass (-0.3458 %) |
| RAM within ±10 % | pass (-1.7497 %) |
| ELF valid, ARM, soft-float | pass |


## Section sizes (bytes, `arm-none-eabi-size -A`)

| Section | Reference (GCC) | Candidate (clang+lld) | Δ % |
|---|---:|---:|---:|
| `.text` | 52,048 | 51,868 | -0.3458 |
| `.data` | 4,592 | 4,464 | -2.7875 |
| `.bss` | 4,132 | 4,104 | -0.6776 |
| `.rodata` | 2,528 | 2,520 | -0.3165 |
| `.boot2` | 256 | 256 | 0 |
| `.ram_vector_table` | 192 | 192 | 0 |
| **Flash** (boot2+text+rodata+ARM.extab/exidx) | 54,832 | 54,660 | -0.3137 |
| **RAM** (data+bss+ram_vector_table) | 8,916 | 8,760 | -1.7497 |

The reference numbers match the IDE report exactly: "Sketch uses 54,832 bytes ...",
"Global variables use 8,916 bytes ...".

## Artifacts, sha256, size deltas

| Artifact | Reference bytes / sha256 | Candidate bytes / sha256 | Δ % |
|---|---|---|---:|
| ELF | 1,320,512 / `50b6298f1d6f5afb1acc8fd5322df088909d44fdac789e581c02dd7d66d79407` | 2,527,280 / `c9f6bed49819215521c3bf65de3248245bb59ff1c55c0c6049f32a79b17ba60d` | +91.3864 |
| ELF stripped (`llvm-strip --strip-debug`) | 126,788 | 313,444 | +147.219 |
| BIN | 71,456 / `6668fafef142f2183299e4117ea82401403141c790134665df82d409d5235e1c` | 71,168 / `c1f8aec775d7879b8e21899253e42318d4f69027bb9c7e2683a1bbfb1915ab5d` | -0.403 |
| UF2 | 143,360 / `e533d5ba8ed51dcc6d29282e15f571f6aec4c9c0926ee0363821705ebd254e19` | 142,336 / `e57cd0323199571119f5c1d9fbaa4d78628d4d6d012a7eab183a521d888f8485` | -0.7143 |

The raw ELF is larger mainly because clang 21 emits substantially more DWARF
than GCC 16. Stripping removes the DWARF but the candidate is **still**
186,656 B larger: ld.lld places the NOBITS
`.stack_dummy` section at file offset `0x41000` (vs GNU ld's `0x14000`),
leaving a ~184 KB sparse hole in the file, and emits 12 program headers vs 6.
Summed section bytes after stripping are essentially equal
(333083 vs 333162 B).
Byte-for-byte equality is **not** expected across toolchains; L1 is about
size/ABI parity.

## ELF validity

| Field | Reference | Candidate |
|---|---|---|
| Magic / class / endian | ok / ELF32 / LE | ok / ELF32 / LE |
| Machine | ARM | ARM |
| Type / entry | EXEC @ 0x100030d5 | EXEC @ 0x100030d5 |
| e_flags | 0x5000200 (soft-float true) | 0x5000200 (soft-float true) |
| Program headers | 6 | 12 |

Same entry point (`0x100030d5`) and same soft-float EABI flags.

## flag translation (plan §7 — the only sanctioned place)

- **Kept verbatim** from `compile_commands.json`: every `-D`, every `-I`/`-iprefix`/`-iwithprefixbefore` (including the `@platform_def.txt`, `@platform_inc.txt`, `@core_inc.txt` response files, in original order), `-march=armv6-m -mcpu=cortex-m0plus -mthumb`, `-ffunction-sections -fdata-sections -fno-exceptions -fno-rtti`, `-std=gnu++23`, `-Os`, `-g`, `-Werror=return-type`.
- **Dropped (GCC-only, non-ABI)**: `-Wno-psabi`, `-MMD`, `-pipe`, `-Wno-volatile`.
- **Dropped from GCC link line (diagnostic-only)**: `--cref`, `--check-sections`, `--warn-common`, `--no-warn-rwx-segments`; every `-Wl,` prefix stripped for direct `ld.lld`.
- **Added for direct invocation**: `--target=thumbv6m-none-eabi`, `-mfloat-abi=soft` (matches GCC's implicit armv6-m soft float), and six `-isystem` paths for the pinned GCC sysroot headers (plan §5.2 `includes/`).
- **Link roots**: `-u _printf_float -u _scanf_float` plus all 16 `--undefined=` runtime-init roots and all `--wrap=` entries from `platform_wrap.txt` + `core_wrap.txt`. Omitting the printf/scanf roots drops ~23 KB of float code and fails L1 size parity — this is the one real gotcha found.
- No GCC-only flag was silently kept, and no ABI flag was hand-written.

## seam observations

1. **Global constructors**: no standalone `.init_array` output section in either ELF (the linker script folds it into `.text`). Both contain `_GLOBAL__sub_I_rp2040`, `_GLOBAL__sub_I_USB`, `_GLOBAL__sub_I__ZN9SerialUSBC2Ev`. The candidate additionally emits `_GLOBAL__sub_D_rp2040` (clang static-destructor registration) which the GCC reference lacks. This links cleanly; plan §7 seam check #1 should keep watching it at L2.
2. **lld linker script**: the harvested `memmap_default.ld` (with `EXCLUDE_FILE(*libgcc.a: …)` patterns) was accepted by ld.lld 19 without changes — plan §7 seam check #2 did not fire here.
3. lld emitted thumb-1 long-branch thunks (`__Thumbv6MABSLongThunk_*`) not present in the GNU ld image; accounted for in the `.text` delta.
4. **lld vs GNU ld file layout**: the NOBITS `.stack_dummy` (LMA `0x20041000`) is written at file offset `0x41000` by lld but `0x14000` by GNU ld, creating a ~184 KB sparse hole and 12 program headers instead of 6. Section contents are otherwise equivalent; this only inflates the ELF/BIN packaging size.
5. UF2 was produced with the pinned `picotool` from the candidate ELF. **In-page UF2 packaging (plan §6.6) is out of M0 scope** and was not exercised: this proof covers the native clang→ld.lld link seam only.

## Reproduce

```bash
cd /tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040
./run.sh
```

Files: `harvest.json`, `report.json`, `REPORT.md`, `build/reference/` (compile_commands.json,
build.options.json, core/core.a, boot2.o, boot2.bin, memmap_default.ld, sketch/sketch.ino.cpp, ELF/BIN/UF2/map, logs),
`build/candidate/` (clang.argv.json, lld.argv.json, build.log, app.elf/bin/uf2/map, stripped copies).
