# ESP32 global constructors: making clang's constructor actually run

Branch `m0/esp32`, 2026-11-28; deployed overlay updated 2026-12-02. **OFFLINE
static evidence plus a real browser compile. No L1/L2/ready claim. No
main/upstream file was edited. No Wokwi token exists in this environment, so no
external simulation was performed.**

This supersedes the *semantic* conclusion of
`docs/esp32-classic-lld-init-array.md`: the old classic `/DISCARD/` shim fixes
layout but **deletes** the sketch's global constructor. The deployed fix is the
one-line KEEP insertion inside the real bracket, applied to the current
eval-generated script (which keeps the later `ALIGN(0x400)` vector fix). A
compile-cc1-flag route that makes clang emit `.ctors` is also proven but not
used by the web lane. C6 needs no constructor change at all — its real script
already brackets `.init_array`.

## 1. Real IDF evidence — where the constructor loop lives

Installed pinned IDF `v5.5.4` (the version compiled into the core pack:
`-DIDF_VER=\"v5.5.4\"` in `plan.json`):

| Real file | sha256 |
|---|---|
| `components/esp_system/startup.c` | `98447f9e3562015bce39337d4f15e35e739f40c1e63d97aec72b25d62de98a44` |
| `components/esp_system/ld/esp32/sections.ld.in` | `80f03c4dca81f6476748b06bb0097998ab6745f6ac606b3a8f473ac292e15d44` |
| `components/esp_system/ld/esp32c6/sections.ld.in` | `0613f44c998ce9b083c1eaaa6fe1cc28335129cfe185eec0439c51c01d0fe7f8` |
| classic generated `lnk/sections.ld`, original collected overlay | `ba7a9d2a5dc1dac3991ace0391a42ea9b1252abdfb89ea39c8c33ead189f895e` |
| classic generated `lnk/sections.ld`, current eval script (has the `ALIGN(0x400)` vector fix, no `.init_array` KEEP) | `9bd8ee2abd02e41fd8eb65b3fc8a5a36ef4abf000500bde4a37d7b4420757d24` |
| **deployed** classic `lnk/sections.ld` (adds the `.init_array` KEEP) | `73d402f16d0a9c3939a53f9c341291826ea581c29530f573d7537371d0259956` |
| **deployed** classic aux pack `web/assets/esp32/classic-overlay.tar.br` | `f5095cf6dfdaf3dade47a11af50fd33a354ff40a89942679621d0708e34ae335` |

`startup.c` (lines 71–104) defines `do_global_ctors()` with
`extern void (*__init_array_start)(void); extern void (*__init_array_end)(void);`
and loops `for (p = &__init_array_end - 1; p >= &__init_array_start; --p) (*p)();`
(start pointer **is** called). Its comment states the ABI divergence explicitly:
"Xtensa gcc is configured to emit a `.ctors` section, RISC-V gcc … emits an
`.init_array` section instead."

Real object proof from the pinned core pack (not from source-only):

* classic `lnk/libesp_system.a` sha `0b67c7aea56c5d46f57ad890300eb9c52024f59b9b1671884a21e3209f3ead8b`,
  member `startup.c.obj` sha `541d0dee24edeecfd568bfb46e11f7c718f1d930d91154f1dafa214ac12e96ad`,
  has `U __init_array_start` and `U __init_array_end`. Real
  `xtensa-esp-elf-objdump -dr` (tool sha
  `263570074deac3264d088b36ac2b97e47d131ee0bd07583b83ab0fe39f184585`) shows
  the literal pool and the call loop:
  `l32r a7, __init_array_end; addi a7,a7,-4; … bgeu a7,a8,exit; l32i.n a8,a7,0; callx8 a8; j loop`.
  Excerpt saved as `packs/evidence/startup-ctor-loop.asm`, sha
  `756f49f8538cb938dee0846e7567b6da4bdd854ac0d1797ca6f22f2d78394c29`.
* C6 `lnk/libesp_system.a` sha `6ef9b3e8a9e2167180e7f2bf3b27f154712abbf3d91e1db4aa0311c07ccf90e8`
  references **only** `__init_array_start`/`__init_array_end` — there is no
  `.fini_array` consumer anywhere in the real core.

The real bracket definitions:

* classic `sections.ld.in` line 362–364 and generated `sections.ld` line 912–914:
  `__init_array_start = ABSOLUTE(.); KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*))) __init_array_end = ABSOLUTE(.);`
  There is **no** `.init_array` pattern in the classic script.
* C6 `sections.ld.in` line 383–385 and real generated `sections.ld` line 932–934:
  `__init_array_start = ABSOLUTE(.); KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array)) __init_array_end = ABSOLUTE(.);`
  There is **no** `.fini_array` pattern in the C6 script.

## 2. The minimal fixes (proposed web-side changes — not IDF artifacts)

### Classic (`esp32`, Xtensa) — one KEEP inside the real bracket (deployed)

The browser mounts `web/assets/esp32/classic-overlay.tar.br`, which overrides the
core pack's `lnk/sections.ld` and `lnk/libnet80211.a`. The deployed script
(sha `73d402f1…`) is the current eval-generated script (`9bd8ee2a…`, which
already contains the later `ALIGN(0x400)` vector fix) plus exactly one line
inside the real bracket:

```
    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*)))
    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array))
```

The inserted line (61 B including the trailing newline) has sha256
`2ee1f826dcafa9448428e4efb3e68cc83446c42a5ea7d6f66ebe118f47fc9f89`.
**No argv change at all** — the harvested `-T /lnk/sections.ld` already points at
the replaced file, and the old `/lnk/init-discard.ld` block is gone.

History: the original collected script `ba7a9d2a…` needed the same line
(derived script `423a6b0c…`). A later commit rebuilt the overlay from the eval
script after adding `ALIGN(0x400)` but dropped the KEEP, producing the deployed
regression `9bd8ee2a…`: clang's 4-byte `.init_array` orphan overflowed the
24-byte `rtc_slow_reserved_seg` by exactly 4 bytes. The fix keeps the vector
alignment and restores the KEEP. `web/build-classic-ctor-overlay.mjs` is
idempotent: it transforms either real generation and verifies the deployed
script on rerun.

**An appended `-T` fragment does NOT work.** Probed with the real pinned lld:
`SECTIONS { .flash.rodata : { KEEP (*(.init_array .init_array.*)) } }` (sha
`1099b0efbd6fc5598756060a3e96c02567c78bcaea7caa621e8030a89ad9262d`) and two
`INSERT` variants (sha `b6b9ad7afa3998bb65fda2c42575e0e2497477c453e960e992074f13a3b6b98b`
and a third form) all link, but lld creates a **second** output section
`.flash.rodata` of type `INIT_ARRAY` at `0x3ffc2bb0` — outside the bracket
(`0x3f4079d8..0x3f407a00`). The only way to get the pointer *between* the
symbols is the in-place insertion into the already-transformed real script.

Alternative (also proven, not the deployed route): add the real cc1 option via
`compileArgv.push('-Xclang', '-fno-use-init-array')` for classic;
`clang --help-hidden` describes it as "Use .ctors/.dtors instead of
.init_array/.fini_array" (bare spelling is driver-ignored). Object sha
`cde61552e4008be729e9f105b623aa01cc0e95052b92b24f488f23722a864dfa` has a
4-byte `.ctors` relocating to `_GLOBAL__sub_I_sketch.cpp` and no `.init_array`.
Both routes give a constructor pointer inside the same bracket; the web lane
uses only the deployed script KEEP, never both.

The unmodified baseline object (used for the deployed-script and `/DISCARD/`
proofs) is `packs/evidence/sketch.o`, sha
`fd57f3ec08a08f22aed14751b93e02663dcb8c6b13ca99fdd2ffd7330ae1f8bd`, with a
4-byte `.init_array`.

### C6 (`esp32c6`, RISC-V) — keep the `.fini_array` discard; no flag

Do **not** apply `-fno-use-init-array` to RISC-V: the real C6 script collects
`.init_array`, not `.ctors`. Keep the existing shim verbatim:

```js
state.files.set('/lnk/fini-discard.ld', ctx.enc.encode(
  'SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n'));
linkArgv.push('-T', '/lnk/fini-discard.ld');
```

Fragment bytes `SECTIONS { /DISCARD/ : { *(.fini_array .fini_array.*) } }\n`,
58 B, sha `a53c9ec535d41081403a913bfe648b6336995fad7cc1f0ac7b78adfa62ae7cdc`.
Stated plainly: **`.fini_array` has no real consumer** — the real C6 script has
no `.fini_array` placement/KEEP and the pinned `libesp_system.a:startup.c.obj`
imports only `__init_array_start/end` — so discarding the orphan is correct and
no analogous insertion is warranted. The real C6 script **already** has the
`KEEP(*(... .init_array))` inside the bracket, so no script change is needed at
all: clang's own `.init_array` is already bracketed and run. `--no-check-sections`
stays as the already-documented *diagnostic* workaround for the vanilla-lld
NOLOAD overlap; it is not part of the constructor fix.

## 3. Static proof (real pinned toolchain, exact harvested browser argv)

Test: `node packs/test-esp32-global-ctors.mjs` →
`packs/evidence/test-esp32-global-ctors.json`. **27/27 passed, 0 failed.**
The test now mounts the **deployed** `web/assets/esp32/classic-overlay.tar.br`
(sha `f5095cf6…`) and links the unmodified default-clang `.init_array` object
with it; the old fixture is kept only as a regression control.
Toolchain: `clang.wasm` sha
`7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`,
containing `LLD 22.1.4 (Espressif fork)`. All links used the harvested link
argv byte-for-byte as `web/full-worker.js` `espBuild()` filters it (classic
116 tokens; C6 163 harvested tokens → 223 after expansion), plus only the
changes above.

| Board | ELF sha256 / bytes | `__init_array_start` | constructor pointer | `__init_array_end` | bracket pointers |
|---|---|---|---|---|---|
| classic, deployed overlay (default `.init_array`) | `59ef27ee3375085e4a25bf9b4419ca8d3484dffa85f426f67ea92e978ddf0d95` / 12,600,452 | `0x3f4079d8` | `0x400d006c` = `_GLOBAL__sub_I_sketch.cpp` | `0x3f407a04` | 11/11 resolve to real ELF symbols |
| C6, real script unchanged | `f40435762632e4e780b50729f600d93fcd4968fb65b6f92dcc4c3c07a61953f6` / 11,764,424 | `0x420400ec` | `0x4200003a` = `_GLOBAL__sub_I_sketch.cpp` | `0x42040124` | 14/14 resolve to real ELF symbols |

Both satisfy **start ≤ pointer < end**, and every pointer in each bracket maps
to a named function in the linked ELF's symbol table (read directly from the
ELF32 section headers/symtab, not inferred from a map file). Both links had
0 region overflow and 0 strong undefined symbols; e_machine 94 (Xtensa) and
243 (RISC-V) respectively. C6 ELF contains no `.fini_array`.

**Regression control (old script, no KEEP):** linking the same default-clang
object with the original `ba7a9d2a…` script exits 1 with exactly
`section '.init_array' will not fit in region 'rtc_slow_reserved_seg': overflowed by 4 bytes`.

**Negative control (the old shim):** linking the unmodified `.init_array`
object with the classic `/DISCARD/` fragment gives ELF sha
`586cc82ecf447effedfebb83e24f032d1baa0e289377637daa3bb8b8eaa9887d`, bracket
`0x3f4079d8..0x3f407a00` with only 10 pointers — the sketch constructor is
absent. (The function's text section can still appear in the ELF because
`KEEP(*(.eh_frame))` retains it; what is lost is the *pointer in the bracket*,
so startup never calls it.)

## 4. Honesty, blockers

* Static evidence only. The constructor loop is proven from the real
  `startup.c` and the real `startup.c.obj` disassembly, plus the pointer being
  inside the bracket; **no chip run was performed**.
* Wokwi: no `WOKWI_*` token is present in this environment (`env` names checked;
  no value read or stored), so no external simulation was attempted. If a token
  is supplied later, the decisive experiment is a sketch whose global
  constructor sets a flag observed by `setup()`/Serial.
* Classic link uses `core.a` + real pack archives only (as in the earlier
  test); the full SSD1306 archive closure is not proven for classic, so this
  does not change the existing pack-closure limitation. C6 link includes all
  five real library packs.
* The deployed `.init_array` KEEP is a **pack-local** transform of the real
  generated script, not an IDF or upstream edit. `/DISCARD/` fragments are
  negative controls only; the `-Xclang -fno-use-init-array` route is proven but
  not used by the web lane.
* No L1/L2/ready claim.
