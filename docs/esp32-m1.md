# ESP32 M1 acceptance checklist (honest local status)

Branch `m0/esp32`, 2026-11-27. **Overall gate: BLOCKED.** `NOT VERIFIED locally` means the
acceptance condition has **not** been met here; where a command was actually run and failed,
the exact output is given. Nothing in this file claims L1 or L2.

| # | Acceptance item | Local status | Evidence / command |
|---|---|---|---|
| 1 | `clang -print-targets` lists `xtensa` | **VERIFIED-LOCAL with downloaded Espressif clang 22.1.4** | `/usr/bin/clang` (21.1.8) still has no xtensa; the verified `esp-22.1.4_20260825` release at `/tmp/opencode/xtensa-toolchain/esp-clang/bin/clang` prints `xtensa - Xtensa 32`. |
| 2 | `ld.lld` links an Xtensa object (`e_machine 94`) | **VERIFIED-LOCAL with downloaded Espressif lld 22.1.4** | Fork `ld.lld xt.o -o out.elf` succeeds (only `cannot find entry symbol _start` warning); NDK lld 19 still rejects `e_machine 94`. |
| 3 | Out-of-range `call8` emits an `R_XTENSA_SLOT0_OP` thunk | **NOT VERIFIED locally (measured FAIL with the real fork)** | Fork clang (`-mcpu=esp32`) assembles the test, but fork lld reports `R_XTENSA_SLOT0_OP out of range: 262143 is not in [-131072, 131071]`. See `docs/esp32-toolchain.md` §7 and `toolchain/check-xtensa.sh`. |
| 4a | Pack-local transformed linker scripts: one copy per harvested script, upstream sha unchanged, C3 alias declared before first use | **VERIFIED LOCALLY (syntax level only)** | `node packs/test-esp32-linker-scripts.mjs` → ALL PASS: 16 classic + 25 C3 scripts, upstream sha baseline unchanged, `REGION_ALIAS("rtc_data_seg", …)` moved above `ORIGIN(rtc_data_seg)`; `c3-probe.log` no longer has `memory region not defined: rtc_data_seg`. |
| 4b | Full C3 link with transformed scripts, zero unresolved symbols, all IDF ASSERTs satisfied | **NOT VERIFIED locally** | `node packs/esp32-link-recipe.mjs` → exit 1, 8 unique errors (1 ABI symbol + 7 layout/ASSERT). With the INT32 fix (7a) the symbol is gone; with diagnostic-only ASSERT-stripped scripts lld 19 exits 0/0 errors, but the ELF layout differs from the reference (see `docs/esp32-link-recipe.md` §4) — semantic result UNVERIFIED, not a pass. |
| 5 | ESP app image + merged image byte-exact vs esptool reference | **VERIFIED LOCALLY** | `node packs/test-esp-image.mjs` → app `sha256=6c9e199e…08968acce8`, merged `sha256=f41c475e…4f1e95`, both byte-identical; three PASS lines (incl. prebuilt pass-through). |
| 6 | `flagsHash` provenance binding: valid builds pass, swapped/missing hash refused without byte changes | **VERIFIED LOCALLY** | Same test adds two negative cases: swapped `flagsHash` → exit 1 `flagsHash mismatch`; deleted `elfSha256` → exit 1 `no provenance hash`; valid `app.candidate.bin` / `merged.candidate.bin` sha256 unchanged. |
| 7 | Reproducible native recipe with ALL archives in reference order | **VERIFIED LOCALLY as a recipe (not as a pass)** | `packs/esp32-link-recipe.mjs`: 763 argv tokens, 625 `-l` tokens, 132 unique libs, 15 `-T` scripts, exact `--start-group … --end-group`; full argv in `eval/m0/esp32/link-lld/c3-reference-order.argv.json`. |
| 7a | GCC→clang `int32_t` ABI translation (values from pinned `gcc -dM -E`) | **VERIFIED LOCALLY (experiment), NOT a gate pass** | `node packs/esp32-abi-test.mjs`: GCC `__INT32_TYPE__=long int`, `__UINT32_TYPE__=long unsigned int`; clang override changes `_ZN14HardwareSerial5beginEmjaabmh` → `Emmaabmh` matching the GCC core; the `HardwareSerial::begin` unresolved symbol disappears (8 → 7 errors). See `docs/esp32-abi.md`. |
| 7b | Plan generator captures ABI defines from GCC, computes canonical flagsHash, refuses hand-added flags | **VERIFIED LOCALLY** | `node packs/esp32-plan.mjs --out eval/m0/esp32/plan.json` + `node packs/test-esp32-plan.mjs` → ALL PASS: defines equal GCC `-dM -E` values, generator source has no hand-typed values, mutated macro changes flagsHash, bogus flag refused, all five placeholders present, plan argv reproduces the C3 symbol match. Plan flagsHash `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`. |
| 7c | Section-layout parity with lld 19 ( ASSERTs re-enabled, offsets match reference) | **NOT VERIFIED locally** | `node packs/esp32-layout-parity.mjs` → link exit 0/0 errors with 6 ASSERTs deferred, 6 kept in place and 2 DRAM-fit ASSERTs diagnostically disabled; offsets still differ: `.flash.appdesc` +0x10000, `.flash.rodata` +0x10000/+0x1888 size, `.eh_frame` +0x11888/+0x330c size, `_heap_start` −0x2410. Diagnostic scripts are NOT shippable; semantic parity UNVERIFIED. See `docs/esp32-link-recipe.md` §4. |
| 8 | L1: 0 unresolved symbols, ELF section sizes within plan §9.3 bounds | **NOT VERIFIED locally** | The only link attempted has 1 unresolved symbol and fails 7 ASSERTs; no candidate ELF exists for classic ESP32. |
| 9 | L2: serial transcript + needles (`M0_ESP32_CANARY`, Blink period, WiFi 192.168.4.2) | **NOT VERIFIED locally** | No engine in this worktree; no candidate firmware was executed. |
| 10 | Family `ready` gate for `esp32` | **NOT VERIFIED locally — remains blocked** | §9 gate requires 8 and 9; both are NOT VERIFIED. Keep prebuilt-ELF fallback and say so in the build panel. |
| 11 | Real core pack skeleton: deterministic serializer, canonical verify, contributing-archive filter | **VERIFIED LOCALLY** | `node packs/build-cores-esp32.mjs --all` → C3 27,450,162 B (`6a3a2cbd…`), classic 25,271,891 B (`ea5516f3…`), flagsHash `cb661e7b…`; main-lane `packs/verify.mjs` → 2/2 OK; rebuild with same `SOURCE_DATE_EPOCH` → identical sha. See `docs/esp32-pack.md`. |
| 12 | FAMILIES hook contract in a copied registry (classic + C3 named, S3/C6 named stubs) | **VERIFIED LOCALLY (contract only)** | `node packs/test-esp32-family-hook.mjs` → ALL PASS: hooks implemented, stubs named, transformed scripts, boot artifacts, byte-exact merged images, packs verify. This is not a runtime/link claim. |
| 13 | Cold-download budget at 20 Mbit/s (unpruned) | **ARITHMETIC ONLY — budget missed** | 15.6 MB toolchain (6.24 s) + 25.27/27.45 MB pack (10.11/10.98 s) = 16.35/17.22 s vs plan §10 ≤12 s. No browser timing measured. |
| 14 | Pruned C3 pack + link proof + omission guards | **VERIFIED LOCALLY (diagnostic scripts), NOT L1/L2** | `node packs/test-prune-esp32.mjs` → ALL PASS: 27,450,162 → 6,247,573 B (77.24%), 0 unresolved globals/0 lld errors, OmittedPackFileError names omitted header/member. Arithmetic cold ~8.74 s. Classic Xtensa pruning not proven. |
| 15 | Self-contained hook test in both lanes | **VERIFIED LOCALLY** | `node packs/test-esp32-family-hook.mjs` builds its own packs under eval/m0/esp32/hook-test/packs and passes from the worktree and from the main-lane cwd; no hardcoded rebuild dir. |

## Gate procedure (run after building the Espressif fork)

```bash
cd /tmp/opencode/wasm-m0/esp32
# 1-3, with the new toolchain; must print "ALL PASS" and exit 0:
CLANG=/path/to/clang LLD=/path/to/ld.lld bash toolchain/check-xtensa.sh
# self-integrity of the gate (no fake PASS):
bash toolchain/check-xtensa.sh --self-test
# 4a:
node packs/test-esp32-linker-scripts.mjs
# 5-6:
node packs/test-esp-image.mjs
# 7a/7b: INT32 hypothesis + plan generator (measured locally):
node packs/esp32-abi-test.mjs
node packs/esp32-plan.mjs --out eval/m0/esp32/plan.json
node packs/test-esp32-plan.mjs
# 4b/8: re-run with the fork lld; requires 0 unresolved and no ASSERT failures:
node packs/esp32-link-recipe.mjs
# 7c: diagnostic-only layout experiments (NOT shippable):
node packs/propose-ld-edits.mjs
node packs/esp32-layout-parity.mjs
# 9: only in a worktree with an engine: serial + telemetry needles, then §9.7 row.
```

Until steps 1–3 and 4b pass with the fork, **do not flip `ready` and do not claim an
in-browser ESP32 compile**. Packaging parity (5–6) is necessary but not sufficient for L1/L2.
