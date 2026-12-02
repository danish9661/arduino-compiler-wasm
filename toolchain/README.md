# clang.wasm toolchain — build recipe (plan.md §5.1)

Status: **script, Dockerfile and CI workflow written; both patches present and
dry-run verified; full build NOT run locally** (CI-only, multi-hour / multi-GB).
`--help`, `--dry-run`, the honest `--check` failures and the patch-hash negative
test were verified locally on 2026-11-27. The real build refuses to run unless
both patch files exist and their sha256 values match.

**Local disk constraint (measured):** `df -h` shows only **4.1 GB free on `/home`**
and **5.1 GB free on `/tmp`**. An LLVM source tree + two CMake build trees need
tens of GB, so do **not** start a real build here. The CI workflow is the real
build path.

## Bootstrap vendoring (2026-12-02)

The original Pages mirror was deleted with the old repository, so the two
pinned reference files are now vendored at
`toolchain/clang-v3/{clang.wasm,include.tgz}`. They are unmodified third-party
artifacts under their upstream licenses; see `THIRD_PARTY_NOTICES.md` and the
license files in this directory. The vendored copy exists **only** to bootstrap
a fresh repository: the Pages workflow copies it, verifies the pinned
size/sha256, and publishes it to `urlBase`. Runtime and deploy still read the
Pages mirror, so the vendored copy is not a second source of truth.
`toolchain/fetch-reference.mjs` prefers the vendored bytes for local setup and
falls back to the mirror. The directory is excluded from the npm package via
`package.json` `files` (`!toolchain/clang-v3/`).

## Files

| File | Purpose |
|---|---|
| `toolchain/build-wasm-clang.sh` | Idempotent, fail-loud build: clone → wasi-sdk → 2 patches → 2-stage CMake → package → sha256; `--check` runs acceptance |
| `toolchain/check.mjs` | Named acceptance checks over the published `$OUT`, run under Node's WASI preview1 host |
| `toolchain/Dockerfile` | Ubuntu 24.04 reproducer with cmake/ninja/clang/wasi-sdk/brotli prerequisites |
| `.github/workflows/toolchain.yml` | CI: pinned LLVM checkout, wasi-sdk sha check, both patches, build, 9/9 acceptance, brotli, artifact upload |
| `toolchain/prune-bundle.mjs` | Prune `include.tgz` to M0-derived + builtin headers; stable bytes, report, digest refresh |
| `toolchain/header-allowlist.txt` | Checked-in fallback of 126 M0-harvested header basenames for CI / main lane |
| `toolchain/test-prune-bundle.mjs` | Synthetic-bundle tests: keep/remove, idempotence, hard error on missing required header |
| `toolchain/test-verify-published.mjs` | Synthetic dist tests: consistent set passes; tampered/partial/brotli-mismatch fails |
| `patches/llvm-wasi-portability.patch` | YoWASP WASI portability diff — hash verified by the script |
| `patches/llvm-wasi-close-errno.patch` | Locally derived stale-errno fix — hash verified by the script, dry-run against the pinned tag |
| `patches/llvm-wasi-close-errno.patch.TODO` | Provenance/audit note for the derived patch (no longer a blocker) |

## Patch provenance (exact URL + sha256)

| # | File | Source URL | Bytes | sha256 |
|---|---|---|---:|---|
| 1 | `patches/llvm-wasi-portability.patch` | https://github.com/YoWASP/llvm-project/commit/69bd8547e9cc1268ca41339c98b2b17d13d69be3.patch | 25446 | `7e8382ae0804331bf9aea848df0da6282c407498a6461feb1f005422f0d0c0bb` |
| 2 | `patches/llvm-wasi-close-errno.patch` | **derived locally** from patch #1's WASI branch + the documented stale-errno failure; upstream source URL unretrievable (see provenance note) | 491 | `a32be01312ca94ca48c52cbb97e68dabf116e1c94586c89c24eca9568062b256` |

Patch #1 is YoWASP's *Conditionalize use of POSIX features missing on WASI/WebAssembly*
(whitequark, 2024-05-19), commit `69bd8547e9cc1268ca41339c98b2b17d13d69be3`.
The script verifies both sha256 values before applying them, in order, and
aborts if either file is missing or changed.

### Patch #2 derivation and verification (2026-11-27)

Patch #1 introduces this WASI branch in `llvm/lib/Support/Unix/Process.inc`:

```cpp
std::error_code Process::SafelyCloseFileDescriptor(int FD) {
#if defined(__wasi__)
  ::close(FD);
  return errnoAsErrorCode();
#else
```

WASI `close()` does not reset `errno` on success, so a stale errno makes
`errnoAsErrorCode()` report a clean write as `IO failure on output stream`.
Our one-hunk fix inserts `errno = 0;` at the top of that branch. The upstream
source patch could not be retrieved (YoWASP/Codeberg commit history,
`llvm/llvm-project`, `msorvig/*` and GitHub repo search all checked), so **no
upstream author/URL is claimed** for this diff; full details are in
`patches/llvm-wasi-close-errno.patch.TODO`.

Verified honestly against the pinned tag (`esp-22.1.4_20260825`):

| Step | Result |
|---|---|
| Fetch raw `llvm/lib/Support/Unix/Process.inc` | sha256 `e02af6f2a8bd8e638eacdb66c126ea594bd4621cfdd3c9a8778cfae6177684c9` |
| `patch -p1 --dry-run` with patch #1 (Process.inc hunk) | Hunk #3 succeeded at 250, offset −7 |
| `patch -p1 --dry-run` with patch #2 **after** patch #1 | Hunk #1 succeeded at 260, offset −5, fuzz 2 |
| Clean throwaway git repo: `git apply --check` + `git apply` for both | exit 0 for both, no fuzz required |
| Final source inspected | `#if defined(__wasi__)` → `errno = 0;` → `::close(FD)` → `errnoAsErrorCode()` |

This is a **build-input verification**, not a claim that LLVM was rebuilt or
that L2 behaviour was measured. The browser-side model of the same bug is in
`eval/wasi-host/test-errno.mjs`.

### Negative test — patch pinning fails loudly (2026-11-27)

Copied `build-wasm-clang.sh` and both patches to `/tmp/opencode/patch-negative`,
flipped one byte in patch #2 (offset 365, `errno = 0;` → `erroX = 0;`), and ran
the script's real verification path. Exact output:

```
corrupted byte at offset 365
315ff6b0bc857bf308bbc61b06bc4b2594b4842c86a000dc61915c21288a9abf  patches/llvm-wasi-close-errno.patch
7e8382ae0804331bf9aea848df0da6282c407498a6461feb1f005422f0d0c0bb  patches/llvm-wasi-portability.patch
=== run verification path ===
EXIT=1
ERROR: patch #2 sha256 mismatch: got 315ff6b0bc857bf308bbc61b06bc4b2594b4842c86a000dc61915c21288a9abf, expected a32be01312ca94ca48c52cbb97e68dabf116e1c94586c89c24eca9568062b256 (/tmp/opencode/patch-negative/patches/llvm-wasi-close-errno.patch.TODO)
```

No build was attempted. The real patches in this worktree were not modified.
The CI workflow repeats this check with `sha256sum -c -` for both patches before
any LLVM work starts.

## Build commands

```sh
# local sanity (no network, no build) — both patches hash-verified
bash toolchain/build-wasm-clang.sh --help
bash toolchain/build-wasm-clang.sh --dry-run

# plan.md §5.1 acceptance — fails loudly while artifacts are absent
bash toolchain/build-wasm-clang.sh --check

# CI (hours): pin all inputs, then build
export WASI_SDK_SHA256=<sha256 of wasi-sdk-34.0-x86_64-linux.tar.gz>
bash toolchain/build-wasm-clang.sh --jobs 8
# outputs: dist/toolchain/clang-v1/{clang.wasm,ld.lld.wasm,llvm-objcopy.wasm,
#   clang.wasm.br,ld.lld.wasm.br,llvm-objcopy.wasm.br,
#   bundle.json,include.tgz,sha256}

# optional plan §10 header prune (run after a build, before publishing)
node toolchain/prune-bundle.mjs --bundle dist/toolchain/clang-v1/bundle.json \
  --report dist/toolchain/clang-v1/prune-report.json
# inspect first with --dry-run; --allowlist <file> overrides the derived list

# static-origin verification of a published directory (no LLVM build needed)
node toolchain/check.mjs --verify-published dist/toolchain/clang-v1

# unit tests (synthetic bundles / synthetic published dirs, no real wasm)
node --test toolchain/test-prune-bundle.mjs toolchain/test-verify-published.mjs

# or, in Docker:
docker build -t wasm-compiler-toolchain toolchain/
docker run --rm wasm-compiler-toolchain --dry-run
docker run --rm -v "$PWD/dist:/out" -v toolchain-work:/work \
  -e WASI_SDK_SHA256="$WASI_SDK_SHA256" wasm-compiler-toolchain
```

Idempotency: `sha256sum -c sha256` over the output makes an unchanged re-run a
no-op; `--force` rebuilds. Per-phase stamps under `$WORK/stamps` prevent
re-cloning, re-extracting, re-patching and re-configuring. Any failed check
(`command -v`, patch hash, git tag mismatch, cmake configure, build, objcopy,
package) aborts with a non-zero status.

## Pinned inputs

| Input | Value |
|---|---|
| LLVM | `espressif/llvm-project` tag `esp-22.1.4_20260825` (Xtensa lld) |
| WASI SDK | `wasi-sdk-34.0-x86_64-linux.tar.gz`, target `wasm32-wasip1` |
| CMake | `-DLLVM_TARGETS_TO_BUILD='RISCV;AVR;ARM'`, `-DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD=Xtensa` |
| Projects | `clang;lld`; tools `clang`, `ld.lld`, `llvm-objcopy` |
| Threads | `LLVM_ENABLE_THREADS=OFF` (WASI host has no pthreads) |
| Link | runtime calls `ld.lld` directly — no clang driver / no `fork`/`exec` |

Two-stage CMake is required: stage 1 builds host `llvm-tblgen`/`clang-tblgen`,
stage 2 cross-compiles the tools to `wasm32-wasip1` with the wasi-sdk clang and
uses those tablegen binaries via `LLVM_TABLEGEN` / `CLANG_TABLEGEN`.

## Pruning the header bundle (plan §10)

`toolchain/prune-bundle.mjs` reads `include.tgz` from a bundle, keeps only
headers on the allowlist, and writes stable-byte output so a second run removes
zero files and produces the identical archive. The default allowlist is derived
from the **M0 harvested dependency files** in this worktree
(`eval/m0/stm32/build/reference/**/*.d`, which name the headers the real STM32
canary actually opened) plus a conservative builtin set (`stdint.h`,
`stddef.h`, `algorithm`, `type_traits`, …). Because the main lane does not carry
those build artifacts, the same harvested basenames are checked in as
`toolchain/header-allowlist.txt` (126 headers) and used as the fallback; CI
passes that fixture explicitly. Any header can also be injected with a repeated
`--allow-header NAME`, which is always merged into the derived/fixture list —
the unit test uses `--allow-header Arduino.h` so it passes in both worktree and
main lane without uncollected artifacts. Missing required headers are a hard
error — no silently broken toolchain. The command rewrites `bundle.json`
(`pruned: true` + a `prune` summary), emits `prune-report.json` with every
removed path and byte count, and regenerates `sha256` so the published set
stays consistent. `--dry-run` prints the report without writing.

Tests: `toolchain/test-prune-bundle.mjs` uses a synthetic `include.tgz` and
asserts that required/M0 headers survive, unrelated headers are removed, the
second run is idempotent, and a missing `stdint.h` aborts. All 2 tests pass.

## Published-bundle verification

`node toolchain/check.mjs --verify-published <dir>` is a fast static-origin
check that needs no WASI runtime: all nine published files exist and are
non-empty, every digest in `sha256` matches, and each `.br` decompresses to
byte-identical wasm. On success it prints JSON static-hosting metadata:
`Content-Type: application/wasm`, `Content-Length`, `Content-Encoding: br` for
compressed files, and `Cache-Control: public, max-age=31536000, immutable`.
`toolchain/test-verify-published.mjs` covers a consistent synthetic dist plus
tampered sha256, a missing `.br`, and a `.br` that decompresses to different
bytes with a matching sha256. All 4 tests pass.

In CI (`.github/workflows/toolchain.yml`) the verifier runs **after** pruning,
with its JSON written to `dist/toolchain/clang-v1/static-hosting.json`; the job
fails if either the prune step or the verifier fails. `prune-report.json`,
`static-hosting.json`, the pruned `bundle.json`/`include.tgz` and the regenerated
`sha256` are all uploaded as the `clang-v1` artifact.

## Cold-path sequence (design order — not benchmarked)

The intended browser cold path is, in order:

1. fetch the **brotli-compressed** toolchain (`Content-Encoding: br`,
   `Content-Type: application/wasm`, exact `Content-Length`, immutable cache);
2. fetch the **pruned** `bundle.json` + `include.tgz`;
3. `WebAssembly.compileStreaming` the wasm module(s) once, with a fresh
   instance per tool run (a trap must not poison the next run);
4. populate the in-memory WASI FS from the cached packs (§6.1);
5. cache toolchain, core pack, library packs and per-source objects by the keys
   in plan §6.5; an edit + Run reuses the object cache and re-links.

No timing or speedup number is claimed here: plan §10's table is a target, and
there is no benchmark in this worktree. A report from `eval/bench-first-run.mjs`
is required before any performance statement ships.

## Local vs CI boundary

| Verified locally (no LLVM build) | Only CI can produce |
|---|---|
| Patch #1 fetched from GitHub, sha256 `7e8382ae…` | `clang.wasm`, `ld.lld.wasm`, `llvm-objcopy.wasm` built for `wasm32-wasip1` |
| Patch #2 derived + both `patch --dry-run` and `git apply --check` against tag `esp-22.1.4_20260825` | published `bundle.json`, `include.tgz`, `.br` files and `sha256` |
| `--help` (exit 0), `--dry-run` (exit 0, prints full plan) | **9/9** plan §5.1 acceptance passes |
| `--check` with no artifacts: exit **1**, `0/9 passed; 9 FAILED`, all named | brotli-compressed toolchain served with `Content-Encoding: br` |
| Negative patch-pin test: named hash error, exit 1 | a toolchain version that can be published/cached by the browser |
| WASI host tests: `node --test eval/wasi-host/*.mjs` → **5/5 pass** | any L2 execution evidence (none is claimed here) |
| Prune + published-verifier tests: `node --test toolchain/test-*.mjs` → **6/6 pass** | a real pruned bundle from an actual CI build |

CI is `.github/workflows/toolchain.yml`: self-hosted `wasm-toolchain` runner,
**≥80 GiB free disk**, **≥16 GiB RAM**, 360-minute timeout, pinned LLVM
tag and wasi-sdk sha256, `git apply` of both patches in order, ninja build,
`--check` piped through `grep '9/9 acceptance checks passed'`, brotli artifacts,
`sha256sum -c`, and `actions/upload-artifact@v4` (`if-no-files-found: error`).
Nothing in this workflow depends on the low-disk local machine.

wasi-sdk pin (from the release API digest, not memory):
`wasi-sdk-34.0-x86_64-linux.tar.gz`, 192,383,077 B,
sha256 `b761e3a0721dbae9c09a0059e5fdb2bf917d1b4a8a7b430fb3b5aafb0984b2c4`.

## `--check` — plan.md §5.1 acceptance

`bash toolchain/build-wasm-clang.sh --check` calls `toolchain/check.mjs` and
prints one named `PASS`/`FAIL` line per check, exiting non-zero if **any** fails.
It never substitutes a fake pass: a missing artifact is reported as a named
failure, not skipped. The checks are:

| Check name | What it proves |
|---|---|
| `artifacts-present` | all nine published files exist (`clang.wasm`, `ld.lld.wasm`, `llvm-objcopy.wasm`, their three `.br` files, `bundle.json`, `include.tgz`, `sha256`) |
| `published-sha256` | `sha256sum -c sha256` passes in `$OUT` |
| `clang-wasi-version` | `clang.wasm --version` runs under a WASI preview1 host and prints `clang version` |
| `compile-avr`, `compile-thumbv6m`, `compile-riscv32`, `compile-xtensa` | `clang.wasm -c` compiles the same 3-line C file for each backend with a non-empty object |
| `objcopy-binary` (per target) | `llvm-objcopy.wasm -O binary` produces a non-empty `.bin` |
| `lld-link` (per target) | `ld.lld.wasm --gc-sections -o …` produces a valid ELF magic file |

The runner uses Node's built-in `node:wasi` preview1 host with `/check`
preopened to a scratch dir under `$WORK`; it is a check harness, not the browser
host. The browser host prototype is `eval/wasi-host/wasi.mjs`.

Verified locally **without artifacts** (2026-11-27): `--check` exits 1 with
`0/9 acceptance checks passed; 9 FAILED`, naming each absent artifact. That is
the expected honest result here; a green run requires the real CI build first.

## Tooling survey notes

- **`@bjorn3/browser_wasi_shim` is a reference only.** It is a useful, small
  preview-1 shim (`PreopenDirectory`, `File`, fd 0/1/2, clocks) that we studied
  for import semantics, and it can exercise `@yowasp/clang` during WASI-host
  development. It implements only a subset of preview1 (notably missing some
  `fd_fdstat_get` / stale-errno behaviour and no compile-tool-specific glue),
  so `eval/wasi-host/wasi.mjs` is our own implementation with the fd table,
  preopens and the **errno-reset-on-close** rule that patch #2 requires. See
  `eval/wasi-host/README.md` for the exact implemented/ENOSYS import table.
- **`@yowasp/clang` cannot replace this toolchain.** It ships a real clang/lld
  in wasm, but it is built to *target* `wasm32` (its own README's examples
  produce wasip1 modules); it does not carry the AVR, ARM/Thumb or Xtensa
  backends we must emit. We need AVR (`-mmcu=…`), `thumbv6m`/`thumbv7em`
  (STM32/Pico), RISC-V and Xtensa lld from Espressif's fork, all in one
  toolchain version. Its `runClang()` also paraphrases `clang -###` because
  WASI cannot spawn subprocesses, which is exactly why our runtime uses direct
  `ld.lld` invocations (plan §6.2). YoWASP remains valuable as prior art for
  the WASI portability patch and the WASI shim, nothing more (plan §16).

## Expected artifacts (not yet produced)

| Artifact | Expected size | Hash |
|---|---:|---|
| `clang.wasm` | ~75–85 MB; plan §16 reference measured **80,735,841 B** | written to `sha256` by the build |
| `ld.lld.wasm` | a few MB | written to `sha256` |
| `llvm-objcopy.wasm` | ~1–3 MB | written to `sha256` |
| `clang.wasm.br` (~15–20 MB expected), `ld.lld.wasm.br`, `llvm-objcopy.wasm.br` | brotli quality 11, generated by the build script so the hash covers the served bytes | written to `sha256` |
| `include.tgz` | a few MB (pruned headers) | written to `sha256` |
| `bundle.json` | < 4 KB | written to `sha256` |

Plan §5.1 targets a single `clang.wasm` module. This recipe emits one module per
tool and points `bundle.json` at all three; the runtime's WASI host must treat
the three modules as one toolchain version. Consolidating them into one wasm
module (multi-entry `wasm-ld -r` / `wasm-tools` step) is an **M1 decision** left
open — no bundler tool is pinned here, so none is invented.

## lld-version decision (AVR vs Xtensa)

- **AVR needs lld ≥ 22.** Measured M0 evidence: lld **22.1.2**, **22.1.8** and
  **23.1.1** all linked the AVR wide canary; only lld **19** failed. An earlier
  note claiming "lld ≥ 23" here was wrong and has been corrected.
- Espressif's `esp-22.1.4_20260825` fork is still **required** for the Xtensa lld
  backend; its lld is **22.1.4**, which is above the measured AVR threshold and
  should work. It **must be verified by CI acceptance** (`compile-avr` +
  `link-avr` in `--check`) before any AVR claim is made — do not substitute a
  different lld for the Xtensa build, since that would lose Xtensa support.
- This toolchain serves stm32/rp2040/esp32 today. AVR cells stay unchanged until
  the CI gate actually passes on this artifact; no second `clang-v2` flavor is
  pinned on the basis of the old ≥23 assumption. This matches plan §8/§5.1 and
  risk R1/R5.

## Prototype runtime modules

`src/compile/` in this worktree contains **PROTOTYPE** TypeScript contracts
(`plan.ts`, `worker.ts`, `client.ts`, `wasi.ts`, `toolchain.ts`, `cache.ts`) for
the eventual frontend lane. The real frontend repo is absent here; nothing is
wired into the app, no toolchain runs and no build/execution claim is made.
`node --experimental-strip-types --test src/compile/test-plan.mjs` verifies only
placeholder substitution and `flagsHash` refusal (5/5 pass locally).

## Reference toolchain validation (NOT our artifact)

On 2026-11-28 we validated **our WASI host prototype** against an externally
supplied, hash-verified **upstream clang-v3 reference build** at
`/tmp/opencode/reference-toolchain`. It was read in place only — never copied
into this repo, `dist/`, or any artifact. It is **not** built by our CI and
cannot be used as evidence that our toolchain build succeeded.

| File | Bytes | sha256 (verified before use) |
|---|---:|---|
| `clang.wasm` | 80,735,841 | `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5` |
| `include.tgz` | 1,111,224 | `0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d` |

`bundle.json` was removed from the reference set on 2026-12-02: its headers
duplicate `include.tgz` and its `/firmware` payload had no license grant. The
two remaining files are fetched from the mirror in `reference-cache.json`.

Command: `node --test eval/wasi-host/test-real-clang.mjs`
(result file: `eval/wasi-host/real-clang.json`).

- **Passed:** all three hashes verified; the 80.7 MB module instantiates with
  our imports (`missing: []` — all 30 required preview1 imports are bound);
  VFS mounting, preopens and `argv[0]` dispatch work.
- **Control experiment:** `node --test eval/wasi-host/test-node-wasi-control.mjs`
  ran the same artifact under Node's built-in `node:wasi`. `clang --version`
  worked there. Diffing traces exposed the real difference: our `ERRNO` table
  was off — `BADF` 9 instead of the authoritative **8**, and std-stream
  `fd_seek` 73 instead of **`NOTCAPABLE` 76** (`wasi-libc` `wasi/wasip1.h`).
  We also fixed i64 import signatures (one BigInt, not two i32s) and
  `fd_close` persistence. After the fixes, `clang --version` works through
  **our** host too: `clang version 22.1.4 (espressif/llvm-project 3f19539…)`,
  `Target: riscv32-unknown-unknown-elf`.
- **Compile evidence:** the `node:wasi` control compiled all four 3-line C
  targets and linked each with direct `ld.lld` → ELF magic `7f454c46`.
  Object sizes: avr 672 B (`be14cb79ea42…`), thumbv6m 780 B
  (`b364e2916112…`), riscv32 668 B (`47016c0f6425…`), xtensa 512 B
  (`7ba3cbb1c226…`); see `node-wasi-control.json`. `llvm-objcopy -O binary`
  produced 0-byte `.bin` files (no `PT_LOAD` without a target linker script).
  Through **our** host the four compiles now produce byte-identical objects
  (same sha256) and all four link with direct `ld.lld` (`7f454c46`) —
  `real-clang.json` verdict `host-validation-pass`. The 50-byte bug was a
  `fd_write` truncation on in-bounds overwrite; fixed with POSIX write
  semantics and a 70 KB vectored-write/seek/close regression (WASI 7/7).
- **Host-only claim:** this validates **our WASI host**, not our `clang.wasm`
  build. 9/9 plan §5.1 acceptance for **OUR** `clang-v1` is still pending CI;
  locally `--check` reports `0/9`. No L2 execution was measured.

The final import table, traces and both reports are in
`eval/wasi-host/README.md`.

## Open issues

1. Patch #2 is locally derived, not from an upstream commit: if the upstream patch
   surfaces later, diff it against ours and re-pin the hash before publishing.
2. `WASI_SDK_SHA256` not pinned locally; CI must set it (the script records the
   observed hash in `$WORK/stamps/wasi-sdk` and `bundle.json` otherwise).
3. Exact CMake flags for the 22.1.4 Espressif tree cannot be validated without
   running the build; verify `clang --version` under WASI prints
   `Target: wasm32-unknown-wasip1` and that a 3-line freestanding C file
   compiles and `ld.lld` links it (plan §5.1 acceptance) in CI.
