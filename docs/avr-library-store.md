# AVR local library store (developer/CI only)

`packs/library-store.mjs` is a local on-disk store for frequently used extra libraries.
It is **not** a runtime service: no server, no request-time fetching, no browser code.
The frontend lane owns `src/compile`; nothing here edits it.

## Key and layout

```
key = name@version@family@flagsHash
dist/library-store/<key>/pack.tar.br
dist/library-store/store.json      { schema:1, keyFormat, entries:{key:{name,version,family,flagsHash,path,bytes,sha256}} }
```

Example key:
`Wire@1.0@avr@c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03`.

## Commands

```bash
node packs/library-store.mjs prewarm                    # copy verified catalog packs into the store
node packs/library-store.mjs list                       # list key / bytes / sha256 prefix
node packs/library-store.mjs verify                     # recompute bytes+sha256 and verify each pack
node packs/library-store.mjs get '<key>'                # print the verified local pack path
node packs/test-library-store.mjs                       # 14/14 cases
```

## Contract

- **Prewarm** reads `dist/packs/catalog.json` and copies only **verified** packs
  (`verifyPackFile` with the catalog's core flagsHash). Identity must match `meta.name`/
  `meta.version`. A second prewarm is a no-op (no new packs, identical manifest).
- **Immutable:** a key's sha256 can never change. `putPack` refuses to overwrite a key with
  different bytes; `verifyStore` rejects missing files, byte/sha mismatch, bad flagsHash,
  schema drift and a key that does not match its entry fields.
- **Integrity:** every pack is re-verified with the canonical `pack-format.mjs` before it is
  returned; a tampered stored pack fails `verify` and `findInStore` with a named error.
- **Tier order:** `library-resolve.mjs` first looks in `catalog.json`; if the library is not
  there and a `storeDir` is supplied, it resolves from the local store (tier 2 of this
  simplified local policy). If neither has it, it throws
  `library not found in catalog or local store: Name@version` — never a silent skip.
- **Unmodified source:** packs in the store are byte-identical copies of upstream-built
  library packs; no source is edited.
- **`verified` meaning:** store membership is build/integrity verification only. The
  catalog's `verified.avr` stays `false`, no L2 evidence exists, and no board `ready` flag
  changes.

## Test evidence

`packs/test-library-store.mjs` → **14/14 PASS** with the five bundled packs: prewarm
idempotence, five immutable keys, verify, key format, get/find, wrong flagsHash miss, refusal
of an unverified replacement, tampered-pack detection, catalog-first resolution, store
fallback for a library absent from the catalog, named error for an unknown library, and CLI
`verify`/`get`. Results: `eval/m0/avr/library-store-test.json`.

## Limits

- GitHub-SHA and zip-upload tiers remain named stubs (`docs/avr-library-tiers.md`).
- No runtime server and no browser consumption proof; those are other lanes' work and are
  UNVERIFIED here.
