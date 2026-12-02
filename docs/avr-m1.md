# AVR M1 acceptance checklist (after `clang.wasm` exists)

M0 proved the **native** seam. This checklist is the exact gate for claiming M1 on AVR:
the same steps must work inside the WASI-hosted `clang.wasm` / `ld.lld` / `llvm-objcopy`
artifact, with packs fetched from the static origin, and an L2 run on the engine.

Status legend: **VERIFIED-LOCAL** = measured in this worktree with native tools;
**UNVERIFIED** = cannot be tested here (no wasm toolchain, no engine, no browser);
**FIXTURE-ONLY** = artifact exists but no run/verdict yet.

| # | Gate | Exact requirement | Status | Evidence |
|---|---|---|---|---|
| 1 | Toolchain artifact | `clang.wasm` with `AVR` backend enabled, WASI portability patches, `clang --version` runs under the host | **UNVERIFIED** | no wasm build in this lane (`toolchain/build-wasm-clang.sh` not run) |
| 2 | lld version | lld **≥ 22**, built from an LLVM tree containing the AVR `R_AVR_7_PCREL` / `R_AVR_13_PCREL` range-fix (llvm commit `5ae8567`, PR #92695) — *not* the broken 19.x byte-offset check | **VERIFIED-LOCAL** for two native binaries (below); **UNVERIFIED** for the wasm build | lld 22.1.2 and 23.1.1 both link the wide canary; lld 19.0.1 fails with `R_AVR_7_PCREL out of range: 66 is not in [-64, 63]` |
| 3 | Pack objects | core/lib objects built `-fno-lto` **and** `-g0` or `llvm-objcopy --strip-debug`; no `.debug_*` `R_AVR_DIFF16`/`R_AVR_DIFF32` (relocs 31/32) in the linker inputs | **VERIFIED-LOCAL** (stripped copies link); **UNVERIFIED** in published packs | `eval/m0/avr/build/strip/`, `toolchain-notes.md` B3 |
| 4 | LLD-compatible script (B2) | pack ships an LLD-accepted copy of `avr5.xn`; GNU `KEEP(SORT(*)(.ctors/.dtors))` translated; upstream script hash unchanged; both lld 22.1.2 and 23.1.1 link with it | **VERIFIED-LOCAL** (see item 2 / `packs/avr-linker-script.mjs`); **UNVERIFIED** in pack | `docs/avr-m1.md` §Script, `packs/test-avr-linker-script.mjs` |
| 5 | PROGMEM transform | `packs/avr-progmemo.mjs` applied to a pack-local **copy**; `sha256.before = 5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45`, `sha256.after = d3308d89895f616571188180f59ca6c539dc05b85221d7510c2c7b23a7b5d9c6`; clang sketch sees `-isystem <pack>` before gcc system dirs | **VERIFIED-LOCAL**; **UNVERIFIED** in pack | `docs/avr-progmemo.md`, `packs/test-avr-progmemo.mjs` (12/12 pass) |
| 6 | RAM parity | all canaries' `.data + .bss` equals the no-LTO GCC baseline: 192 / 212 / 234 B; no delta outside ±10% L1 RAM band | **VERIFIED-LOCAL** | `eval/m0/avr/report.json`, `REPORT.md` |
| 7 | Needles | engine transcript must match the canonical vocabulary in `eval/fixtures/needles.json`; no needle name may be invented | **FIXTURE-ONLY** | `eval/corpus/avr/*` fixtures are `pending` with empty `needles` and reasons; no serial trace here |
| 8 | L2 execution | transcript match after timestamp normalization + every needle exact; `.text` within +25%/−10% of reference | **UNVERIFIED** | no engine in this worktree; L2 explicitly not claimed |
| 9 | Hex packaging | `llvm-objcopy -O ihex` output parses in the existing runner; `-Tdata 0x800100` layout matches GCC | **VERIFIED-LOCAL** for bytes/layout; **UNVERIFIED** in runner | `eval/m0/avr/build/*/candidate/*.hex` |
| 10 | Rollback | AVR `ready` stays false until gates 7+8 pass; rollback is the toolchain version string | **VERIFIED-LOCAL** (not flipped) | `report.json` keeps L2 pending |

## Exact lld binaries tested (native, on this machine)

| Version | Path | sha256 |
|---|---|---|
| LLD 22.1.2 (`llvm 1cb4e3833c1919c2e6fb579a23ac0e2b22587b7e`) | `/home/danish1075/.rustup/toolchains/1.96.0-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld` | `ea88b7aee7d7e11517e87384635785872b0c7d4edab15ba2e9be2c71eb359fdb` |
| LLD 23.1.1 (`llvm 1b9c0d5ff9bbe7634aead059efe6b11a7eeba145`) | `/home/danish1075/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld` | `ce0c705ade118b0de51c877112f08b312341a0e4127c057b77302748c7ce424d` |

Both are Apache-2.0 WITH LLVM-exception (LLVM Project). The planned Espressif
`esp-22.1.4_20260825` Xtensa fork is the preferred single artifact; **UNVERIFIED** that the
exact fork build still carries the AVR fixes — must be checked when the toolchain job exists.
Fallback: ship a second lld for AVR (breaks D3 "one artifact"; needs a decision in plan §15).

## Script (B2) — pack-local transform contract

Upstream `avr/lib/ldscripts/avr5.xn` sha256
`064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954` must stay unchanged.
The pack copy changes exactly two lines (`KEEP(SORT(*)(.ctors))` → `KEEP(*(.ctors))`,
`.dtors` likewise); the transformed sha and the two successful link results are recorded by
`packs/test-avr-linker-script.mjs`. `-Tdata 0x800100` from `device-specs/specs-atmega328p`
must also be passed, otherwise `.data` lands at `0x800060` and the hex load map differs.

## What is NOT proven here

- No wasm toolchain / WASI host / browser run: gates 1, 9 (runner) and 10's runtime path.
- No engine: gate 8, and gate 7 is a fixture only.
- No published packs: gates 3–5 are verified on local copies, not on `pack.tar.br`.
