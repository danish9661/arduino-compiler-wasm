# ESP32 L1 final — error-driven research, honest status (2026-11-28)

Branch `m0/esp32-r5` worktree. This document records **which research lead fixed which
real link error**, and the exact status of L1. It makes no L2 claim and flips no `ready` flag.

Reproducer: `node packs/esp32-l1-proof.mjs` → `eval/m0/esp32/l1-final/proof.json`.
Guard test: `node packs/test-esp32-l1-proof.mjs`.

## Reference toolchain (permanent)

`/tmp/opencode/reference-toolchain` → `…/wasm-compiler-cache/toolchain/clang-v3/`.
`clang.wasm` sha256 verified `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`.
Linkers used: NDK lld 19.0.1, rustup lld 23.1.1 (`1b9c0d5ff9bbe…`).
The Espressif fork `esp-22.1.4_20260825` (the only lld that accepts e_machine 94) was
verified in the earlier campaign but is no longer resident after the restart; its archived
classic ELF is re-verified byte-for-byte by the proof script. No newer release exists.

## GitHub / doc leads → error fixed

| Lead (as supplied by the parent session) | Error it fixed | Scope |
|---|---|---|
| **LLVM issue 40514** — symbol assignments in output sections | `unable to move location counter … backward to 0x0` for `.rtc.dummy` / `.iram0.vectors` (classic); rodata-dummy + 5 gap ASSERTs (C3). Fixed by pack-local `. += SIZEOF(...)` / absolute vector offsets and by deferring ASSERTs behind explicit adjacency assignments. | classic + C3 |
| **Espressif issue #90** — `-mlongcalls` effectively always on | Literal-pool reach error `R_XTENSA_SLOT0_OP out of range: 652 … .Level2InterruptVector.literal` (fixed with a pack-local `.vector_literals` section). The *synthetic* CALL8 probe (`262143 out of range`, 20 combos) is **not representative** of clang output and is not treated as a fix target. | classic |
| **LLVM PR 202926** (open) — Xtensa lld upstream support | `unsupported e_machine value: 94` from lld 19/23. Not fixable locally with those linkers; the archived fork lld 22.1.4 is the only accepted tool. Remains an upstream blocker for a fresh classic link. | classic |
| **GCC `gcc -dM -E` ABI defines** (`docs/esp32-abi.md`, risk R8) | `undefined symbol: HardwareSerial::begin(...j...)` vs GCC core `...m...`. Fixed by compiling the sketch with `__INT32_TYPE__=long int` / `__UINT32_TYPE__=long unsigned int` — never by aliasing the symbol. | C3 |
| **GNU ld retroactive `REGION_ALIAS`** (pack-local reorder, upstream sha unchanged, `eval/m0/esp32/link-lld/upstream-sha.json`) | `memory.ld:84: memory region not defined: rtc_data_seg`. | C3 |
| **Pack-local `/DISCARD/` of `.dtors` / `.fini_array`** (GNU ld places at 0x0) | region overflows: `.dtors` in `rtc_slow_reserved_seg` (8 B), `.fini_array` in `rtc_reserved_seg` (16 B, lld 23). | classic + C3 |
| **esp PR 130** (unmerged) — `R_XTENSA_32` addend in WiFi blobs | Does **not** fix anything here. The `multi_heap_aligned_free_impl` error occurs in the **C6** `esp32c6.rom.heap.ld:75` PROVIDE, not in C3; C6 stays a named stub with `ready=false`. | C6 (out of scope) |
| No release newer than `esp-22.1.4_20260825` | No locally obtainable lld offers Xtensa CALL8 veneer insertion or section placement matching GNU ld. | classic |

## Result after all applicable fixes

| Board | Toolchain | ELF | Unresolved | `.text` Δ vs ref | RAM Δ vs ref | §9.3 band | L1 |
|---|---|---|---|---|---|---|---|
| `esp32:esp32:esp32` | fork clang/lld 22.1.4 (archived) | valid ELF32 Xtensa EXEC | 0 | +17.68 % | −6.83 % | text −10…+25 %, RAM ±10 % → **pass** | **VERIFIED-LOCAL (archive-backed)** |
| `esp32:esp32:esp32c3` | NDK lld 19 | valid ELF32 RISC-V EXEC | 0 | +16.20 % | +10.57 % | RAM over by ~81 B → **fail** | **FAIL** |
| `esp32:esp32:esp32c3` | rustup lld 23.1.1 | valid ELF32 RISC-V EXEC | 0 | +16.33 % | +10.57 % | RAM over by ~81 B → **fail** | **FAIL** |

Reference: C3 `.flash.text` 166724 + `.iram0.text` 57300 = 224024; `.dram0.data` 7806 +
`.dram0.bss` 6448 = 14254. Candidate lld 19: 213848 + 46470 = 260318; 7816 + 7944 = 15760.
Candidate lld 23: 202846 + 57752 = 260598; 7816 + 7944 = 15760.

## Exact remaining blocker (C3)

The ELF is valid and has 0 unresolved symbols, but RAM is 15760 B vs the 15679 B ceiling.
The extra ~1.5 kB in `.dram0.bss` is distributed across many GCC archive members
(`xIsrStack` +2096, `pxReadyTasksLists` +500, `_on_exit_args_instance` +264,
`s_intr_handlers` +256, `s_log_cache` +248, …) and comes from lld-vs-GNU-ld GC/placement
differences on the *same* archives. There is no single remaining directive or symbol whose
pack-local edit fixes it; deleting those live sections would corrupt runtime state and be a
fake pass. A lld that reproduces GNU ld's GC is required (the same upstream gap as PR 202926).
**Therefore no full ESP32-family L1 claim is made.** Classic alone meets L1 on archived evidence.

## Fallback retained

`ready=false` for all four boards. The prebuilt-ELF fallback (same sketch + FQBN) remains the
shipped behaviour with the exact message:

> compile not available in browser for this board yet; running prebuilt firmware

`packs/esp32-fallback.mjs` keeps `buildOk=false`, throws on a ready-family build failure and on
a missing mapping; verified by `packs/test-esp32-fallback.mjs`. No L2 is claimed: no engine in
this worktree.

## Honest store status (when blocked)

`data/top-50-libraries.json` (50 names) and `eval/bench-native-esp32.mjs` are provided with a
**NATIVE-ONLY** banner. No ESP32 library pack was built or verified in this worktree: 0 rows
`packed`, the rest are honestly `installable-not-packed` / `not-applicable-to-family`. This is a
native benchmark and store-status report, not a browser §10 pass and not L1/L2 evidence.
