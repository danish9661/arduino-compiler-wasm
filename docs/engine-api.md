# Engine API

The engine owns FQBN and library resolution so a UI only passes raw intent and renders the
result. It is plain ESM with no DOM, fetch, IndexedDB or Node dependency, and it is exported
from the package root (`src/engine/index.js`).

Compilation is deliberately behind a **host** interface. The engine resolves the request
and calls `host.compile(request)`; without a host it refuses with `E_NO_COMPILE_HOST`. It
never fabricates an artifact, a pack, a hash or a `ready` state.

## Data files

| File | Role |
|---|---|
| `data/fqbns.json` | 68-FQBN registry: core pack (repoPath/bytes/sha256/flagsHash), library manifest, limits. |
| `web/board-runtime.json` | Runtime overlay: label, mode, demo, pruned packs, aux packs, limits, note. |
| `data/core-libraries.json` | Built-in policy: EEPROM/SPI/Wire/SoftwareSerial, `onInclude`, auto-add list, `defaultMode: "auto"`. |
| `data/fqbns/<slug>/libraries.json` | Exactly 100 canonical rows per FQBN (6,800 total), plus optional `extensions` (570 total; ESP32, RP2040, STM32, Uno R4). The source of truth. |
| `libraries/index.json` | Generated catalog of the 5,202 packed rows (4,720 canonical + 482 extension entries) across all 68 FQBNs. `node packs/build-library-index.mjs --check` fails when stale. |

The catalog generator re-opens every packed pack file and re-checks its size and sha256
before writing. It does not invent a row for `installable-not-packed` or
`not-applicable-to-family`.

## Create

```js
import { createEngine } from 'arduino-compiler-wasm';

const engine = createEngine({
  registry,                 // data/fqbns.json
  overlay,                  // web/board-runtime.json
  catalog,                  // libraries/index.json (optional for board-only use)
  policy,                   // data/core-libraries.json (optional; embedded default)
  host: browserHost,        // optional { compile(request, handlers) }
  urlFor: (pack) => packUrl(pack), // optional; URL policy stays at the edge
});
```

`createEngine` validates the registry/overlay pair: duplicate FQBNs, an overlay for an
unknown board and a family mismatch are errors, not silently ignored. A board is `pack`
only when the registry carries a real core pack; otherwise it is `firmware-only`.

## Methods

| Method | Result |
|---|---|
| `boards()` | Board descriptors in registry order. |
| `board(fqbn)` | One descriptor or `null`. |
| `policy` | The normalised core policy (frozen). |
| `libraries.list({ fqbn, family, builtin, query, offset, limit })` | Catalog entries. |
| `libraries.get(id)` | One entry by `fqbn/name@version`. |
| `libraries.find({ fqbn, name, version })` | One entry by board/name. |
| `libraries.rowsFor(fqbn)` | Packed rows in rank order. |
| `libraries.stats(fqbn?)` | Counts derived from entries. |
| `resolve(intent)` | Effective libraries/uploads and `missing[]`. |
| `compile(intent, handlers)` | `host.compile(request, handlers)`. |

### Intent

```js
{
  fqbn: 'arduino:avr:uno',          // or board: <descriptor>
  tabs: [{ name: 'main.ino', source: '#include <Wire.h>' }],
  selected: ['Servo@1.3.0'],        // Name@version keys
  uploads: [{ name: 'MyLib', version: '1.0', sha256: '…', zipBytes, files }],
  rows: manifestRows,               // optional: use a board's 100-row manifest
  // any host-specific fields (options, files, cfg, …) are passed through
}
```

The full-UI build config carries `cfg.allowFullFallback` (default `true`). Setting
it to `false` (the UI's `#strict-packs` toggle or `?strictPacks=1`) makes the
pruned core pack the only core pack the worker may fetch: content the pruner
omitted fails the build by name with `strictPacks: true`, instead of retrying
from the full pack. A strict refusal also carries an actionable object:

```js
omission: {
  code: 'E_PRUNED_OMISSION',
  headers: ['include/core/Client.h', '…'],   // named by the compiler + pack metadata
  prunedPack: 'avr-uno-pruned',
  prunedBytes: 209336,
  fullCorePack: 'arduino-avr-uno',           // present so a caller can explain it
  fullCoreBytes: 950205,
  omitted: { headers: 353, objects: 0, archiveMembers: 0 },
  message: 'avr-uno-pruned deliberately omits …; allowFullFallback:false forbids …',
}
```

The compiler's own error (`clang exited 1`, verbatim stderr) is unchanged; the
omission object is additive and is what the UI renders as a named refusal.

### Pack availability on size-limited deployments

The UI reads an optional `GET /pack-availability.json` before the first build:

```json
{ "schema": 1, "reason": "…",
  "unpublished": [{ "key": "rp2040-rpipico2-riscv",
                    "fqbn": "rp2040:rp2040:rpipico2:arch=riscv",
                    "bytes": 48806932, "sha256": "…", "reason": "…" }] }
```

An omitted full core pack is marked `published: false`, its board is pinned to
strict (`cfg.allowFullFallback:false`, even if the user's toggle is on) and the
UI reports `strict · full pack not published here`. An unpublished pack is never
sent to the worker, so a fallback attempt cannot become a 404. A missing file
means every referenced pack is published, which is the local dev-server case.
The Pages deployment generates the file from `web/pages-unpublished.json`; it
never removes a pruned pack, and at least one full pack stays published so the
fallback path remains demonstrable.

Resolution rules:

- a built-in is materialised only when a sketch includes `<Name.h>`, or when another
  library is selected (Wire/SPI), or when `defaultMode` is `"always"`;
- a manual selection or uploaded ZIP of the same name shadows the built-in;
- two versions of one library name throw `E_DUPLICATE_LIBRARY_NAME`;
- a selection not present in the catalog is returned in `missing[]`, never substituted;
- uploads are validated and one version per name is enforced.

### Resolved request

```js
{
  fqbn, family, board, policy,
  libraries: [{ key, name, version, status, builtin, sha256, bytes, flagsHash, repoPath }],
  uploads:   [{ name, version, key, sha256, zipBytes, files }],
  missing:   [{ key, reason }],
}
```

## Compile host

A browser host posts the request to the existing worker; a Node host could run the same
WASI worker. The contract is small:

```js
const host = {
  async compile(request, handlers = {}) {
    // handlers.onProgress?.({ percent, detail })
    return { ok, artifact, steps, error, /* … */ };
  },
};
```

- Returning `null`/`undefined` throws `E_COMPILE_HOST_EMPTY`.
- A failed compile returns `{ ok: false, error: { message, stderr } }`; the host must keep
  the exact stderr and drop any previous artifact.
- The engine does not cache results; the host owns Cache API/IndexedDB persistence.

## Errors

| Code | Meaning |
|---|---|
| `E_REGISTRY_REQUIRED` | `createEngine` called without a registry. |
| `E_UNKNOWN_BOARD` | `resolve`/`compile` named an FQBN not in the registry. |
| `E_BOARD_INVALID` | Duplicate/unknown overlay, family mismatch, malformed pack. |
| `E_CATALOG_INVALID` | Schema, duplicate id, count mismatch, non-packed row, bad hash. |
| `E_UPLOAD_INVALID` | Upload lacks a name or has a malformed sha256. |
| `E_DUPLICATE_LIBRARY_NAME` | Two versions of one name selected/uploaded. |
| `E_NO_COMPILE_HOST` | `compile()` without `host.compile`. |
| `E_COMPILE_HOST_EMPTY` | Host returned no result. |

## Tests

```bash
npm run test:engine
```

36 checks: policy/catalog (`engine-libraries`), boards/request/compile boundary
(`engine-api`), and the real 14-board registry + 991-entry catalog
(`engine-real-data`). The full UI suite (`node web/test-full-ui.mjs`) exercises the same
engine through the browser — `engine.boards()`, `engine.resolve()` and
`engine.compile()` — and was 71/71 when this API landed.

## License

The engine modules, tests, catalog generator and this document are **MIT**, covered by the
repository [LICENSE](../LICENSE). The generated catalog contains only library names,
versions, sizes and hashes from the upstream packages; it contains no upstream source code.
Third-party artifacts, Arduino cores, libraries and prebuilt packs keep their upstream
licenses; see [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) and
[toolchain/ATTRIBUTION-clang-wasm.md](../toolchain/ATTRIBUTION-clang-wasm.md).
