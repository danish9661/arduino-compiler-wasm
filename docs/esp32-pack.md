# ESP32 core pack — measured size, serializer, and download arithmetic

All bytes/sha256 below are **measured** from `packs/build-cores-esp32.mjs`. Every download time
in §4 is **arithmetic only** (bytes ÷ 20 Mbit/s); no browser timing was run, and there is **no
L1/L2 or runtime claim** in this document.

## 1. Built packs (flagsHash `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`)

| FQBN | Pack | Files | Uncompressed | Brotli bytes | sha256 |
|---|---|---|---|---|---|
| `esp32:esp32:esp32c3` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c3/cb661e7bf54c/pack.tar.br` | 3,869 | — | **27,451,665 B** | `093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470` |
| `esp32:esp32:esp32` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br` | 3,853 | — | **25,273,382 B** | `66188874b1b39cd223777f0c3ab286509fb96efdc33152ac8d02c45603e322e5` |
| `esp32:esp32:esp32s3` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32s3/cb661e7bf54c/pack.tar.br` | 4,184 | — | **22,215,358 B** | `05f7b3cb392575baa196d79e060d6add3f1dba8ce1eae2c76c90412ab1e7a30f` |
| `esp32:esp32:esp32c6` | `dist/packs/cores/esp32/3.3.10/esp32-esp32-esp32c6/cb661e7bf54c/pack.tar.br` | 3,980 | — | **28,616,979 B** | `04b766bda56b4488524fad09c7828df3ac4e798ba9d1574d98d122b91970bac1` |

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

## 5. Pruned C3 pack (measured, arithmetic-only download)

`packs/prune-esp32.mjs` follows the accepted RP2040 pruner: `clang -M` reachability over the
canary include graph plus all `inc/core/**`/`inc/variant/**`, reachable pinned-GCC sysroot
headers copied into `inc/gcc/**`, and archives thin-split with `ar rcsD` to the **union** of
members in the GNU ld map (`build/c3/sketch.ino.map`) and the ld.lld map
(`link-lld/c3-proposed.map`). Output is brotli q11/lgwin24 with `SOURCE_DATE_EPOCH` fixed.

| Item | Before | After | Saved |
|---|---|---|---|
| C3 pack bytes | 27,450,162 | **6,247,573** | 77.24% |
| Files | 3,869 | 483 | — |
| Headers kept | — | 405 (317 reachable) | 4,617 omitted |
| Archives kept | — | 48 | 1,733 members omitted |

`node packs/test-prune-esp32.mjs` → ALL PASS: canonical verify, deterministic re-prune
(sha256 `e4736802…`), C3 canary link with **0 unresolved globals and 0 lld errors** using the
pruned archives and diagnostic scripts, and `OmittedPackFileError` naming an omitted header and
an omitted archive member. Classic LX6 pruning is proven separately in §5b by harvesting
reachability from the pinned `clang.wasm` itself, so no host Xtensa backend is needed.

Arithmetic-only at 20 Mbit/s: pruned pack 6,247,573 B → **2.50 s**; with the ~15.6 MB toolchain
→ **8.74 s**, now under plan §10's ≤12 s budget. This is byte ÷ rate arithmetic, **not** a
browser timing, and it does **not** prove the toolchain works.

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
| Pack bytes | 25,273,382 | **9,349,548** | 63.01% |
| Unpacked tar | 131,643,392 | 50,113,024 | — |
| Files | 3,853 | 341 | — |
| Headers | 3,773 | 261 | 3,512 omitted |
| Archives | 59 | 59 | 0 whole omitted; 1,218 members omitted |

Exact-byte proof (`node packs/test-esp32-classic-prune.mjs`): the full pack reproduces the
reference SSD1306 ELF `b3dfdb0a…` (13,006,844 B) and sketch object `f7f6f410…` (18,208 B); the
pruned pack rebuilds the **same sketch object and the same ELF sha256**. `plan.json` and
`flagsHash` are byte-identical, so pruning changed no argv, include path or library. The pruned
pack is deterministic under `SOURCE_DATE_EPOCH=0` (sha256
`a33005ac09f958eb4d0679015248f3592fece56ecf25645db0aedc1e1a7c1d85`). The default canary also
matches exactly: full and pruned both produce object `01d882a6…` (15,768 B) and ELF `35778ce4…`
(13,000,816 B).

At runtime the worker loads **only the pruned pack first**. If a sketch needs an omitted
header/member, the build fails loudly by name; the worker then retries the whole build once with
the full pack and reports `fallback: true`. An unrelated failure (syntax error, bad flag) is not
retried. `node packs/test-esp32-pruned-fallback.mjs` → ALL PASS for the mocked control flow
(pruned first, named-header retry, no retry for unrelated errors). No browser timing, engine run,
L1/L2 or family-ready claim is made here.

## 6. Final artifact table (sha256 + arithmetic-only cold seconds)

At 20 Mbit/s = 2,500,000 byte/s. Times are byte ÷ rate only — no browser measurement.

| Artifact | Bytes | sha256 | Arithmetic download |
|---|---|---|---|
| Toolchain `clang.wasm` brotli (plan §10 reference) | ~15,600,000 | not rebuilt here | 6.24 s |
| Classic ESP32 core pack | 25,273,382 | `66188874b1b39cd223777f0c3ab286509fb96efdc33152ac8d02c45603e322e5` | 10.11 s |
| Pruned classic ESP32 pack | 9,349,548 | `a33005ac09f958eb4d0679015248f3592fece56ecf25645db0aedc1e1a7c1d85` | 3.74 s |
| Toolchain + pruned classic | — | — | **9.98 s** |
| C3 core pack | 27,451,665 | `093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470` | 10.98 s |
| S3 core pack | 22,215,358 | `05f7b3cb392575baa196d79e060d6add3f1dba8ce1eae2c76c90412ab1e7a30f` | 8.89 s |
| C6 core pack | 28,616,979 | `04b766bda56b4488524fad09c7828df3ac4e798ba9d1574d98d122b91970bac1` | 11.45 s |
| Pruned C3 pack | 6,247,573 | `e4736802c080c5af45750b696eebe98d80fcc4d6b7366f24bce973b3e7ef8503` | 2.50 s |
| Toolchain + pruned C3 | — | — | **8.74 s** |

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
