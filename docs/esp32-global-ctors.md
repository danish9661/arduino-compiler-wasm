# ESP32 global constructors: making clang's constructor actually run

Branch `m0/esp32`, 2026-11-28. **OFFLINE static evidence only. No L1/L2/ready
claim. No main/web/upstream file was edited. No Wokwi token exists in this
environment, so no external simulation was performed.**

This supersedes the *semantic* conclusion of
`docs/esp32-classic-lld-init-array.md`: the old classic `/DISCARD/` shim fixes
layout but **deletes** the sketch's global constructor. Two real fixes are
proven: an S3-lane-style one-line KEEP insertion inside the real bracket, and a
compile-cc1-flag route that makes clang emit `.ctors` instead. C6 needs no
constructor change at all — its real script already brackets `.init_array`.

## 1. Real IDF evidence — where the constructor loop lives

Installed pinned IDF `v5.5.4` (the version compiled into the core pack:
`-DIDF_VER=\"v5.5.4\"` in `plan.json`):

| Real file | sha256 |
|---|---|
| `components/esp_system/startup.c` | `98447f9e3562015bce39337d4f15e35e739f40c1e63d97aec72b25d62de98a44` |
| `components/esp_system/ld/esp32/sections.ld.in` | `80f03c4dca81f6476748b06bb0097998ab6745f6ac606b3a8f473ac292e15d44` |
| `components/esp_system/ld/esp32c6/sections.ld.in` | `0613f44c998ce9b083c1eaaa6fe1cc28335129cfe185eec0439c51c01d0fe7f8` |
| pinned classic generated `lnk/sections.ld` (in the browser overlay) | `ba7a9d2a5dc1dac3991ace0391a42ea9b1252abdfb89ea39c8c33ead189f895e` |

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

### Classic (`esp32`, Xtensa) — S3-lane analogue: insert one KEEP inside the real bracket

**An appended `-T` fragment does NOT work.** Probed with the real pinned lld:
`SECTIONS { .flash.rodata : { KEEP (*(.init_array .init_array.*)) } }` (sha
`1099b0efbd6fc5598756060a3e96c02567c78bcaea7caa621e8030a89ad9262d`) and two
`INSERT` variants (sha `b6b9ad7afa3998bb65fda2c42575e0e2497477c453e960e992074f13a3b6b98b`
and a third form) all link, but lld creates a **second** output section
`.flash.rodata` of type `INIT_ARRAY` at `0x3ffc2bb0` — outside the bracket
(`0x3f4079d8..0x3f407a00`). The only way to get the pointer *between* the
symbols is the S3-lane technique: a deterministic in-place insertion into the
already-transformed real script.

Take the browser's classic `lnk/sections.ld` (sha
`ba7a9d2a5dc1dac3991ace0391a42ea9b1252abdfb89ea39c8c33ead189f895e`) and
replace the **unique** anchor line (line 913, occurring exactly once):

```
    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .ctors SORT(.ctors.*)))
```

with those bytes followed by the inserted fragment:

```
    KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array))
```

Inserted fragment (61 B including the trailing newline), sha256
`2ee1f826dcafa9448428e4efb3e68cc83446c42a5ea7d6f66ebe118f47fc9f89`.
Derived full script sha256
`423a6b0c0a572160f21d99445bd7901e7921e6f9a18cb27afcd48d46d3f12516`.
This is the *identical* transformation the S3 lane applied to its overlay
(`web/assets/esp32/s3-overlay.json` change "keep clang .init_array in
__init_array_start (C3 real-script construct)"), applied here to classic.

Web recipe: mount the derived bytes at `/lnk/sections.ld` and **remove** the
old `/lnk/init-discard.ld` block. **No argv change at all** — the harvested
`-T /lnk/sections.ld` already points at the replaced file. The removed shim
was `SECTIONS { /DISCARD/ : { *(.init_array .init_array.*) } }\n`, 58 B, sha
`49fdf625f290d77d14e7d34e8e0e3d889fcb5378e685a1e2c74d42bf0c7d4cc7`.

Alternative (also proven, simpler but not the S3 analogue): add the real cc1
option via `compileArgv.push('-Xclang', '-fno-use-init-array')` for classic;
`clang --help-hidden` describes it as "Use .ctors/.dtors instead of
.init_array/.fini_array" (bare spelling is driver-ignored). Object sha
`cde61552e4008be729e9f105b623aa01cc0e95052b92b24f488f23722a864dfa` has a
4-byte `.ctors` relocating to `_GLOBAL__sub_I_sketch.cpp` and no `.init_array`.
Both routes give a constructor pointer inside the same bracket; choose one,
not both.

The unmodified baseline object (used for the derived-script proof) is
`packs/evidence/sketch.o`, sha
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
`packs/evidence/test-esp32-global-ctors.json`. **30/30 passed, 0 failed.**
Toolchain: `clang.wasm` sha
`7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`,
containing `LLD 22.1.4 (Espressif fork)`. All links used the harvested link
argv byte-for-byte as `web/full-worker.js` `espBuild()` filters it (classic
116 tokens; C6 163 harvested tokens → 223 after expansion), plus only the
changes above.

| Board | ELF sha256 / bytes | `__init_array_start` | constructor pointer | `__init_array_end` | bracket pointers |
|---|---|---|---|---|---|
| classic, cc1-flag route | `ff2e7170ad903ae3a3fd8edb8c625332c9ec09ccb081e0b7d48337e7bfb14911` / 12,599,460 | `0x3f4079d8` | `0x400d006c` = `_GLOBAL__sub_I_sketch.cpp` | `0x3f407a04` | 11/11 resolve to real ELF symbols |
| classic, S3-analogue derived script | `aff5713d10a5362e0d810b5b45579142ec95e148adea5bc9b94156fedb4f72e2` / 12,599,460 | `0x3f4079d8` | `0x400d006c` = `_GLOBAL__sub_I_sketch.cpp` | `0x3f407a04` | 11/11 resolve to real ELF symbols |
| C6, real script unchanged | `f40435762632e4e780b50729f600d93fcd4968fb65b6f92dcc4c3c07a61953f6` / 11,764,424 | `0x420400ec` | `0x4200003a` = `_GLOBAL__sub_I_sketch.cpp` | `0x42040124` | 14/14 resolve to real ELF symbols |

Both satisfy **start ≤ pointer < end**, and every pointer in each bracket maps
to a named function in the linked ELF's symbol table (read directly from the
ELF32 section headers/symtab, not inferred from a map file). Both links had
0 region overflow and 0 strong undefined symbols; e_machine 94 (Xtensa) and
243 (RISC-V) respectively. C6 ELF contains no `.fini_array`.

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
* `-Xclang -fno-use-init-array` and both `/DISCARD/` fragments are **proposed
  web-side changes**, not harvested IDF files. They must be applied by the web
  lane; nothing in `main/`, `web/`, or upstream was modified here.
* No L1/L2/ready claim.
