# Toolchain lane — FREEZE (2026-11-28)

Maintenance only from here. The lane is frozen with the state below; new claims
require a new session and fresh evidence. No commits/pushes were made by this
lane, and `plan.md` / `agent.md` / the main folder were never edited.

## Pinned inputs and hashes

| Item | Value |
|---|---|
| LLVM | `espressif/llvm-project` tag `esp-22.1.4_20260825`, commit `3f19539fb25df04eb74664ddf9dc81574953192c` (Xtensa lld) |
| wasi-sdk | `wasi-sdk-34.0-x86_64-linux.tar.gz`, 192,383,077 B, sha256 `b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4` |
| Patch #1 | `patches/llvm-wasi-portability.patch`, YoWASP `69bd8547e9cc1268ca41339c98b2b17d13d69be3`, 25,446 B, sha256 `7e8382ae0804331bf9aea848df0da6282c407498a6461feb1f005422f0d0c0bb` |
| Patch #2 | `patches/llvm-wasi-close-errno.patch`, locally derived (upstream URL unretrievable), 491 B, sha256 `a32be01312ca94ca48c52cbb97e68dabf116e1c94586c89c24eca9568062b256` |
| Reference artifact (NOT ours) | clang-v3 `clang.wasm` 80,735,841 B sha256 `7546c54c…666e5`; `include.tgz` 1,111,224 B sha256 `0298d7c9…31c1d`. Served from our mirror: `https://danish9661.github.io/arduino-compiler-wasm/toolchain/clang-v3/` |

Both patches were dry-run applied in order against the real tag; the build
script refuses to run if either hash changes.

## 2026-12-02 — reference bundle removed, toolchain self-hosted

- The reference set is exactly `clang.wasm` + `include.tgz`. `bundle.json` is
  not fetched, mounted or published: its 286 headers duplicate `include.tgz`
  and its 25 `/firmware/**` files had no license grant.
- `toolchain/reference-cache.json` points `urlBase` at our GitHub Pages
  mirror; the Pages workflow derives its fetch list from that spec and refuses
  any `bundle.json`.
- After the old repository (and its Pages mirror) was deleted on 2026-12-02,
  the two pinned files are vendored at `toolchain/clang-v3/` as a bootstrap
  source. The workflow copies and hash-verifies them before publishing; the
  runtime still reads the Pages mirror. The npm package excludes the directory.
- Same-toolchain builds of the Uno, STM32 F1 and STM32 F411 produced identical
  ELF hashes with and without `bundle.json`.
- License and attribution files are published beside the bytes:
  `LICENSE-LLVM.txt`, `LICENSE-MIT-clang-headers.txt`,
  `LICENSE-wasi-libc.txt`, `ATTRIBUTION-clang-wasm.md`.

## CI

`.github/workflows/toolchain.yml` (10 steps, YAML validated): self-hosted
`wasm-toolchain` runner, ≥80 GiB disk, ≥16 GiB RAM, 360-min timeout; pinned
LLVM checkout and wasi-sdk; both patch hashes checked; ninja build; `--check`
gated on `9/9 acceptance checks passed`; brotli artifacts; `prune-bundle.mjs`;
`check.mjs --verify-published` emitting `static-hosting.json`;
`actions/upload-artifact@v4` with `if-no-files-found: error`.

Local disk measured 4.1 GB free on `/home` and 5.1 GB on `/tmp`, so a real
LLVM build was **never started here**. Locally `--check` is honestly `0/9`.

## Host import coverage

`eval/wasi-host/wasi.mjs` binds all **30** preview1 imports the reference
`clang.wasm` needs; `missing: []`. Final errno table follows authoritative
`wasi/wasip1.h` (BADF=8, NOENT=44, NOSYS=52, NOTCAPABLE=76, SPIPE=70). i64
imports take one BigInt. `fd_close` persists file writes and clears errno.

WASI suite: **6/6** in worktree and main-lane simulation. Toolchain suites
(prune + published verifier): **6/6**. Prototype suites: **20/20**.

## Driver blocker — fully resolved for the reference host path

- Historical `clang --version` exit 71 with empty output was traced to our
  wrong errno values (BADF 9 vs 8, std-stream seek 73 vs NOTCAPABLE 76), not
  to a missing import. The `node:wasi` control proved the artifact works with
  a full WASI host; after correcting the constants our host prints the real
  `clang version 22.1.4 (espressif/llvm-project 3f19539…)`.
- The 50-byte-object gap was traced by comparing `fd_write`/`fd_seek`/
  `fd_close` traces: our `fd_write` allocated `offset + len`, so clang's
  in-bounds 4-byte patch at offset 32 truncated a 672-byte object to 36 B
  (then 50 B). Fixed to POSIX semantics — preserve the whole existing buffer,
  extend only past EOF, persist on close. Objects from our host are now
  **byte-identical** to the `node:wasi` control (same sha256) and all four
  link with direct `ld.lld` (ELF magic `7f454c46`) in `real-clang.json`
  (`verdict: host-validation-pass`). Regression test: 70 KB vectored write +
  seek overwrite + close/reopen (WASI suite now 7/7).
- `llvm-objcopy -O binary` still emits 0-byte `.bin` files without a target
  linker script (no `PT_LOAD`). Recorded, not hidden.

## What CI must still prove

1. Build **our** `clang-v1` on the big runner; pass 9/9 plan §5.1 acceptance
   (`clang --version`, four-target compile, `ld.lld` link, non-empty objcopy,
   published sha256). Locally this is still `0/9`.
2. Re-run the pruner and published verifier on the real artifact, upload
   `prune-report.json` and `static-hosting.json`.
3. Execute the candidate ELF in the engine and obtain L1+L2 corpus evidence
   before any family `ready` flag flips. L1 alone is never enough.
4. Any real in-browser compile still needs a linker script for non-empty
   objcopy output; the `node:wasi` control validates the host design only,
   never our toolchain artifact.
