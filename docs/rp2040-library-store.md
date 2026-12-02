# rp2040 local library store (offline, immutable)

The frontend lane owns `src/compile/library.ts`; this document is the contract
its resolver must implement. There is **no runtime compile server** and no
network access during a build once the catalog and packs are cached.

## Real Wire pack (measured)

Built by `packs/build-wire-lib.mjs` from **unmodified** `rp2040:rp2040@6.0.0`
sources: header copied verbatim from `libraries/Wire/src/Wire.h`; object is the
actual GCC-built `Wire.cpp.o` produced by arduino-cli in the bigfirmware
reference build. Serialized with `packs/pack-format.mjs` (canonical JSON,
sha256 of every member, brotli q11).

| Field | Value |
|---|---|
| Key | `Wire@1.0@rp2040@608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035` |
| Pack | `dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br` |
| Bytes | 43,355 |
| sha256 | `f2d46b6b76db2df3c51705f3fd1c2d013c3c52923a7527b4d3c97f059414687e` |
| flagsHash | same as the pico core pack (`608479fd…`) — the runtime refuses a mismatch |
| Members | `meta.json`, `plan.json`, `include/Wire/Wire.h`, `obj/Wire/Wire.cpp.o` (4) |
| Verify | `node packs/verify.mjs dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br` → 1/1 OK |

`plan.json` carries the harvested `abiFlags`/`defines`/`includes` and a
`-c {{IN}} -o {{OUT}} {{INCLUDES}} {{DEFINES}}` step. No source was edited.

## Store layout and manifest

```
dist/library-store/
  manifest.json
  rp2040/<Name>/<version>/<flagsHash[:8]>/pack.tar.br
```

`manifest.json` is `{schema:1, entries:[{key, name, version, family, flagsHash,
path, sha256, bytes, headers, objects, verified}]}`. The key is
`name@version@family@flagsHash`; the same hash always maps to the same bytes.
A second `prewarm` with the same key is a no-op; a different sha256 for an
existing key is a stop-the-line `LibraryStoreError`.

## CLI / API (`packs/rp2040-library-store.mjs`)

```bash
node packs/rp2040-library-store.mjs prewarm dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br
node packs/rp2040-library-store.mjs list
node packs/rp2040-library-store.mjs verify     # non-zero on any mismatch
```

Exported: `storeKey`, `prewarm`, `list`, `verify`, `resolve`,
`LibraryNotFound`, `LibraryStoreError`.

## Resolver order (must be implemented in `src/compile/library.ts`)

1. **Catalog** (`eval/m0/rp2040/library-catalog.json` in this eval): match
   `name`, `version`, arch/family and `flagsHash`, then use its immutable
   URL/sha256.
2. **Local store**: match `key`; check the cached pack's sha256 against the
   manifest, then verify the pack offline with the expected `flagsHash`.
3. **Named error**: throw `LibraryNotFound` with the full key and a message
   naming both the catalog miss and the store path. Never fall back silently
   to a different version/family/flagsHash and never fetch at runtime.

`packs/test-rp2040-library-store.mjs` → **7/7 pass** from an external cwd:
stable key, idempotent prewarm, offline list/verify, catalog-before-store,
named errors for unknown library and flagsHash mismatch, tampered pack refused,
corrupt pack refused.
