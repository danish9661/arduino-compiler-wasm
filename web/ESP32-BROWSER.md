# ESP32 in-browser compile — web/ static bench

Generated 2026-12-20T07:15:43.034Z · `node web/test-esp32-browser.mjs` · Chrome `/usr/bin/google-chrome` via playwright-core.
Dev server spawned by the test; `/api/health` confirmed the hash-pinned reference files.

## Honesty banner

The toolchain is the **hash-pinned clang-v3 reference** (`clang.wasm` sha `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`),
**NOT our build**. The core packs are the real CI outputs from main
`dist/packs/cores/esp32/3.3.10/{esp32-esp32-esp32,esp32-esp32-esp32c3,esp32-esp32-esp32s3,esp32-esp32-esp32c6}/cb661e7bf54c`,
plus `esp32-esp32-esp32h2/eb63ca2bdd19`, `esp32-esp32-esp32p4/ecc4a5f6f5e3`, `esp32-esp32-esp32c5/dab77c7e74fe` and `esp32-esp32-esp32s31/c922a3726d0b` under their own flagsHashes.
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
| esp32-esp32-esp32-pruned (classic, archive-thinned) | 9510480 | `11589239483d83a20e5f6c26dcdf697a56d63c83183ce5bc2d3c58f9c6559ce2` |
| esp32-esp32-esp32c3-pruned (C3, header-only) | 12369487 | `db601bac176fbe6035b4fca473c2dd4d09b773f2160a24688b277c48361fa359` |
| esp32-esp32-esp32s3-pruned (S3, header-only) | 17012868 | `cbe1b279f8b487264f17add5ea5d2c0d94e17e7317024aee18b2fa8c8d6eb9a6` |
| esp32-esp32-esp32c6-pruned (C6, header-only) | 13111687 | `bc0adb198ee7b3ce826b984823c2082ba206ccf6cc2bc29359e0fd7115973d30` |
| esp32-esp32-esp32h2-pruned (H2, pruned) | 6850913 | `8b8d767c62fa36b82eb9d7662c0d0f406adcf6358b562d8c3bd8aa98ee912b99` |
| esp32-esp32-esp32p4-pruned (P4, pruned) | 6934461 | `342bb6a8fa9ef22fe1bd72f070ae500a3a6140d0b2d70a91fd497a437e7ccc08` |
| esp32-esp32-esp32c5-pruned (C5, pruned) | 8443581 | `11357c5630f75c1b752f8249749d48ae5577e1d6087d413de62d9abe71485c4b` |
| esp32-esp32-esp32s31-pruned (S31, pruned) | 10236207 | `9fbca28fe6c5bd2f08806da5b22589ebe80a05cc9d24237729d4f1a847d512e0` |
| x32-sysroot (on-wire br) | 1404110 | `2568fa7adff2fb507b6b34aed933c9587bb71966cba253d6ebb0f28ccd766161` |
| rv32-sysroot (on-wire br) | 1407166 | `746d0ca227068aa735d6f1f70dd6d428f7e8efd2141c5db0dbb667be6637831d` |
| classic-overlay (on-wire br) | 345278 | `f5095cf6dfdaf3dade47a11af50fd33a354ff40a89942679621d0708e34ae335` |
| c3-overlay (on-wire br) | 11414 | `13f1400e5ddc136d61443814a04ba8e42ad644ee05dac5d414e8c61c8031a2fb` |
| rv32-s31-sysroot (on-wire br) | 1469538 | `95cfc71e416eb890d2be3d27286c75e5c6e32b826a3795416c201a87c28b7d00` |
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
the browser. H2/P4/C5/S31 packs live under their own hash dirs
(eb63ca2bdd19 / ecc4a5f6f5e3 / dab77c7e74fe / c922a3726d0b, not cb661e) with
100 library rows each (extensions: []); no
full-pack byte-identity is claimed for them in this report, and they have no
harvested image/merge path yet (ELF-only by design in the worker).

## Timings

| Run | Worker time | Wall time (incl. UI round-trip) |
|---|---|---|
| ESP32 classic cold (9.5 MB pruned pack + VFS + compile + link) | 3797 ms | 4273 ms |
| ESP32 classic unchanged (0 compiles) | 3797 ms | 904 ms |
| ESP32 classic edit + Run | 1416 ms | 2531 ms |
| ESP32-C3 cold (12.4 MB header-only pruned pack, module cached) | 5185 ms | 5910 ms |
| ESP32-S3 cold (17.0 MB header-only pruned pack, module cached) | 4081 ms | 4892 ms |
| ESP32-C6 cold (13.1 MB header-only pruned pack, module cached) | 4155 ms | 4877 ms |
| ESP32-H2 cold (6.9 MB pruned pack, module cached) | 2528 ms | 3123 ms |
| ESP32-H2 + ArduinoJson (packed library) | 15829 ms | 16794 ms |
| ESP32-P4 cold (6.9 MB pruned pack, module cached) | 2565 ms | 3398 ms |
| ESP32-P4 + ArduinoJson (packed library) | 3352 ms | 4196 ms |
| ESP32-C5 cold (8.4 MB pruned pack, module cached) | 2582 ms | 3202 ms |
| ESP32-C5 + ArduinoJson (packed library) | 3171 ms | 3638 ms |
| ESP32-S31 cold (10.2 MB pruned pack, module cached) | 2998 ms | 3684 ms |
| ESP32-S31 + ArduinoJson (packed library) | 3418 ms | 4344 ms |

Cold classic breakdown: clang.wasm download 376 ms,
`WebAssembly.compileStreaming` 160 ms;
VFS 286 files in 36 ms.
Pack verification: esp32-esp32-esp32-pruned 1906 ms · x32-sysroot 583 ms · classic-overlay 340 ms · esp32-ledc-overlay 298 ms.
Step times: clang (ESP32 plan) → sketch.o 1157 ms · ld.lld (ESP32 plan) → app.elf 627 ms · esp-image: 0xE9 app + merged (selected options) 0 ms.

## Artifacts

| Family / target | ELF | Machine |
|---|---|---|
| ESP32 classic (Xtensa LX6) | 12691716 B · `dfc8629a2cabef1577084a905f69924c9841f55424eaa0083b597a41d5337d7f` · machine 94<br>merged 4194304 B · `c7ca3cb6760eb859854b9ed42d2f6faaee20a855717a15e1fcd9638d60342fcb` · app.bin `00c761b844c4c9fb0ccbd85021ff568a1e7e63d6688e4780ef1357e8be4d44cc` | 94 (EM_XTENSA) |
| ESP32 classic (edited source) | 12691716 B · `d8518bc715bf09ece1f8699a8b3190a9fa3ec8bdeb3669de7167f57b88ef6f1b` · machine 94<br>merged 4194304 B · `dc731dff21884b5a00b82109609117c11904bbca808915f975a01cbbf2a2fc95` · app.bin `676e8f0682bf3385e743240427f46420f05b39e749ab3efa9f2a069e7932b323` | 94 |
| ESP32-C3 (RISC-V) | 10940368 B · `47a9a4f72c61aba2f57735733339da6114c9f1be822946dd1ab480f37c39c034` · machine 243<br>merged 4194304 B · `a0e00bd33891bec910f9c460e4d5c71d67807a29cdc5638185c9d7116296431a` · app.bin `1905a7dd0210751617e9c6c012bbd4cc486137636e33d140b0a21f6dffdbc5d0` | 243 (EM_RISCV) |
| ESP32-S3 (Xtensa LX7) | 8480188 B · `103d002cd4ae522a7bb967cd3676d1d1298243b4e655f7d673b7cf3f3cd19960` · machine 94<br>merged 4194304 B · `0f9565299e09d515e25070e6948702d9ff84f4896ac55d501561e3b863deec4a` · app.bin `505140b6c6bf43ae502311503f99f5ef19ab697fb995cf99f530d94876b3d21b` | 94 (EM_XTENSA) |
| ESP32-C6 (RISC-V) | 11145936 B · `03815df752ac3069cde1beeaf1bbf9940425b9cba830ba591e9c4fb96d13588b` · machine 243<br>merged 4194304 B · `86f7da02e06a5bf101e63930a1dcad2ea4eb7e21d84cc18f1b26a10fb055e377` · app.bin `0f3510b530eb2641cdf3980920019ef371683f8941319ea6807b57d6abc788a6` | 243 (EM_RISCV) |
| ESP32-H2 (RISC-V) | 11287624 B · `af6cac91ac780c81bb998d58309a3c705c9d72cfd8040841da297f40f2a50a5e` · machine 243 | 243 (EM_RISCV) |
| ESP32-H2 + ArduinoJson (RISC-V) | 13525740 B · `389ee380228c7828d6c5cc3c34fc4d3e8561f5e6e712d5d485be6cad76823508` · machine 243 | 243 (EM_RISCV) |
| ESP32-P4 (RISC-V) | 12383092 B · `853f22a5a53cf6fd50f5244d157e499915df571f3c08646ea9e16ef31976b9ba` · machine 243 | 243 (EM_RISCV) |
| ESP32-P4 + ArduinoJson (RISC-V) | 13029392 B · `e231b1ebd8dcfa39336baa2f0db5b984e1d99933723fcea559e21530688184a4` · machine 243 | 243 (EM_RISCV) |
| ESP32-C5 (RISC-V) | 13886416 B · `fb6627b34638d88d6abc61003a8dacc098fa45bbfbae72fddf3b29cdec3351f9` · machine 243 | 243 (EM_RISCV) |
| ESP32-C5 + ArduinoJson (RISC-V) | 14300336 B · `6a80ffb5b6caabb02281412eb59377de987e11553f72021355bd109524bd83fc` · machine 243 | 243 (EM_RISCV) |
| ESP32-S31 (RISC-V) | 19271516 B · `d48151c34cf81d862c6fa98dde1343a1896d9f2423cc289a5e518370352a022d` · machine 243 | 243 (EM_RISCV) |
| ESP32-S31 + ArduinoJson (RISC-V) | 19626988 B · `9f93bc4a7780cd1839f2579216961b37c854d5c11b0d880ea28c2b07f071d8a8` · machine 243 | 243 (EM_RISCV) |

## Assertions

| Result | Check | Detail |
|---|---|---|
| PASS | dev server /api/health | clang-v3 verified + 10 ESP32 aux assets |
| PASS | server pins the reference clang.wasm hash | 7546c54c07c3… |
| PASS | honest provenance banner (no L2 / no ready) | Reference artifact: clang.wasm sha 7546c54c07c3… served from our hash-pinned clang-v3 mirror —
    NOT our build; LLVM/C |
| PASS | ESP32 classic + C3/S3/C6/H2/P4/C5/S31 FQBNs present | esp32:esp32:esp32 \| esp32:esp32:esp32s3 \| esp32:esp32:esp32c3 \| esp32:esp32:esp32c6 \| esp32:esp32:esp32h2 \| esp32:esp32:esp32p4 \| esp32:esp32:esp32c5 \| esp32:esp32:esp32s31 |
| PASS | ESP32 classic produces a real Xtensa ELF | 12691716 B · `dfc8629a2cabef1577084a905f69924c9841f55424eaa0083b597a41d5337d7f` · machine 94<br>merged 4194304 B · `c7ca3cb6760eb859854b9ed42d2f6faaee20a855717a15e1fcd9638d60342fcb` · app.bin `00c761b844c4c9fb0ccbd85021ff568a1e7e63d6688e4780ef1357e8be4d44cc`, 3797 ms worker / 4273 ms wall |
| PASS | cold build fetched clang.wasm exactly once | 1 request(s) |
| PASS | cold build fetched the pruned classic core pack once, no full pack | pruned=1 full=0 fallback=false |
| PASS | compile + link steps both exited 0 with exact argv | clang (ESP32 plan) → sketch.o: exit 0 (1157 ms) · ld.lld (ESP32 plan) → app.elf: exit 0 (627 ms) · esp-image: 0xE9 app + merged (selected options): exit 0 (0 ms) |
| PASS | classic ELF is the real core-pack link (66/143 unique archives resolved from the pruned pack) | resolved 66/143 archives · 382+1157+2+1 files |
| PASS | honest provenance note (real packs; no engine / L2 / ready) | Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. |
| PASS | classic 0xE9 app image + 4 MB merged.bin produced from pack blobs | 4194304 B merged sha c7ca3cb6760eb859… · app.bin 305408 B sha 00c761b844c4c9fb… · 0x1000 25024 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 305408 B |
| PASS | unchanged ESP32 source = 0 compile steps | 3797 ms worker / 904 ms wall |
| PASS | warm ESP32 run fetches no wasm or packs | wasm=1 packs=6 |
| PASS | edit + Run recompiles to a new ELF | 1416 ms worker / 2531 ms wall · new sha d8518bc715bf… |
| PASS | edit + Run issues no clang.wasm request | 1 wasm request(s) |
| PASS | ESP32-C3 produces a real RISC-V ELF, byte-identical to the full pack | 10940368 B · `47a9a4f72c61aba2f57735733339da6114c9f1be822946dd1ab480f37c39c034` · machine 243<br>merged 4194304 B · `a0e00bd33891bec910f9c460e4d5c71d67807a29cdc5638185c9d7116296431a` · app.bin `1905a7dd0210751617e9c6c012bbd4cc486137636e33d140b0a21f6dffdbc5d0`, 5185 ms worker / 5910 ms wall |
| PASS | ESP32-C3 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-C3 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-C3 0xE9 app image + merged.bin produced (bootloader @0x0) | 4194304 B merged sha a0e00bd33891bec9… · 0x0 19520 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 341776 B |
| PASS | ESP32-S3 produces a real XTENSA ELF, byte-identical to the full pack | 8480188 B · `103d002cd4ae522a7bb967cd3676d1d1298243b4e655f7d673b7cf3f3cd19960` · machine 94<br>merged 4194304 B · `0f9565299e09d515e25070e6948702d9ff84f4896ac55d501561e3b863deec4a` · app.bin `505140b6c6bf43ae502311503f99f5ef19ab697fb995cf99f530d94876b3d21b`, 4081 ms worker / 4892 ms wall |
| PASS | ESP32-S3 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-S3 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-S3 0xE9 app image + merged.bin produced (bootloader @0x0) | 4194304 B merged sha 0f9565299e09d515… · 0x0 19984 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 334256 B |
| PASS | ESP32-C6 produces a real RISC-V ELF, byte-identical to the full pack | 11145936 B · `03815df752ac3069cde1beeaf1bbf9940425b9cba830ba591e9c4fb96d13588b` · machine 243<br>merged 4194304 B · `86f7da02e06a5bf101e63930a1dcad2ea4eb7e21d84cc18f1b26a10fb055e377` · app.bin `0f3510b530eb2641cdf3980920019ef371683f8941319ea6807b57d6abc788a6`, 4155 ms worker / 4877 ms wall |
| PASS | ESP32-C6 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-C6 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-C6 0xE9 app image + merged.bin produced (bootloader @0x0) | 4194304 B merged sha 86f7da02e06a5bf1… · 0x0 20976 B, 0x8000 3072 B, 0xe000 8192 B, 0x10000 320128 B |
| PASS | ESP32-H2 produces a real RISC-V ELF (pruned pack; no full-pack byte-identity recorded yet) | 11287624 B · `af6cac91ac780c81bb998d58309a3c705c9d72cfd8040841da297f40f2a50a5e` · machine 243, 2528 ms worker / 3123 ms wall |
| PASS | ESP32-H2 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-H2 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-H2 is honest ELF-only (no harvested image/merge path for this chip yet) | merged=none · Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. No board-specific lld overlay was built; a link failure is reported with exact stderr, never hidden. · no harvested image/merge path for esp32:esp32:esp32h2; firmware ELF only (no flash image fabricated) |
| PASS | ESP32-H2 packed library ArduinoJson builds a real RISC-V ELF | 13525740 B · `389ee380228c7828d6c5cc3c34fc4d3e8561f5e6e712d5d485be6cad76823508` · machine 243, 15829 ms worker / 16794 ms wall · mounted=true · libpack requests=http://127.0.0.1:35895/packs/main/dist/packs/libs/esp32/esp32-esp32-esp32h2/ArduinoJson/7.4.3/eb63ca2bdd19/pack.tar.gz |
| PASS | ESP32-P4 produces a real RISC-V ELF (pruned pack; no full-pack byte-identity recorded yet) | 12383092 B · `853f22a5a53cf6fd50f5244d157e499915df571f3c08646ea9e16ef31976b9ba` · machine 243, 2565 ms worker / 3398 ms wall |
| PASS | ESP32-P4 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-P4 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-P4 is honest ELF-only (no harvested image/merge path for this chip yet) | merged=none · Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. No board-specific lld overlay was built; a link failure is reported with exact stderr, never hidden. · no harvested image/merge path for esp32:esp32:esp32p4; firmware ELF only (no flash image fabricated) |
| PASS | ESP32-P4 packed library ArduinoJson builds a real RISC-V ELF | 13029392 B · `e231b1ebd8dcfa39336baa2f0db5b984e1d99933723fcea559e21530688184a4` · machine 243, 3352 ms worker / 4196 ms wall · mounted=true · libpack requests=http://127.0.0.1:35895/packs/main/dist/packs/libs/esp32/esp32-esp32-esp32p4/ArduinoJson/7.4.3/ecc4a5f6f5e3/pack.tar.gz |
| PASS | ESP32-C5 produces a real RISC-V ELF (pruned pack; no full-pack byte-identity recorded yet) | 13886416 B · `fb6627b34638d88d6abc61003a8dacc098fa45bbfbae72fddf3b29cdec3351f9` · machine 243, 2582 ms worker / 3202 ms wall |
| PASS | ESP32-C5 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-C5 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-C5 is honest ELF-only (no harvested image/merge path for this chip yet) | merged=none · Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. No board-specific lld overlay was built; a link failure is reported with exact stderr, never hidden. · no harvested image/merge path for esp32:esp32:esp32c5; firmware ELF only (no flash image fabricated) |
| PASS | ESP32-C5 packed library ArduinoJson builds a real RISC-V ELF | 14300336 B · `6a80ffb5b6caabb02281412eb59377de987e11553f72021355bd109524bd83fc` · machine 243, 3171 ms worker / 3638 ms wall · mounted=true · libpack requests=http://127.0.0.1:35895/packs/main/dist/packs/libs/esp32/esp32-esp32-esp32c5/ArduinoJson/7.4.3/dab77c7e74fe/pack.tar.gz |
| PASS | ESP32-S31 produces a real RISC-V ELF (pruned pack; no full-pack byte-identity recorded yet) | 19271516 B · `d48151c34cf81d862c6fa98dde1343a1896d9f2423cc289a5e518370352a022d` · machine 243, 2998 ms worker / 3684 ms wall |
| PASS | ESP32-S31 reused the cached clang.wasm module | 1 wasm request(s) |
| PASS | ESP32-S31 loaded its pruned core pack once, no full pack, no fallback | pruned=1 full=0 fallback=false |
| PASS | ESP32-S31 is honest ELF-only (no harvested image/merge path for this chip yet) | merged=none · Real immutable CI core pack from main dist/packs; compile artifact only — no engine run, no L2, no ready claim. No board-specific lld overlay was built; a link failure is reported with exact stderr, never hidden. · no harvested image/merge path for esp32:esp32:esp32s31; firmware ELF only (no flash image fabricated) |
| PASS | ESP32-S31 packed library ArduinoJson builds a real RISC-V ELF | 19626988 B · `9f93bc4a7780cd1839f2579216961b37c854d5c11b0d880ea28c2b07f071d8a8` · machine 243, 3418 ms worker / 4344 ms wall · mounted=true · libpack requests=http://127.0.0.1:35895/packs/main/dist/packs/libs/esp32/esp32-esp32-esp32s31/ArduinoJson/7.4.3/c922a3726d0b/pack.tar.gz |
| PASS | failed ESP32 build shows exact clang stderr and drops the ELF |  |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **49/49 passed, 0 failed**.
Console errors: 0; page errors: 0.
clang.wasm network requests: 1 (1 cold, 0 warm/edit/C3/S3/C6/H2/P4/C5/S31/lib).
Pack requests: 36.

## Packaging parity

The browser now ports `packs/esp-image.mjs` and `packs/esp-merge.mjs` to plain JS: 0xE9 header,
segment merge/checksum, ELF SHA256 patched at 0xb0, append digest, and the 4 MB merged image with
`[bootloader][partitions@0x8000][boot_app0@0xe000][app@0x10000]` (classic bootloader @0x1000,
C3 @0x0). The blobs come from the hash-verified core pack itself. Byte-identical parity with the
native arduino-cli golden artifacts has **not** been asserted here — that is the exact remaining
verification step, together with an engine/L2 serial trace; neither is claimed.
