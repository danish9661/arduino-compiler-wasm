# Multi-Worker Parallel TU Compilation

**Status: IMPLEMENTED (2026-12-08).** The pool shipped as
`web/tu-worker.js` + `web/run-tool.js` (shared `runTool` extracted verbatim
from `web/worker.js`) with the §4.2/§4.3 semantics, gated at ≥5 uncached TUs
**and** ≥64 KiB of uncached source, pool size
`min(familyCap, hardwareConcurrency−1, 3)` (ESP32 ≤2), and a
`navigator.deviceMemory ≥ 8` requirement (forced sizes via `cfg.tuPool` /
`?tuPool=0|1|2|3` bypass the memory gate only). Implemented deviations from
the design below, all deliberate:

- **Init (option A+):** workers receive the main worker's already-compiled
  `WebAssembly.Module` by structured clone (no per-worker recompilation) plus
  pack specs; ESP32 aux packs, the STM32 sysroot (+ clang-builtin overlay),
  header tabs, ZIP files, and the PCH (`/build/Arduino.h.pch`) are mounted at
  init so pooled TUs see the identical VFS. The runner is the extracted
  shared `runTool` — no duplicated logic in `tu-worker.js`.
- **ZIP TU loops are pooled** (design §7 "second step", done in the same
  pass): `planBuild` and `espBuild` ZIP loops and `buildLibrary` in
  `web/worker.js` dispatch through the same `compileTabsInPool` helper.
- **Failure semantics:** every dispatched TU records a step (canonical order);
  `result.error` is the lowest-index fatal TU. Pool/init failure (or the
  `tuPoolKill` test hook) falls back to the sequential loop with returned
  objects kept, and surfaces `result.poolFallback === true` plus a visible
  `TU pool unavailable … sequential fallback` step — never silent.
- **Telemetry:** `result.cache.tuPool` carries per-worker init ms and
  `performance.memory` heap snapshots where available.
- **Cache fixture (§8.4) behaves better than written:** an identical rebuild
  is answered by the whole-result cache (`cache.reused === true`, 0 compile
  steps) before the worker runs, so no pool can spawn; pooled objects also
  enter the TU object cache under the sequential key recipe, proven by the
  sketch-tweak rebuild in `web/test-tu-pool.mjs` (tabs `(cached)`, 0 pool
  steps).
- **Kill hook (§8.5):** `window.__fullTuPoolKill === true` or `?tuPoolKill=1`.
- **Single-TU ceiling (§9):** the pool is skipped when any one TU exceeds
  512 KiB of source, until guest-memory-per-instance is measured.
- **Defaults:** gated default-on now that §8 passes (was "default off until
  §8 passes" in §7). Still open/deferred by design, not implemented: §3
  option B verified-bytes transfer, a persistent cross-build pool, and the
  §8.6/§9 live RAM retuning measurements.

Acceptance is pinned by `web/test-tu-pool.mjs` (§8 fixtures 1–5: 6-TU A/B
byte-identity incl. `eval/hash-gate/check.mjs`, TU#3 failure naming, cache
no-spawn, pool-kill fallback, 8-TU ZIP library). Line references below are to
the pre-implementation tree; pack sizes are from
`docs/family-header-dedup-plan.md` (Doc 1) and the registry at that time.

## 1. TL;DR — recommendation

Build it, but gated and per-build:

- **Pool**: new module worker `web/tu-worker.js`, created **per build** (never
  across builds), dispatched only when the count of *uncached* translation
  units is **≥ 5**, pool size `min(uncachedTUs, familyCap, 3)` with
  `familyCap = 2` for ESP32, 3 otherwise (RAM math §5).
- **Init**: TU workers re-run the existing `getModule`/`getFs`/`getPack`
  fetch path from **specs** (URLs + pinned shas, ~1 KB), served from Cache API
  after the main worker has warmed it. No tar bytes are transferred in v1;
  the verified-bytes transfer optimisation is costed in §3 and deferred.
- **Jobs**: one argv + one source file per TU; the `.o` returns as a
  transferable `ArrayBuffer`. Sketch TU and asm `-E`/`-as` chains stay
  sequential in v1; user tabs (`cfg.tus`) and ZIP TUs are the pool targets.
- **Semantics**: results are spliced into `result.steps` in the *current
  sequential order*; `result.error` is the fatal failure with the lowest TU
  index (deterministic, independent of completion order). Any pool failure
  falls back to the existing sequential loops with already-returned objects
  kept.
- **Expected win**: only multi-TU sketches and ZIP-library builds with many
  uncached TUs. Measured today: the multifile fixture's extra TU compiles in
  20 ms (`web/MULTIFILE-REPORT.json`) — for the common 1–3 TU sketch the pool
  is a net loss (§6) and must not spawn.

## 2. Current architecture (what the pool must preserve)

**Single worker, fresh instance per step, shared VFS Map.**
`web/worker.js:62-95` — `runTool(module, files, tool, args, outputPath)`
creates a new `WASIHost` over the shared `files` Map (`web/worker.js:67`),
instantiates a fresh `WebAssembly.Instance` (`:70`), and runs `_start`
**synchronously** (`:77`). There is no async boundary inside a tool step: the
main worker thread is blocked for the whole clang invocation, and the output
object is read back from the same Map (`:82-92`, returned as
`out.slice().buffer`). `WASIHost` (`web/wasi.js:50-88`) keeps the caller's
Map by reference (`:55-57` — "shared across the tools of one build; step
writes persist"); `path_open` does not copy file data (`web/wasi.js:454-457`)
and `fd_write` is copy-on-write (`:355-358`), so pack files are read in place
and only written files allocate. fd/inode/timestamp state is per-host
(`web/wasi.js:64-75`), derived deterministically from paths (`inodeOf`,
`:44-48`) — a TU compiled in another worker against the same path set sees
the same byte content and the same path-derived metadata.

**Sequential TU loops.** `compileUserTabs` (`web/full-worker.js:229-276`)
iterates `cfg.tus` in order (`:231-240`), writes each TU's source with a
`#line` directive (`:235`), substitutes `{{IN}}/{{OUT}}` in the shared compile
argv (`:237`), and awaits `cachedCompileStep` (`:238`). First fatal failure
breaks the loop via `state.failure` (`:232`, set in `step()` at
`full-worker.js:289-295`). Asm TUs are a *chain* — preprocess `-E` then
assemble (`full-worker.js:254-273`) — not single steps. ZIP TUs have their
own sequential loops (`full-worker.js:448-462` planBuild,
`:1091-1101` espBuild, `web/worker.js:932-971` buildLibrary), all using the
same argv-substitution pattern. Link runs only after all TU loops pass
(`full-worker.js:469-472`, `:1102`), with objects in a fixed order:
`[...baseObjects, ...tuObjects, ...zipObjects]` (`:471`).

**Cache keying happens before compile.** `cachedCompileStep`
(`full-worker.js:175-213`) derives the object-cache key from
tool+headerSig+argv+source bytes (`:178-182`), checks the in-memory
`objectCache` Map (`:125`, max 64 entries `:123`) then the persistent Cache
API store `openhw-user-obj-v1` (`:124,140-165`), and writes back on success
(`:199-209`). A hit costs 0 ms and records a `(cached)` step (`:191-194`).
*The pool therefore only ever sees misses* — key computation stays in the
main worker, which already holds argv and source bytes.

**Cold-start inputs are per-worker singletons.**
`getModule` (`web/toolchain.js:223-271`) memoises one
`WebAssembly.compileStreaming` per worker over the 80,735,841 B pinned
`clang.wasm` (`toolchain.js:38`); a Cache API hit skips the download but
*not* the compile (`:175-179, 257-259`). `getFs` (`:353-376`) memoises the
`include.tgz` VFS per worker and hands out a shallow `new Map` copy with
shared byte views (`:375`). `getPack` (`:486-587`) memoises per URL with a
2-large-pack LRU (`:408-429`), verifies **every member's sha256** before
mounting (`:558`, 8-way parallel at `:461-479`), and `parsePackTar` keeps
views into one decompressed tar buffer (`:399-401` — the buffer must stay
alive and *attached* for the life of the worker's VFS). After every build,
`worker.js:1017-1023` calls `releaseToolchainCaches()`
(`toolchain.js:599-606`) which drops module/fs/pack promises so the next
build re-reads from Cache API — explicitly trading speed for the ~150 MB+
decompressed packs being freed (`toolchain.js:592-598`).

## 3. What must move per TU worker — costed options

Per TU worker *initialisation* (once per pool worker, reused for every TU it
compiles within the build) the worker needs four things: the compiled
module, the include VFS, the mounted pack files (core + libs + aux/sysroot),
and the job's source bytes. Options:

| Option | Bytes moved / worker | Extra worker-side work | Verdict |
|---|---|---|---|
| **A. Specs only; worker re-runs `getModule`/`getFs`/`getPack`** | ~1–3 KB (pack specs: url/sha256/bytes/name per pack; measured pack specs in `data/fqbns.json` corePack entries) + per-TU source (user tabs: KBs–100s KB) | Cache API read of `clang.wasm` (80.7 MB, disk) + `compileStreaming`; `include.tgz` fetch+gunzip (1,111,224 B gz, `web/dev-server.mjs:157`); per pack: Cache API/fetch of compressed bytes + gunzip + parse + **full per-member sha256 verify** | **v1.** Zero changes to `toolchain.js`. Node lower bound for the verify portion: `node packs/verify.mjs` on the ESP32 classic pruned pack (382 files, 11.1 MB br) = 0.38 s wall — browser WebCrypto per-file overhead makes this larger; budget 0.5–2 s per pack in the browser (estimate, §9). |
| B. Clone compressed pack bytes (main → worker, structured clone) | Copy of each `.tar.br`: RP2040 pruned 9.96–11.51 MB, RP2040 full 15.76–17.94 MB, ESP32 pruned 11.14–23.61 MB, ESP32 full 26.30–34.38 MB (Doc 1 §3) + lib/aux packs | Worker gunzips + parses; can skip per-member verify *iff* it re-hashes the whole compressed buffer against the pinned sha (1 digest vs 386 files–4,203 files) — sound because the main worker already verified members before mount | v2 optimisation. Requires main to retain compressed bytes: today `getPack` keeps only the parsed promise (`toolchain.js:560-577`); compressed bytes live only in Cache API, so main must re-read them from disk to clone — at which point option A (worker reads the same Cache API entry) is strictly simpler. B only wins combined with a `getPack` change to retain raw bytes (+10–34 MB RAM per large pack in main). |
| C. Transfer parsed `files` Map entries | Unpacked sums: RP2040 full 83–93 MB, ESP32 full 133–176 MB per pack (Doc 1 §3) | Clone of thousands of `ArrayBuffer`s; worker skips gunzip/parse/verify | Rejected: 3–7× option B's copy, and **transfer** is forbidden in all options for the *tar* buffer — `parsePackTar` views (`toolchain.js:401`) would be detached, corrupting the main worker's mounted VFS. (Transfer is safe only for the small per-TU `.o` results, §4.) |
| D. `SharedArrayBuffer` VFS | 0 copy | — | Rejected: requires COOP/COEP; neither `web/dev-server.mjs` response headers nor GitHub Pages set them (no `Cross-Origin-*` headers anywhere in `web/dev-server.mjs`). |

Per-TU marginal cost under A: argv (~50–200 tokens, <2 KB as JSON) + source
bytes (the `#line`-prefixed TU the main worker already encoded at
`full-worker.js:235`) + header tabs (`.h` tabs mounted at `/build/...`,
`full-worker.js:613-615` — send once at init, they are KB-scale in practice).
Result `.o` returns via transferable `ArrayBuffer` (`runTool` already
produces `out.slice().buffer`, `worker.js:92`) — a few KB to a few MB,
zero-copy under `postMessage(..., [buffer])`.

**Authoritative recommendation: option A for the prototype**, with pool
creation *after* the main worker's `getModule`/`getPack` have completed
(they have — TU compilation happens after mount, `full-worker.js:592-612`).
That ordering guarantees TU workers hit a warm Cache API: immutable
`Cache-Control` entries (`toolchain.js:450`) plus the pinned-sha check
(`:437`) make concurrent reads safe, and concurrent `cache.put` of identical
pinned bytes is idempotent (worst case: duplicated disk writes on a cold
cache that cannot happen under this ordering, because main warmed it first).

## 4. Design

### 4.1 New worker (`web/tu-worker.js`) and shared runner

`runTool` lives in `web/worker.js:62-95` and is injected into `full-worker`
via `fullCtx` (`worker.js:866-873`). Extract `runTool` + `PREOPENS`
(`worker.js:16-18`) verbatim into **`web/run-tool.js`**; `worker.js` and
`tu-worker.js` both import it (behaviour identical — this is a move, pinned
by the deterministic tests in `packs/test-*-deterministic.mjs` patterns and
§8). `tu-worker.js` is a module worker exactly like the existing ones
(`new Worker(new URL('./worker.js', import.meta.url), {type:'module'})` —
`web/app.js:9`, `web/full-ui.js:67`); the TU pool creates
`new Worker(new URL('./tu-worker.js', import.meta.url), {type:'module'})`
from `worker.js` (so `import.meta.url` resolves beside it). Static hosting
needs no route work: Pages copies all of `web/` (`pages.yml:33`) and the dev
server serves `.js` statically (`web/dev-server.mjs:543-559`, MIME at `:167`).

Message schema (all messages carry the build `id` and a per-TU `jobId`):

```json
// main → TU worker, once per worker:
{"type":"tu-init","id":<buildId>,"engine":{"module":true},
 "packs":[PackSpec…],          // core+libs exactly as cfg.packs/cfg.libs specs
 "auxPacks":[PackSpec…],       // ESP32 sysroot/overlay specs (cfg.auxPacks)
 "sysroot":false,              // STM32: ctx.getStm32Sysroot()
 "headerTabs":[{"path":"/build/foo.h","bytes":<ArrayBuffer>}…]}
 // → worker runs getModule/getFs/getPack/getAuxPack/getStm32Sysroot itself.

// main → TU worker, per TU:
{"type":"tu-job","id":<buildId>,"jobId":<tuIndex>,
 "tool":"clang","argv":[…],"srcPath":"/build/util.cpp","srcBytes":<ArrayBuffer>,
 "outPath":"/build/tab0.o"}

// TU worker → main, per job (outBytes transferred):
{"type":"tu-result","id":<buildId>,"jobId":<tuIndex>,
 "exit":0,"trapped":false,"thrown":null,"stdout":"","stderr":"",
 "ms":123,"outBytes":<ArrayBuffer>,"bytes":456,"sha256":"…"}
{"type":"tu-progress","id":…,"jobId":…,"phase":"init|compile","detail":"…"}
// worker error event / tu-result with trapped=true are distinguished in §4.3.
```

Worker init is `getPack(spec)` per spec with progress forwarded as
`tu-progress`; **nothing mounts in the TU worker until its own verification
passes** — the same guarantee as the main worker (§2), at the cost in §3A.
`srcBytes` arrives as a cloned `ArrayBuffer` (small); the worker encodes it
into its files Map at `srcPath` and calls the shared `runTool`.

### 4.2 Pool host (in `web/full-worker.js`, injected from `worker.js`)

`fullCtx` gains `createTuPool()` (worker construction needs `worker.js`'s
`import.meta.url` scope). Minimal API: `pool.init(specs)`,
`pool.run(jobs) → Map<jobId, TuResult>`, `pool.terminate()`.
`compileUserTabs` keeps its signature; internally:

1. Compute per-TU `{argv, srcBytes, outPath, cacheKey}` exactly as today
   (`full-worker.js:235-239`), look up `objectCache`/persistent cache
   (existing `:183-197` logic, factored into a `lookupLocal()` helper —
   **main worker only**, §4.4).
2. Hits are recorded as `(cached)` steps in canonical order, as today.
3. Misses: if `misses.length >= 5` and pool creation has not failed this
   build → dispatch to pool (§4.3); else the current sequential
   `cachedCompileStep` loop, unchanged.
4. On pool results: write each `.o` into `state.files` at its `outPath`,
   push the step entry (same shape as `step()` produces,
   `full-worker.js:282-287`, plus `pool:true`), write the object cache
   (main is the single writer, §4.4), set `state.failure` per §4.3.

ZIP TU loops (`full-worker.js:448-462, 1091-1101`) and `buildLibrary`
(`worker.js:909-986`) adopt the same helper in the prototype's second step;
asm chains (`full-worker.js:254-273`) stay sequential (the `-E` output is
the assemble input — a two-job chain per asm TU; parallelisable later by
sending both jobs to the same pool worker, not v1).

### 4.3 Ordering and failure semantics

Sequential today: TU *i* fails fatally → loop breaks (`full-worker.js:232`),
later TUs never run, `state.failure` is that TU (`:289-295`), link skipped.

Parallel must be *deterministic under completion reordering*:

- **Dispatch all misses** (bounded by pool size; jobs queue in TU order).
- **Record every attempted TU's step**, spliced into `state.steps` at its
  canonical index (precomputed before dispatch). Progress events may arrive
  out of order; percent is by completed count, detail names the TU.
- **`result.error` = the fatal failure with the lowest TU index** among
  attempted jobs — the same TU the sequential loop would have reported,
  *except* that later TUs (which sequential would never attempt) now have
  recorded steps. This is a deliberate, visible superset: `steps[]` gains
  entries sequential builds lack, always suffixed/markered `pool:true`.
- Link gating unchanged (`full-worker.js:469, 1102`): any TU failure ⇒ no link.
- **Pool failure ≠ TU failure.** A compiler *trap* returns as a normal
  `tu-result` (`trapped:true`, `worker.js:79-81` mapping) and follows the
  rule above. A worker **`error` event**, init failure, or message timeout
  (worker silent > job budget — workers cannot be interrupted mid-`_start`,
  so budget = generous multiple of the slowest sequential TU seen, or
  simply: error-event only in v1) ⇒ terminate the pool, **keep already
  returned objects**, and re-run only the missing jobs **sequentially in
  the main worker** (the unchanged loop). If sequential re-run hits the same
  TU error, that error is reported normally. Worst case cost of fallback:
  wasted pool startup (~1–3 s), never a wrong artifact.

### 4.4 Interaction with `releaseToolchainCaches` and the object cache

- **Per-build pool.** `worker.js`'s build `finally` (`:1017-1023`, library
  builds `:995-998`) gains `pool?.terminate()` beside
  `releaseToolchainCaches()`. Pool workers additionally call
  `releaseToolchainCaches()` in their own `finally` before exiting —
  belt-and-braces; `terminate()` is the actual RAM reclaim. A cross-build
  persistent pool was considered and rejected for v1: it would retain
  module + pack tars per worker indefinitely, directly contradicting the
  release policy's reason for existing (`toolchain.js:592-598`), and would
  keep a stale compiled module alive across toolchain-pin changes.
- **Object cache single-writer.** The in-memory `objectCache` Map
  (`full-worker.js:125`) is main-worker state and cannot be shared (no
  SAB, §3D). Key computation and lookup need argv+source, which main has
  (§2) — so TU workers never touch it. Persistent Cache API
  (`USER_OBJ_CACHE`, `full-worker.js:124`): CacheStorage *is* origin-shared
  across workers, but v1 keeps main as the only reader/writer to avoid
  duplicate-put races and to keep key derivation in one place. (Two TU
  workers given the same job twice cannot happen — dispatch dedupes by
  cache key in main before sending.)
- **Pack/toolchain Cache API** (`openhw-compile-packs-v1`,
  `toolchain.js:411`; `openhw-compile-clang-v3-v1`, `:40`) is shared and
  read-mostly under the §3 ordering. Known benign race: two pool workers
  `cache.put` the same pinned URL simultaneously (identical bytes+sha
  headers, `toolchain.js:204-213, 441-454`) — last writer wins, content
  identical. Quota churn on cold cache is avoided by warm-up ordering (§3).

### 4.5 What does *not* change

Sketch TU compile (`full-worker.js:439, 1087`), link steps, ELF packaging,
`result.steps` entry shapes, diagnostics parsing (`full-worker.js:800`),
pruned fallback attempts (`full-worker.js:564-577, 725-748` — pool state is
per-attempt; a full-pack retry creates a fresh pool), and all legacy suite
modes in `worker.js` except `buildLibrary`'s TU loop (second step, §7).

## 5. RAM math (honest)

Per TU worker, retained for the build's duration:

| Component | Size | Source |
|---|---:|---|
| `clang.wasm` compiled module | 80,735,841 B file; compiled immutable/code **est. 80–160 MB** (unmeasured — measure via `performance.memory` in prototype) | `toolchain.js:38`; compile evidence: `moduleCompileMs:175` in `web/FULL-UI-REPORT.json` (one fast machine) |
| Guest instance linear memory during clang | **unknown**; budget 256–512 MB/worker for large TUs | must be measured; grows with TU size/preprocessed output |
| Pack tar buffer (views) | RP2040 pruned 64.9–72.4 MB tar; RP2040 full 85.3–94.8 MB; ESP32 pruned 59.9–141.6 MB; ESP32 full 136.2–179.1 MB | Doc 1 §3 (`tarBytes` column) |
| Include VFS | `include.tgz` 1,111,224 B compressed; unpacked few MB (views) | `dev-server.mjs:157`, `toolchain.js:353-376` |
| Lib/aux packs, source, `.o` | pack-dependent; `.o` results held in main too | — |

Plus the **main worker retains the same module+packs+VFS** throughout
(mounted at `full-worker.js:592-612`, released only in the build `finally`).
Worst realistic case — ESP32 full, pool of 2, large TUs:
2 × (~120 MB module + ~170 MB tar + ~350 MB guest) + main (~290 MB + guest
during its own steps, though main is idle-blocked-not-running during TU
phase) ≈ **1.6–2.0 GB**. On a 4 GB laptop/phone that risks OOM-killing the
tab; on a desktop with ≥8 GB it is tolerable. Hence the caps in §1
(ESP32 ≤2, others ≤3, and `min(that, navigator.hardwareConcurrency − 1)`
with `hardwareConcurrency` read in the main worker), and the ≥5-miss gate:
below it the startup RAM is never spent. These caps are starting heuristics;
the prototype must log `performance.memory.usedJSHeapSize` per worker
(Chrome) at init/job boundaries and retune before any default-on (§8).

## 6. When it wins, when it loses

Break-even in wall time, pool startup `S` per worker (module compile +
pack fetch/decompress/verify, §3A — budget 0.5–3 s, parallel across workers
so paid once in wall time) vs sequential sum of TU compile times `T`:

- **Wins**: `uncachedTUs ≥ 5` with non-trivial sources. ZIP-library builds
  (`worker.js:932-971`, arbitrary user libraries — tens of TUs, no object
  cache hits on first build) are the prime target; large multifile sketches
  second. Example shape: 12 TUs × 800 ms = 9.6 s sequential vs ~2 s startup
  + ⌈12/3⌉ × 800 ms ≈ 5.2 s pooled.
- **Loses**: 1–3 TUs (the common case — the multifile fixture's util.cpp is
  20 ms, sketch 309 ms, `web/MULTIFILE-REPORT.json`); fully/partially cached
  builds (hits are 0 ms in main, §2 — pool sees only misses, and <5 misses
  ⇒ no pool); ESP32 builds with few TUs (largest per-worker init cost,
  §5 tar sizes); single-sketch-TU builds (nothing to parallelise — sketch
  compile stays in main by design §4.5).
- **Gate (v1, tune from prototype telemetry)**: spawn pool iff
  `misses ≥ 5` **and** `Σ sourceBytes(misses) ≥ 64 KiB`. Both numbers are
  deliberately conservative; the telemetry in §8 exists to retune them.

## 7. Minimal prototype plan (files)

| File | Change |
|---|---|
| `web/run-tool.js` (**new**) | Verbatim move of `runTool` (`worker.js:62-95`) + `PREOPENS` (`worker.js:16-18`), importing `WASIHost/createWasiImports/WasiExitError` from `./wasi.js` as today. Exported: `runTool`, `PREOPENS`. |
| `web/tu-worker.js` (**new**) | Module worker: `tu-init` (getModule/getFs/getPack×specs/getAuxPack/getStm32Sysroot, forward progress), `tu-job` (set source in a *persistent per-worker files Map* built at init + headerTabs; `runTool`; post `tu-result` with transferred `outBytes`); `releaseToolchainCaches()` on `tu-shutdown`/before exit. Files Map per worker is built once at init and reused — `runTool` reads/writes it exactly as main does (`wasi.js:55-57`). |
| `web/worker.js` | Import `runTool/PREOPENS` from `./run-tool.js` (delete local defs); `fullCtx` gains `createTuPool` (pool implementation may live here or in `web/tu-pool.js` imported here — keep it in worker.js for the prototype: ~120 lines hasOwnProperty-free); build `finally` (`:1017-1023`) terminates the per-build pool reference stored on `fullCtx`. |
| `web/full-worker.js` | `compileUserTabs`: extract cache-lookup; pool branch per §4.2/4.3 with sequential fallback; step entries gain `pool:true`. Second step: same helper for ZIP loops (`:448-462`, `:1091-1101`). No signature changes to `cachedCompileStep`/`step` — pool path constructs identical step objects. |
| `web/toolchain.js` | **No change for v1.** (Option B in §3 would retain compressed bytes in `getPack` — v2.) |
| `web/full-ui.js` | Plumb an A/B switch for testing: `?tuPool=0|1` → `cfg.tuPool` (pattern follows the `strictPacks` query handling at `full-ui.js:1839-1845`). Default off until §8 passes. |
| `web/dev-server.mjs`, `.github/workflows/pages.yml` | No change: `tu-worker.js`/`run-tool.js` are ordinary static modules under `web/` (copied `cp -R web/. site/`, `pages.yml:33`). |

Message schema: §4.1. Pool sizing: §1/§5 formula, computed in main from
`misses.length` and the board family (`cfg.family`, already on cfg).

## 8. Test plan (byte-identity is the gate)

The claim to prove: **pool-built ELF ≡ sequential-built ELF, byte for byte**,
per TU object and final artifact. Same module bytes, same argv, same VFS
path set (§2) ⇒ clang output should be identical; any divergence (DWARF
comp-dir, inode-derived ordering — `wasi.js:44-48` is path-derived, hence
worker-independent) will surface as a hash mismatch, which is the point.

1. **Fixture**: a ≥6-TU sketch (extend the `web/MULTIFILE-REPORT.json`
   fixture pattern: main.ino + helpers + several .cpp tabs with cross-TU
   calls, one .h tab). Plus a ZIP-library fixture with ≥8 small TUs
   (exercises `buildLibrary` path in step 2).
2. **A/B run**: build with `?tuPool=0` (sequential) and `?tuPool=1`; capture
   per-step `sha256` (recorded today at `full-worker.js:286`) for every TU
   and the final artifact sha256. Assert: per-TU object hashes equal by TU
   index; `steps[]` (minus `ms`/`pool` fields) equal in order and content;
   final ELF passes `node eval/hash-gate/check.mjs --reference <seq.elf>
   --candidate <pool.elf> --board <id>` with exit 0 (the gate is
   sha256-equality only, `eval/hash-gate/check.mjs` header).
3. **Failure fixture**: syntax error in TU #3 of 6. Assert `result.error`
   names TU #3 (lowest-index fatal, §4.3), no link step ran, `steps[]` is in
   canonical order despite parallel completion, stderr verbatim.
4. **Cache fixture**: second identical build ⇒ zero pool spawns (assert no
   `tu-init` progress), all steps `(cached)`, ELF hash unchanged.
5. **Pool-crash fixture**: test-only hook (`?tuPoolKill=1`) terminates pool
   workers at init ⇒ build completes via sequential fallback, ELF hash
   equals sequential reference, result carries a visible `poolFallback`
   note (never silent).
6. **RAM/startup telemetry**: prototype logs per-worker
   `performance.memory` (where available) + init ms breakdown (module
   compile / pack verify) behind the A/B flag; retune §6 gate and §5 caps;
   only then consider default-on. Also re-run the existing multifile
   evidence (`web/MULTIFILE-REPORT.json` checks) and determinism suites
   (`packs/test-rp2040-deterministic.mjs` et al.) with pool on.
7. **Regression guard**: 1–3 TU builds must be *identical in behaviour* to
   today (gate §6 ⇒ sequential path untouched code-for-code).

## 9. Risks and open measurements

- **Startup cost is estimated, not measured in-browser.** The 0.38 s node
  verify bound and 175 ms module-compile evidence point in opposite
  directions; the prototype's first job is measuring browser init breakdown
  (§8.6) before the §6 gate is trusted.
- **Guest memory per clang instance is unknown** (§5) — the largest RAM
  uncertainty. A single huge TU (e.g. generated parser table) could make
  even pool-size 2 unsafe on small devices; the gate should also skip the
  pool when any single TU exceeds a source-size ceiling (start: 512 KiB)
  until measured.
- **Synchronous execution cuts both ways**: a wedged TU worker cannot be
  cancelled without `terminate()` (which discards its in-flight job — §4.3
  fallback covers this), and each pool worker blocks its own thread for the
  full compile (fine — that's the parallelism), while main stays responsive
  during TU phase (a UX bonus sequential builds don't have: today the
  single worker blocks on every TU).
- **Safari**: module workers + Cache API + `compileStreaming` behaviour
  differs; the pool must degrade to sequential on *any* worker-construction
  or init error (§4.3) — treat Safari support as "fallback-correct", not
  "pool-supported", until measured.
- **Interaction with Doc 1**: layered packs (§5.3 of Doc 1) change `getPack`
  spec shape (`layers[]`). Option A init passes specs through unchanged, so
  the pool survives dedup either way; landed *after* dedup it would only
  need to forward `layers`. Landing the pool's init contract first and then
  changing pack specs underneath it is avoidable churn — see the ordering
  recommendation in the handover report.

## Appendix: current-code index for implementers

| Concern | Location |
|---|---|
| Fresh instance per step, shared Map | `web/worker.js:62-95` (`runTool`), Map contract `web/wasi.js:55-57` |
| Sequential TU loop + cache | `web/full-worker.js:175-213` (`cachedCompileStep`), `:229-276` (`compileUserTabs`), `:279-297` (`step`) |
| ZIP TU loops | `web/full-worker.js:448-462`, `:1091-1101`; `web/worker.js:909-986` |
| Module/VFS/pack singletons | `web/toolchain.js:223-271` (`getModule`), `:353-376` (`getFs`), `:486-587` (`getPack`) |
| Cache release per build | `web/toolchain.js:599-606`; call sites `web/worker.js:995-998`, `:1017-1023` |
| Worker construction pattern | `web/app.js:9`, `web/full-ui.js:67` |
| Byte-identity gate | `eval/hash-gate/check.mjs` (exit 0 iff sha256 equal) |
