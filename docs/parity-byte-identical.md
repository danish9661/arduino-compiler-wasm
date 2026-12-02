# Byte-identity investigation — browser clang.wasm/lld vs arduino-cli GCC

Scope: **compile-artifact evidence only**. No L3, no `ready`, no main/web/upstream edits, no
commits. All hashes below are sha256 of bytes built/read in this worktree on 2026-11-29.
Existing L2 pass evidence was preserved (see Tests). Worktree:
`/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi`.

## Bottom line

| Question | Verdict |
|---|---|
| Can arduino-cli drive the **same pinned** clang/lld and emit the GCC artifact? | **No.** The pinned toolchain is a WASI module; a native shim runs it, but arduino-cli's recipes do not supply the target/sysroot/include roots, and even a successful clang/lld build is the browser artifact, not the GCC one. |
| Can the reference be built through the **same wasm host** with the exact `plan.json` argv/objects? | **Yes, for the clang side**: the local WASI replay reproduces the browser ELF **and** UF2 byte-for-byte. That proves the host/plan path is real and deterministic. It does **not** make the GCC artifact match. |
| Can browser-built firmware be byte-identical to arduino-cli GCC firmware? | **No, with the current toolchains.** Measured: different object code, different linker layout, different DWARF producers. No build-id note explains it (neither ELF has one). |

## Real artifact hashes

| Build | Board | ELF sha256 | ELF bytes | UF2 sha256 | UF2 bytes |
|---|---|---|---:|---|---:|
| arduino-cli 1.5.1 GCC, core 6.0.0 | `rpipico` | `c1908394805382f3470e8e0db858d477f8b2634ab1f94199a9f520841b1963a0` | 1,254,132 | `0346c8c81b452d8e9e02851050c2d83fdc293a81fa08fa3502910f311dd57156` | 142,336 |
| browser clang 22.1.4 + lld 22.1.4 | `rpipico` | `f2489eb1f9d2fa2e4551f101d0d4a82d7848a5a86109f36939a69306436a339c` | 2,457,876 | `ed93f20c68dfdfaecc39c872666605565c325ae39c9bed49aeabf627cf371da7` | 141,824 |
| local WASI replay of the browser plan | `rpipico` | `f2489eb1f9d2fa2e4551f101d0d4a82d7848a5a86109f36939a69306436a339c` | 2,457,876 | `ed93f20c68dfdfaecc39c872666605565c325ae39c9bed49aeabf627cf371da7` | 141,824 |
| arduino-cli 1.5.1 GCC, core 6.0.0 | `rpipico2` | `3e026d80d491f1c50c5fe6ca5a2bb08eb4728f35a214c458f95a5e1bc7b069c0` | 1,253,952 | `4388427c5c8f31b6131b0ab73fb6617a9e4de982ba7c8ef4832bb99ad3ba6914` | 140,800 |
| browser clang 22.1.4 + lld 22.1.4 | `rpipico2` | `c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641` | 2,374,608 | `bc1492d667fe6b8176d1b33e7b0976a14c18bee91fef7ed3bcb1ab24cbcca87f` | 141,312 |
| local WASI replay of the browser plan | `rpipico2` | `c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641` | 2,374,608 | `bc1492d667fe6b8176d1b33e7b0976a14c18bee91fef7ed3bcb1ab24cbcca87f` | 141,312 |

The GCC **UF2 is deterministic** across two builds (`4388427c…` both times). The GCC **ELF is
not** path-independent: a second build in `build-rpipico2-repeat` produced ELF
`56d1bc7c9cfe1353d832cd5035815263f0605b909f7598ed3681824a029fb4ec` (same UF2). Debug paths
are embedded in DWARF, so cross-directory ELF byte identity is not achievable without
normalising those paths on both sides.

## Route 2 — exact same wasm host/plan replay (successful, not a GCC match)

`eval/parity/reproduce-browser.mjs` replays the browser build locally using:

- hash-pinned `clang.wasm` `7546c54c…` (80,735,841 B) and `include.tgz` `0298d7c9…` (`bundle.json` is not part of the reference set);
- the same two hash-pinned CI core packs and `plan.json` (`flagsHash b29d7277…` for pico2);
- the same `web/wasi.js` imports/host and the same `web/preprocess.js` output;
- the exact expanded `plan.steps[].argv` and the same JS UF2 packager call.

Result: **both** boards replay to the recorded browser ELF and UF2 hashes exactly. Two honest
probes were kept as evidence:
- using tab name `sketch.ino` instead of the editor's `main.ino` changes `.debug_line_str` by 2 bytes and the ELF hash (UF2 unchanged): `eval/parity/out/replay-pico2-sketchtab-probe.json`;
- prepending `/link/boot2.bin` instead of the browser's actual lookup (`/boot2.bin`, `/lnk/boot2.bin` — both absent) changes the pico UF2: `eval/parity/out/replay-pico-boot2-probe.json`.

Neither probe was relabelled as a match.

## Route 1 — arduino-cli with the same pinned clang/lld (blocked)

`eval/parity/shims/pinned-tool.mjs` really executes the hash-pinned `clang.wasm` through Node's
preview-1 host with `/` preopened; `clang --version` prints **clang 22.1.4 (espressif fork)**.
arduino-cli was then pointed at that shim via `--build-property compiler.path/cmd/flags`.
Real failures (logs in `eval/parity/out/`, hashes in `route1.json`):

1. `fork/exec …/pqt-gcc/.../bin/<shim>: no such file or directory` — `compiler.path` is prepended.
2. `clang: error: invalid arch name 'armv8-m.main+fp+dsp'` and `unsupported option '-mfloat-abi=' for target 'riscv32-unknown-elf'` — CLI recipe omitted `--target=thumbv8m-none-eabi`; the pinned clang defaults to riscv32.
3. `/usr/include/gnu/stubs.h:7:11: fatal error: 'gnu/stubs-32.h' file not found` — host glibc headers leak when the GCC sysroot is not passed.
4. `…/ArduinoCore-API/api/IPAddress.h:26:10: fatal error: 'lwip/init.h' file not found` — CLI's library-detection `-E -CC` step has no `-iprefix`/response-file include roots; the rewarmed shim argv log confirms only two invocations, both preprocesses with no `@file` and no `-iprefix`.

Even if those were fixed, this route cannot reach the **GCC** hash: the same clang/lld path produces
the browser artifact (route 2), not `3e026d80…` / `4388427c…`. A native clang 21 is also not a
substitute: the browser ELF's `.comment` says clang 22.1.4 + LLD 22.1.4, GCC says `GCC: (GNU) 16.1.0`.

## Why the bytes differ (measured decomposition, `rpipico2`)

All inputs below are real bytes produced in this worktree; see `eval/parity/out/parity-proof.json`.

| Stage | Input | sha256 | Bytes |
|---|---|---|---:|
| GCC object | exact arduino-cli `compile_commands.json` argv, GCC 16.1.0 | `d4c3877d0bd0102e2b5a2f5417fc076d1f991632eed051f9a8ac1f4e2f6a205a` | 44,932 |
| clang object | **same source text**, exact `plan.json` sketch argv | `bb0c45245269f1be772369cd8f48b8976638f16dd80a8786f3fd9222ad8bb0a9` | 14,868 |
| GCC object retry | same exact argv, recompiled | `d4c3877d…` (deterministic) | 44,932 |
| clang object retry | same exact argv, fresh WASI instance/FS | `bb0c4524…` (deterministic) | 14,868 |

Object byte diff: first difference at byte 32; 12,239 differing bytes in the common prefix.
Machine code differs (`.text.loop`: GCC 28 B, clang 32 B), rodata section names differ
(`.rodata.loop.str1.1` vs `.rodata.str1.1`), and DWARF volume differs sharply.

| Link | sha256 | Bytes | Equals GCC reference ELF? |
|---|---|---:|---|
| GCC object + pinned ld.lld (exact plan link argv) | `15a3fa74c59b89f4bd6ae5bee333d5ceadd0d8153bcd7446d719f0468672c40c` | 2,388,028 | no |
| clang object + pinned ld.lld (exact plan link argv) | `f94ea208e4de7859f6a118435c9ea566ed39babce8ead2cca9add7354cdbf8b0` | 2,374,688 | no (equals neither browser nor GCC ELF) |
| clang object + reference GNU ld (verbatim CLI link command, only the sketch object swapped) | `5f1007ff0ca6be5e5004354a1ca3b61c86904ef650ac9523d3b0a12b0a289652` | 1,240,376 | no |
| reference GCC ELF | `3e026d80d491f1c50c5fe6ca5a2bb08eb4728f35a214c458f95a5e1bc7b069c0` | 1,253,952 | — |
| browser ELF | `c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641` | 2,374,608 | no |

Therefore **both** the compiler and the linker independently change the hash.

Section diff, GCC ELF → browser ELF (`eval/parity/out/section-diff.json`, real sizes in bytes):

| Section | GCC | browser (lld) | Delta |
|---|---:|---:|---:|
| `.text` | 49,068 | 48,976 | −92 |
| `.rodata` | 2,560 | 2,552 | −8 |
| `.data` | 6,000 | 6,024 | +24 |
| `.bss` | 3,356 | 3,328 | −28 |
| `.debug_info` | 578,899 | 961,702 | +382,803 |
| `.debug_line` | 209,658 | 447,756 | +238,098 |
| `.debug_loclists` | 136,952 | 318,529 | +181,577 |
| `.comment` | 18 | 229 | +211 |

`.comment` text (dumped into `out/gcc.comment` / `out/clang.comment`): GCC is
`GCC: (GNU) 16.1.0`; browser additionally has `clang version 22.1.4 …` and
`Linker: LLD 22.1.4 …`. Neither ELF contains a `.note.gnu.build-id` (checked with
`llvm-readelf -n`), so build-id is **not** a cause. Relocations/layout also differ as
shown by the cross-link hashes above.

## Tests

- `node --test eval/parity/parity.test.mjs` → **8 pass / 0 fail** (pinned hashes, replay==browser
  for both boards, GCC UF2 determinism, object/linker non-equality, section diff, route-1 blockers).
- `node --test eval/picoemu/canary/l2-canary.test.mjs eval/picoemu/candidate/candidate-l2.test.mjs`
  → **7 pass / 0 fail** (existing L2 evidence intact; the accidentally modified candidate pico2
  ELF was restored from the byte-identical replay and re-verified against its recorded hash).

## Blockers / rollback

- To get GCC byte identity you would have to replace **both** producers (GCC→clang codegen and
  GNU ld→lld layout/DWARF) and normalise debug paths — i.e. change the hash-pinned browser
  toolchain, not just flags. That is outside this slice.
- Nothing here flips `ready`, changes a family gate, edits main/web/upstream, or claims L3.
- Rollback is simply deleting `docs/parity-byte-identical.md` and `eval/parity/`; no other files changed.
