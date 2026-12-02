# AVR 50-most-used library store (developer/CI only)

This worktree lane records a **local, on-disk** store for the 50 named libraries in
`data/top-50-libraries.json` (verbatim order, exactly 50 unique names). It is not a
runtime service: no server, no request-time fetch, no browser code, no `ready` change.

## Honest status ledger

`dist/library-store/top50.json` has exactly one row per name, in the source order.
Only three statuses are allowed:

| Status | Meaning | Required evidence in the row |
|---|---|---|
| `packed` | A real immutable pack was built (or byte-copied from the already-published pack) into this store | `version`, `flagsHash`, `path`, `bytes`, `sha256` (recomputed from the file), plus a reason naming the source |
| `installable-not-packed` | The library can be obtained/built in principle but no pack was produced in this run | non-empty named reason (Library Manager version, install failure, canary compile failure, or `--no-install`) and **no** sha256/bytes/flagsHash |
| `not-applicable-to-family` | The current Library Manager release declares architectures that do not include `avr` | non-empty reason naming the declared architectures |

No row may claim a hash that was not computed from an actual verified pack file.
`packs/test-top50-store.mjs` re-reads every packed file and recomputes its sha256;
`verifyTop50()` rejects missing reasons, fake hashes, bad order, and counts that do
not match rows.

## Provenance of a pack

- Flags, defines, include order and the link recipe come **only** from the
  corresponding Uno core pack (`arduino:avr:uno`, core 1.8.8,
  `flagsHash c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03`).
  No ABI flag is invented by hand.
- Sources/headers are copied byte-for-byte from unmodified arduino-cli-installed
  libraries; no upstream core or library source is edited.
- Objects are real GCC canary objects built with the core pack's `-fno-lto`
  properties, debug-stripped, and filtered to genuine AVR objects with code/data.
- Each pack is verified offline (`verifyPackBuffer` with the expected flagsHash)
  before `putPack` accepts it. Store keys are immutable: a different sha256 for an
  existing key is refused.

## Commands

```bash
node packs/build-top50-packs.mjs             # install (where possible), build, classify
node packs/library-store.mjs prewarm         # copy verified catalog packs + record all 50 rows
node packs/library-store.mjs list            # store keys + top50 status counts
node packs/library-store.mjs verify          # store integrity + top50 honesty checks
node packs/test-top50-store.mjs              # exact-50 / honest-status / sha256 test
```

`build-top50-packs.mjs --only Name1,Name2` is a diagnostic partial run: it never
rewrites the top50 ledger, because a partial ledger would be dishonest. `--no-install`
records explicit installable-not-packed reasons instead of touching Library Manager.

## Evidence and limits

- Build attempts and named reasons: `data/top50-build-log.json`,
  `data/top50-classification.json`; generated canaries: `data/canaries/`.
- Integrity ledger: `dist/library-store/top50.json`; test result:
  `eval/m0/avr/top50-store-test.json`.
- This is **L1 build/integrity evidence at most**. No engine run, no serial trace,
  no L2 verdict, no board `ready` flag. The catalog's `verified.avr` stays `false`.
- Libraries absent under their exact display name are not silently substituted by
  similarly named packages; the reason says so explicitly.
