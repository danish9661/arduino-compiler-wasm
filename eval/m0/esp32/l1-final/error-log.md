# ESP32 L1 — error-driven log (branch `m0/esp32-r5`, fresh session)

Every command below was run in this worktree, in listed order, on 2026-11-28.
Only **pack-local transformed scripts** were edited. Upstream core/library/IDF sources
and the main lane were never modified. No L1/L2 is claimed by a failed step.

Toolchain facts re-verified at start:

```text
sha256 /tmp/opencode/reference-toolchain/clang.wasm
  = 7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5  (clang-v3)
NDK lld:   LLD 19.0.1 (compatible with GNU linkers)
rustup lld: LLD 23.1.1 (/checkout/src/llvm-project/llvm 1b9c0d5f…)
```

The Espressif fork at `/tmp/opencode/xtensa-toolchain/esp-clang/` is **gone** after the
restart. Classic Xtensa could therefore not be re-linked here; its archived ELF is
re-verified (see `packs/esp32-l1-proof.mjs`).

---

## 0. Classic ESP32 — Xtensa backend with lld 19 / lld 23 (hard blocker)

```bash
NDK=/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld
$NDK -o /tmp/opencode/xt-classic-probe.elf eval/m0/esp32/native-seam/sketch.o
# ld.lld: error: unsupported e_machine value: 94

R=/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld
$R -o /tmp/opencode/xt-classic-probe23.elf eval/m0/esp32/native-seam/sketch.o
# rust-lld: error: unsupported e_machine value: 94
```

**Fix used earlier (archived, not reproducible here):** the fork `ld.lld` from the verified
`esp-22.1.4_20260825` release (sha `4700ed4e…b0a1`) accepts e_machine 94. **Lead:**
LLVM PR 202926 (open) tracks upstream Xtensa lld support; no newer fork release exists.
This is why classic L1 is backed by the archived ELF, not by a fresh local link.

### Earlier classic fixes kept in the pack-local scripts (from the r4 log)

| Error (exact) | Pack-local fix | Lead |
|---|---|---|
| `sections.ld:61: unable to move location counter (0x3ff80000) backward to 0x0 for section '.rtc.dummy'` | `. = SIZEOF(.rtc.text)` → `. += SIZEOF(.rtc.text)` | LLVM issue 40514 (symbol assignments / location counter in output sections) |
| `sections.ld:205: unable to move location counter (0x40080000) backward to 0x0 for section '.iram0.vectors'` | absolute vector offsets (`. = _iram_start + 0x180`, …) | LLVM issue 40514 |
| `section '.dtors' will not fit in region 'rtc_slow_reserved_seg': overflowed by 8 bytes` | `*(.dtors)` → existing `/DISCARD/` (GNU ld places at 0x0) | GNU ld semantics, pack-local |
| `libxtensa.a(xtensa_vectors.S.obj): relocation R_XTENSA_SLOT0_OP out of range: 652 … '.Level2InterruptVector.literal'` | new `.vector_literals` output section before `.iram0.vectors` (negative L32R offsets) | Espressif issue #90 (literal-pool reach) |
| `R_XTENSA_SLOT0_OP out of range: 262143` in the synthetic CALL8 probe (20 combinations) | **not fixed** — probe is unrepresentative | Espressif issue #90: `-mlongcalls` is effectively always on; the synthetic probe does not model clang output |

---

## 1. C3 RV32 — reproduced from scratch, one error at a time

Setup (all inputs copied read-only from the main lane into this worktree):

```bash
SCRIPTS_DIR=eval/m0/esp32/link-lld/c3 \
SKETCH_OBJ=/tmp/opencode/wasm-m0/esp32/eval/m0/esp32/l1-final/c3-sketch.o \
LINK_LOG=c3-stage-asserts.log \
node packs/esp32-link-recipe.mjs
```

First failure (a missing artifact, not a link error):

```text
exit=1 unique errors=1
  ld.lld: error: cannot open .../build/c3/core/core.a: No such file or directory
```

Fix: copied `l1-final/c3-pack/obj/core.a` to `build/c3/core/core.a` in the worktree.

### Step 1 — alias-reorder scripts only (7 errors)

```text
argv tokens=763 -l tokens=625 unique libs=132 -T scripts=15
exit=1 unique errors=7
  ld.lld: error: .flash_rodata_dummy section must be placed at the beginning of the rodata segment.
  ld.lld: error: DRAM segment data does not fit.
  ld.lld: error: The gap between .flash.appdesc and .flash.rodata must not exist to produce the final bin image.
  ld.lld: error: The gap between .flash.rodata and .eh_frame_hdr must not exist to produce the final bin image.
  ld.lld: error: The gap between .eh_frame_hdr and .eh_frame must not exist to produce the final bin image.
  ld.lld: error: The gap between .eh_frame and .flash.tdata must not exist to produce the final bin image.
  ld.lld: error: The gap between .flash.tdata and .flash.tbss must not exist to produce the final bin image.
```

Earlier stages (already archived in the main lane and re-checked here):

- ABI: `undefined symbol: HardwareSerial::begin(unsigned long, unsigned int, signed char, signed char, bool, unsigned long, unsigned char)`.
  Fixed by compiling the sketch with GCC's `__INT32_TYPE__=long int` / `__UINT32_TYPE__=long unsigned int` defines from `gcc -dM -E` (risk R8, `docs/esp32-abi.md`), not by aliasing the symbol. The `c3-sketch.o` used here already carries that fix.
- Syntax: `memory.ld:84: memory region not defined: rtc_data_seg` (upstream scripts). Fixed by moving the five `REGION_ALIAS` lines above the first `ORIGIN()` use, pack-locally. The `c3/` scripts used in this step already carry that fix. Upstream sha256 is recorded in `eval/m0/esp32/link-lld/upstream-sha.json`.

**Fix for the 7 errors:** pack-local `c3-parity/` defers the rodata-dummy ASSERT and the five gap ASSERTs to the end of `sections.ld`, inserts explicit adjacency assignments
(`. = ADDR(prev) + SIZEOF(prev);`), and keeps the vector-alignment ASSERT in place.
**Lead:** LLVM issue 40514 — lld evaluates symbol assignments in output sections at a different point than GNU ld.

### Step 2 — full pack-local transforms, lld 19 (0 errors)

```bash
SCRIPTS_DIR=eval/m0/esp32/link-lld/c3-parity SKETCH_OBJ=…/c3-sketch.o \
LINK_LOG=c3-stage-parity-lld19.log node packs/esp32-link-recipe.mjs
# argv tokens=763 -l tokens=625 unique libs=132 -T scripts=15
# exit=0 unique errors=0
```

### Step 3 — full pack-local transforms, lld 23 (0 errors)

```bash
LLD=…/rustup/…/gcc-ld/ld.lld SCRIPTS_DIR=…/c3-parity SKETCH_OBJ=…/c3-sketch.o \
LINK_LOG=c3-stage-parity-lld23.log node packs/esp32-link-recipe.mjs
# exit=0 unique errors=0
```

A further lld-23-only error seen in the earlier campaign
(`section '.fini_array' will not fit in region 'rtc_reserved_seg': overflowed by 16 bytes`)
was fixed by adding `*(.fini_array)` to the existing C3 `/DISCARD/` block in the pack-local script.

### Step 4 — exact remaining blocker (NOT a link error, so L1 still fails)

Measured from the two ELFs produced in steps 2–3 with `llvm-size -A`:

```text
reference (GNU ld) : .flash.text 166724 + .iram0.text 57300 = text 224024
                     .dram0.data 7806 + .dram0.bss 6448         = RAM  14254
lld 19 candidate   : .flash.text 213848 + .iram0.text 46470 = text 260318 (+16.20 %)
                     .dram0.data 7816 + .dram0.bss 7944         = RAM  15760 (+10.57 %)
lld 23 candidate   : .flash.text 202846 + .iram0.text 57752 = text 260598 (+16.33 %)
                     .dram0.data 7816 + .dram0.bss 7944         = RAM  15760 (+10.57 %)
plan §9.3 band     : text −10 % … +25 %  → PASS ; RAM ±10 % (≤ 15679) → FAIL by ~81 B
```

0 unresolved symbols in both ELFs; valid ELF32 EXEC RISC-V; but RAM is outside the band.
The excess `.dram0.bss` (~1.5 kB) is **diffuse** across many archive members
(`xIsrStack`, `pxReadyTasksLists`, `_on_exit_args_instance`, `s_intr_handlers`, …) — it comes
from lld-vs-GNU-ld garbage-collection/placement differences on the same GCC archives, not from
one removable directive or symbol. Removing those sections in a pack-local script would
change runtime state and would be a fake pass. **No L1 for C3.**

### C6 note (out of the classic/C3 scope, recorded because it appeared in the queue)

`ld.lld: error: …/esp32c6.rom.heap.ld:75: symbol not found: multi_heap_aligned_free_impl`
(`PROVIDE (multi_heap_aligned_free = multi_heap_aligned_free_impl)`). This is a **C6** script,
not C3; it is still unresolved in `eval/m0/esp32/c6-seam/link.log`. Lead: esp PR 130
(unmerged) — `R_XTENSA_32` addend handling in WiFi blobs. C6 remains a named stub with `ready=false`.

---

## Summary

| Board | Valid ELF | Unresolved | Text band | RAM band | L1 |
|---|---|---|---|---|---|
| `esp32:esp32:esp32` (archived fork lld 22.1.4) | yes (ELF32 Xtensa EXEC) | 0 | +17.68 % PASS | −6.83 % PASS | **PASS (archive-backed, local)** |
| `esp32:esp32:esp32c3` lld 19 | yes (ELF32 RISC-V EXEC) | 0 | +16.20 % PASS | +10.57 % FAIL | FAIL |
| `esp32:esp32:esp32c3` lld 23 | yes (ELF32 RISC-V EXEC) | 0 | +16.33 % PASS | +10.57 % FAIL | FAIL |

No L2 claim anywhere: there is no engine in this worktree. All boards keep `ready=false`.
