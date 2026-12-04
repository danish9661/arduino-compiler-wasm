# ESP32 classic `.init_array` / `rtc_slow_reserved_seg` — lld link fix

> **SUPERSEDED for the deployed web lane (2026-12-02).** Do **not** apply the
> `/DISCARD/` route below: it removes the overflow but deletes clang's global
> constructor. The deployed classic overlay keeps `.init_array` inside the real
> `__init_array_start/__init_array_end` bracket; see
> `docs/esp32-global-ctors.md`. This document remains the record of the original
> overflow and the discarded-shim negative control.

Branch `m0/esp32-det2`, 2026-11-28. **OFFLINE evidence with the pinned Xtensa-capable
ld.lld; no L1, no L2, no `ready` claim. No main/web/upstream file was edited.**

## Exact error reproduced offline

```
ld.lld: warning: /build/sketch.o:(.init_array) is being placed in '.init_array'
ld.lld: error: section '.init_array' will not fit in region 'rtc_slow_reserved_seg': overflowed by 4 bytes
```

This is byte-for-byte the browser failure. It was reproduced with:

* the **hash-pinned reference `clang.wasm`** (`7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`,
  80,735,841 B) run under the project's WASI host; its `ld.lld` is
  `LLD 22.1.4 (https://github.com/espressif/llvm-project 3f19539...) (compatible with GNU linkers)` — **Xtensa-capable**;
* the **exact harvested `target.link.argv`** (116 tokens) from the real immutable
  core pack `cb661e7bf54c/pack.tar.br` (sha `66188874b1b39cd223777f0c3ab286509fb96efdc33152ac8d02c45603e322e5`),
  filtered exactly as `web/full-worker.js` `espBuild()` does (driver-only tokens,
  `-fno-builtin-*`, `-L`, `-o`, `-march=` stripped; `-T` remapped; `{{OBJS}}/{{LIBS}}/{{OUT}}` expanded);
* the **real IDF linker scripts** from `eval/m0/esp32/link-lld/esp32-l1/` (the lld-friendly
  overlay the browser mounts; `sections.ld` sha `ba7a9d2a5dc1dac3991ace0391a42ea9b1252abdfb89ea39c8c33ead189f895e`,
  138,764 B), plus the real `libnet80211.a` overlay;
* a **real clang-compiled Xtensa object** (`packs/evidence/sketch.o`, 2,304 B,
  sha `fd57f3ec08a08f22aed14751b93e02663dcb8c6b13ca99fdd2ffd7330ae1f8bd`) with a global
  C++ object (the same construct as `Adafruit_SSD1306 display(...)`) producing exactly a
  4-byte `.init_array`, and `setup`/`loop` definitions.

Reproducer: `packs/evidence/repro-init-array.mjs`; mapping dump: `packs/evidence/repro-init-array.map`.
The map shows `.rtc_slow_reserved` filling the 24-byte `rtc_slow_reserved_seg`
(`0x50001fe8`+`0x18`) and the orphan `.init_array` placed at `0x50002000` — the segment
end — hence the 4-byte overflow.

## Root cause — GNU ld vs lld GC-root divergence (same class as the C6 `.fini_array` finding)

It is **not** an extra archive (no `.init_array` exists in any of the 58 core-pack archives,
in `obj/core.a`, or in the five library packs — the real link closure contains no such input),
and **not** a GNU-ld-only script construct. The harvested IDF `sections.ld` was already
transformed for lld (`. += SIZEOF`, `.iram0.vectors` rewrite, `*(.dtors)` in `/DISCARD/`).

The divergence is section lifetime:

* **Real arduino-cli (Xtensa GCC) map** `eval/m0/esp32/determinism/build/esp32-1/sketch.ino.map`
  and `eval/m0/esp32/biglibs/build/1/sketch.ino.map` contain **zero `.init_array` inputs**.
  GCC on Xtensa emits global constructors as `.ctors`, which the IDF script collects between
  `__init_array_start`/`__init_array_end` at `0x3f41...`; the `.dtors` inputs from
  `libstdc++.a` appear at address `0x0` (discarded by `--gc-sections`). The script has no
  `.init_array` pattern and no `KEEP()` for it.
* **clang.wasm** (used by the browser) emits `.init_array` for the same global constructor.
  lld treats `SHT_INIT_ARRAY` as a **GC root** (GNU ld with this script does not), keeps the
  4-byte orphan, and its orphan-placement heuristic puts it into the tiny 24-byte
  `rtc_slow_reserved_seg` → overflow by exactly 4 bytes.

This is the classic counterpart of the C6 lane's `.fini_array`/`lp_reserved_seg` overflow
(fragment sha `a53c9ec535d41081403a913bfe648b6336995fad7cc1f0ac7b78adfa62ae7cdc`).

## Fix — exact minimal web-side change (do NOT edit web from this lane)

Only a web-side argv/script change is needed; **no pack file changes**. In
`web/full-worker.js` `espBuild()`, after the `linkArgv` loop (before the
`ld.lld (ESP32 plan) → app.elf` step), mount and append a discard fragment **for classic
only**:

```js
if (cfg.board === 'classic') {
  // Google-vs-lld GC divergence: IDF/GCC emits .ctors; clang emits .init_array.
  // The real GNU ld map keeps zero .init_array inputs (matching .dtors at 0x0).
  state.files.set('/lnk/init-discard.ld',
    ctx.enc.encode('SECTIONS { /DISCARD/ : { *(.init_array .init_array.*) } }\n'));
  linkArgv.push('-T', '/lnk/init-discard.ld');
}
```

Exact fragment bytes (58 B, newline terminated), copied to
`packs/evidence/init-discard.ld`:

```
SECTIONS { /DISCARD/ : { *(.init_array .init_array.*) } }
```

sha256 `49fdf625f290d77d14e7d34e8e0e3d889fcb5378e685a1e2c74d42bf0c7d4cc7`.

Rationale: `--gc-sections` in the real GNU ld build drops `.init_array`-class inputs
(`.dtors` at 0x0); discarding them under lld restores the reference section set and removes
the orphan from the reserved RTC segment. The fragment is a **proposed web-side change, not
harvested from the pinned IDF core** — it is labelled as such here and in the machine report.

An alternative fragment was also proven offline (same 8/8 checks):
`SECTIONS { .init_array : { KEEP (*(.init_array .init_array.*)) } > drom0_0_seg }\n`
(sha `abfdfe401610a4faf51407d1f5d116110ad4abe1cc0dd59b11d30eb578f77152`), yielding a valid
12,601,752 B Xtensa ELF (sha `13850ebe57400d25db388699314ee88495f9b518dbc1487a032720cd1ffc702c`).
It moves the pointers but does not place them between `__init_array_start`/`__init_array_end`,
so startup would still not call them; the `/DISCARD/` variant matches the real GNU ld map
and is the recommended minimal change.

**Semantic caveat:** discarding `.init_array` drops the clang-generated global constructor
(e.g. `Adafruit_SSD1306 display(...)`). The native GCC image uses `.ctors`, which the script
does keep and run. This is a GCC-vs-clang ABI/section-name divergence; removing the overflow
does **not** establish that constructors run, so no L1/L2/ready claim is made.

## Deterministic test

```
cd /home/danish1075/Pictures/wasm-worktrees/esp32
node packs/test-esp32-classic-lld.mjs
```

Machine report: `packs/evidence/test-esp32-classic-lld.json`.

| Check | Result |
|---|---|
| `clang.wasm` sha256 pinned | PASS |
| harvested link argv = 116 tokens | PASS |
| before: lld keeps `.init_array` orphan, exact 4-byte overflow | PASS (reproduced) |
| after: 0 `.init_array` region overflow | PASS |
| after: 0 strong undefined symbols | PASS |
| after: valid ELF, 12,599,460 B | PASS |
| after: e_machine 94 (EM_XTENSA) | PASS |
| fragment sha256 recorded | PASS |

**Totals: 8/8 passed, 0 failed.** After-link ELF sha256
`586cc82ecf447effedfebb83e24f032d1baa0e289377637daa3bb8b8eaa9887d`.

## Honesty / blockers

* No L1/L2/ready claim; only an offline link result with the real pinned toolchain and packs.
* The `/DISCARD/` fragment is a web-side proposal (not an IDF artifact); it must be applied
  by the web lane, not here.
* A second, unrelated divergence remains: the 5 library objects reference I2C APIs whose
  archive (`libesp_driver_i2c.a`) is not in the pruned classic core pack. The test therefore
  links the sketch with `core.a` + the real pack archives only; it proves the section-placement
  fix, not a full SSD1306 library-closure link. This is reported, not hidden.
* No upstream, main, or web source was modified.
