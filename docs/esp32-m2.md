# ESP32 M2 gate checklist — honest local status

M2 is the core-pack + plan milestone (plan §14). This file records what is **measured in this
worktree** and what is not. L1/L2 are **not claimed** anywhere below.

| # | Gate | Local status | Evidence / command |
|---|---|---|---|
| 1 | `plan.json` from harvested argv + GCC-builtin ABI defines; canonical flagsHash; hand-added flags refused | **VERIFIED-LOCAL** | `node packs/esp32-plan.mjs --out eval/m0/esp32/plan.json` + `node packs/test-esp32-plan.mjs` → ALL PASS; `flagsHash=cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`; defines equal pinned GCC `gcc -dM -E`; mutated macro changes hash. |
| 2 | Real core packs (classic LX6 + C3) with deterministic canonical serializer | **VERIFIED-LOCAL** | `node packs/build-cores-esp32.mjs --all --out dist/packs`; 25,271,891 / 27,450,162 B; main-lane `packs/verify.mjs` → 2/2 OK; same `SOURCE_DATE_EPOCH` rebuild → identical sha. |
| 3 | Contributing-archive filter and pack-local linker scripts | **VERIFIED-LOCAL** | map regex keeps 57 classic / 47 C3 archives; 16 classic scripts (identity) and 25 C3 scripts (alias-before-use fixed); upstream sha unchanged (`packs/test-esp32-linker-scripts.mjs` ALL PASS). |
| 4 | ESP app image + merged image byte-exact vs esptool | **VERIFIED-LOCAL** | `node packs/test-esp-image.mjs` → 6/6 PASS; app `6c9e199e…`, merged `f41c475e…`; C3 app/merge byte-exact via family hook (`66c65d0b…`). |
| 5 | FAMILIES hook contract in a copied registry | **VERIFIED-LOCAL (contract only)** | `node packs/test-esp32-family-hook.mjs` → ALL PASS; classic + C3 named FQBNs, S3/C6 named stubs; hooks produce transformed scripts, boot artifacts and byte-exact images; packs verify. |
| 6 | C3 pack pruning + link proof with 0 unresolved globals | **VERIFIED-LOCAL (diagnostic scripts)** | `node packs/test-prune-esp32.mjs` → ALL PASS; 27,450,162 → 6,247,573 B (77.24%), pruned pack verifies, C3 canary links with 0 unresolved/0 errors, omission guards throw named `OmittedPackFileError`. Classic pruning NOT proven (no Xtensa backend). |
| 7 | **L1 — build**: 0 unresolved, ELF section sizes within +25%/−10%, RAM ±10%, artifact parses in runner | **NOT VERIFIED locally** | Only the diagnostic script link succeeds; its section offsets differ from the GNU ld reference (`.flash.appdesc` +0x10000, `.flash.rodata` +0x10000/+0x1888, `.eh_frame` +0x11888/+0x330c, `_heap_start` −0x2410). No classic Xtensa ELF exists. |
| 8 | **L2 — execution**: serial transcript + §9.2 needles on real firmware | **NOT VERIFIED locally** | No engine in this worktree; no candidate firmware executed. |
| 9 | Corpus (8–12 sketches per board) at L1+L2 | **NOT VERIFIED locally** | Only the Blink+Serial canary was compiled; no corpus run. |
| 10 | `ready` flag for `esp32` in `families.json` | **NOT VERIFIED — must stay false/blocked** | Requires gates 7–9; the owning lane must not flip it. Prebuilt-ELF fallback stays. |

## Explicit toolchain blocker (pruning does not change it)

System clang 21.1.8 has no Xtensa backend (`clang -print-targets` has no `xtensa`), and the only
local lld (NDK 19.0.1) rejects `e_machine 94` and has no Xtensa emulation. The M1 acceptance
script `bash toolchain/check-xtensa.sh` fails all three named checks with exact commands; its
`--self-test` confirms the gate is honest. Until an espressif/llvm-project `esp-22.1.4_20260825`
build with Xtensa + both WASI patches is available, no classic ESP32 L1/L2 can be claimed.
C3 link proof used lld 19 with **diagnostic** scripts (ASSERTs stripped/deferred); semantic
parity with the GNU ld reference remains UNVERIFIED.

## Arithmetics vs measurement

Cold-download arithmetic at 20 Mbit/s for the pruned C3 pack is ~8.74 s including the toolchain
(bytes ÷ 2.5 MB/s), below the plan §10 12 s budget. It is arithmetic only — no browser timing,
no L1/L2 and no runtime acceptance follows from it.
