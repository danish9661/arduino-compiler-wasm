# Pico 2 RISC-V (`rp2040:rp2040:rpipico2:arch=riscv`) — final pack + L1

Branch `m0/board-pico2rv-r1`, worktree `board-pico2rv`. Generated 2026-11-28 UTC.
**Scope: real core pack + native clang/ld.lld L1 seam + 100-row library manifest.**
No browser wiring, no L2, no ready flag, no main/upstream/web edit, no commit or push.

## Commands

```bash
cd /home/danish1075/Pictures/wasm-worktrees/board-pico2rv
node packs/build-core-pico2-rv32.mjs                  # fresh canary + deterministic pack
node /home/danish1075/Pictures/wasm-compiler/packs/verify.mjs dist/packs --flags-hash 4eb5501e84080a382a782c4cbb9df2c3f700d747a657eadb2f93494b86980c66
node packs/l1-pico2-rv32.mjs                           # clang -> lld 19/23, before+after
node packs/build-pico2-rv32-manifest.mjs
node packs/test-pico2-rv32.mjs
```

Harvest compile (inside the builder):

```bash
arduino-cli compile -b rp2040:rp2040:rpipico2:arch=riscv \
  --build-path scratch/harvest/build scratch/harvest/sketch --verbose
```

## Harvested facts

| Item | Value |
|---|---|
| Core / toolchain | `rp2040:rp2040@6.0.0`, `pqt-gcc-riscv 5.0.0-9576866` (`riscv32-unknown-elf-`, GCC 16.1.0) |
| Canary | main `eval/m0/rp2040/sketch/sketch.ino`, copied verbatim (M0-HIGH/M0-LOW blink + Serial) |
| Compilation database | `compile_commands.json` 426,140 B, sha256 `36b0ef63…c355f`; `build.options.json` sha256 `f17cf681…b685` |
| Defines / response files | 103 defines; 4 response files expanded (`platform_def.txt` ×2, `platform_inc.txt`, `core_inc.txt`) |
| ABI flags (shared canonical function) | `-march=rv32imac_zicsr_zifencei_zba_zbb_zbs_zbkb`, `-mabi=ilp32`, `-ffunction-sections`, `-fdata-sections`, `-fno-exceptions`, `-fno-rtti`, `-std=gnu++23`, `-Os` |
| `core.a` | 188 members; repacked deterministically with `ar rcsD` |
| Boot / linker | Hazard3 `boot2.o` from `boot2/rp2350-riscv/none.S` (extracted `.boot2` = 0 B), `ota.o`, `memmap_default.ld` + template |
| GCC syslibs (from reference `.map`) | `libc.a`, `libm.a`, `libstdc++.a`, `libgcc.a`, `libgloss.a` under `rv32imac/ilp32` |
| Reference ELF | 1,744,084 B, sha256 `8eb070320ebd9a6fae32ee7d5401ae90afd8c6e10958eb6cbb5e16c913cbc5a6` |
| Reference UF2 | 183,808 B, sha256 `4de251413f2baa01b295b405811e2e72a35174acedba7b8a8fe64fdb40cacd16` (identical to the earlier `pico2-wokwi` canary) |

The earlier `pico2-wokwi` ELF (1,744,124 B, `f11e54b7…a927`) differs only because its
`-g` DWARF embeds a different build path; the flash image (UF2) is identical.

## Final core pack

| Item | Value |
|---|---|
| Path | `dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico2-arch-riscv/4eb5501e/pack.tar.br` |
| Bytes | **48,806,932** |
| SHA-256 | **`d87ec4ed4d9d28f0ce651249c5f58c3c5686c2c51c13de734c1f9335f2802709`** |
| flagsHash | **`4eb5501e84080a382a782c4cbb9df2c3f700d747a657eadb2f93494b86980c66`** (unchanged by the transform and by the canonical serializer fix) |
| Payload | 6,796 files (344 objects, 6,434 headers), 103 defines, 8 ABI flags |
| Verifier | `verify.mjs` PASS; canonical re-serialize byte-identical; two full rebuilds produced the same pack hash |

`plan.json` contains no absolute filesystem path and no `@response` path: all paths are
pack-relative `/obj/…`, `/link/…`, `/include/…` or `{{…}}` placeholders. The linker script
gets the recorded pack-local LLD transform `EXCLUDE_FILE(*libgcc.a: …)` → `*libgcc.a*`.

## Blocker 2 resolved — canonical ABI flags

Main `packs/pack-format.mjs` now includes `mabi` in `ABI_FLAG_RE`. The local regex
extension was removed: the builder calls the shared `abiFlagsFrom(dbArgs)` directly,
and `flagsHash()` is main's canonical function. The test recomputes
`abiFlagsFrom(compile_commands.json sketch argv)` and compares it to `plan.abiFlags`
byte-for-byte. No existing pack hash changed; this pack's `flagsHash` remains
`4eb5501e…86678c66`. Only the pack *content* hash changed (because of blocker 1),
so `data/pico2-rv32.json` was regenerated with the real bytes/sha.

## Blocker 1 resolved — permanent pack-local SHF_ALLOC transform

`pqt-gcc-riscv` emits `libpico.a(exception_table_riscv.S.o)` with
`.time_critical.hardware_exception` **without `SHF_ALLOC`** (flags `00 0 0 4`).
GNU ld honours the linker script's `*(.time_critical*) > RAM`; LLD leaves the section
at address 0, so short branches become out-of-range.

The builder now performs a permanent, pack-local transform:

1. Extract the real object from the installed (unmodified) GCC archive — 82 members.
2. `llvm-objcopy --set-section-flags .time_critical.hardware_exception=alloc,load,readonly,code`
   into a **new** object copy (`00 AX 0 0 4`). All 20 RISC-V relocation entries are
   identical before and after; the builder refuses to ship if they differ.
3. Repack a deterministic local archive with `ar rcsD`, preserving original member order.
4. Ship both objects for audit (`link/objcopy/exception_table_riscv.S.o.upstream`,
   `link/objcopy/exception_table_riscv.S.o`) and use the transformed archive as
   `/link/libpico.a` in `plan.libraries`/`plan.packTransforms`.

Hashes:

| Item | SHA-256 |
|---|---|
| Upstream installed `libpico.a` (unchanged) | `94af405c02bcdd0042e4ab01784e147ef14884c4c44c34abd69d6d40a024df20` |
| Transformed pack-local `libpico.a` | `d32fa4ed7c5dc24703c1a2a413eaefc2882565aeb1a58249a1d68970746f1009` |
| Upstream object copy | `a080da8aca85589c7f52be9d2e7cdef1239c8158e071ff1dbf509e68de68dd3b` |
| Transformed object copy | `036955ad35c84938bb5f2834e12d45c73104fdabad064f6d6e7ad5ae341bc270` |

### Measured before / after

**Before** (LLD 19, unmodified upstream archive): exit 1, 3 distinct errors, no ELF
(`eval/pico2-rv32/l1-lld19-before-upstream.log`):

```
ld.lld: error: upstream-libpico.a(exception_table_riscv.S.o):(.time_critical.hardware_exception+0x34):
    relocation R_RISCV_BRANCH out of range: 536871028 is not in [-4096, 4095]
ld.lld: error: ...(.time_critical.hardware_exception+0x5e):
    relocation R_RISCV_BRANCH out of range: 536870976 is not in [-4096, 4095]
ld.lld: error: ...(.time_critical.hardware_exception+0x62):
    has non-ABS relocation R_RISCV_RELAX against symbol ''
```

Relocations before/after (all 20, recorded verbatim in `meta.transforms.libpico`):
`R_RISCV_32` ×12, `R_RISCV_BRANCH` ×2, `R_RISCV_PCREL_HI20`, `R_RISCV_RELAX` ×2,
`R_RISCV_PCREL_LO12_I`, `R_RISCV_RVC_JUMP` ×2 — identical sets.

**After** (pack-local transformed archive, `eval/pico2-rv32/l1.json`):

| Linker | Exit | `.text` | `.rodata` | Flash text | `.data` | `.bss` | RAM | text Δ | RAM Δ | unresolved |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Reference (GNU ld) | 0 | 57,568 | 3,152 | 60,720 | 18,588 | 3,728 | 22,316 | — | — | 0 |
| LLD 19.0.1 | 0 | 57,752 | 3,144 | 60,896 | 18,596 | 3,692 | 22,288 | **+0.29 %** | **−0.13 %** | 0 |
| LLD 23.1.1 | 0 | 57,700 | 3,144 | 60,844 | 18,596 | 3,692 | 22,288 | **+0.20 %** | **−0.13 %** | 0 |

Both after-links produced valid `ELF32 / RISC-V` executables with 0 errors and 0
unresolved symbols, and both are inside the §9.3 bands (text `[-10 %, +25 %]`,
RAM `±10 %`). **L1 = PASS (native seam).** The linked ELFs are ~541 MB on disk
because LLD places non-allocatable `.heap`/`.stack_dummy` at large file offsets;
per §9.3 the comparison uses summed section bytes, not file size.

## Library manifest

`data/pico2-rv32.json`: 100 rows in main `top-100` order; counts `packed=0`,
`installable-not-packed=77`, `not-applicable-to-family=23`. The eight rows packed for
ARM RP2040 are explicitly *not* attributed to `arch=riscv` (ARM core flagsHash).
No row claims a pack, hash, bytes or flagsHash; no absolute paths.

## Family hook

`packs/pico2-rv32-family-hook.mjs`: additive local descriptor,
`implemented: true`, `l1: true`, `l2: false`, `ready: false`,
`mainRegistryEdit: false`. Main `packs/families.mjs` is untouched.

## Remaining blocker

**L2 is still impossible**: Wokwi's RP2350 emulator runs only the ARM Cortex-M33
configuration; the Hazard3 RISC-V cores are not simulated. The RISC-V ELF/UF2 starts
but emits 0 bytes of serial and hangs until the CLI is terminated (evidence:
`m0/pico2-wokwi-r1`, `docs/pico2-wokwi.md`). No L2 claim, no ARM substitution, and
`ready` stays false. Browser wiring is deliberately out of scope; no `web/` file edited.

Rollback: delete the `dist/packs/.../4eb5501e/` directory and the `data/`, `docs/`,
`eval/` outputs in this worktree; nothing in main changes.

## Test totals

| Suite | Result |
|---|---|
| `node packs/test-pico2-rv32.mjs` (this worktree) | **43/43** cases passed |
| `node packs/verify.mjs dist/packs --flags-hash 4eb5501e…` | **1/1** pack OK |
| main cwd `node packs/test-family-all.mjs` | **15/15** checks passed; no L2 verdict |
| main cwd `node packs/test-prune-pack.mjs` | **7/7** tests passed |
| main cwd `node packs/test-rp2040-library-store.mjs` | **7/7** tests passed |
| main cwd `node packs/test-rp2040-deterministic.mjs --quick` | **6/6** tests passed |

## Evidence files

- `eval/pico2-rv32/harvest.json` — canary/CLI/object/syslib hashes, reference sizes, L1 summary.
- `eval/pico2-rv32/arduino-cli-verbose.log` — real compile + verbose link line.
- `eval/pico2-rv32/l1.json`, `l1-*.log` — before/after link measurement.
- `eval/pico2-rv32/test.json` — 43/43 offline evidence checks.
- `dist/packs/.../4eb5501e/` — `pack.tar.br`, `meta.json` (full transform record), `plan.json`.
