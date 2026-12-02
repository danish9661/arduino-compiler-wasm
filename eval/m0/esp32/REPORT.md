# M0 seam assessment — esp32:esp32:esp32 (family #5, Xtensa LX6)

**Verdict: BLOCKED.** No clang-built Xtensa sketch object, no candidate ELF, no merged .bin.
L1 not achieved; L2 not attempted (no engine in this worktree). The GCC reference build is real and measured.

## What worked

| Item | Measured |
|---|---|
| arduino-cli reference compile | exit 0, `/home/danish1075/bin/arduino-cli compile -b esp32:esp32:esp32 sketch --build-path build/reference --verbose` |
| compile_commands.json | 60 TUs; sketch TU 686 argv tokens after @response expansion |
| core.a | 2,756,438 B, 59 objects |
| IDF component archives | 141 archives (~113 MB); 143 unique `-l` tokens; 58 archives contributed members |
| app image | 285,232 B, sha256 `6c9e199e9b56fb3b8bf7e5c88a4fbfa55b5062fee4fe142f4efeea08968acce8` |
| merged image | 4,194,304 B (4 MiB padded), sha256 `f41c475e1a011913eedcd5bdc423a768f341a86755757a256c3c3c1cb04f1e95` |
| ELF | 5,699,284 B; text=196727, data=88393, bss=5292 (`xtensa-esp-elf-size`) |
| flagsHash | `05fc37d818fdfbedcd4ddd581dcfa240e7550fa55e7c91c566da772be554356a` (17 ABI flags + 38 defines; recipe in report.json) |

## Exact blockers

1. **No Xtensa backend in system clang 21.1.8.** `clang -print-targets` has no `xtensa`.
   `clang -target xtensa-esp32-elf -c t.c` →
   `error: unable to create target: 'No available targets are compatible with triple "xtensa-esp32-unknown-elf"'`
   Sketch compile with all harvested flags, sysroot and includes →
   `error: unable to create target: 'No available targets are compatible with triple "xtensa-esp32-unknown-elf"'`.
2. **6 GCC-only flags rejected by clang** (verbatim harvested argv): `-mlongcalls, -mdisable-hardware-atomics, -mfix-esp32-psram-cache-issue, -mfix-esp32-psram-cache-strategy=memw, -fstrict-volatile-bitfields, -fno-tree-switch-conversion`.
   Only `-mlongcalls` is in plan §7; the other 5 need a matrix entry.
3. **No local Xtensa lld.** `/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld -m xtensa-esp-elf …` → `[exit 1] / ld.lld: error: unknown emulation: xtensa-esp-elf`;
   linking a real Xtensa object → `ld.lld: error: unsupported e_machine value: 94`.
   No `ld.lld` at all in /usr/bin. No espressif/llvm-project checkout locally.
4. **Packaging is not a plain objcopy.** `llvm-objcopy -O binary` on the reference ELF writes
   **281,018,880 B** (LOAD LMAs 0x3f4…0x500…). The real artifact is a 285,232 B ESP app image
   with an 0xE9 header + 6 segment headers + checksum + SHA256 at 0xb0.

## Control experiment (RISC-V, NOT the mission FQBN)

clang 21 **did** compile the same sketch against the real esp32:esp32:esp32c3 core with only
2 drops (`-fstrict-volatile-bitfields`, `-fno-tree-switch-conversion`):
`toolchain-probes/sketch-c3.o`, 22224 B, ELF32/RISC-V, exit 0.
The NDK lld accepts that machine; a full link with harvested GCC core.a + IDF libs fails on
`ld.lld: error: /home/danish1075/.arduino15/packages/esp32/tools/esp32c3-libs/3.3.10/ld/memory.ld:84: memory region not defined: rtc_data_seg` — GNU ld accepts a REGION_ALIAS used before declaration, lld does not.
This is a measured instance of plan §7's "lld is stricter" risk, not an L1 pass.

## ESP32 image merge (measured, plan §6.6)

```text
/home/danish1075/.arduino15/packages/esp32/tools/esptool_py/5.3.0/esptool --chip esp32 elf2image --flash-mode dio --flash-freq 80m --flash-size 4MB --elf-sha256-offset 0xb0 -o /tmp/opencode/wasm-m0/esp32/eval/m0/esp32/build/reference/sketch.ino.bin /tmp/opencode/wasm-m0/esp32/eval/m0/esp32/build/reference/sketch.ino.elf
/home/danish1075/.arduino15/packages/esp32/tools/esptool_py/5.3.0/esptool --chip esp32 merge-bin -o /tmp/opencode/wasm-m0/esp32/eval/m0/esp32/build/reference/sketch.ino.merged.bin --pad-to-size 4MB --flash-mode keep --flash-freq keep --flash-size keep 0x1000 /tmp/opencode/wasm-m0/esp32/eval/m0/esp32/build/reference/sketch.ino.bootloader.bin 0x8000 /tmp/opencode/wasm-m0/esp32/eval/m0/esp32/build/reference/sketch.ino.partitions.bin 0xe000 /home/danish1075/.arduino15/packages/esp32/hardware/esp32/3.3.10/tools/partitions/boot_app0.bin 0x10000 /tmp/opencode/wasm-m0/esp32/eval/m0/esp32/build/reference/sketch.ino.bin
```

Bootloader offset is **0x1000**, not 0x0 as §6.6 states (0x0 is what esp32c3 uses).
Flash args: `--flash-mode dio --flash-freq 80m --flash-size 4MB | 0x1000 sketch.ino.bootloader.bin | 0x8000 sketch.ino.partitions.bin | 0xe000 boot_app0.bin | 0x10000 sketch.ino.bin`.

## C3 link recipe (blocked, measured)

node packs/esp32-link-recipe.mjs reproduces the reference link order (763 argv tokens,
625 -l tokens, 132 unique libs, 15 -T scripts) with lld 19 + transformed scripts and the clang
sketch object. Upstream scripts stopped at one rtc_data_seg alias error; transformed scripts
remove that and reveal **1 unresolved symbol** and **7 layout/ASSERT errors**. The symbol is
a concrete GCC/clang ABI mismatch: clang mangles uint32_t as j, the Espressif GCC core as
m (__INT32_TYPE__ = int vs long int). See docs/esp32-link-recipe.md. No ELF, no L1/L2.

## Thunk probes and §11 fallback

The real fork's lld was probed with 20 compile/link option combinations
(eval/m0/esp32/native-seam/thunk-probes/results.json): no CALL8 thunk in any of them; R1 is
confirmed and no flag fix exists in this release. The §11 fallback reference passes its test:
ready=false selects the prebuilt ELF with the exact honest message while keeping the failed
build failed; ready=true refuses silent fallback. See docs/esp32-fallback.md.

## S3/C6 packs and C6 seam

S3 and C6 reference builds were harvested; packs/esp32-plan.mjs now emits four targets while
keeping the published cb661e7b… hash (canonical set = originally accepted classic+C3). Their core
packs verify with the canonical verifier (S3 22,215,358 B / 20 scripts / 49 archives; C6
28,616,979 B / 21 scripts / 47 archives). S3 has no seam because the Xtensa thunk fix is absent.
C6 compiles with system clang but lld 19 link fails on a ROM symbol, 7 ASSERTs and 2 overlaps —
no ELF, no L1/L2. See docs/esp32-family.md and eval/m0/esp32/c6-seam/.

## Real Xtensa release probe

Downloaded and sha-verified the published Espressif clang 22.1.4 Linux tarball (430,529,640 B,
sha256 4700ed4e…b0a1). With it, clang lists xtensa and lld links an e_machine-94 object, but the
CALL8 thunk check fails (R_XTENSA_SLOT0_OP out of range). A native classic seam compile with the
harvested plan succeeds; the real lld link fails on GNU-ld-only script layout with 0 unresolved
symbols and produces no ELF/image parity. Still blocked; see docs/esp32-toolchain.md §7.

## Full suite and family verdicts

node packs/test-esp32-all.mjs runs plan, image, linker scripts, family hook, prune, the Xtensa
self-test, thunk probes, fallback, golden identity, family-packs, s3-skip and c6-seam in order:
12/12 suites PASS (prune ~160 s;
allow >=300 s). docs/esp32-family.md records
the per-board matrix: classic/C3 pack + image gates VERIFIED-LOCAL, L1/L2/browser/ready
UNVERIFIED, classic prune UNVERIFIED (no Xtensa backend), S3/C6 named stubs; every ready=false.

## Prune and self-contained hook test

The main-lane hook-test ENOENT came from a stale pack-report.json with paths from a determinism
rebuild directory. The hook test now builds packs into its own eval/m0/esp32/hook-test/packs tree
(or --out) and resolves packPath relative to that tree; it passes from both lane cwds. The C3
pruner reduces 27,450,162 -> 6,247,573 B (77.24%) with clang -M header reachability and the union
of GNU ld + lld archive members; the C3 canary links with 0 unresolved globals and 0 errors using
diagnostic scripts, and omission guards name omitted files. Arithmetic-only cold download with
the pruned pack is ~8.74 s including the toolchain. Xtensa backend blocker unchanged.

## Core packs and family hook

packs/build-cores-esp32.mjs uses the main lane's canonical serializer read-only with
SOURCE_DATE_EPOCH, relative paths, fixed modes and sorted tar. Measured packs: C3 27,450,162 B
(sha256 6a3a2cbd…), classic 25,271,891 B (sha256 ea5516f3…), both flagsHash cb661e7b…;
main-lane verify.mjs → 2/2 OK; rebuild with the same epoch → identical sha. The copied-registry
family hook test passes for classic + C3 (S3/C6 named stubs) and produces byte-exact merged
images. Cold-download arithmetic at 20 Mbit/s is 16.35/17.22 s including the toolchain, above
the plan §10 ≤12 s budget — arithmetic only, no browser timing. See docs/esp32-pack.md.

## Plan generator and layout-parity attack

node packs/esp32-plan.mjs + node packs/test-esp32-plan.mjs → ALL PASS: ABI defines come from
pinned GCC gcc -dM -E, flagsHash is canonical and changes with a macro, hand-added flags are
refused, all five placeholders are used, and plan argv reproduces the C3 symbol match
(plan flagsHash cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2 as measured in plan.json).

node packs/esp32-layout-parity.mjs → lld 19 links with 0 errors using deferred ASSERTs, but the
offsets still differ from the GNU ld reference (.flash.appdesc +0x10000, .flash.rodata
+0x10000/+0x1888 size, .eh_frame +0x11888/+0x330c size, _heap_start -0x2410). The diagnostic
scripts are NOT shippable; semantic parity UNVERIFIED.

## INT32 ABI finding and layout classification

node packs/esp32-abi-test.mjs confirms the R8 mismatch: GCC's own gcc -dM -E gives
__INT32_TYPE__=long int / __UINT32_TYPE__=long unsigned int; overriding those on clang changes
the sketch's mangled _ZN14HardwareSerial5beginEmjaabmh to Emmaabmh, matching the GCC core,
and the unresolved symbol disappears (8 → 7 errors). VERIFIED-LOCAL experiment only — see
docs/esp32-abi.md. The seven layout/ASSERT errors are classified in docs/esp32-link-recipe.md §4:
a diagnostic pack-local copy with 14 ASSERTs stripped lets lld 19 link with 0 errors, but the
ELF layout differs from the reference, so semantic parity is UNVERIFIED and no L1/L2 follows.

## Linker scripts (syntax PASS, no full link claim)

41 upstream scripts (16 classic ESP32 + 25 C3) were copied read-only into
eval/m0/esp32/link-lld/upstream/ and transformed into sibling esp32/ and c3/ dirs under
eval/m0/esp32/link-lld/. The only true lld syntax rejection was C3 memory.ld:84 using
ORIGIN(rtc_data_seg) before its REGION_ALIAS at lines 89–91; the three RTC aliases are now
declared above the first use in the pack-local copy. KEEP(SORT(...)), EXCLUDE_FILE,
SORT_BY_INIT_PRIORITY, ASSERT, ABSOLUTE(.), ALIGNOF(.), >region and FILL/ALIGN all
parse in lld 19.0.1 unchanged. node packs/test-esp32-linker-scripts.mjs → ALL PASS
(transformed files exist, upstream sha unchanged, alias declared before first use).
Remaining c3-probe.log errors are semantic/layout, so **no full link or L1/L2 is claimed**.

## ESP image writer (byte-exact, PASS)

packs/esp-image.mjs ports esptool 5.3.0's ELF→image algorithm: ELF section extraction and
adjacent-section merging, 0xE9 header + 16-byte extended header, flash-mode/size/freq codes,
64 KB MMU alignment with RAM-segment splitting, ESP32 <0x24 page-end workaround, checksum over
all segment bytes, ELF SHA256 patched at 0xb0, image digest appended, 16-byte checksum alignment.
packs/esp-merge.mjs places bootloader@0x1000, partitions@0x8000, boot_app0@0xe000, app@0x10000
and fills to 4 MiB with 0xff. Both refuse to build without --meta/--flags-hash provenance;
the negative tests (swapped hash, missing hash) exit non-zero and leave valid bytes unchanged.
node packs/test-esp-image.mjs reports:

| Artifact | Candidate sha256 | Reference sha256 | Result |
|---|---|---|---|
| app.bin | `6c9e199e9b56fb3b8bf7e5c88a4fbfa55b5062fee4fe142f4efeea08968acce8` | `6c9e199e9b56fb3b8bf7e5c88a4fbfa55b5062fee4fe142f4efeea08968acce8` | PASS |
| merged.bin | `f41c475e1a011913eedcd5bdc423a768f341a86755757a256c3c3c1cb04f1e95` | `f41c475e1a011913eedcd5bdc423a768f341a86755757a256c3c3c1cb04f1e95` | PASS |

## What must be built next

1. Build espressif/llvm-project esp-22.1.4_20260825 with Xtensa + the two WASI patches, compile it to wasm (plan §5.1), and verify clang -print-targets lists xtensa and ld.lld accepts e_machine 94.
2. Pack the harvested core.a (59 objects), 141 IDF archives (113 MB uncompressed; only 57 archives actually contributed members, ~82.9 MB), 16 linker scripts, boot artifacts, and the 686-token include/define set with the flagsHash above (skeleton: packs/esp32-harvest.mjs).
3. Add the 5 non-§7 GCC-only Xtensa flag drops to the translation matrix with reasons (confirmed complete by tools/scan-gcc-flags.mjs: 78 unique flags scanned).
4. DONE: esptool elf2image/merge-bin are replaced byte-exactly by packs/esp-image.mjs + packs/esp-merge.mjs; llvm-objcopy -O binary alone yields 281 MB.
5. DONE at syntax level: pack-local transformed scripts fix C3 REGION_ALIAS-before-use; KEEP/ASSERT/ALIGN shapes parse in lld 19. Full link still blocked by semantic layout and missing Xtensa/RV32 lld.
6. Then run M1/M5 L1 and, with an engine, L2. No L1/L2 can be claimed from this worktree.

Artifacts, exact logs and hashes: `report.json`, `logs/`, `toolchain-probes/`.
Reproduce with `bash run.sh`. No core or library source was modified; no commits, no pushes.
