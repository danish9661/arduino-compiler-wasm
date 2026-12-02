# AVR library packs (bundled `arduino:avr@1.8.8` libraries)

Five library packs are built and verified in this worktree. Sources and headers are copied
**byte-for-byte** from the upstream core; objects are the real GCC-built canary objects with
debug stripped. No library source was edited and no flag was hand-added.

| Library | version | objects | pack bytes | pack sha256 | flagsHash (Uno core) |
|---|---:|---:|---:|---|---|
| EEPROM | 2.0 | 0 (header-only) | 3,374 | `8b1d03cf47ef7b7b53004f9a8c3377aadd812610e30c5dc27b32c3a5eb075205` | `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03` |
| HID | 1.0 | 1 | 4,668 | `f6db97834fe4b4a5d9376ddffa08064f54fc9f4db0468402367a262f8c914d1b` | same |
| SoftwareSerial | 1.0 | 1 | 9,614 | `042f4e3e8fda6a81bf1816673a4532f119f5f971e56de2ed849d97de63b276a1` | same |
| SPI | 1.0 | 1 | 7,174 | `1418069cd9fd948ff25d17653b053ae15f07829ea865b71afaeeb6bb3868743c` | same |
| Wire | 1.0 | 2 | 16,651 | `8d89a590cd057051d457c3b7df08aca34e78d61e94f12e9c5c97b9b1ebefc76c` | same |

`node packs/verify.mjs dist/packs` → **9/9 packs OK** (4 core + 5 library packs).

## Exact commands

```bash
node packs/build-libs-avr.mjs                  # harvest + transform-free copy + pack + self-verify
node packs/verify.mjs dist/packs               # canonical offline gate (9/9)
node eval/m0/avr/libs-consumption.mjs          # packed-library L1 consumption proof
```

`packs/build-libs-avr.mjs` fails loudly with a named error if a canary build fails or a
verification mismatch occurs: **no pack is written on failure**. EEPROM's zero objects are
recorded as `headerOnly:true`, not treated as a build failure.

## Packed-library consumption (L1 only)

`eval/m0/avr/libs.json` records the exact GCC/clang/lld/objcopy commands, unresolved counts
and deltas. Each canary is compiled against the library pack's headers plus the Uno core
pack's transformed system headers, then linked with the library pack's GCC objects and the
Uno core pack's `core.a`/libs using lld 23.1.1.

| Library | GCC `.text` / RAM | clang+pack `.text` / RAM | Δ text | Δ RAM | strong undefined |
|---|---:|---:|---:|---:|---:|
| EEPROM | 486 / 9 | 494 / 9 | +1.65% | 0 | 0 |
| HID | 450 / 9 | 456 / 9 | +1.33% | 0 | 0 |
| SoftwareSerial | 2,426 / 126 | 2,450 / 126 | +0.99% | 0 | 0 |
| SPI | 934 / 10 | 942 / 10 | +0.86% | 0 | 0 |
| Wire | 2,138 / 228 | 2,146 / 228 | +0.37% | 0 | 0 |

All inside the plan §9.1 L1 bands. **No L2 result, no browser consumption evidence, and no
`ready` flag** — those cells remain UNVERIFIED (no engine/wasm toolchain here).

## Catalog entry shape

A future `catalog.json` row for these packs uses the plan §5.3 fields; values below are the
measured ones for this lane:

```json
{
  "name": "Wire",
  "version": "1.0",
  "family": "avr",
  "flagsHash": "c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03",
  "arch": ["avr"],
  "depends": [],
  "packs": {
    "avr": {
      "url": "/libs/wire/1.0/avr/c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br",
      "bytes": 16651,
      "sha256": "8d89a590cd057051d457c3b7df08aca34e78d61e94f12e9c5c97b9b1ebefc76c"
    }
  },
  "verified": { "avr": false },
  "license": "LGPL-2.1"
}
```

`verified.avr` stays **false**: plan §5.3 wants canary + L2 evidence before it flips, and
there is no engine in this lane. The static path follows plan §5.5
`/libs/<slug>/<version>/<family>/<flags-hash>/pack.tar.br`.

## Immutable-pack rule

1. A library pack is identified by `(name, version, family, flagsHash)` and its file sha256.
   The `flagsHash` must equal the Uno core pack's hash — a mismatch is a stop-the-line error.
2. `meta.files` carries the sha256 of every member (including `plan.json`); `verify.mjs`
   rejects missing/unreferenced files, schema drift and flagsHash mismatch/collision.
3. Bytes are deterministic: fixed `SOURCE_DATE_EPOCH` (default 0), no absolute local paths,
   canonical USTAR + brotli from `pack-format.mjs`, debug-stripped objects.
4. Any header/source/flag change creates a **new** pack/hash — never an overwrite.
5. A pack whose flagsHash differs from the project plan must be refused at link time;
   `packs/verify.mjs --flags-hash <hash>` is the offline equivalent.
6. No library pack is claimed verified for L2 until an engine run produces the needles.
