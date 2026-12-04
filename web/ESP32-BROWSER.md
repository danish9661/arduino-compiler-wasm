# ESP32 in-browser compile — web/ static bench

Generated 2026-12-04T16:50:19.068Z · `node web/test-esp32-browser.mjs` · Chrome `/usr/bin/google-chrome` via playwright-core.
Dev server spawned by the test; `/api/health` confirmed the hash-pinned reference files.

## Honesty banner

The toolchain is the **hash-pinned clang-v3 reference** (`clang.wasm` sha `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`),
**NOT our build**. The core packs are the real CI outputs from main
`dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3}/cb661e7bf54c`.
The ELF, 0xE9 app image and 4 MB merged image are **build artifacts only: no engine run,
no L2 verification, no family-ready claim**. Two auxiliary packs (pinned GCC sysroot headers;
lld-friendly copies of one archive and two linker scripts) are deterministic copies/re-packs of
pinned inputs — no upstream core source was edited.

## Inputs (all hash-pinned; verify before trusting a result)

| Input | Bytes | SHA256 |
|---|---|---|
| clang.wasm (reference, NOT our build) | 80735841 | `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5` |
| esp32-classic (esp32:esp32@3.3.10) full core pack | 25273382 | `66188874b1b39cd223777f0c3ab286509fb96efdc33152ac8d02c45603e322e5` |
| esp32:esp32:esp32 pruned core pack | 9349548 | `a33005ac09f958eb4d0679015248f3592fece56ecf25645db0aedc1e1a7c1d85` |
| esp32-c3 (esp32:esp32@3.3.10) core pack | 27451665 | `093767356ff96c63a13e82397238f2d766b7c95becb5ca7d91c487322e775470` |
| x32-sysroot (on-wire br) | 1404110 | `2568fa7adff2fb507b6b34aed933c9587bb71966cba253d6ebb0f28ccd766161` |
| rv32-sysroot (on-wire br) | 1407166 | `746d0ca227068aa735d6f1f70dd6d428f7e8efd2141c5db0dbb667be6637831d` |
| classic-overlay (on-wire br) | 345278 | `f5095cf6dfdaf3dade47a11af50fd33a354ff40a89942679621d0708e34ae335` |
| c3-overlay (on-wire br) | 11414 | `13f1400e5ddc136d61443814a04ba8e42ad644ee05dac5d414e8c61c8031a2fb` |
| esp32-ledc-overlay (on-wire br) | 61445 | `c40f9ae55bdbe85108a16e453e7ae0a5d66e41f7a4216eac5d2acabb4d211cde` |
| esp32s3-ledc-overlay (on-wire br) | 72275 | `b3bd642a5e933194ff77533ada05677034b50041c6a81eeb820f541f063bc95e` |
| esp32c3-ledc-overlay (on-wire br) | 89799 | `965177225ba6bf50374edce9758aeca3ab18ae86313cc4df7de9bfd3ee4c4d7c` |
| esp32c6-ledc-overlay (on-wire br) | 102696 | `09845c1431f939c4964227ad5e020c615c7550920f4022ab1da5aee1f87b12e4` |
| s3-overlay (on-wire br) | 11722 | `f84bd1aa39168249d67b47100bb5389d9fab3156dc6dd199abbecad72901bbc2` |

Core packs: `dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3}/cb661e7bf54c/pack.tar.br`;
classic also publishes a pruned pack at
`dist/packs/pruned/esp32/3.3.10/esp32-esp32-esp32/cb661e7bf54c/pack.tar.br` (9,349,548 B).
The worker loads the pruned pack first and only retries with the full pack when the build
fails on content the pruner omitted (marked `fallback:true`).
Auxiliary packs are rebuilt deterministically by `node web/build-esp32-assets.mjs`; the
`cb661e` pack variant is the family plan whose droppedFlags already remove the four GCC-only
Xtensa flags, so no ABI flag is added by hand in the browser.

## Timings

| Run | Worker time | Wall time (incl. UI round-trip) |
|---|---|---|
| ESP32 classic cold (9.3 MB pruned pack + VFS + compile + link) | 3409 ms | 3922 ms |
| ESP32 classic unchanged (0 compiles) | 3409 ms | 898 ms |
| ESP32 classic edit + Run | 1918 ms | 2796 ms |
| ESP32-C3 cold (27.5 MB pack, module cached) | 5122 ms | 5675 ms |

Cold classic breakdown: clang.wasm download 482 ms,
`WebAssembly.compileStreaming` 158 ms;
VFS 286 files in 119 ms.
Pack verification: esp32-esp32-esp32-pruned 1506 ms · x32-sysroot 426 ms · classic-overlay 215 ms · esp32-ledc-overlay 204 ms.
Step times: clang (ESP32 plan) → sketch.o 1105 ms · ld.lld (ESP32 plan) → app.elf 740 ms · esp-image: 0xE9 app + merged (selected options) 0 ms.

## Artifacts

| Family / target | ELF | Machine |
|---|---|---|
| ESP32 classic (Xtensa LX6) | 12671236 B · `bf92a9f46bbf41ae5cd560e581a02e0fecba40065b450f835856ccde326ae1d3` · machine 94<br>merged 4194304 B · `73139e87d552f15871430c5cf547b1dd9d8fa3c28e5cc5c9d71dfac09c6708e9` · app.bin `a9f6e2b949351270204fd407e205f49977ff82e82fa32df1615ad634e3c23eff` | 94 (EM_XTENSA) |
| ESP32 classic (edited source) | 12671236 B · `7089365bd155f553c2542162f6db16b5f039ceb57346ecaf848dd576265d7b0a` · machine 94<br>merged 4194304 B · `affb4137bd58147c8da927188e324c6b9dcc4f67a37f173118e92821e002681f` · app.bin `0013ac1e003b6265e6a366baba8a26cde99dfe1c1807a7cd86c4741c520a8af4` | 94 |
| ESP32-C3 (RISC-V) | 10940368 B · `b55b81f5afa133f4c5b98707fd7e58c096791338c40ba313ea92c9758a84f0bc` · machine 243<br>merged 4194304 B · `95c0f74cdc1514034365292660cd463c5bdbce2504824208ca3e4b49e80081da` · app.bin `e3301b6d432a26747b1a2ccb7bda088167e4cc6d78964f3d87f367fa39d7cbc0` | 243 (EM_RISCV) |

## Assertions

| Result | Check | Detail |
|---|---|---|
| PASS | dev server /api/health | clang-v3 verified + 9 ESP32 aux assets |
| PASS | server pins the reference clang.wasm hash | 7546c54c07c3… |
| PASS | honest provenance banner (no L2 / no ready) | Reference artifact: clang.wasm sha 7546c54c07c3… served from our hash-pinned clang-v3 mirror —
    NOT our build; LLVM/C |
| PASS | ESP32 classic + C3 FQBNs present | esp32:esp32:esp32 \| esp32:esp32:esp32s3 \| esp32:esp32:esp32c3 \| esp32:esp32:esp32c6 |
| PASS | ESP32 classic produces a real Xtensa ELF | 12671236 B · `bf92a9f46bbf41ae5cd560e581a02e0fecba40065b450f835856ccde326ae1d3` · machine 94<br>merged 4194304 B · `73139e87d552f15871430c5cf547b1dd9d8fa3c28e5cc5c9d71dfac09c6708e9` · app.bin `a9f6e2b949351270204fd407e205f49977ff82e82fa32df1615ad634e3c23eff`, 3409 ms worker / 3922 ms wall |
| PASS | cold build fetched clang.wasm exactly once | 1 request(s) |
| PASS | cold build fetched the pruned classic core pack once, no full pack | pruned=1 full=0 fallback=false |
| PASS | compile + link steps both exited 0 with exact argv | clang (ESP32 plan) → sketch.o: exit 0 (1105 ms) · ld.lld (ESP32 plan) → app.elf: exit 0 (740 ms) · esp-image: 0xE9 app + merged (selected options): exit 0 (0 ms) |
| PASS | classic ELF is the real core-pack link (297 resolved archives) | resolved 303/588 archives · 341+1157+2+1 files |
| PASS | honest provenance note (real packs; no engine / L2 / ready) | Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. |
| PASS | classic 0xE9 app image + 4 MB merged.bin produced from pack blobs | 4194304 B merged sha 73139e87d552f158… · app.bin 281520 B sha a9f6e2b949351270… · 0x1000 25024 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 281520 B |
| PASS | unchanged ESP32 source = 0 compile steps | 3409 ms worker / 898 ms wall |
| PASS | warm ESP32 run fetches no wasm or packs | wasm=1 packs=4 |
| PASS | edit + Run recompiles to a new ELF | 1918 ms worker / 2796 ms wall · new sha 7089365bd155… |
| PASS | edit + Run issues no clang.wasm request | 1 wasm request(s) |
| PASS | ESP32-C3 produces a real RISC-V ELF | 10940368 B · `b55b81f5afa133f4c5b98707fd7e58c096791338c40ba313ea92c9758a84f0bc` · machine 243<br>merged 4194304 B · `95c0f74cdc1514034365292660cd463c5bdbce2504824208ca3e4b49e80081da` · app.bin `e3301b6d432a26747b1a2ccb7bda088167e4cc6d78964f3d87f367fa39d7cbc0`, 5122 ms worker / 5675 ms wall |
| PASS | C3 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | C3 fetched its own core pack exactly once | 1 request(s) |
| PASS | C3 0xE9 app image + merged.bin produced (bootloader @0x0) | 4194304 B merged sha 95c0f74cdc151403… · 0x0 19520 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 341776 B |
| PASS | failed ESP32 build shows exact clang stderr and drops the ELF |  |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **21/21 passed, 0 failed**.
Console errors: 0; page errors: 0.
clang.wasm network requests: 1 (1 cold, 0 warm/edit/C3).
Pack requests: 8.

## Packaging parity

The browser now ports `packs/esp-image.mjs` and `packs/esp-merge.mjs` to plain JS: 0xE9 header,
segment merge/checksum, ELF SHA256 patched at 0xb0, append digest, and the 4 MB merged image with
`[bootloader][partitions@0x8000][boot_app0@0xe000][app@0x10000]` (classic bootloader @0x1000,
C3 @0x0). The blobs come from the hash-verified core pack itself. Byte-identical parity with the
native arduino-cli golden artifacts has **not** been asserted here — that is the exact remaining
verification step, together with an engine/L2 serial trace; neither is claimed.
