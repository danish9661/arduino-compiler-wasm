# ESP32 toolchain requirement (M0 measurement, M1 gate)

Status (2026-11-27, branch `m0/esp32`): **blocked**. A GCC-built reference firmware was
harvested and a byte-exact ESP image writer was implemented, but no clang Object/link for
Xtensa exists locally. No engine in this worktree ⇒ **no L1/L2 claim**. Do not build LLVM yet.

## 1. The toolchain that must be built

| Item | Value |
|---|---|
| Source | `espressif/llvm-project` — <https://github.com/espressif/llvm-project> |
| Tag | **`esp-22.1.4_20260825`** (LLVM 22.1.4, Apache-2.0 with LLVM exception) — <https://github.com/espressif/llvm-project/releases/tag/esp-22.1.4_20260825> |
| Why the fork | Upstream lld has **no** `lld/ELF/Arch/Xtensa.cpp`; only Espressif's fork can link `R_XTENSA_32` / `R_XTENSA_SLOT0_OP` (L32R, CALL8, branches). System clang 21.1.8 has no Xtensa backend at all. |
| Configure | `-DLLVM_TARGETS_TO_BUILD="RISCV;AVR;ARM"` `-DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD=Xtensa` `-DLLVM_ENABLE_PROJECTS="clang;lld"`; tools: `clang`, `ld.lld`, `llvm-objcopy` |
| Output | one `clang.wasm` (~75–85 MB) + `bundle.json` (pruned `/usr/include` resource headers) + `include.tgz`; version pin e.g. `clang-v1` so rollback is one string (plan §5.1) |

The fork does **not** carry the WASI portability commit; the two patches below must be applied
in this order, on either tree (Espressif fork or upstream-like tree).

1. **`patches/llvm-wasi-portability.patch`** — YoWASP commit
   “Conditionalize use of POSIX features missing on WASI/WebAssembly”,
   <https://github.com/YoWASP/llvm-project/commit/69bd8547e9cc1268ca41339c98b2b17d13d69be3>,
   raw patch: <https://github.com/YoWASP/llvm-project/commit/69bd8547e9cc1268ca41339c98b2b17d13d69be3.patch>.
   Adds `defined(__wasi__)` / `defined(__wasm__)` conditionals and `HAVE_SETJMP`; makes
   LLVM/clang/lld build for WASI. Applies to `esp-22.1.4_20260825` with one hunk at an offset
   of one line (the upstream clang-v3 build report).
2. **`patches/llvm-wasi-close-errno.patch`** — WASI `close()` leaves a stale `errno`, so clean
   writes fail with `IO failure on output stream: No such file or directory`. Source: the
   upstream `proofs/compile/patches/llvm-wasi-close-errno.patch`. No public raw URL was found
   during this survey; a local copy must be obtained from that proof tree (or recreated from
   its one-hunk diff) before the toolchain job runs. **Do not skip it** — without it the pack
   build fails on otherwise-valid writes.

## 2. Verification commands (M1 gate)

`toolchain/check-xtensa.sh` runs all three and prints the exact failing command. Current
results on this machine:

```text
1) clang -print-targets | grep -i xtensa
   -> no output (clang 21.1.8 registers aarch64, arm, avr, riscv32/64, …, no xtensa)

2) ld.lld <xtensa-object> -o out.elf
   ld.lld: error: unsupported e_machine value: 94
   ld.lld -m xtensa-esp-elf /dev/null -o x.elf
   ld.lld: error: unknown emulation: xtensa-esp-elf
   (NDK 28.2.13676358 lld 19.0.1; no ld.lld at all in /usr/bin)

3) clang -target xtensa-esp-elf -fintegrated-as -c caller.S -o caller.o
   clang -cc1as: error: unknown target triple 'xtensa-esp-unknown-elf'
   clang -target xtensa-esp-elf -c tiny.c -o tiny.o
   error: unable to create target: 'No available targets are compatible with triple "xtensa-esp32-unknown-elf"'
```

Acceptance after building the fork:

```bash
CLANG=/path/to/clang LLD=/path/to/ld.lld bash toolchain/check-xtensa.sh
```

must print `ALL PASS`: xtensa in `-print-targets`; lld links an e_machine-94 object; and a
`call8` to a label 1 MiB away produces a **thunk/trampoline** symbol in `llvm-nm` /
`llvm-objdump -d` (the out-of-range `R_XTENSA_SLOT0_OP` test). Keep `-fintegrated-as` on
Xtensa: the Espressif driver otherwise tries to spawn `xtensa-esp32-elf-clang-as`, which WASI
cannot spawn (plan §7). The three results are named `[xtensa-target]`, `[xtensa-ld]` and
`[call8-thunk]`. The gate exits 0 only if all three are real `PASS` results.

`bash toolchain/check-xtensa.sh --self-test` verifies the gate itself: on this machine it
confirms that all three named checks report `FAIL` **with their exact commands and tool
output**, and that no `PASS` is fabricated; the self-test exits 0 for that honesty check.
With a real toolchain it exits 0 only after three genuine `PASS` results.

## 3. GCC-only flags that must be dropped (confirmed complete)

`eval/m0/esp32/tools/scan-gcc-flags.mjs` scanned **78 unique flag tokens** from the harvested
`compile_commands.json` (sketch TU: 686 argv tokens after `@response` expansion) through clang
21.1.8. Hard errors, for both `xtensa-esp32-elf` and `riscv32-unknown-elf`:

| Flag | Status in plan §7 | Reason |
|---|---|---|
| `-mlongcalls` | listed (drop) | clang: `unknown argument '-mlongcalls'; did you mean '-mlong-calls'?` |
| `-mdisable-hardware-atomics` | **missing** | unknown argument |
| `-mfix-esp32-psram-cache-issue` | **missing** | unknown argument |
| `-mfix-esp32-psram-cache-strategy=memw` | **missing** | unknown argument |
| `-fstrict-volatile-bitfields` | **missing** | unknown argument |
| `-fno-tree-switch-conversion` | **missing** | unknown argument |

These 5 are the complete extra set — no other flag in the harvested argv is hard-rejected.
`-freorder-blocks` is only a soft warning (`-Wignored-optimization-argument` at `-O0`; silent
with the real `-Os`) and is kept. Evidence:
`eval/m0/esp32/toolchain-probes/gcc-flag-scan.json`. **Do not edit `plan.md` in this lane** —
the owning lane must add these five rows to §7 before M5. Also note the real core uses
`-fexceptions -fuse-cxa-atexit -std=gnu++2a`, not the blanket `-fno-exceptions` wording of
plan §3.4; ABI flags must come from `plan.json`, never memory.

## 4. Core harvest output shape (`packs/esp32-harvest.mjs`)

Measured on `esp32:esp32@3.3.10`, FQBN `esp32:esp32:esp32`:

| Item | Measured |
|---|---|
| `flagsHash` | `05fc37d818fdfbedcd4ddd581dcfa240e7550fa55e7c91c566da772be554356a` (17 ABI flags + 38 defines; recipe in `packs/esp32-harvest.mjs` and `eval/.../tools/make-report.mjs`) |
| `core.a` | 2,756,438 B, 59 objects |
| IDF archives | 141 files, ~113 MB total; **57** actually contributed members (~82.9 MB) per the reusable map filter `/([A-Za-z0-9_+.-]+\.a)\(/` on `sketch.ino.map`, `lib*` only |
| Linker scripts | **16** `.ld` files from `esp32-libs/3.3.10/ld` (`memory.ld`, `sections.ld`, 14 ROM scripts) |
| Boot artifacts | bootloader 25,024 B @0x1000, partitions 3,072 B @0x8000, `boot_app0.bin` 8,192 B @0xe000 |
| Syslibs | `libgcc.a` (GCC 14.2.0 esp32 multilib), `libc.a`, `libm.a`, `libstdc++.a` from the pinned `xtensa-esp-elf` sysroot — **mandatory** (lld is called directly) |
| Link order | sketch/lib objects → `core.a` → IDF archives → `libm` → `libc` → `libgcc`, all in one `--start-group/--end-group` |

Manifest written by `node packs/esp32-harvest.mjs --out eval/m0/esp32/harvest/manifest.json`
(`--copy` materialises `harvest/pack/`):

```text
{schema, kind, family, fqbn, coreVersion, arduinoCli, buildPath,
 flagsHash, abiFlags, abiDefineCount,
 core:{archive,objectCount,objects[]},
 idf:{directory,archivesTotal,archivesTotalBytes,contributingCount,
      contributingArchiveFilter,contributingArchives[{name,path,bytes,sha256}]},
 mandatorySyslibs[], linkerScripts[{name,bytes,sha256}],
 bootArtifacts{bootloader,partitions,bootApp0}, flagsFiles[], compileDb,
 outputShape: { 'pack.tar.br':[meta.json,plan.json,include/**,obj/**,link/**,LICENSE,NOTICE],
                link/:[core.a, contributing IDF archives, libgcc/libc/libm/libstdc++, *.ld, boot artifacts] }}
```

Hashing: `flagsHash = sha256(canonical JSON of ABI flags + defines)`; pack id =
`sha256(pack.tar.br)`. Refuse to link on mismatch.

## 5. ESP image and merged image — solved, byte-exact

`packs/esp-image.mjs` reproduces esptool 5.3.0 `elf2image`: ELF section extraction + adjacent
section merge, `0xE9` header (magic, 6 segments, flash mode `0x02` dio, size/freq `0x2f`,
entry `0x40081a74`), 16-byte extended header (`wp_pin=0xee`, `max_rev_full=0xffff`,
`append_digest=1`), 64 KB MMU alignment with RAM-segment splitting, the ESP32 `<0x24`
page-end workaround, checksum seeded `0xEF`, ELF SHA256 patched at offset `0xb0`, image
digest appended after checksum, checksum aligned with `(16-1)-(pos%16)` (esptool's exact
off-by-one). `packs/esp-merge.mjs` fills a 4 MiB image with `0xff` and places
bootloader@0x1000, partitions@0x8000, boot_app0@0xe000, app@0x10000.

`node packs/test-esp-image.mjs` → **ALL PASS**:
app `sha256=6c9e199e9b56fb3b8bf7e5c88a4fbfa55b5062fee4fe142f4efeea08968acce8`,
merged `sha256=f41c475e1a011913eedcd5bdc423a768f341a86755757a256c3c3c1cb04f1e95`.
Note plan §6.6 says bootloader @0x0; the real classic-ESP32 build uses **0x1000**
(esp32c3 uses 0x0). Offset must come from each board's `flash_args`, never a family constant.
Naive `llvm-objcopy -O binary` on the Xtensa ELF yields 281,018,880 B, so it is not a substitute.

## 6. AVR needs a different lld (≥23)

The Xtensa-capable espressif fork at LLVM 22.1.4 is **not** a drop-in four-backend toolchain:
AVR must be served by upstream **lld ≥ 23**. Recorded lane constraint (toolchain survey;
not re-measured locally — no LLVM 22/23 AVR lld is installed in this worktree): LLVM 22.1.4's
AVR lld lacks the relocation/relaxation coverage needed by the GCC-built `arduino:avr@1.8.8`
core, whereas LLVM 23 is the first release where that coverage is available. Consequence:
AVR keeps its own toolchain version/pack and its `-fno-lto` core rebuild (plan D4); do not
assume one `clang.wasm` can serve AVR, ARM, RV32 and Xtensa. Verify in CI when the fork is
built; if AVR fails there, block AVR rather than patching the core.

## 7. Real release probe + native toolchain (2026-11-27)

GitHub API probe:
`https://api.github.com/repos/espressif/llvm-project/releases/tags/esp-22.1.4_20260825`
(published 2026-09-17). Complete asset list (25 entries, names, sizes, published `digest` and
URLs) is saved in `eval/m0/esp32/toolchain-probes/release-assets.json`. No sha was invented.

| Asset (host) | Bytes | Published sha256 |
|---|---|---|
| `clang-esp-22.1.4_20260825-x86_64-linux-gnu.tar.xz` | 430,529,640 | `4700ed4eb331d70d2e8b0846a233b299f43f958d2ab824ce886764d8bd6eb0a1` |
| `lld-esp-22.1.4_20260825-x86_64-linux-gnu.tar.xz` | 21,489,940 | `62b6b572a0e9c930da0dcb17b642737feafbe1fbbfc207d02d07213d0969b681` |
| `clang-esp-22.1.4_20260825-checksum.sha256` | 4,574 | `59cbdafbe357a9c6926239f0e38583247959d172ec30ab8e4fcb53e1d89e9d06` |
| other clang assets (aarch64/arm/x86_64-apple/w64) | 365,987,172–455,828,696 | see release-assets.json |

Decision: the x86_64 Linux clang asset is **430,529,640 B ≤ 1 GB** and its tar contains
`bin/clang`, `bin/ld.lld` and `bin/llvm-objcopy`, so it was downloaded
(`/tmp/opencode/xtensa-toolchain/`), verified against the published digest (**exact match**), and
extracted. Free space at probe: `/tmp` 4.1 GB, `/home` 4.1 GB. Extraction consumed ~2.6 GB and
then hit `Cannot write: Disk quota exceeded` on late `lib/clang-runtimes/**/esp32s3*` members;
`bin/clang-22` (151 MB), `bin/lld` (85 MB) and `bin/llvm-objcopy` were extracted and work.

Native gate with the downloaded toolchain
(`CLANG=/tmp/opencode/xtensa-toolchain/esp-clang/bin/clang`, `LLD=…/ld.lld`):

```text
PASS [xtensa-target] xtensa - Xtensa 32
PASS [xtensa-ld]     ld.lld linked the e_machine-94 object (only "no _start" warning)
FAIL [call8-thunk]   ld.lld: relocation R_XTENSA_SLOT0_OP out of range:
                     262143 is not in [-131072, 131071]; references 'far_target'
```

The assembly check now uses `-mcpu=esp32` and `ret` (the fork rejects bare `ret8`). This is a
**measured R1 signal**: the Espressif lld 22.1.4 did not emit a thunk for this >256 KB `call8`
in the minimal test. That check remains failing; no L1/L2 is claimed.

Native classic seam attempt (`packs/esp32-native-seam.mjs`, logs in
`eval/m0/esp32/native-seam/`): the real clang compiled the canary with the harvested plan
(exit 0, after using the pinned GCC sysroot headers because the extracted release's own
clang-runtimes headers were incomplete). The fork lld then failed on GNU-ld-only script
constructs: `unable to move location counter (0x3ff80000) backward to 0x0 for section
'.rtc.dummy'`, `IRAM0 segment data does not fit`, and several LMA/file-offset overflows —
**0 unresolved symbols**, but no ELF and no image-parity result. Verdict stays blocked.

## 7b. Remaining gaps

1. Build the fork + both WASI patches and run `toolchain/check-xtensa.sh` until ALL PASS.
2. Land the 5 missing §7 flag drops in `plan.md` (different lane) and carry `-fexceptions`.
3. Publish the core pack from `packs/esp32-harvest.mjs` with the measured `flagsHash`.
4. DONE at syntax level: pack-local transformed scripts under `eval/m0/esp32/link-lld/`
   fix C3 `memory.ld:84` (`REGION_ALIAS` used before declaration); `KEEP`/`ASSERT`/`ALIGN`
   shapes parse in lld 19.0.1. Full link remains blocked by semantic layout errors and by
   the missing Xtensa/RV32 lld — see `docs/esp32-image-format.md` and `packs/test-esp32-linker-scripts.mjs`.
5. Run M1/M5 L1; L2 needs an engine serial/telemetry trace. Until then: prebuilt ELF fallback.
