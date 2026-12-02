# ZIP library tier — TIER 3 (`zip:sha256:<hash>`)

Branch `m0/lib-zip-r1` · worktree `/home/danish1075/Pictures/wasm-worktrees/lib-zip` · 2026-11-28.
**`ready=false` throughout. No L2 verdict. `clang.wasm` is the hash-pinned clang-v3 REFERENCE
artifact, not our toolchain build. No upstream Arduino core/library source was edited.**

## What changed

| File | Role | sha256 |
|---|---|---|
| `src/compile/library-zip.ts` | canonical ZIP tier (JS-compatible TS, JSDoc typed) | `a8bf780e3ba149294d5a78f4fa9e681b8d309294cc43371b1c807ec526765443` |
| `src/compile/library-zip.js`, `web/library-zip.js` | byte-identical browser/Node copies of the same source | same hash |
| `src/compile/zip-fixtures.mjs` | deterministic ZIP fixtures built from installed `arduino:avr@1.8.8` | `5dfb6bbf91e2299cf1236113aca1d490ed6666dc046a60feb9ef7522bd1b5e61` |
| `src/compile/test-library-zip.mjs` | 12 Node checks | `a810078a29bf9f4ecad569962d2ec2f2a4e13b876ae7cf0578eaed08d7374b4b` |
| `web/zip-upload.js` | file-input UI: hash → resolve → in-page compile; named errors | `91f8b31fee4dc178e0963cd3c18e4392340173c7775533ebb9a0edada54f4861` |
| `web/worker.js` | reference worker + `build-library` message (same WASI host/module) | `f098c2c0e80813f8bc3f6112b32116e66ead2a11db994ef3364726eb858a9775` |
| `web/wasi.js` | reference host + stable per-path inode + browser clock fix | `12b9377ccc2d532826948880519406ecadb5e9ba6808b22b8186ea712072ba53` |
| `web/index.html`, `web/vendor/fflate.js`, `web/toolchain.js`, `web/dev-server.mjs` | static UI/vendor/loader (no compile endpoint) | — |
| `web/test-zip-upload.mjs` | 16 Playwright checks / Chrome | `1826a13df5b0d7a59f861282bddcf05f9543e60672005f706cef774cc2e3d100` |
| `eval/report/zip-tier.json`, `eval/report/zip-tier-node.json` | exact hashes/bytes, all checks | generated |

## Contract: catalog → local store → GitHub-SHA → ZIP

`resolveLibraries()` walks the manifest in order and calls exactly one handler per line. A
handler either returns a complete `{name, version, spec, ...}` or throws its **own named error**;
nothing is caught-and-retried, so there is no silent fallback. Missing handlers are
`E_TIER_UNAVAILABLE`; the browser UI currently wires a ZIP handler plus small fixtures for the
other three tiers (the GitHub-SHA handler is to be supplied by the other lane's resolver).
**One version per library name per project**: `checkDuplicates()` rejects any repeated name
(case-insensitive, across tiers) with `E_DUPLICATE_LIBRARY`.

## Strict unzip

`unzipStrict()` parses the central directory itself before decompressing anything:

- hash check against `zip:sha256:<hash>` happens **first**, via WebCrypto (`E_ZIP_HASH_MISMATCH`);
- `..` segment → `E_ZIP_PATH_TRAVERSAL`; leading `/` or `C:` → `E_ZIP_ABSOLUTE_PATH`;
- Unix mode `S_IFLNK` → `E_ZIP_SYMLINK`; other special modes → `E_ZIP_UNSUPPORTED_MODE`;
- duplicate normalized names, local/central name mismatch, bad CRC32, bad size, ZIP64 → named errors;
- decompression via fflate `inflateSync`; CRC-32 computed locally (fflate 0.8.3 does not export it);
- file bytes are returned byte-for-byte — no decode/re-encode, no path rewrite, no patching.

`library.properties` must be unique; `name`/`version` are required; `architectures` is filtered
against the family arch (`avr` here) with a named `E_ZIP_ARCH_MISMATCH`.

## Object cache

Key is exactly `sha256(source) + argv` (plan §6.5), rendered as
`<src-hex>:<argv-json-hex>`. Cache API + in-memory backing; a hit is reported explicitly with
**0 compile steps**, never presented as a fresh compile.

## Evidence

Node: **12/12 pass**. Chrome + playwright-core: **16/16 pass**, 0 console/page errors.
Full numbers in `eval/report/zip-tier.json` and `eval/report/zip-tier-node.json`.

### Real unmodified library TU

Source: installed `arduino:avr@1.8.8` `libraries/SoftwareSerial/src/SoftwareSerial.cpp`,
byte-for-byte (13,476 B, sha256 `f49b152375ede361c7475ac9a83d9fa23bef7f3c9c58c46ca036b1aa85cd65b0`).
Archive: 4,868,612 B, sha256 `33d60e20b55cdd1529c7cd5c5427537e322b01eed56759a434296ad9f790afe8`
(389 files: library + unmodified AVR core headers + avr-libc headers).

| Measurement | Value |
|---|---|
| clang exit | 0 |
| **object bytes** | **5,828** |
| **object sha256** | **`39eb40fdde1aeabcc3304b294e1a5257d99b175196c76481af48ddb707f00d7d`** |
| object cache key | `f49b152375ede361c7475ac9a83d9fa23bef7f3c9c58c46ca036b1aa85cd65b0:119382f74461193a33c14a517e2909d2da099d55f58f3e6940f11ea7d439333d` |
| cache reuse | `memory-hit`, 5,828 B, same sha256, 0 compile steps |
| VFS | 1,082 mounted files (bundle + tgz + unmodified ZIP source), 417 ms |
| worker time | 2,743 ms (cold, includes clang.wasm download + compileStreaming) |

argv (recorded, freestanding smoke flags — **not** a board `plan.json`, **no ABI/L2 claim**):

```
clang -target avr -mmcu=atmega328p -std=gnu++11 -Os -fno-exceptions -fno-rtti
  -DF_CPU=16000000UL -D__AVR_ATmega328P__ -DARDUINO=10819 -DARDUINO_AVR_UNO
  -DARDUINO_ARCH_AVR -I/lib/SoftwareSerial/src -c /lib/SoftwareSerial/src/SoftwareSerial.cpp
  -o /build/SoftwareSerial.o
```

Exact compiler stderr: 3 × `warning: unknown attribute 'externally_visible' ignored`
(from avr-libc's `ISR` macro), `3 warnings generated.` No errors, no stderr paraphrase.
This is a GCC-ism in the **unmodified** upstream header; per agent.md §11.11 it is reported,
not patched away.

### Named refusals (exact hashes)

| Case | ZIP bytes | ZIP sha256 | Named error |
|---|---:|---|---|
| wrong manifest hash (`0000000000000000000000000000000000000000000000000000000000000000`) | 4,868,612 | `33d60e20b55cdd1529c7cd5c5427537e322b01eed56759a434296ad9f790afe8` | `E_ZIP_HASH_MISMATCH` (actual + expected in detail), object dropped |
| `SoftwareSerial/../../escape.cpp` | 4,868,769 | `8daa316479db818368519078d95c49cf6517a3a6672ffd7bfc261416e47dacba` | `E_ZIP_PATH_TRAVERSAL` |
| `/tmp/absolute-escape.cpp` | 4,868,756 | `0659a8ab293c2a604490a3e228b29b9f533973577f47db7332d4b918de289a15` | `E_ZIP_ABSOLUTE_PATH` |
| symlink mode on `src/SoftwareSerial.h` | 4,868,612 | `54580c5539f2b28c5bed8ef6c64f794e898f118a8edffbf9ad7edd3935d178ce` | `E_ZIP_SYMLINK` |
| `SoftwareSerial@1.0` + ZIP resolving to same name | — | `33d60e20b55cdd1529c7cd5c5427537e322b01eed56759a434296ad9f790afe8` | `E_DUPLICATE_LIBRARY` |

## Delta vs reference / rollback / build

- **Delta**: no firmware was linked and no engine was run, so there is no flash/RAM/serial
  delta and **no L1/L2 comparison**. The artifact is one object only, from a freestanding smoke
  argv, not a board plan.
- **Flags**: all flags above are smoke-test flags; none are claimed as ABI-equivalent to
  `compile_commands.json`. `externally_visible` warning count: 3 affected macro expansions,
  reported not silenced.
- **Rollback**: remove the `zip:sha256:<hash>` line from the project manifest, or flip the
  manifest hash back to a catalog/GitHub spec. No pack or core needs rebuilding.
- **Build**: no `npm run build` in this worktree (static UI + Node/Chrome tests only);
  `web/package.json` untouched; `public/version.json` not applicable; no pushes/commits.
- **Upstream edits**: 0. All Arduino AVR sources are read from the installed core and zipped
  unmodified.

## Honest limits / blockers

1. `clang.wasm` is the reference Espressif artifact (sha `7546c54c07c3…`), not our build.
   No family `ready` flag is touched.
2. The WASI host needed a **stable per-path inode** fix (it previously reported inode 1 for
   every file, so clang treated distinct headers as the main source). The fix is in this
   worktree's `web/wasi.js` only; the main reference host remains unchanged.
3. ZIP64 and symlinks are rejected by design (named errors), not silently skipped.
4. Object keys are `sha256(TU)+argv` per plan §6.5; header bytes are not in the key (they are
   covered by the ZIP hash in `fileSignature` at the project level).
5. The catalog/local/GitHub handlers in the UI are thin contract fixtures; the real
   GitHub-SHA resolver is owned by the other lane. No pack download/verification is claimed
   by this tier.
6. There is no runtime server: `dev-server.mjs` serves immutable static bytes only and has
   no compile route.
