# HANDOVER — arduino-compiler-wasm

Date: 2026-12-02. Working directory on this machine:
`/home/danish1075/Pictures/wasm-compiler`. Local branch `main`, tracking
`origin/main`. Remote:
`git@github.com:danish9661/arduino-compiler-wasm.git`. Published site:
https://danish9661.github.io/arduino-compiler-wasm/ .

This document describes what exists, how to run it, what has been measured, and
which limitations are honest. It is written for the next agent or maintainer
picking the project up without the conversation history.

---

## 1. What this project is

A browser-only Arduino firmware compiler. It compiles real Arduino sketches
against real, unmodified cores and libraries for 14 FQBNs, entirely in the
browser. There is no runtime compile server: the compiler, core packs and
library packs are hash-pinned static assets that the browser fetches and caches.

The name is `arduino-compiler-wasm` (npm package name in `package.json`, GitHub
repo name, UI heading and README all agree). The local directory is still called
`wasm-compiler` because several scripts pin that absolute path; renaming the
directory would require updating those script constants.

### Honest claim boundary

The evidence supports build artifacts and simulator execution evidence only.
It does **not** support a claim of physical-hardware verification (L3), and no
family `ready` flag is ever set. Failed builds discard their artifact and show
the exact tool stderr. No hash, size, L1/L2 value or artifact is fabricated.

### Design decisions that are fixed

1. Real cores and libraries, unmodified upstream. Where a real board/core needs
   a compatibility change, it is a pack-local overlay with provenance (for
   example the RP2040 `ArduinoCore-API` header overlay and the S3 `sections.ld`
   transform), never an upstream source edit.
2. All ABI-affecting values (flags, defines, `__INT32_TYPE__`/`__UINT32_TYPE__`,
   linker scripts, archive names, image offsets) are harvested from
   `compile_commands.json`, `plan.json`, `boards.txt`, `platform.txt`, GNU link
   maps or pinned esptool outputs. None are guessed.
3. No runtime compile server. The reference `clang.wasm` is an external
   hash-pinned artifact (`clang-v3`, sha `7546c54c07c3…`), not built in this
   repo. It is served from our own Pages mirror together with `include.tgz`;
   the reference set no longer includes `bundle.json`. `toolchain/` contains
   the CI-only recipe for a future own build.
4. Every FQBN shows exactly 100 library rows with honest statuses: `packed`,
   `installable-not-packed`, `not-applicable-to-family`.
5. `ready` requires L1+L2 gates; an L2 simulator pass is not L3 and does not by
   itself set `ready`.

---

## 2. Repository layout

Top level:

- `README.md` — project summary, quick start, claim boundary.
- `plan.md` (≈1144 lines) — full design and evidence record, including
  Appendices D–I for SSD1306, ESP32 links, hash identity, L2 and byte identity.
- `agent.md` — working contract and current-state table.
- `HANDOVER.md` — this document.
- `LICENSE` — MIT for original code; `THIRD_PARTY_NOTICES.md` covers pinned
  external artifacts which keep their own licenses.
- `package.json` — name `arduino-compiler-wasm`, scripts `start`, `verify`,
  `matrix`, `l2-matrix`, `hash-check`, `test:engine`, `build:index`; exports
  `./engine/libraries`, `./data/core-libraries.json` and
  `./libraries/index.json`; not yet published to npm.
- `.github/workflows/pages.yml` — GitHub Pages deploy workflow. It assembles a
  `site/` tree with the same routes as `web/dev-server.mjs`, fetches the two
  pinned reference files (`clang.wasm`, `include.tgz`) from `urlBase` in
  `toolchain/reference-cache.json` (our Pages mirror), refuses any
  `bundle.json`, copies the license/attribution files beside the bytes, and
  verifies every pinned hash, transcodes `.tar.br` packs to raw `.tar.gz` (GitHub Pages
  sends no `Content-Encoding`; Chrome cannot decode `DecompressionStream('br')`
  but handles gzip), trims non-published build/test packs, refuses a site over
  1000 MB, then uploads and deploys. The worker decodes with native gzip or the
  vendored `fflate.gunzipSync` and still verifies decompressed bytes. Measured
  site: 957 MB (997,730,571 B of file data, 2,286 files). All manifest-referenced
  library packs are published — including the 231 RP2040 rows that use `pack.path`
  under `dist/pack100` — plus the GCC fallback catalog/pack and ESP32 FS
  image/partition routes. Unreferenced scratch, alternate-core and duplicate
  trees are trimmed; all `.tar.br` are transcoded to `.tar.gz`. Deploy is allowed
  only from `main` because the `github-pages` environment is protected.

Core source and data:

- `web/` — the website and worker:
  - `index.html`, `app.js`, `full-ui.js` — UI controller, library table, ZIPs,
    tabs, board options, cache, downloads, artifacts, Docs panel.
  - `docs.js`, `docs-ui.js` — in-app documentation panel.
  - `full-worker.js` — the build worker: `planBuild()` (AVR/RP2040),
    `stmBuild()`, `espBuild()`, pack mounting, extra tabs and ZIP TUs, exact
    argv expansion, step logging, failure handling.
  - `toolchain.js`, `wasi.js`, `worker.js` — WASI host, pack fetch and
    verification, module entry.
  - `base-url.js` — derives asset URLs from the module's own location, so the
    same files work at `/` locally and at `/arduino-compiler-wasm/` on Pages.
  - `elf-package.js`, `esp32-image.js`, `esp32-fs.js`, `gcc-fallback.js`,
    `library-zip.js`, `builtin-libraries.js`, `preprocess.js` —
    packagers and the browser-facing aliases for the engine library policy.
  - `zip-cache.js` — durable IndexedDB record per compiled ZIP translation
    unit: full compile identity key, exact argv, object bytes/sha256, steps,
    timestamps and use count. `loadZipObject()` re-hashes bytes before reuse.
  - `board-runtime.json`, `board-options.json`, `pack-files.json`,
    `esp32-assets.js`, `esp32-fs.json` — overlays and manifests.
  - `assets/esp32/` — hash-pinned aux overlays (classic/c3/s3 sysroot+linker,
    LEDC driver overlays for C3/C6/classic/S3).
  - `test-*.mjs` — Playwright suites (browser, full UI, board options, ESP32,
    ZIP, GCC fallback, ELF package, FS, multi-file, UI regressions).
  - `dev-server.mjs` — local static server with `/api/health` and verified
    routes for `/fqbns.json`, `/data/fqbns/**`, `/packs/main/**`,
    `/packs/core/**`, `/packs/lib/**`, `/packs/esp32/**`, `/toolchain/**`.

- `data/fqbns.json` — 14-FQBN registry with `corePack` (repoPath, bytes,
  sha256, flagsHash), `libraryManifest` path, derived limits/overlay.
- `data/fqbns/<slug>/libraries.json` — exactly 100 rows per FQBN with status,
  packed row metadata (path/repoPath, bytes, sha256, flagsHash) and reasons.
- `data/core-libraries.json` — data-driven core-library policy: the built-in
  names (EEPROM, SPI, Wire, SoftwareSerial), `onInclude`, the
  `whenAnyLibrarySelected` auto-add list, `defaultMode: "auto"` and
  `shadowing: "explicit-wins"`.
- `data/top-100-libraries*.json` — top-100 ranking inputs.
- `src/engine/libraries.js` — the pure engine resolver used by both the
  browser and the unit tests: normalises rows, decides `builtin`, applies
  include/auto-add/shadowing rules, refuses duplicate versions with
  `E_DUPLICATE_LIBRARY_NAME`. No DOM, fetch or IndexedDB dependency.
- `src/engine/index.js` — public `createEngine({ registry, overlay, catalog,
  policy, host, urlFor })` API: `boards()`, `board(fqbn)`, `libraries.list/
  get/find/rowsFor/stats`, `resolve(intent)` and `compile(intent, handlers)`.
  Compilation is delegated to `host.compile(request)`; without a host it
  refuses with `E_NO_COMPILE_HOST` and never fabricates an artifact.
- `src/engine/boards.js` — pure registry + overlay merge (`listBoards`,
  `normalizeBoard`, `findBoard`); a board is `pack` only when a real core pack
  exists, otherwise `firmware-only`. URL policy stays at the edge via `urlFor`.
- `src/engine/catalog.js` — validated read-only catalog (`createCatalog`):
  `list`, `get`, `find`, `rowsFor`, `stats`; rejects duplicate ids, count
  mismatches, non-packed entries and malformed hashes.
- `src/engine/request.js` — `resolveRequest`/`normalizeUploads`: raw intent
  (board, tabs, selected keys, uploads) → effective libraries, uploads and
  `missing[]` entries; never substitutes a row.
- `libraries/index.json` — generated catalog of all 983 packed rows (1,400
  rows across 14 FQBNs, 983 verified pack files). `packs/build-library-index.mjs`
  re-opens every pack, re-checks size + sha256, and supports `--check`.

- `dist/packs/**` — real immutable core and library packs (`pack.tar.br`),
  plus pruned packs, aux packs and `library-store`. 983 packed rows total.
- `packs/` — builders and verifiers: `pack-format.mjs`, `verify.mjs`,
  `build-library-index.mjs`, `build-*.mjs`, `test-*.mjs`, plus one-off repair
  scripts such as `fix-*-abi-defines.mjs`,
  `repair-rp2040-meta-selfhash.mjs`, `fix-avr-arduinojson-full.mjs`. Every
  repair script documents why it exists.
- `tests/engine-libraries.test.mjs` — 16 node:test checks for the policy
  resolver and the generated catalog.
- `tests/engine-api.test.mjs` — 15 node:test checks for boards, catalog,
  request resolution and the compile-host boundary.
- `tests/engine-real-data.test.mjs` — 5 integration checks against the real
  14-board registry and 983-entry catalog (`npm run test:engine`, 36/36).

Evaluation and tooling:

- `eval/m0/verify-all.mjs` — the full gate runner; `eval/m0/VERIFY.md` is its
  report. Last full clean run: 58/58 suites. A later run during concurrent
  edits was 57/58 with only `web-board-options` timing out in its harness.
- `eval/m0/browser-matrix.mjs` — 8 boards × 5 sketches = 40 builds.
- `eval/m0/browser-matrix-extra.mjs` (in the board-extra worktree) — 8 boards ×
  5 harder sketches = 40 builds.
- `eval/m0/browser-matrix-hard.mjs` — 9 boards × 5 very hard sketches = 45
  builds.
- `eval/m0/l2-matrix.py` — harness-driven L2 passes on 6 boards; `L2_BOARDS=...`
  selects a subset for bounded runs.
- `eval/m0/{heavy-fs-matrix,lowlevel-matrix,zip-multifile-matrix}.json` —
  additional evidence from adversarial test rounds.
- `eval/run.mjs` + `eval/adapters/engine.mjs` — L2 harness and real adapter:
  avr8js for AVR, native `picoemu` for Pico/Pico 2, `esp-emu` for C3/C6.
- `eval/host-reference/` — builds a local reference with the **same** pinned
  clang.wasm/lld through `node:wasi`, reproducing browser artifacts byte for
  byte, including multi-library sketches.
- `eval/hash-gate/check.mjs` — strict `sha256(reference) === sha256(candidate)`
  gate; no fuzzy comparison, no relabeling.
- `eval/byte-identity/` — measured GCC-vs-clang differences per family.
- `eval/wokwi/` — earlier Wokwi L2 evidence for reference GCC firmware.
- `eval/report/` — harness L2 reports (`avr/uno.json`, `rp2040/pico.json`,
  `rp2040/pico2.json`, `esp32/c3.json`, `esp32/c6.json`).
- `src/compile/` — TypeScript host prototype (`client.ts`, `worker.ts`,
  `wasi.ts`, `pack.ts`, tests); not the production browser worker.
- `toolchain/` — reference toolchain fetch/check/prune scripts and the CI-only
  own-clang build recipe (`build-wasm-clang.sh`, `Dockerfile`). The reference
  runtime set is `clang.wasm` + `include.tgz`; `bundle.json` was removed on
  2026-12-02. `ATTRIBUTION-clang-wasm.md`, `LICENSE-LLVM.txt`,
  `LICENSE-MIT-clang-headers.txt` and `LICENSE-wasi-libc.txt` document the
  redistributed bytes.
- `docs/` — `INDEX.md`, `HOW-IT-WORKS.md`, `engine-api.md`,
  `DEVICE-MATRIX.md`, `BYTE-IDENTITY.md`, `HASH-GATE-EXPLAINED.md`,
  `HASH-IDENTITY-RESEARCH.md`, and many per-family/per-fix documents.

---

## 3. How the compile pipeline works

1. **Registry and manifests.** `initFullUI()` fetches base-relative
   `/fqbns.json`, `/board-runtime.json`, `/board-options.json`,
   `/data/core-libraries.json` and `/libraries/index.json`, then builds the
   engine with `createEngine({ registry, overlay, catalog, policy, urlFor })`;
   the UI renders `engine.boards()` instead of merging the two files itself. The
   registry supplies 14 FQBNs and 100-row manifests. Only rows with `status: packed`
   and a real `repoPath`/`sha256` are selectable; other rows show their reason.
   Core libraries (EEPROM, SPI, Wire, SoftwareSerial — policy data in
   `data/core-libraries.json`, resolved by `src/engine/libraries.js`) appear
   checked and locked as `built-in`; the build adds their real packs
   automatically when the sketch includes the header (and Wire/SPI whenever
   another library is selected). Every other library stays manual. A manual
   selection or ZIP with the same name shadows the built-in.
2. **Pack fetch.** Packs are fetched by URL. The dev server supplies
   `X-Pack-SHA256`; static hosts do not, so the worker verifies the pack's
   internal `meta.files` hashes and `plan.json` bytes instead. If a `.tar.br`
   arrives raw (no `Content-Encoding: br`), it is decoded where the browser
   supports it; the Pages workflow serves gzip bytes under the `.tar.gz` route,
  which the worker decodes natively or with the vendored fflate fallback.
3. **VFS mount.** Mounting a pack places every file at `/<path>` in the worker's
   in-memory filesystem. Core objects/linker scripts, library headers/objects,
   sysroots and aux overlays all live there. Mount order matters: pruned core
   packs are mounted before full core packs so the full `libpico.a` wins; aux
   packs are mounted after library packs so linker-script overlays win.
4. **Preprocessing.** `web/preprocess.js` merges `.ino` tabs, injects
   `Arduino.h`, generates prototypes and `#line` directives. `.cpp`/`.c` tabs
   become separate translation units (`pre.tus`). `.S` tabs are explicitly not
   supported and produce a named `E_UNSUPPORTED_TAB` refusal.
5. **Plan-driven argv.** `plan.json` from the core pack provides exact steps.
   Placeholders `{{IN}}`, `{{OUT}}`, `{{INCLUDES}}`, `{{DEFINES}}`, `{{OBJS}}`,
   `{{LIBS}}`, `{{LINK_SCRIPT}}` are expanded from the plan and mounted pack
   contents. ABI defines harvested from pinned GCC are appended where the real
   build used them. No flag value is hand-written to mimic GCC.
6. **Compilation.** `clang.wasm` compiles the sketch and each extra/ZIP TU with
   the same plan argv, changing only input/output. Each step records name,
   tool, argv, exit code, milliseconds, bytes, sha256 and verbatim stderr.
   A standalone uploaded-ZIP compile mounts the selected board's verified core
   pack and derives argv from that pack's `plan.json` sketch step — the old
   hardcoded AVR argv is display-only and never passed to clang. Every ZIP TU
   (headers and sources) is mounted from the unmodified archive; header-only
   ZIPs produce zero objects but are still valid and persisted.
   Compiled ZIP objects are written to the browser Cache API and to the durable
   IndexedDB `zipObjects` store keyed by
   `sha256({schema, compiler, zipSha256, fqbn, flagsHash, coreSha256, tuSha256})`.
   A reload looks up memory → Cache API → IndexedDB, re-hashes the bytes, and
   reports `memory-hit` / `cache-api-hit` / `indexeddb-hit` with **0 compile
   steps**. A corrupt record is refused and recompiled, never linked.
   The ZIP manifest's catalog tier resolves only from the generated per-FQBN
   catalog (`libraries/index.json`, 80/80 packed rows on Uno, 75/75 on each
   ESP32). It no longer reads the stale family-level `web/libraries.json`,
   which is a version-pin document for the pack builders; using it here made
   real packed libraries refuse with `E_CATALOG_MISS` (0/75 on ESP32).
   The UI dispatches board builds through `engine.compile()`: the browser
   compile host posts the resolved request to the worker and resolves after
   the existing `onResult` renderer persists the result.
7. **Link.** `ld.lld` links with the plan's object/archive order. Documented,
   proven shims handle GNU-ld-only behavior: `/DISCARD/` for `.init_array` or
   `.fini_array`, `--no-check-sections` for NOLOAD overlaps, a derived S3
   `sections.ld`, and real IDF driver archives for I2C and LEDC.
8. **Packaging.** AVR emits HEX, RP2040 emits UF2, STM32 emits BIN through
   `packageELF`. ESP32 emits a 0xE9 app image and 4 MB merged.bin from real
   bootloader/partition/blob artifacts; with harvested FS evidence, a real FS
   image is placed at the merged offset. Individual downloads and a download-all
   ZIP include every produced artifact, including the FS image.
9. **Failure handling.** A failed build clears the artifact panel, hides
   downloads, shows a named error and exact stderr, and is never cached. A
   later successful result clears any stale named error.

---

## 4. Board support summary

The 14 FQBNs are in `data/fqbns.json`. Nine boards have been exercised in the
browser matrices: Uno, Pico, Pico 2, F411, F1, ESP32 classic, C3, S3, C6.

Representative build results (from the last matrices):

| Board | Family | Build | L2 runner |
|---|---|---|---|
| Uno | AVR 1.8.8 | ok | avr8js — pass |
| Pico | RP2040 M0+ | ok | picoemu — pass |
| Pico 2 | RP2350 M33 | ok | picoemu — pass |
| Nucleo F411 | STM32 F4 | ok | none faithful |
| Blue Pill F103C8 | STM32 F1 | ok | stm32f1-emu — pass (ADC inject, `F1ADC_VAL:`) |
| ESP32 classic | Xtensa | ok | none offline |
| ESP32 C3 | RISC-V | ok | esp-emu — pass |
| ESP32 S3 | Xtensa | ok | none offline |
| ESP32 C6 | RISC-V | ok | esp-emu — pass |

Library rows: 1400 total, 983 `packed`, the rest honestly
`installable-not-packed` or `not-applicable-to-family`. All 983 packed-row URLs
were checked: HTTP 200, matching `X-Pack-SHA256` and content length on the dev
server; 0 broken.

---

## 5. Gates and evidence

Run locally:

```bash
cd /home/danish1075/Pictures/wasm-compiler
node web/dev-server.mjs                 # http://127.0.0.1:8791/
node eval/m0/verify-all.mjs             # full gate -> eval/m0/VERIFY.md
node eval/m0/browser-matrix.mjs         # 40 builds
python3 eval/m0/l2-matrix.py            # 6 harness L2 passes
node eval/hash-gate/check.mjs --reference REF --candidate CAND --board ID
```

Last known results:

- Engine resolver + public API (`npm run test:engine`): **36/36** (16 policy/
  catalog checks + 15 boards/request/compile-host checks + 5 real-data
  integration checks); `node packs/build-library-index.mjs --check` confirms
  the 983-entry catalog is current against every packed manifest row.
- ZIP upload/durable-cache suite (`web/test-zip-upload.mjs`): **17/17**,
  including a reload with the Cache API cleared that reuses the object from
  IndexedDB with 0 compile steps (`indexeddb-hit`).
- Full UI suite (`web/test-full-ui.mjs`): **71/71** after board resolution and
  build dispatch moved to `createEngine()`/`engine.compile()`; includes a check
  that the core-library policy is fetched from `data/core-libraries.json` (not
  the embedded fallback) and that an uploaded ZIP is linked into a firmware build.
- Big-firmware suite (`web/test-bigfirmware.mjs`): **20/20** (AVR + RP2040),
  re-run after the engine dispatch change.
- Browser suite (`web/test-browser.mjs`): **20/20**, re-run after the engine
  dispatch change.
- Full gate: **58/58** (2026-12-02, re-run after the engine refactor). Because
  the agent harness terminates long-lived processes at turn boundaries, the
  suites were run in 24 bounded chunks and merged by
  `eval/m0/merge-verify.mjs`; `M0_ONLY=<n>-<n>` selects a chunk. Two real
  post-refactor regressions were found and fixed: the two `src/compile/
  library-zip` copies had drifted from `web/library-zip.js` (missing
  `getByKey`/`putByKey`), and an earlier branding-removal edit left unescaped backticks
  inside a template literal in `web/test-stm32-browser.mjs`.
- `browser-matrix.mjs`: **39/40** (2026-12-02). The only failure is the ESP32
  classic `ssd1306` case: `ld.lld` reports `section '.init_array' will not fit
  in region 'rtc_slow_reserved_seg': overflowed by 4 bytes`. It is a known,
  unresolved 4-byte region overflow; the cell keeps the exact stderr and no
  artifact. The other 39 cells pass. This is why the project does not claim
  40/40 or all-board completion.
- `browser-matrix-extra.mjs`: 40/40 after the EEPROM/LEDC dependency fixes.
- `browser-matrix-hard.mjs`: 45/45 after multi-TU and Time-object fixes.
- ZIP+multi-file matrix: 4/7 initially; the 3 real bugs were fixed (ESP32 ZIP
  compile, header-only ZIP acceptance, and the AVR ZIP RTTI link via `-fno-rtti`
  on ZIP TUs). Re-run evidence is in the board-extra worktree.
- Adversarial UI/cache suite: 54/54 after draft persistence fixes.
- UI regression suite (`web/test-ui-regressions.mjs`): 11/11 after stale-error,
  FS and download-all fixes.
- Board-options data suite (`test/esp32-options-data-fix.test.mjs`): 483/483
  after the boards.txt token corrections.
- Options/FS audit: 79/84 initially; all 6 named bugs fixed in data and UI. A
  later rerun showed 0 named bugs with one harness timeout.
- L2 matrix: **6/6** boards pass with real captured serial, telemetry and
  needles (repeated twice against the combined tree) — the new sixth board is
  F1 Blue Pill (`stm32f1-emu`, seeded `F1ADC_VAL:` needle, 1650 mV injected on
  A0). Firmware hashes are in the per-board reports; the report's
  `reference.sha256` now names the exact artifact the reference emulator
  executed (previously it named a second rebuild from `eval/corpus`).
- Four test lanes (deploy/routes, UI/worker, compiler/pack, evidence gate)
  additionally found and fixed: 231 RP2040 library 404s, missing GCC/FS static
  routes, broken fflate gzip fallback, stale downloads after refusals, a
  541 MB RISC-V ELF (now 4.07 MB, UF2 sha unchanged), undeclared STM32 objects,
  static-host ZIP catalog/header-only failures, invalid-UTF-8 ZIP names,
  duplicate USTAR members, and stale host-reference outputs. Relevant suites
  were re-run; the full gate remains 58/58.
- Hash gate: 13/13 tests; host-reference suite 19/19; multi-board hash suite
  7/7 offline and 12/12 with fresh rebuilds.

---

## 6. Hash identity model

There are three artifacts, deliberately:

1. **arduino-cli reference** — built by the core's GCC; used for size/RAM bands
   and serial-needle parity (plan §9). Never compared by hash to browser output.
2. **browser candidate** — built by clang.wasm/lld.
3. **local same-toolchain reference** — rebuilt by `eval/host-reference/` with
   the same pinned clang.wasm, packs, argv and packaging writer, only through a
   Node WASI host instead of the browser shim.

GCC and clang cannot be byte-identical in practice: different codegen, symbol
kinds, DWARF, section layout, GNU ld vs LLD and packaging differences were
measured on all four families (`docs/BYTE-IDENTITY.md`). Reproducible-builds
research and direct checks of `philberty/gcc-wasm`, `@wasm-idle/gcc` and other
projects are in `docs/HASH-IDENTITY-RESEARCH.md`: AVR GCC-to-WASM projects
exist, but none gives byte identity to the installed native GCC for our boards.

Therefore the hash gate compares candidate with artifact 3, where equality
holds by construction. A mismatch is real drift in source, preprocessing,
libraries, board options, toolchain or packaging. `ready` is not implied.

---

## 7. L2 model

`eval/adapters/engine.mjs` is a real adapter, not a stub. It runs emulator
binaries directly:

- `avr/uno` → avr8js 0.21.0 (local module).
- `rp2040/pico`, `rp2040/pico2` → native `picoemu`.
- `esp32/c3`, `esp32/c6` → `esp-emu` 0.39.0.
- `stm32/bluepill` → local `stm32f1-emu` JS/WASM core; real USART1/2 capture
  plus a fixed 1650 mV ADC injection on A0 for the `eval/corpus/adc/adc.ino`
  canary. Runner hashes and before/after firmware hashes are in telemetry.
- Other boards (incl. F411, classic/S3) throw a named `EngineUnavailable`
  rather than faking evidence.

`eval/run.mjs` executes the candidate artifact (`OPENHW_CANDIDATE_ARTIFACT`),
never the reference, and can generate reference evidence from
`OPENHW_REFERENCE_ARTIFACT`. It requires `serial.txt`, `telemetry.json` and
`needles.json`; a mismatch or missing evidence yields `verdict: blocked`, not
a pass. Needles come only from the exact vocabulary in
`eval/fixtures/needles.json` and are re-derived from captured serial by the
gate, not trusted from `needles.json`. The gate also refuses empty serials,
telemetry without a runner/firmware hash, firmware hashes that disagree with
the reported artifacts, a `--mode reference` self-comparison, cross-family
needle reuse (e.g. `avr/adc` with the STM32 needle), and tokenless FATAL/ASSERT
lines hidden by serial normalization. A blocked mode makes the combined report
`blocked:true`. `--self-test` covers these negatives (26/26), including crash
signatures in serial, empty needle sets, byte-identical artifact self-comparison,
and runner-id fallback.

---

## 8. Known blockers and limitations

These are honest, not bugs to paper over:

- **L3:** no physical hardware was used or is available. Wokwi is a simulator.
  No `ready` flag is set.
- **STM32 L2:** F1 Blue Pill is now wired and passing under `stm32f1-emu`
  (real UART + ADC inject). QEMU 10.1.5 still does not model STM32 RCC ready
  bits, so exact F411RE ELFs print nothing; F411's QEMU engine also lacks
  SysTick. Wokwi STM32 previously failed with transport error 1006.
- **ESP32 classic/S3 L2:** no offline Xtensa emulator is installed; `esp-emu`
  rejects Xtensa chips. C3/C6 are RISC-V and work.
- **ESP32 classic `ssd1306` build (L1):** the browser matrix's ESP32 classic
  `ssd1306` case fails at link with `section '.init_array' will not fit in
  region 'rtc_slow_reserved_seg': overflowed by 4 bytes`. The other 39 matrix
  cells pass. This is a known unresolved 4-byte region overflow, not a hidden
  pass; no artifact is produced for that cell.
- **ESP32 Xtensa images vs esp32-emu (integration finding, 2026-12-01):** the
  OpenHW simulator's `esp32-emu` boots a backend GCC-built
  `esp32:esp32:esp32` merged.bin and prints serial. The clang.wasm classic and
  S3 merged images from this project (same 0xE9 app header; byte-identical
  bootloader/partitions/boot_app0) print the ROM banner and then stop; the C3
  clang image runs. The artifacts match this project's reference build, so this
  is an unproven Xtensa runtime path, not a packaging difference. Do not claim
  classic/S3 engine execution without new evidence.
- **Wokwi browser upload:** the web UI supports F1 → "Load HEX File and Start
  Simulation…", but it requires sign-in (HTTP 401 in tests). The CLI route
  requires `WOKWI_CLI_TOKEN`, not available in this environment.
- **Inherent library gaps:** no NimBLE row/pack in any manifest; AVR ArduinoJson
  real source uses PROGMEM address-space string arrays that GCC accepts and
  clang 22 rejects (fixing would require editing upstream source); some
  GCC-only libraries; missing user config such as `lv_conf.h` and
  `BLYNK_TEMPLATE_ID`; board-inapplicable rows; RV32 has no full core-pack
  history.
- **Toolchain:** no Xtensa-capable `ld.lld` locally; browser links Xtensa via
  documented, proven shims.
- **Artifact provenance:** `clang.wasm` is an unmodified third-party build
  (Apache-2.0 WITH LLVM-exception) served from our mirror, not our build. The
  own-build path remains deferred: it needs ≥80 GiB disk and ≥16 GiB RAM.
- **Pages headroom:** the published tree is 957 MB against a 1000 MB guard;
  a new large pack could trip it. The workflow trims only verified-unfetched
  assets. Playwright caught (and the workflow now fixes) the missing
  `eval/pack100` / `dist/pack100` / `dist/packs100` library packs, GCC fallback
  catalog and ESP32 FS routes that used to 404 on the static site.
- **Test flake fixed:** `web/test-board-options.mjs` used to time out after a
  named-error case because `showOptionError()` desynced the public and local
  build counters; both are now incremented together.

---

## 9. Commit and release state

The repository was recreated on 2026-12-02 as a fresh one-commit history. The
previous repository (and its Pages mirror) was deleted, and the old history was
~928 MB and still contained removed branding mentions. The old `.git` is kept
only as a local backup outside the new repository.

The initial commit contains the verified tree: the engine API, library
catalog/policy, durable ZIP cache, 58/58 gate, 39/40 browser matrix, license
boundary and the two pinned toolchain files vendored under
`toolchain/clang-v3/` solely to bootstrap Pages. Push only when explicitly
asked.

Earlier history includes the rename commit, hash-gate commits, same-toolchain
reference commits, and the history rewrites that set all author/committer
identities to `danish9661 <9661346164h@gmail.com>` and dropped the 402 MB
`eval/m0/stm32/bigfirmware/build/candidate/app.bin` blob from pushed history.
That file still exists locally but is ignored.

Before publishing to npm:

- Review `THIRD_PARTY_NOTICES.md`. Pinned clang, cores, libraries and packs keep
  their upstream licenses; only original glue code is MIT.
- The npm `files` set is now trimmed (`web/.npmignore`, `eval/.npmignore`):
  test-only `node_modules`, test scripts and captured reference binaries stay
  out. The two-file reference toolchain (80,735,841 B `clang.wasm` +
  1,111,224 B `include.tgz`) is a runtime fetch from our mirror, not bundled.
- Verified 2026-12-02 after the engine extraction: `npm pack` → 435 files,
  10.3 MB tarball / 21.8 MB unpacked; `src/engine/*`, `data/core-libraries.json`
  and `libraries/index.json` are included, tests are not. A clean install in
  `/tmp/opencode/npm-engine-test` imports `createEngine` from
  `arduino-compiler-wasm`, reports 14 boards / 983 catalog rows, resolves
  Servo+Wire+SPI and refuses compile with `E_NO_COMPILE_HOST`.
- Verified 2026-11-30: `npm pack --dry-run` → 398 files, 10.0 MB tarball /
  20.0 MB unpacked (was 593 files / 32.1 MB). A clean install in
  `/tmp/opencode/npm-clean` starts `web/dev-server.mjs` and `/api/health` is
  OK with the pinned toolchain hashes.
- The Pages deploy is protected and only allowed from `main`; CI rebuilds the
  site on each push to `main` and on manual dispatch. CI runs #14–#23 failed
  at "Refuse oversized site" after packs began being decompressed (site grew
  from 845 MB to 3709 MB). Fixed 2026-11-30 by publishing gzip transcodes
  (now 957 MB with every referenced pack and route included) and restoring the
  1000 MB guard. Hosted deploy was confirmed on run #27; the broader pack/route
  fixes in this section are verified locally and awaiting the next push.

---

## 10. Quick troubleshooting

- **Board dropdown empty / 404s on `/fqbns.json`:** confirm the site was built
  by `.github/workflows/pages.yml`, which uses base-relative asset URLs via
  `web/base-url.js`.
- **"pack hash header mismatch":** the client spec is stale (old tab/cached
  manifest). Hard-reload; on static hosts the worker verifies internal pack
  hashes instead of a header.
- **"pack file sha256 mismatch":** a real pack changed without its manifest
  being updated; refresh the manifest and dev server, then re-run
  `node packs/verify.mjs`.
- **Multi-TU undefined symbols:** ensure `cfg.tus` reaches the build worker and
  the objects appear in the link argv; both `stmBuild` and `espBuild` were
  fixed for this.
- **ZIP source link failure on AVR:** ZIP TUs are compiled with `-fno-rtti` by
  design; without it, RTTI-bearing sources reference a C++ ABI runtime that
  the AVR pack does not carry.
- **FS cases:** only hashes with a harvested real LittleFS image are accepted;
  unknown file sets produce `E_NO_FS_WRITER`, never a fabricated image.
- **Local server caching:** restart `web/dev-server.mjs` after changing
  `data/fqbns.json` or `web/board-runtime.json`, since it reads them at startup.

End of handover.
