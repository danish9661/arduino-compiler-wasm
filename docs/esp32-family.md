# ESP32 family verdict matrix — M0/M2 evidence only

Every cell is **VERIFIED-LOCAL** (measured in this worktree) or **UNVERIFIED**. No cell is a
claim of L1 or L2. Every board has `ready=false` until the plan §9 gate passes.

| Gate | `esp32:esp32:esp32` (LX6) | `esp32:esp32:esp32c3` (RV32) | `esp32:esp32:esp32s3` | `esp32:esp32:esp32c6` |
|---|---|---|---|---|
| Pack built + canonical verify | **VERIFIED-LOCAL** — 25,568,431 B, `d50a9238…`, 5/5 packs OK | **VERIFIED-LOCAL** — 27,451,665 B, `09376735…`, 5/5 packs OK | **VERIFIED-LOCAL** — 22,215,358 B, `05f7b3cb…`, 5/5 packs OK | **VERIFIED-LOCAL** — 28,616,979 B, `04b766bd…`, 5/5 packs OK |
| Pruned pack | **VERIFIED-LOCAL** — shipped 10,483,380 B, `49342aa9…`, 59.0% saved; header-only + archive-thinned, browser ELF exact `bf92a9f4…` | **VERIFIED-LOCAL** — shipped 18,210,979 B, `9859a82f…`, 33.66% saved; header-only, every archive byte-identical, browser ELF exact `b55b81f5…` | **VERIFIED-LOCAL** — shipped 14,337,397 B, `aacacf45…`, 35.46% saved; header-only, every archive byte-identical, browser ELF exact `e69f1b84…` | **VERIFIED-LOCAL** — shipped 18,976,318 B, `a045b751…`, 33.69% saved; header-only, every archive byte-identical, browser ELF exact `5fee2430…` |
| Official BLE extension (`BLEDevice.h`) in strict mode | **VERIFIED-LOCAL (pack complete, link blocked)** — pack 317,592 B `fabf3e74…`; strict build compiles, then ld.lld overflows IRAM by 2,595 B (full pack fails too); no omission/undefined symbol | **VERIFIED-LOCAL** — pack 466,493 B `413a5d1f…`; strict build links a real ELF, machine 243 | **VERIFIED-LOCAL (pack complete, link blocked)** — pack 306,344 B `9ffdeb76…`; strict build compiles, then ld.lld `R_XTENSA_SLOT0_OP out of range` (full pack fails identically) | **VERIFIED-LOCAL** — pack 466,312 B `5097a642…`; strict build links a real ELF, machine 243 |
| L1 native seam (GCC core + clang sketch → ELF) | **VERIFIED-LOCAL (L1 only)** — real fork clang/lld + pack-local scripts: exit 0, 0 unresolved, text +17.68%, DRAM RAM −6.83% (band pass); no runner/L2; `ready=false` | UNVERIFIED/FAILED — valid ELF with 0 unresolved under lld 19 and 23, text +12.32/+12.44% (pass), RAM **+10.68%** (fails ±10% by ~97 B) | UNVERIFIED — no Xtensa backend/thunk fix; pack harvested but no seam attempted | UNVERIFIED — system clang compiles canary (exit 0); NDK lld 19 fails with `symbol not found: multi_heap_aligned_free_impl` + 7 layout/ASSERT + 2 overlap errors; 0 unresolved ELF symbols, no ELF |
| Merged image byte-exact | **VERIFIED-LOCAL** — `f41c475e…` vs esptool | **VERIFIED-LOCAL** — `66c65d0b…` via family hook | UNVERIFIED — no artifacts | UNVERIFIED — no artifacts |
| L2 execution (serial + needles) | UNVERIFIED — no engine, no candidate firmware executed | UNVERIFIED — no engine, no candidate firmware executed | UNVERIFIED | UNVERIFIED |
| Browser consumption | **VERIFIED-LOCAL** — `web/test-esp32-browser.mjs` 29/29: pruned-only load, real ELF/app/merged image, no fallback; artifacts only, no L2 | **VERIFIED-LOCAL** — same suite: pruned-only, ELF exact vs full pack, merged @0x0 | **VERIFIED-LOCAL** — same suite: pruned-only, ELF exact vs full pack, merged @0x0 | **VERIFIED-LOCAL** — same suite: pruned-only, ELF exact vs full pack, merged @0x0 |
| Fallback when `ready=false` and browser build fails | **VERIFIED-LOCAL (reference)** — prebuilt ELF + exact honest message, failed build stays failed | **VERIFIED-LOCAL (reference)** — same contract, C3 prebuilt ELF | UNVERIFIED — named stub, no prebuilt mapping | UNVERIFIED — named stub, no prebuilt mapping |
| `ready` | UNVERIFIED → **false** | UNVERIFIED → **false** | UNVERIFIED → **false** | UNVERIFIED → **false** |

## Exact blockers by board

- **Classic ESP32:** system clang 21.1.8 still has no Xtensa backend and local NDK lld 19 rejects
  `e_machine 94`. The real Espressif release was probed/downloaded: its clang lists `xtensa` and
  its lld links an e_machine-94 object (2/3 gates PASS), but the CALL8 thunk check fails
  (`R_XTENSA_SLOT0_OP out of range`) and the native seam link fails on GNU-ld-only script
  constructs (`.rtc.dummy` location-counter backwards, IRAM0 fit). 0 unresolved symbols, but no
  ELF/image parity. Classic pruning **is** verified locally (`packs/test-esp32-classic-prune.mjs`:
  the pruned pack reproduces the reference ELF `b3dfdb0a…` byte-for-byte), but the official BLE
  extension still cannot link under ld.lld because its Xtensa backend does not do literal-pool
  relaxation (IRAM overflow). The thunk probe with the real fork (20 option combinations)
  produced **no** CALL8 thunk; R1 is
  confirmed and no flag fix exists in this release. With `ready=false`, the §11 fallback runs the
  prebuilt ELF and prints the exact honest message (docs/esp32-fallback.md).
- **C3:** GCC-built core and clang-built sketch share a `uint32_t` ABI mismatch that was fixed
  locally by harvesting `__INT32_TYPE__`/`__UINT32_TYPE__` from the pinned GCC into `plan.json`
  (symbol match verified). lld 19 links with 0 unresolved globals only when the pack-local
  diagnostic scripts are used (ASSERTs stripped/deferred); resulting section offsets differ from
  the GNU ld reference (`.flash.appdesc` +0x10000, `.flash.rodata` +0x10000/+0x1888,
  `.eh_frame` +0x11888/+0x330c, `_heap_start` −0x2410). This is not L1.
- **S3:** pack is harvested/built/verified (20 transformed scripts, 49 contributing archives),
  but no native seam is attempted: Xtensa clang has no CALL8 thunk fix in the verified fork.
  The same ld.lld Xtensa limitation appears on the official BLE link: the strict build compiles
  but fails with `R_XTENSA_SLOT0_OP out of range` in `BLEService.cpp.o`; the full pack fails
  identically, so it is a toolchain limit, not a pack omission.
  The FAMILIES hook still names it as a stub until an L1 path exists.
- **C6:** pack is harvested/built/verified (21 transformed scripts, 47 contributing archives).
  The RV32 native seam compiles with system clang but lld 19 fails on a ROM-script symbol
  (`multi_heap_aligned_free_impl`), 7 IDF layout ASSERTs and 2 overlap errors
  (`eval/m0/esp32/c6-seam/`); no ELF and no L1/L2.

## Scope note

All VERIFIED-LOCAL gates are CI/reference-side evidence: plan generation, canonical pack
serialization/verification, deterministic pruning, byte-exact app/merge images, and the FAMILIES
hook contract. They do **not** establish that the browser can compile, link, or execute firmware.
The Xtensa backend blocker is unchanged by pruning or packaging.
