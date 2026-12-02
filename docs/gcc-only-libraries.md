# GCC-only libraries (FastLED AVR) — source-identity pack fallback

Status: **CI GCC pack built and verified, fallback implemented and tested. `ready=false`, no L2,
no runtime server, no upstream/main edit.** All artifacts live in this worktree
(`m0/lib-gcc-ext-r1`); main is read-only.

## 1. Reproduction (queue item 1)

* Installed pinned **FastLED@3.10.10** with `arduino-cli lib install` into
  `scratch/arduino-user/libraries/FastLED` (unmodified; canonical source-tree sha256
  `d064b645e7a239de7fe8fba2c9caa328f21270897fce72cd361d11458041872b`, 4872 files).
* Minimal sketch `scratch/sketch/FastLEDMin/FastLEDMin.ino` compiles natively:
  `arduino-cli compile -b arduino:avr:uno` → exit 0, 36 library objects, 3452 B firmware
  (`scratch/logs/gcc-canary.txt`).
* Ran the **same library TU**, `src/fl/build/src.cpp` (the unity TU that includes
  `hsv2rgb.cpp.hpp`, `lib8tion.cpp.hpp`, `scale8_avr.h`, …), through the hash-pinned
  **clang-v3 reference** `clang.wasm` (sha `7546c54c…`, verified at run time)
  with **our WASI host** (`eval/wasi-host/wasi.mjs`, read-only), in-page recipe
  `-cc1 -triple avr -target-cpu atmega328p -emit-obj` plus the read-only Uno core
  pack's `abiFlags`/`defines` (flagsHash `c258fcb9…`). Script:
  `packs/reproduce-gcc-only.mjs`.
* Result: **clang FAILS**, exit 1, no object produced. Exact stderr (verbatim,
  67,356 bytes, sha256 `751e02c2aafb7d56bc429793735ec7330e4ed1b9e57e460dca9b5969ad6427be`)
  is in `scratch/logs/clang-stderr.txt` and `scratch/logs/clang-reproduce.json`.
  Representative first errors:

  ```
  /project/fl/build/fl/system/fl/math/fl/math/platforms/platforms/avr/atmega/common/scale8_avr.h:237:9: error: couldn't allocate output register for constraint 'r'
  /project/fl/build/fl/system/fl/math/fl/math/platforms/platforms/avr/atmega/common/scale8_avr.h:245:9: error: couldn't allocate output register for constraint 'r'
  /project/fl/build/fl/system/fl/math/fl/math/platforms/platforms/avr/atmega/common/scale8_avr.h:254:9: error: couldn't allocate output register for constraint 'r'
  /project/fl/build/fl/system/fl/math/fl/math/platforms/avr/atmega/common/scale8_avr.h:276:9: error: couldn't allocate output register for constraint 'r'
  ... 260 errors generated.
  ```

* **GCC-only construct identified:** unmodified
  `src/platforms/avr/atmega/common/scale8_avr.h` uses GCC AVR extended-asm operand
  modifiers (`%A[i]`, `%B[scale]` for register-pair bytes) and literal register
  clobbers (`"r0", "r1"`). Clang's AVR backend cannot allocate the output registers
  for these constraints. (The same source also contains the `-fpermissive` shift
  `constexpr i32 kGamutProbeCeilingQ16 = 4 << 16;` that GCC accepts but clang
  rejects.)
* Honest harness notes (no main/upstream file was edited): the prototype WASI host
  reports inode 1 for every file and does not wander `-I` dirs, so the harness
  restores unique inodes and maps missing quoted-include paths to the same
  **unmodified bytes** at their mounted `src/` location; the Espressif cc1 fork
  rejects the driver-only spelling `-fno-exceptions`, so that flag is omitted in
  this harness only. None of this changes a pack ABI flag or a source byte, and
  the failing compile and stderr are reported exactly as observed.

## 2. Real CI GCC pack (queue item 2)

Built with `packs/build-fastled-pack.mjs --verify-twice` from the **unmodified**
installed source, native GCC objects from `arduino-cli compile -b arduino:avr:uno`,
and the **main canonical serializer** `packs/pack-format.mjs` (imported read-only).
`abiFlags`, `defines` and `flagsHash` come only from the read-only Uno core pack;
no ABI flag was hand-written. The harvested `-fno-lto` build properties are used,
plus one documented **non-ABI GCC compatibility flag `-fpermissive`**, required by
the unmodified `4 << 16` constexpr on 16-bit `int` (exactly the GCC-only source
clang cannot compile). Debug info stripped; objects are plain ELF, not LTO IR.

| Item | Value |
|---|---|
| pack path | `dist/gcc-fallback/FastLED@3.10.10@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br` |
| bytes | **9,233,067** |
| sha256 | **`f6e75dea357c7b292e90bd2b600293896336465a010134c1e5cb086843e3b7f3`** |
| flagsHash | **`c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03`** (Uno core pack) |
| unmodified source-tree sha256 | `d064b645e7a239de7fe8fba2c9caa328f21270897fce72cd361d11458041872b` (4872 files) |
| contents | 3051 pack files, 36 real stripped GCC objects |
| determinism | two independent builds produced identical bytes/sha |
| verification | `node packs/verify.mjs … --flags-hash c258fcb9…` → **PASS 1/1** (`scratch/logs/pack-verify.txt`) |

## 3. Source-identity fallback (queue item 3)

`packs/gcc-fallback.mjs` (this worktree) implements:

* canonical source-tree sha256 = `sha256(canonicalJSON({relativePath: sha256(bytes)}))`
  over every file under the library root (single common ZIP root stripped; bytes
  otherwise untouched). Same recipe as `src/compile/hash.ts` canonicalJSON.
* a minimal stored/deflate ZIP reader; no network, no runtime server.
* `resolveGCCFallback({zipBuffer, name, version, family, flagsHash, catalogPath, log})`.
  On an **exact** source-sha match for `name@version@family@flagsHash`, it
  re-verifies the entry's real pack (bytes, sha256, offline `verifyPackFile`,
  identity and flagsHash parity) and returns the **real pack bytes** while calling
  `log` exactly once with:

  ```
  source verified identical to catalog FastLED@3.10.10 — using CI GCC pack (clang cannot compile this source)
  ```

* On any source difference it throws the named **`GCCSourceMismatchError`** whose
  message contains the catalog's **exact clang stderr** and the sentence
  `requires a CI-built pack for this source`. No pack is returned, nothing is
  logged, no object bytes are fabricated. Missing entries raise
  `GCCPackNotFoundError`; pack corruption raises `GCCPackIntegrityError` — both
  named, both fail loudly.

Catalog: `dist/gcc-fallback/catalog.json`, keyed by
`FastLED@3.10.10@avr@c258fcb9…`, records the source sha256, pack bytes/sha, the
exact clang stderr and its sha256.

## 4. UI integration contract (queue item 4)

Main's `web/zip-upload.js` and `src/compile/library-zip.ts` are **read-only** here;
this is the contract their owning lane should wire (no editing in this worktree):

* **Identical source (fallback selected).** Before compiling the uploaded TU, the
  resolver calls `resolveGCCFallback` and gets a verified pack. UI should:
  * `setStatus('ok · CI GCC pack (no in-page clang)', 'ok')` and show the resolved
    name `@` version and the pack sha256/byte size in the existing artifact area;
  * append one log row via `renderLog`-compatible data with the exact log line
    above (no synthetic clang step, no reused old object);
  * skip the clang compile/cache step for this library and link with the returned
    pack objects, using the core pack's plan/link step and flagsHash.
* **Different source (failure).** Catch the named error and call the existing
  `showNamed` with `code: 'GCC_SOURCE_MISMATCH'`, `message: e.message`, and
  `detail: { clangStderr: e.clangStderr, expectedSha256, actualSha256 }`. The UI
  must render the exact stderr verbatim in the existing `stderr` `<pre>`
  (`data-testid="stderr"`), set status `FAILED · GCC_SOURCE_MISMATCH`, and call
  `clearObject()` / drop the previous artifact — never reuse an old object or
  silently compile with clang. `GCCPackIntegrityError` uses the same path with its
  own code.
* No runtime server is introduced; the catalog is static, and every selection is
  offline-verified. The artifact remains a compile artifact only: **no L2 claim,
  `ready=false`**.

## 5. Tests and totals

`node --test packs/test-gcc-fallback.mjs` → **5/5 pass** (`# pass 5`, `# fail 0`):
catalog/source identity, identical-source pass with exact log line, modified-source
named failure with exact stderr, real pack bytes/ELF objects/offline verification,
and pack-integrity named failure. Main verifier: **1/1 packs OK**. Reproduction
script exit 0 with honest `verdict: clang-failed`.

## 6. Blockers / open issues

* In-page clang still cannot compile this source; the fix is a verified prebuilt
  pack selected by source identity, not a compiler change. No UI-side code was
  edited here (contract documented above for the owning lane).
* Full-TU reproduction required harness-only fidelity shims for the prototype WASI
  host (inode uniqueness, quoted-include lookup); these are documented in §1 and
  in `clang-reproduce.json`, and do not touch main or upstream source.
* No L2/serial evidence and no `ready` flip: this slice is L1 pack evidence only.
