# ESP32 in-browser compile — web/ static bench

Generated 2026-12-07T17:39:24.483Z · `node web/test-esp32-browser.mjs` · Chrome `/usr/bin/google-chrome` via playwright-core.
Dev server spawned by the test; `/api/health` confirmed the hash-pinned reference files.

## Honesty banner

The toolchain is the **hash-pinned clang-v3 reference** (`clang.wasm` sha `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`),
**NOT our build**. The core packs are the real CI outputs from main
`dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3,esp32-esp32-esp32s3,esp32-esp32-esp32c6}/cb661e7bf54c`.
The ELF, 0xE9 app image and 4 MB merged image are **build artifacts only: no engine run,
no L2 verification, no family-ready claim**. Auxiliary packs (pinned GCC sysroot headers;
lld-friendly copies of one archive and two linker scripts) are deterministic copies/re-packs of
pinned inputs — no upstream core source was edited.

## Inputs (all hash-pinned; verify before trusting a result)

| Input | Bytes | SHA256 |
|---|---|---|
| clang.wasm (reference, NOT our build) | 80735841 | `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5` |
| esp32-classic (esp32:esp32@3.3.10) full core pack | 25568431 | `d50a923843df3d13a58c52bf035f13727f3f41dc73da214e605cebd54071cf27` |
| esp32-c3 (esp32:esp32@3.3.10) full core pack | 27451665 | `093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470` |
| esp32-esp32-esp32-pruned (classic, archive-thinned) | 11135127 | `c1689029e190385b419ea95eca3a0477804bb1069ebc2eb61dee138e878a6126` |
| esp32-esp32-esp32c3-pruned (C3, header-only) | 22878436 | `6899282890812d293ec5432f78e3f0b741098304e82d526797f7eee71f75b01e` |
| esp32-esp32-esp32s3-pruned (S3, header-only) | 18626543 | `851c234ed0aa6d3ab63902c67d5c5288fe181da4afc323be7111581ee208fa21` |
| esp32-esp32-esp32c6-pruned (C6, header-only) | 23611635 | `f8db91086b9e76978098d6d81df8b49d1bd8dc15162f34bd2fc65ae285a21e54` |
| x32-sysroot (on-wire br) | 1404110 | `2568fa7adff2fb507b6b34aed933c9587bb71966cba253d6ebb0f28ccd766161` |
| rv32-sysroot (on-wire br) | 1407166 | `746d0ca227068aa735d6f1f70dd6d428f7e8efd2141c5db0dbb667be6637831d` |
| classic-overlay (on-wire br) | 345278 | `f5095cf6dfdaf3dade47a11af50fd33a354ff40a89942679621d0708e34ae335` |
| c3-overlay (on-wire br) | 11414 | `13f1400e5ddc136d61443814a04ba8e42ad644ee05dac5d414e8c61c8031a2fb` |
| esp32-ledc-overlay (on-wire br) | 61445 | `c40f9ae55bdbe85108a16e453e7ae0a5d66e41f7a4216eac5d2acabb4d211cde` |
| esp32s3-ledc-overlay (on-wire br) | 72275 | `b3bd642a5e933194ff77533ada05677034b50041c6a81eeb820f541f063bc95e` |
| esp32c3-ledc-overlay (on-wire br) | 89799 | `965177225ba6bf50374edce9758aeca3ab18ae86313cc4df7de9bfd3ee4c4d7c` |
| esp32c6-ledc-overlay (on-wire br) | 102696 | `09845c1431f939c4964227ad5e020c615c7550920f4022ab1da5aee1f87b12e4` |
| s3-overlay (on-wire br) | 11722 | `f84bd1aa39168249d67b47100bb5389d9fab3156dc6dd199abbecad72901bbc2` |

Core packs: `dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3,esp32-esp32-esp32s3,esp32-esp32-esp32c6}/cb661e7bf54c/pack.tar.br`;
each board also publishes a pruned pack under `dist/packs/pruned/esp32/3.3.10/`. Classic
archive-thins the libraries (proven byte-exact); C3/S3/C6 prune headers only, so every archive
stays byte-identical to the full pack and the link output cannot change. The worker loads the
pruned pack first and only retries with the full pack when the build fails on content the pruner
omitted (marked `fallback:true`). Auxiliary packs are rebuilt deterministically by
`node web/build-esp32-assets.mjs`; the `cb661e` pack variant is the family plan whose
droppedFlags already remove the four GCC-only Xtensa flags, so no ABI flag is added by hand in
the browser.

## Timings

| Run | Worker time | Wall time (incl. UI round-trip) |
|---|---|---|
| ESP32 classic cold (11.1 MB pruned pack + VFS + compile + link) | 2157 ms | 2285 ms |
| ESP32 classic unchanged (0 compiles) | 171 ms | 243 ms |
| ESP32 classic edit + Run | 190 ms | 245 ms |
| ESP32-C3 cold (22.9 MB header-only pruned pack, module cached) | 5055 ms | 5128 ms |
| ESP32-S3 cold (18.6 MB header-only pruned pack, module cached) | 3435 ms | 3496 ms |
| ESP32-C6 cold (23.6 MB header-only pruned pack, module cached) | 5252 ms | 5334 ms |

Cold classic breakdown: clang.wasm download n/a ms,
`WebAssembly.compileStreaming` n/a ms;
VFS n/a files in n/a ms.
Pack verification: n/a.
Step times: n/a.

## Artifacts

| Family / target | ELF | Machine |
|---|---|---|
| ESP32 classic (Xtensa LX6) | n/a | 94 (EM_XTENSA) |
| ESP32 classic (edited source) | n/a | 94 |
| ESP32-C3 (RISC-V) | n/a | 243 (EM_RISCV) |
| ESP32-S3 (Xtensa LX7) | n/a | 94 (EM_XTENSA) |
| ESP32-C6 (RISC-V) | n/a | 243 (EM_RISCV) |

## Assertions

| Result | Check | Detail |
|---|---|---|
| PASS | dev server /api/health | clang-v3 verified + 9 ESP32 aux assets |
| PASS | server pins the reference clang.wasm hash | 7546c54c07c3… |
| PASS | honest provenance banner (no L2 / no ready) | Reference artifact: clang.wasm sha 7546c54c07c3… served from our hash-pinned clang-v3 mirror —
    NOT our build; LLVM/C |
| PASS | ESP32 classic + C3/S3/C6 FQBNs present | esp32:esp32:esp32 \| esp32:esp32:esp32s3 \| esp32:esp32:esp32c3 \| esp32:esp32:esp32c6 |
| FAIL | ESP32 classic produces a real Xtensa ELF | n/a, 2157 ms worker / 2285 ms wall |
| FAIL | cold build fetched clang.wasm exactly once | 2 request(s) |
| PASS | cold build fetched the pruned classic core pack once, no full pack | pruned=1 full=0 fallback=false |
| FAIL | compile + link steps both exited 0 with exact argv |  |
| FAIL | classic ELF is the real core-pack link (297 resolved archives) | resolved undefined/undefined archives ·  files |
| PASS | honest provenance note (real packs; no engine / L2 / ready) | Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. |
| FAIL | classic 0xE9 app image + 4 MB merged.bin produced from pack blobs | undefined B merged sha undefined… · app.bin undefined B sha undefined… · undefined |
| FAIL | unchanged ESP32 source = 0 compile steps | 171 ms worker / 243 ms wall |
| PASS | warm ESP32 run fetches no wasm or packs | wasm=2 packs=4 |
| FAIL | edit + Run recompiles to a new ELF | 190 ms worker / 245 ms wall · new sha undefined… |
| PASS | edit + Run issues no clang.wasm request | 2 wasm request(s) |
| FAIL | ESP32-C3 produces a real RISC-V ELF, byte-identical to the full pack | n/a, 5055 ms worker / 5128 ms wall |
| PASS | ESP32-C3 reused the cached clang.wasm module | 2 wasm request(s) |
| PASS | ESP32-C3 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| FAIL | ESP32-C3 0xE9 app image + merged.bin produced (bootloader @0x0) | undefined B merged sha undefined… · undefined |
| FAIL | ESP32-S3 produces a real XTENSA ELF, byte-identical to the full pack | n/a, 3435 ms worker / 3496 ms wall |
| PASS | ESP32-S3 reused the cached clang.wasm module | 2 wasm request(s) |
| PASS | ESP32-S3 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| FAIL | ESP32-S3 0xE9 app image + merged.bin produced (bootloader @0x0) | undefined B merged sha undefined… · undefined |
| FAIL | ESP32-C6 produces a real RISC-V ELF, byte-identical to the full pack | n/a, 5252 ms worker / 5334 ms wall |
| PASS | ESP32-C6 reused the cached clang.wasm module | 2 wasm request(s) |
| PASS | ESP32-C6 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| FAIL | ESP32-C6 0xE9 app image + merged.bin produced (bootloader @0x0) | undefined B merged sha undefined… · undefined |
| PASS | failed ESP32 build shows exact clang stderr and drops the ELF |  |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **16/29 passed, 13 failed**.
Console errors: 0; page errors: 0.
clang.wasm network requests: 2 (1 cold, 0 warm/edit/C3/S3/C6).
Pack requests: 13.

## Packaging parity

The browser now ports `packs/esp-image.mjs` and `packs/esp-merge.mjs` to plain JS: 0xE9 header,
segment merge/checksum, ELF SHA256 patched at 0xb0, append digest, and the 4 MB merged image with
`[bootloader][partitions@0x8000][boot_app0@0xe000][app@0x10000]` (classic bootloader @0x1000,
C3 @0x0). The blobs come from the hash-verified core pack itself. Byte-identical parity with the
native arduino-cli golden artifacts has **not** been asserted here — that is the exact remaining
verification step, together with an engine/L2 serial trace; neither is claimed.
