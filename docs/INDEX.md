# Documentation index

Start with [README.md](../README.md) for the claim boundary and commands, then
[HOW-IT-WORKS.md](HOW-IT-WORKS.md) for the pipeline and
[DEVICE-MATRIX.md](DEVICE-MATRIX.md) for measured coverage.

## Core documentation

| Document | Description |
|---|---|
| [README.md](../README.md) | Project overview, claim boundary (L1 build + L2 simulator evidence, no L3), and commands for the web UI, engine tests, and gates. |
| [HOW-IT-WORKS.md](HOW-IT-WORKS.md) | End-to-end path: FQBN registry → 100-row manifests + extensions → engine library policy/catalog → hash-pinned packs → `clang.wasm`/`lld` worker → ELF/image output. |
| [engine-api.md](engine-api.md) | `createEngine()` options and methods, intent/resolved request shapes, compile-host contract, and named errors. |
| [DEVICE-MATRIX.md](DEVICE-MATRIX.md) | 70-FQBN registry table, browser build matrix, L2 simulator table, and board/family notes. |
| [FQBN-LIBRARY-MATRIX.md](FQBN-LIBRARY-MATRIX.md) | Generated all-70-FQBN matrix: built-in libraries, packed/failed canonical rows and extensions, library names, and bare-metal (bare-SDK) capability. |
| [HOSTING-AND-FILES.md](HOSTING-AND-FILES.md) | Where every required file lives, what ships in npm vs CDN/self-hosting, and required HTTP headers. |
| [packaging.md](packaging.md) | Deterministic `pack.tar.br` layout, harvested `plan.json` steps, and `flagsHash` recipe. |
| [gcc-only-libraries.md](gcc-only-libraries.md) | Libraries that require GCC-specific constructs and use the precompiled GCC fallback tier. |
| [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) | Upstream licenses and attribution for `clang.wasm`, `include.tgz`, Arduino cores, and libraries. |
| [toolchain/ATTRIBUTION-clang-wasm.md](../toolchain/ATTRIBUTION-clang-wasm.md) | Detailed provenance and license attribution for `clang.wasm` and `include.tgz`. |

## CI / publishing notes

- `.github/workflows/pages.yml` builds the static site, fetches and verifies the
  hash-pinned toolchain (`clang.wasm` + `include.tgz`), transcodes `.tar.br` packs
  to `.tar.gz`, applies the site size policy (`web/pages-unpublished.json`, 974 MB
  under the 1,000 MB ceiling), and deploys via GitHub Pages from `main`.
- `.github/workflows/publish.yml` runs the test/index gate on release publish or
  `workflow_dispatch`, publishes the trimmed npm tarball (provenance) and GitHub
  Packages, and creates the GitHub Release. `package.json` `prepublishOnly` reruns
  `packs/build-library-index.mjs --check`.
