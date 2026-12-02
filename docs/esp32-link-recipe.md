# C3 mixed-toolchain link recipe — measured, still blocked (no L1/L2)

All numbers below come from this worktree on 2026-11-27, using **NDK lld 19.0.1** (the only lld
available locally), the clang-built C3 sketch object, and the unmodified GCC-built C3 core and
IDF archives from `esp32:esp32@3.3.10`. This document records a recipe and semantic gaps; it
does **not** claim a successful link, and there is no engine here for L2.

## 1. Exact reference link order (harvested, not hand-written)

Source: `eval/m0/esp32/logs/c3-compile-full.stdout` line 146 (GCC driver invocation), with
`@response` files expanded (`flags/ld_flags`, `flags/ld_scripts`, `flags/ld_libs`).

```text
riscv32-esp-elf-g++ -Wl,--Map=<build>/sketch.ino.map \
  -L<esp32c3-libs>/lib -L<esp32c3-libs>/ld -L<esp32c3-libs>/qio_qspi \
  -Wl,--wrap=esp_panic_handler -Wl,--wrap=esp_bt_mem_release \
  -Wl,--wrap=esp_bt_controller_mem_release \
  @flags/ld_flags @flags/ld_scripts \
  -Wl,--start-group <build>/sketch/sketch.ino.cpp.o <build>/core/core.a \
  @flags/ld_libs -Wl,--end-group -Wl,-EL -o <build>/sketch.ino.elf
```

`packs/esp32-link-recipe.mjs` reproduces this exactly, changing only:

- `-Wl,` prefixes stripped (lld is called directly, plan §6.2);
- GCC driver-only flags dropped: `-nostartfiles`, `-fno-rtti`, `-fno-lto`,
  `-Wno-frame-address`, `--cref`, `--no-warn-rwx-segments`, `--warn-common`, `-EL`, `-march=…`;
- the clang object `toolchain-probes/sketch-c3.o` replaces the GCC sketch object;
- `-T <name>` now points at the **pack-local transformed** scripts in
  `eval/m0/esp32/link-lld/c3/` (upstream untouched);
- four `-L` paths for the GCC sysroot are added because lld is called without the driver.

Measured argv: **763 tokens, 625 `-l` tokens, 132 unique `-l` names, 15 `-T` scripts**, one
sketch object + `core.a` inside the original `--start-group … --end-group`. Full argv:
`eval/m0/esp32/link-lld/c3-reference-order.argv.json`.

```bash
cd /tmp/opencode/wasm-m0/esp32
node packs/esp32-link-recipe.mjs
```

## 2. What changed when the scripts were transformed

| Link | Result |
|---|---|
| Upstream scripts (`toolchain-probes/lld-c3-link-sysroot.log`) | **1 error only**: `memory.ld:84: memory region not defined: rtc_data_seg`. No symbol/layout errors were reached. |
| Pack-local transformed scripts (`link-lld/c3-reference-order.log`) | That error **disappears**. Link now proceeds through all 625 `-l` tokens and reports **8 unique errors** below. |

The transform is pack-local only: the three RTC `REGION_ALIAS` lines were moved above the first
`ORIGIN(rtc_data_seg)` use; upstream sha256 is unchanged (`packs/test-esp32-linker-scripts.mjs`
passes).

## 3. Classification of the 8 remaining errors

### A. Mixed-toolchain C++ ABI mismatch (1 error, exact symbol)

```text
ld.lld: error: undefined symbol:
  HardwareSerial::begin(unsigned long, unsigned int, signed char, signed char, bool, unsigned long, unsigned char)
```

Raw symbols measured with `llvm-nm`:

| Object | Mangled symbol |
|---|---|
| clang sketch (`toolchain-probes/sketch-c3.o`) | `U _ZN14HardwareSerial5beginEmjaabmh` |
| GCC core (`build/c3/core/core.a`) | `T _ZN14HardwareSerial5beginEmmaabmh` |

Root cause: the declaration is `void begin(unsigned long baud, uint32_t config, …)` in
`cores/esp32/HardwareSerial.h:319`, and the two C frontends disagree on what `uint32_t` is:

```text
clang 21 -target riscv32-unknown-elf:  __INT32_TYPE__=int       __UINT32_TYPE__=unsigned int
GCC 14.2.0 riscv32-esp-elf (Espressif): __INT32_TYPE__=long int  __UINT32_TYPE__=long unsigned int
```

So clang mangles the second parameter as `j` (`unsigned int`), GCC as `m` (`unsigned long`).
This is risk R8 (mixed-toolchain ABI drift) made concrete: **the link error is correct**, and
silently aliasing the symbols would hide a real calling-convention/type mismatch. The sketch
must be compiled with a clang target whose builtin types match the GCC-built core (the
Espressif fork's `riscv32-esp-elf` target), never by editing the core.

### B. Layout/ASSERT differences (7 errors)

| Error | Source assertion |
|---|---|
| `.flash_rodata_dummy section must be placed at the beginning of the rodata segment.` | transformed `c3/memory.ld:98` (`ASSERT(_flash_rodata_dummy_start == ORIGIN(default_rodata_seg))`) |
| `DRAM segment data does not fit.` | transformed `c3/sections.ld:547` / `:893` |
| `The gap between .flash.appdesc and .flash.rodata must not exist to produce the final bin image.` | `c3/sections.ld:664` |
| `The gap between .flash.rodata and .eh_frame_hdr must not exist …` | `c3/sections.ld:720` |
| `The gap between .eh_frame_hdr and .eh_frame must not exist …` | `c3/sections.ld:730` |
| `The gap between .eh_frame and .flash.tdata must not exist …` | `c3/sections.ld:745` |
| `The gap between .flash.tdata and .flash.tbss must not exist …` | `c3/sections.ld:759` |

These are semantic/layout failures, not linker-script syntax: lld 19 places and aligns
`.eh_frame_hdr`, `.eh_frame` and the flash/DRAM sections differently from GNU ld, so the
IDF "no gap" invariants and the DRAM-fit check fail. The clang object also differs in section
shape from the GCC object the reference link used. Fixing them requires a real Espressif lld
and a pack-local layout adjustment that preserves the image format verified by
`packs/test-esp-image.mjs`; **do not patch upstream core/library source**.

## 4. Layout/ASSERT classification (semantic status UNVERIFIED)

### Section order: reference GNU ld vs candidate lld 19

From `build/c3/sketch.ino.map` (reference) and `link-lld/c3-reference-order-int32.map`
(candidate, after the INT32 fix; see `docs/esp32-abi.md`). Addresses/sizes:

| Section | Reference (GNU ld) | Candidate (lld 19) | Delta |
|---|---|---|---|
| `.flash_rodata_dummy` | `0x3c000020` size `0x30000` | `0x3c000020` size `0x40000` | +0x10000 |
| `.flash.appdesc` | `0x3c030020` size `0x100` | `0x3c040020` size `0x100` | +0x10000 |
| `.flash.rodata` | `0x3c030120` size `0xda7c` | `0x3c040120` size `0xf304` | shifted +0x10000, +0x1888 bytes |
| `.eh_frame_hdr` | `0x3c03db9c` size `0` | `0x3c04f424` size `0` | shifted |
| `.eh_frame` | `0x3c03db9c` size `0x29dc` | `0x3c04f424` size `0x5ce8` | +0x330c bytes |
| `.flash.tdata` / `.flash.tbss` | `0x3c040578`, size `0` | `0x3c05510c`, size `0` | shifted |
| `.dram0.data` | `0x3fc8e000` size `0x1e7e` | `0x3fc8b600` size `0x1e88` | lower start, +10 bytes |
| `.dram0.bss` | `0x3fc8fe80` size `0x1930` | `0x3fc8d490` size `0x1f08` | lower start, +0x5d8 bytes |
| `_heap_start` | `0x3fc917b0` | `0x3fc8f3a0` | −0x2410 |

The clang-built sketch and lld's section placement/alignment produce a different (but
self-consistent) layout; the IDF ASSERTs enforce the GNU-ld layout.

### Directives that control the 7 errors

| Error | Pack-local directive | Line in transformed `c3/` |
|---|---|---|
| `.flash_rodata_dummy` not at rodata start | `ASSERT(_flash_rodata_dummy_start == ORIGIN(default_rodata_seg), …)` | `memory.ld:98` (evaluated before the section is defined) |
| DRAM data does not fit | `ASSERT(((_bss_end - ORIGIN(dram0_0_seg)) <= LENGTH(dram0_0_seg)), …)` and the `_heap_start` form | `sections.ld:547`, `sections.ld:893` |
| appdesc/rodata gap | `. = ALIGN(ALIGNOF(.flash.rodata));` + `ASSERT(ADDR(.flash.rodata) == ADDR(.flash.appdesc)+SIZEOF(.flash.appdesc), …)` | `sections.ld:662–664` |
| rodata/eh_frame_hdr gap | `ASSERT(ADDR(.eh_frame_hdr) == ADDR(.flash.rodata)+SIZEOF(.flash.rodata), …)` | `sections.ld:720` |
| eh_frame_hdr/eh_frame gap | `ASSERT(ADDR(.eh_frame) == ADDR(.eh_frame_hdr)+SIZEOF(.eh_frame_hdr), …)` | `sections.ld:730` |
| eh_frame/flash.tdata gap | `ASSERT(ADDR(.eh_frame) == …)` chain | `sections.ld:745` |
| flash.tdata/flash.tbss gap | `ASSERT(ADDR(.flash.tbss) == ADDR(.flash.tdata)+SIZEOF(.flash.tdata), …)` | `sections.ld:759` |

### Proposed pack-local edits (upstream untouched)

1. Move the `memory.ld:98` ASSERT into `sections.ld` **after** `.flash_rodata_dummy` is defined,
   so `_flash_rodata_dummy_start` is final when compared.
2. Move each of the five gap ASSERTs to **after** the following output section definition, and
   insert explicit `. = ADDR(prev) + SIZEOF(prev);` before each section if lld's automatic
   alignment still introduces gaps.
3. Keep only one DRAM-fit ASSERT, placed at the end of `sections.ld` after the final
   `_heap_start` assignment; drop the early duplicate.
4. These are pack-local, reversible edits; they must be validated against the byte-exact image
   writer and L2 before shipping. **Do not patch upstream.**

### Layout-parity attack (measured, still UNVERIFIED)

`packs/esp32-layout-parity.mjs` builds `eval/m0/esp32/link-lld/c3-parity/` from the transformed
scripts with three pack-local edits:

1. six layout ASSERTs (the rodata-dummy check and the five gap checks) are moved to the **end**
   of `sections.ld`, after explicit adjacency assignments
   (`. = ADDR(prev) + SIZEOF(prev);` before `.flash.rodata`, `.eh_frame_hdr`, `.eh_frame`,
   `.flash.tdata`, `.flash.tbss`; `. = ORIGIN(default_rodata_seg);` in the dummy);
2. the position-dependent vector-alignment ASSERT stays in place (it passes there);
3. the two DRAM-fit ASSERTs are **kept OFF** in this diagnostic copy. A marker experiment
   (`link-lld/c3-parity-marker/`) showed lld evaluates `_heap_start` before its final value even
   when the ASSERT is placed immediately after `_heap_start = ABSOLUTE(.)`;
   `ASSERT(_heap_start == 0x3fc8f3a0, "heap marker2")` fails. Nominally
   `0x3fc8f3a0 - 0x3fc80000 = 0xf3a0 < LENGTH(dram0_0_seg) = 0x4e710`, so the check is
   semantically true but not evaluable by lld 19 in this script form.

Earlier, `packs/propose-ld-edits.mjs` had stripped **all 14** ASSERTs into
`link-lld/c3-proposed/`; that link also exits 0/0 errors, proving the 7 errors are exactly the
ASSERTs. The parity copy is more faithful: 12 ASSERTs remain enabled (6 deferred, 6 in place),
2 are diagnostically disabled.

```text
SCRIPTS_DIR=<...>/c3-parity SKETCH_OBJ=toolchain-probes/sketch-c3-int32.o \
  LINK_LOG=c3-parity.log node packs/esp32-link-recipe.mjs
argv tokens=763 -l tokens=625 unique libs=132 -T scripts=15
exit=0 unique errors=0
```

### Exact remaining offset deltas (numeric)

From `link-lld/c3-parity-deltas.json` (reference GNU ld map vs candidate lld map):

| Item | Reference | Candidate | Delta | Controlling directive |
|---|---|---|---|---|
| `.flash.appdesc` | `0x3c030020` | `0x3c040020` | **+0x10000** | `.flash_rodata_dummy` size expression `ALIGN(ALIGNOF(.flash.text)) + SIZEOF(.flash.text)` (`sections.ld:640`); candidate `.flash.text` is larger with the clang object |
| `.flash.rodata` | `0x3c030120` (0xda7c) | `0x3c040120` (0xf304) | **+0x10000 addr, +0x1888 size** | `.flash.rodata` input `*(... .rodata .rodata.*)` (`sections.ld:665`) — clang object emits larger rodata |
| `.eh_frame` | `0x3c03db9c` (0x29dc) | `0x3c04f424` (0x5ce8) | **+0x11888 addr, +0x330c size** | `.eh_frame` input/KEEP (`sections.ld:731`) — clang exception tables differ |
| `_heap_start` | `0x3fc917b0` | `0x3fc8f3a0` | **−0x2410** | `.dram0.bss` size (0x1930 → 0x1f08) and `.dram0.heap_start` (`sections.ld:825`) |

### Semantic status

lld 19 now links with **0 errors** and all but two ASSERTs enabled, but the offsets above are
not equal to the reference. **Semantic parity is UNVERIFIED**; the parity/proposed script sets
are diagnostic only and are **NOT shippable** as packs. Exact parity cannot be reached by
script edits alone because the object bytes (and therefore `.flash.text`, `.rodata` and
`.eh_frame` sizes) differ between clang and GCC. No L1/L2 follows.

## 5. Remaining gaps

1. A clang that targets `riscv32-esp-elf` with `__INT32_TYPE__=long int` (Espressif fork) —
   otherwise every sketch calling a core function with `uint32_t` in its signature fails.
2. A lld that (a) accepts e_machine 94 for classic ESP32 and (b) places sections so these IDF
   ASSERTs hold; or pack-local script edits proven byte-compatible with the reference image.
3. Then re-run L1 (section sizes, 0 unresolved) and, with an engine, L2 needles. **Neither is
   claimed here.**
