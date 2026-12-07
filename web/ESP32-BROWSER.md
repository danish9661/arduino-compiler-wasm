# ESP32 in-browser compile — web/ static bench

Generated 2026-12-05T08:01:22.658Z · `node web/test-esp32-browser.mjs` · Chrome `/usr/bin/google-chrome` via playwright-core.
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
| esp32-esp32-esp32-pruned (classic, archive-thinned) | 10483380 | `49342aa93282070616be55b50889f7cbcef9fea30fcd625834ef713b45ec942d` |
| esp32-esp32-esp32c3-pruned (C3, header-only) | 18210979 | `9859a82f06efdc6e4bef83a4882add9ddb4994bfe08238f6219360b46c3de63a` |
| esp32-esp32-esp32s3-pruned (S3, header-only) | 14337397 | `aacacf453f3678f88ba9fdadcf9b6998ae545c361e02a4cc83f9fba88e4a8932` |
| esp32-esp32-esp32c6-pruned (C6, header-only) | 18976318 | `a045b751d46128c493fd146c8763c7c3a70bc854c42b9a55d0b62798333bc375` |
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
| ESP32 classic cold (10.5 MB pruned pack + VFS + compile + link) | 3869 ms | 4593 ms |
| ESP32 classic unchanged (0 compiles) | 3869 ms | 949 ms |
| ESP32 classic edit + Run | 1790 ms | 2645 ms |
| ESP32-C3 cold (18.2 MB header-only pruned pack, module cached) | 4899 ms | 5939 ms |
| ESP32-S3 cold (14.3 MB header-only pruned pack, module cached) | 3956 ms | 4461 ms |
| ESP32-C6 cold (19.0 MB header-only pruned pack, module cached) | 4717 ms | 5548 ms |

Cold classic breakdown: clang.wasm download 591 ms,
`WebAssembly.compileStreaming` 178 ms;
VFS 286 files in 167 ms.
Pack verification: esp32-esp32-esp32-pruned 2112 ms · x32-sysroot 442 ms · classic-overlay 262 ms · esp32-ledc-overlay 260 ms.
Step times: clang (ESP32 plan) → sketch.o 1049 ms · ld.lld (ESP32 plan) → app.elf 653 ms · esp-image: 0xE9 app + merged (selected options) 0 ms.

## Artifacts

| Family / target | ELF | Machine |
|---|---|---|
| ESP32 classic (Xtensa LX6) | 12671236 B · `bf92a9f46bbf41ae5cd560e581a02e0fecba40065b450f835856ccde326ae1d3` · machine 94<br>merged 4194304 B · `73139e87d552f15871430c5cf547b1dd9d8fa3c28e5cc5c9d71dfac09c6708e9` · app.bin `a9f6e2b949351270204fd407e205f49977ff82e82fa32df1615ad634e3c23eff` | 94 (EM_XTENSA) |
| ESP32 classic (edited source) | 12671236 B · `7089365bd155f553c2542162f6db16b5f039ceb57346ecaf848dd576265d7b0a` · machine 94<br>merged 4194304 B · `affb4137bd58147c8da927188e324c6b9dcc4f67a37f173118e92821e002681f` · app.bin `0013ac1e003b6265e6a366baba8a26cde99dfe1c1807a7cd86c4741c520a8af4` | 94 |
| ESP32-C3 (RISC-V) | 10940368 B · `b55b81f5afa133f4c5b98707fd7e58c096791338c40ba313ea92c9758a84f0bc` · machine 243<br>merged 4194304 B · `95c0f74cdc1514034365292660cd463c5bdbce2504824208ca3e4b49e80081da` · app.bin `e3301b6d432a26747b1a2ccb7bda088167e4cc6d78964f3d87f367fa39d7cbc0` | 243 (EM_RISCV) |
| ESP32-S3 (Xtensa LX7) | 8455612 B · `e69f1b844705d3ba99aec8309df17e5658c9198b496451acc0b6646a53a7f5c0` · machine 94<br>merged 4194304 B · `cb55f8c61d28f6990da0af8c71f2ed28cf5a3f1180b4dfe372e1a4c9385e1202` · app.bin `a170e360864158668cda439d4e6798425edc47f2d1b141f8d5959b452657f93a` | 94 (EM_XTENSA) |
| ESP32-C6 (RISC-V) | 11145936 B · `5fee243047b845c3b4059a331812a712d232afeb43c40cb8ee94a35143b67fb7` · machine 243<br>merged 4194304 B · `1d35889507523e3f77b1a08902b1e0f54792051f5ba8337fe1f7191f6c8bdb74` · app.bin `f4526a1f2bf30247800f164cebc257cb6259f2502fd35a1179ea9074908c3e82` | 243 (EM_RISCV) |

## Assertions

| Result | Check | Detail |
|---|---|---|
| PASS | dev server /api/health | clang-v3 verified + 9 ESP32 aux assets |
| PASS | server pins the reference clang.wasm hash | 7546c54c07c3… |
| PASS | honest provenance banner (no L2 / no ready) | Reference artifact: clang.wasm sha 7546c54c07c3… served from our hash-pinned clang-v3 mirror —
    NOT our build; LLVM/C |
| PASS | ESP32 classic + C3/S3/C6 FQBNs present | esp32:esp32:esp32 \| esp32:esp32:esp32s3 \| esp32:esp32:esp32c3 \| esp32:esp32:esp32c6 |
| PASS | ESP32 classic produces a real Xtensa ELF | 12671236 B · `bf92a9f46bbf41ae5cd560e581a02e0fecba40065b450f835856ccde326ae1d3` · machine 94<br>merged 4194304 B · `73139e87d552f15871430c5cf547b1dd9d8fa3c28e5cc5c9d71dfac09c6708e9` · app.bin `a9f6e2b949351270204fd407e205f49977ff82e82fa32df1615ad634e3c23eff`, 3869 ms worker / 4593 ms wall |
| PASS | cold build fetched clang.wasm exactly once | 1 request(s) |
| PASS | cold build fetched the pruned classic core pack once, no full pack | pruned=1 full=0 fallback=false |
| PASS | compile + link steps both exited 0 with exact argv | clang (ESP32 plan) → sketch.o: exit 0 (1049 ms) · ld.lld (ESP32 plan) → app.elf: exit 0 (653 ms) · esp-image: 0xE9 app + merged (selected options): exit 0 (0 ms) |
| PASS | classic ELF is the real core-pack link (297 resolved archives) | resolved 304/588 archives · 351+1157+2+1 files |
| PASS | honest provenance note (real packs; no engine / L2 / ready) | Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. |
| PASS | classic 0xE9 app image + 4 MB merged.bin produced from pack blobs | 4194304 B merged sha 73139e87d552f158… · app.bin 281520 B sha a9f6e2b949351270… · 0x1000 25024 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 281520 B |
| PASS | unchanged ESP32 source = 0 compile steps | 3869 ms worker / 949 ms wall |
| PASS | warm ESP32 run fetches no wasm or packs | wasm=1 packs=4 |
| PASS | edit + Run recompiles to a new ELF | 1790 ms worker / 2645 ms wall · new sha 7089365bd155… |
| PASS | edit + Run issues no clang.wasm request | 1 wasm request(s) |
| PASS | ESP32-C3 produces a real RISC-V ELF, byte-identical to the full pack | 10940368 B · `b55b81f5afa133f4c5b98707fd7e58c096791338c40ba313ea92c9758a84f0bc` · machine 243<br>merged 4194304 B · `95c0f74cdc1514034365292660cd463c5bdbce2504824208ca3e4b49e80081da` · app.bin `e3301b6d432a26747b1a2ccb7bda088167e4cc6d78964f3d87f367fa39d7cbc0`, 4899 ms worker / 5939 ms wall |
| PASS | ESP32-C3 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-C3 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-C3 0xE9 app image + merged.bin produced (bootloader @0x0) | 4194304 B merged sha 95c0f74cdc151403… · 0x0 19520 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 341776 B |
| PASS | ESP32-S3 produces a real XTENSA ELF, byte-identical to the full pack | 8455612 B · `e69f1b844705d3ba99aec8309df17e5658c9198b496451acc0b6646a53a7f5c0` · machine 94<br>merged 4194304 B · `cb55f8c61d28f6990da0af8c71f2ed28cf5a3f1180b4dfe372e1a4c9385e1202` · app.bin `a170e360864158668cda439d4e6798425edc47f2d1b141f8d5959b452657f93a`, 3956 ms worker / 4461 ms wall |
| PASS | ESP32-S3 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-S3 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-S3 0xE9 app image + merged.bin produced (bootloader @0x0) | 4194304 B merged sha cb55f8c61d28f699… · 0x0 19984 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 306528 B |
| PASS | ESP32-C6 produces a real RISC-V ELF, byte-identical to the full pack | 11145936 B · `5fee243047b845c3b4059a331812a712d232afeb43c40cb8ee94a35143b67fb7` · machine 243<br>merged 4194304 B · `1d35889507523e3f77b1a08902b1e0f54792051f5ba8337fe1f7191f6c8bdb74` · app.bin `f4526a1f2bf30247800f164cebc257cb6259f2502fd35a1179ea9074908c3e82`, 4717 ms worker / 5548 ms wall |
| PASS | ESP32-C6 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-C6 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-C6 0xE9 app image + merged.bin produced (bootloader @0x0) | 4194304 B merged sha 1d35889507523e3f… · 0x0 20976 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 320128 B |
| PASS | failed ESP32 build shows exact clang stderr and drops the ELF |  |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **29/29 passed, 0 failed**.
Console errors: 0; page errors: 0.
clang.wasm network requests: 1 (1 cold, 0 warm/edit/C3/S3/C6).
Pack requests: 13.

## Packaging parity

The browser now ports `packs/esp-image.mjs` and `packs/esp-merge.mjs` to plain JS: 0xE9 header,
segment merge/checksum, ELF SHA256 patched at 0xb0, append digest, and the 4 MB merged image with
`[bootloader][partitions@0x8000][boot_app0@0xe000][app@0x10000]` (classic bootloader @0x1000,
C3 @0x0). The blobs come from the hash-verified core pack itself. Byte-identical parity with the
native arduino-cli golden artifacts has **not** been asserted here — that is the exact remaining
verification step, together with an engine/L2 serial trace; neither is claimed.
