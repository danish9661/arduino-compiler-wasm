# ESP32 core pack — measured size, serializer, and download arithmetic

All bytes/sha256 below are **measured** from `packs/build-cores-esp32.mjs`. Every download time
in §4 is **arithmetic only** (bytes ÷ 20 Mbit/s); no browser timing was run, and there is **no
L1/L2 or runtime claim** in this document.

## 1. Built packs (flagsHash `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`)

| FQBN | Pack | Files | Uncompressed | Brotli bytes | sha256 |
|---|---|---|---|---|---|
| `esp32:esp32:esp32c3` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c3/cb661e7bf54c/pack.tar.br` | 3,868 | — | **27,451,665 B** | `093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470` |
| `esp32:esp32:esp32` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br` | 3,853 | — | **25,568,431 B** | `d50a923843df3d13a58c52bf035f13727f3f41dc73da214e605cebd54071cf27` |
| `esp32:esp32:esp32s3` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32s3/cb661e7bf54c/pack.tar.br` | 4,183 | — | **22,215,358 B** | `05f7b3cb392575baa196d79e060d6add3f1dba8ce1eae2c76c90412ab1e7a30f` |
| `esp32:esp32:esp32c6` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c6/cb661e7bf54c/pack.tar.br` | 3,979 | — | **28,616,979 B** | `04b766bda56b4488524fad09c7828df3ac4e798ba9d1574d98d122b91970bac1` |

The classic pack was rebuilt once to carry `lnk/libble_mesh.a` (the official
Bluedroid BLE link needs `bt_mesh_*` from `libbt.a`). The rebuild reproduced the
reference SSD1306 ELF `b3dfdb0a…` byte-for-byte, so the added archive changed no
compile or link input for sketches that do not use BLE.

Brotli quality 5 / lgwin 20. Four-board verify: 4/4 packs OK (plus the C3 pruned pack).

Verification:

```bash
cd /tmp/opencode/wasm-m0/esp32
node packs/verify-esp32-packs.mjs dist/packs \
  --flags-hash cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2
# verify-esp32-packs: 5/5 ESP32 packs OK (others ignored)
```

`verify-esp32-packs.mjs` verifies only the canonical `cb661e7bf54c` directory per board under
`dist/packs/cores/esp32/**` and `dist/packs/pruned/esp32/**`; RP2040/AVR/STM32 packs and any
non-canonical flagsHash directories are listed as `IGNORE` rather than failed. A missing or
mismatched canonical pack for any of the four boards still fails the verifier.

`packs/esp32-family-hook.mjs` plugs the same packs into a **copy** of the main-lane FAMILIES
registry; `node packs/test-esp32-family-hook.mjs` → ALL PASS (classic + C3 named FQBNs, S3/C6
named stubs, transformed scripts, boot artifacts, byte-exact merged images, verified packs).

## 2. Canonical serializer and determinism

`packs/build-cores-esp32.mjs` imports the main lane's `packs/pack-format.mjs` **read-only**:
`serializePack`, `fileHashes`, `planBytes`, `verifyPackBuffer`. It does not edit that file.

- `SOURCE_DATE_EPOCH` (default `0`) fixes `meta.builtAt`; the serializer writes fixed mode
  `0000644`, mtime `00000000000`, and USTAR prefix/name headers.
- All pack paths are relative (`inc/`, `obj/`, `lnk/`) and tar members are sorted
  lexicographically before brotli.
- Determinism was measured by building twice into different directories with the same epoch:
  both sha256 values matched for both FQBNs (`DETERMINISTIC`, see rebuild log in
  `eval/m0/esp32/pack-report.json` workflow).
- `meta.files` is `sha256` of every member; `plan.json` is covered too. The verifier recomputes
  sha256, checks for missing/unreferenced files, schema, and flagsHash equality/collision.

## 3. Harvest and archive filter

- `obj/core.a` from the pinned GCC build (59 objects classic, `build/c3/core/core.a` for C3).
- **Contributing-archive filter**: parse `<build>/sketch.ino.map` with
  `/([A-Za-z0-9_+.-]+\.a)\(/`, keep names starting with `lib`, exclude `core.a`, locate each in
  `esp32-libs/esp32c3-libs/lib`, `/ld`, `/qio_qspi`, `/dio_qspi` or the GCC sysroot. Measured:
  **57** archives for classic ESP32 and **47** for C3 (the "~57" in the brief is the classic
  count; C3 retains fewer members). All 141 installed archives are *not* packed.
- Pinned GCC syslibs `libgcc.a`, `libc.a`, `libm.a`, `libstdc++.a` from the exact multilib used
  by the reference link (plan §5.2 amendment).
- Linker scripts are **pack-local transformed copies** from `eval/m0/esp32/link-lld/{esp32,c3}/`:
  16 classic scripts (identity transform is correct) and 25 C3 scripts (the alias-before-use fix
  applied). Upstream files are read-only; C3 upstream sha256 is unchanged.
- Boot artifacts: bootloader.bin, partitions.bin and boot_app0.bin, kept at the board's own
  offsets (classic bootloader @0x1000, C3 @0x0000).
- Headers: core, variant and IDF include trees copied verbatim under `inc/` (identity), plus the
  generated pack-local `include/esp32-abi-defines.h` from the family hook carrying plan defines.

## 4. Cold-download arithmetic at 20 Mbit/s (NOT browser timing)

20 Mbit/s = 20,000,000 bit/s = **2,500,000 byte/s**. Times are simple byte ÷ rate arithmetic.

| Item | Bytes on wire | Arithmetic time |
|---|---|---|
| Toolchain `clang.wasm` brotli (plan §10 reference) | ~15,600,000 | **6.24 s** |
| ESP32 classic pack | 25,271,891 | **10.11 s** |
| ESP32 C3 pack | 27,450,162 | **10.98 s** |
| RP2040 pack (brief) | 14,680,000 | 5.87 s |
| RP2040 pruned (brief) | 1,860,000 | 0.74 s |
| Toolchain + ESP32 classic | — | **16.35 s** |
| Toolchain + ESP32 C3 | — | **17.22 s** |

Plan §10's cold budget is **≤12 s** on desktop Chrome; its 4× CPU / 20 Mbit/s reference is
**14.8–16.1 s** with ~15.6 MB on wire. Arithmetic only, the ESP32 packs add 10–11 s of wire
time, so a first build with this unpruned pack would be ~16–17 s at 20 Mbit/s — **over budget**.
RP2040's 14.68 MB pack is ~1.7–1.9× smaller; its pruned ~1.86 MB variant is ~0.74 s. The ESP32
packs are dominated by IDF headers (44 MB uncompressed) and contributing archives.

This is a sizing signal, **not** a measured browser result. Pruning IDF headers to the ones a
freestanding sketch opens (as plan §10 proposes for `bundle.json`) is the next size lever; §5b
records the classic pruned pack measured from the real `clang.wasm`/`ld.lld` build.

## 5. Pruned C3/S3/C6 packs (header-only, exact-byte browser proof)

Archive thinning is **not** byte-safe for these chips. A C3 pack thinned to the
union of the GNU ld and lld maps linked a different ELF (`bb12f5de…`) from the
full pack (`b55b81f5…`) for the same canary, because a member omitted from one
archive was resolved from another copy. The shipped C3/S3/C6 pruned packs
therefore prune **headers only**: every `lnk/*.a` and `obj/core.a` stays
byte-identical to the full pack, so the link output cannot change.

`packs/prune-esp32.mjs --headers-only` keeps `clang -M` reachability for C3 and
the board's real compiler `.d` file for S3/C6, plus all `inc/core/**`,
`inc/variant/**` and `inc/qio/**` (the last carries `sdkconfig.h`). The
`inc/gcc/**` copies used only to run the host reachability pass are dropped from
the output; the browser mounts its own pinned `/sysroot/<arch>` aux pack.

| Item | C3 | S3 | C6 |
|---|---:|---:|---:|
| Full pack bytes | 27,451,665 | 22,215,358 | 28,616,979 |
| Pruned pack bytes | **18,210,979** | **14,337,397** | **18,976,318** |
| Saved | 33.66% | 35.46% | 33.69% |
| Headers kept | 439 | 504 | 463 |
| Headers omitted | 3,352 | 3,604 | 3,442 |
| Archives | 48 (byte-identical) | 51 (byte-identical) | 49 (byte-identical) |

The rebuilt C3/S3/C6 pruned packs keep the reachability closure of the demo
sketch **and** the official `BLE` extension (50, 50 and 49 `inc/idf/bt/` headers
respectively), so a `BLEDevice.h` sketch builds in strict mode without a full
pack. Archives remain byte-identical to the full pack.

Exactness proof (`node web/test-esp32-browser.mjs`): each board loads **only**
its pruned pack (no full-pack request, `fallback:false`) and produces the same
ELF as the full pack for the same `esp32-canary` sketch.

| Board | ELF sha256 | Machine |
|---|---|---|
| C3 | `b55b81f5afa133f4c5b98707fd7e58c096791338c40ba313ea92c9758a84f0bc` | 243 (RISC-V) |
| S3 | `e69f1b844705d3ba99aec8309df17e5658c9198b496451acc0b6646a53a7f5c0` | 94 (Xtensa) |
| C6 | `5fee243047b845c3b4059a331812a712d232afeb43c40cb8ee94a35143b67fb7` | 243 (RISC-V) |

The classic archive-thinned pack remains §5b. Runtime behaviour is unchanged:
pruned first, loud named failure on an omitted header, then one full-pack retry
marked `fallback:true`. `packs/test-prune-esp32.mjs` still exercises the
archive-thinning code path; it is a capability test, not the shipped C3 policy.

Arithmetic-only at 20 Mbit/s: C3 18,210,979 B → **7.28 s**; S3 14,337,397 B →
**5.73 s**; C6 18,976,318 B → **7.59 s**. These are byte ÷ rate arithmetic, not
browser timings.

## 5b. Pruned classic (Xtensa) pack (measured, exact-byte proof)

The classic pack cannot reuse `packs/prune-esp32.mjs`: host clang has no Xtensa target, so there
is no host `-M`/GNU ld map. `packs/esp32-prune.mjs` instead harvests header reachability and the
pulled archive members from the **same pinned `clang.wasm` + `ld.lld` run** that produces the
reference firmware, using the real plan argv (`packs/esp32-classic-build.mjs`). Header policy:
all `inc/core/**` + `inc/variant/**`, plus `inc/idf/**`/`inc/qio/**` reachable from the SSD1306
reference sketch. `lnk/*.a` and `obj/core.a` are thin-split to the pulled members, keeping every
occurrence of a duplicate basename. Any archive that defines a linker-script `PROVIDE` symbol
outside the pulled set is kept **byte-identical**: its symbol-index order feeds lld's output
`.symtab`, so regenerating it would change the ELF hash even with the same extracted members.

| Item | Full pack | Pruned pack | Saved |
|---|---|---|---|
| Pack bytes | 25,568,431 | **10,483,380** | 59.00% |
| Unpacked tar | 132,929,536 | 56,394,240 | — |
| Files | 3,853 | 350 | — |
| Headers | 3,773 | 270 | 3,503 omitted |
| Archives | 60 | 60 | 0 whole omitted; 965 members omitted |

Exact-byte proof (`node packs/test-esp32-classic-prune.mjs`): the full pack reproduces the
reference SSD1306 ELF `b3dfdb0a…` (13,006,844 B) and sketch object `f7f6f410…` (18,208 B); the
pruned pack rebuilds the **same sketch object and the same ELF sha256**. `plan.json` and
`flagsHash` are byte-identical, so pruning changed no argv, include path or library. The pruned
pack is deterministic under `SOURCE_DATE_EPOCH=0` (sha256
`49342aa93282070616be55b50889f7cbcef9fea30fcd625834ef713b45ec942d`). The default canary also
matches exactly: full and pruned both produce object `01d882a6…` (15,768 B) and ELF `35778ce4…`
(13,000,816 B).

The classic pruned pack also keeps the reachability closure of the official `BLE` build
(`inc/idf/bt/**`, including headers reached through `../` includes) and the archive members
that build pulls, so the strict BLE sketch compiles and reaches the true link error instead of
a pack-omission error (see §5c).

At runtime the worker loads **only the pruned pack first**. If a sketch needs an omitted
header/member, the build fails loudly by name; the worker then retries the whole build once with
the full pack and reports `fallback: true`. An unrelated failure (syntax error, bad flag) is not
retried. `node packs/test-esp32-pruned-fallback.mjs` → ALL PASS for the mocked control flow
(pruned first, named-header retry, no retry for unrelated errors). No browser timing, engine run,
L1/L2 or family-ready claim is made here.

## 5c. Official BLE extension (`BLE`, header `BLEDevice.h`)

The ESP32 core bundles the official Bluedroid BLE library as `libraries/BLE`
(header `BLEDevice.h`). It is not one of the canonical 100 rows, so each ESP32
board's manifest carries it as an `extensions` row (rank 101), backed by a real
pack built from the installed core sources with that board's plan argv:

| Board | BLE pack bytes | sha256 (first 16) | Notes |
|---|---:|---|---|
| `esp32:esp32:esp32` | 317,592 | `fabf3e744491…` | bundles `Preferences` (NVS, 31 objects; `BLE2902.cpp` needs it) |
| `esp32:esp32:esp32c3` | 466,493 | `413a5d1f5c4f…` | 30 objects |
| `esp32:esp32:esp32s3` | 306,344 | `9ffdeb7619e0…` | 30 objects |
| `esp32:esp32:esp32c6` | 466,312 | `5097a64229af…` | 30 objects |

`packs/esp32-extensions.mjs --check` re-opens each pack, re-verifies size,
sha256, embedded `meta`/plan and flagsHash.

Strict browser proof (`node web/test-ble-extension.mjs`): each board loads only
its pruned core pack plus the BLE pack (no full core pack, `fallback:false`) and
builds the same `BLEDevice`/`BLEServer`/`BLE2902` sketch.

| Board | Strict browser result |
|---|---|
| C3 | link OK — real ELF, machine 243 (RISC-V) |
| C6 | link OK — real ELF, machine 243 (RISC-V) |
| S3 | compile OK; ld.lld: `relocation R_XTENSA_SLOT0_OP out of range` in `BLEService.cpp.o` |
| classic | compile OK; ld.lld: `IRAM0 segment data does not fit` — `.iram0.text` overflows by 2,595 B |

Both Xtensa boards hit a real **ld.lld** limitation: its Xtensa backend does not
perform GNU ld's literal-pool relaxation, so a large C++ library overflows the
relocation range (S3) or IRAM (classic). The same failures occur with the **full**
core pack — for classic the harness links the full pack and overflows by 1,331 B
(bare BLE link; the browser also auto-adds SPI/Wire, hence 2,595 B), and for S3
serving the full pack bytes under the pruned URL reproduces the identical
relocation error. The pruned packs are complete; this is a toolchain limitation,
not a pack omission, and no ELF is claimed for those two boards.

## 6. Final artifact table (sha256 + arithmetic-only cold seconds)

At 20 Mbit/s = 2,500,000 byte/s. Times are byte ÷ rate only — no browser measurement.

| Artifact | Bytes | sha256 | Arithmetic download |
|---|---|---|---|
| Toolchain `clang.wasm` brotli (plan §10 reference) | ~15,600,000 | not rebuilt here | 6.24 s |
| Classic ESP32 core pack | 25,568,431 | `d50a923843df3d13a58c52bf035f13727f3f41dc73da214e605cebd54071cf27` | 10.23 s |
| Pruned classic ESP32 pack | 10,483,380 | `49342aa93282070616be55b50889f7cbcef9fea30fcd625834ef713b45ec942d` | 4.19 s |
| Toolchain + pruned classic | — | — | **10.43 s** |
| C3 core pack | 27,451,665 | `093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470` | 10.98 s |
| S3 core pack | 22,215,358 | `05f7b3cb392575baa196d79e060d6add3f1dba8ce1eae2c76c90412ab1e7a30f` | 8.89 s |
| C6 core pack | 28,616,979 | `04b766bda56b4488524fad09c7828df3ac4e798ba9d1574d98d122b91970bac1` | 11.45 s |
| Pruned C3 header-only pack | 18,210,979 | `9859a82f06efdc6e4bef83a4882add9ddb4994bfe08238f6219360b46c3de63a` | 7.28 s |
| Pruned S3 header-only pack | 14,337,397 | `aacacf453f3678f88ba9fdadcf9b6998ae545c361e02a4cc83f9fba88e4a8932` | 5.73 s |
| Pruned C6 header-only pack | 18,976,318 | `a045b751d46128c493fd146c8763c7c3a70bc854c42b9a55d0b62798333bc375` | 7.59 s |
| Toolchain + pruned C3 | — | — | **13.52 s** |

All packs carry `flagsHash=cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`.
`node packs/test-esp32-all.mjs` runs twelve suites (plan → image → linker scripts → family hook → prune → Xtensa self-test →
thunk-probes → fallback → golden → family-packs → s3-skip → c6-seam); the prune
suite alone took ~160 s here, so runners must allow **at least 300 s** (the script uses an
1,800,000 ms per-suite timeout).

## 7. Honest status

- Pack serialization, sha256 and flagsHash binding: **VERIFIED LOCALLY**.
- ESP image writer and family hook: **VERIFIED LOCALLY** (byte-exact app + merged images).
- C3 prune + byte-exact link proof (diagnostic scripts): **VERIFIED LOCALLY**.
- Classic LX6 prune + exact-byte firmware proof (real `clang.wasm`/`ld.lld`, SSD1306 + canary): **VERIFIED LOCALLY**.
- Browser cold download, L1, L2, engine acceptance: **NOT VERIFIED / not claimed**.
- Xtensa backend/lld blocker: **STILL BLOCKED** (pruning does not change it).
