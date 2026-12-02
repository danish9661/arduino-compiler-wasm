# `src/compile/` — PROTOTYPE, integration contract for the real frontend lane

**These files are PROTOTYPE contracts in the `wasm-compiler` worktree, not in
`OpenHW-studio-frontend/src/compile/`. The real frontend repo is absent here.
Nothing is wired into the app, no toolchain runs, no ELF is produced, no engine
executes it, and no build/execution claim is made.**

## Exact file list

| File | Status | What it captures |
|---|---|---|
| `client.ts` | **PROTOTYPE / stub** | `compileCode()` request shape; no worker endpoint, no compile server |
| `worker.ts` | **PROTOTYPE / stub** | plans steps from a pack plan; refuses to fake a build; no WASI execution |
| `wasi.ts` | **PROTOTYPE wrapper** | wraps the tested `eval/wasi-host/wasi.mjs` host |
| `toolchain.ts` | **PROTOTYPE / stub** | `compileStreaming` once, fresh instance per run, Cache API fetch |
| `plan.ts` | **PROTOTYPE / tested** | `{{IN}}/{{OUT}}/{{INCLUDES}}/{{OBJS}}/{{LIBS}}/{{DEFINES}}` substitution + `flagsHash` refusal |
| `hash.ts` | **PROTOTYPE / tested** | exact port of the canonical pack-format hash recipe + sha256 `fileSignature` |
| `pack.ts` | **PROTOTYPE / tested on a real pack** | reads meta.json/plan.json from a real `pack.tar.br`, checks meta↔plan flagsHash and provenance |
| `link.ts` | **PROTOTYPE / tested** | selects a link step, substitutes `--script={{LINKER_SCRIPT}}`, refuses unsupported families |
| `package.ts` | **PROTOTYPE / tested** | artifact path + runner key per family (hex/uf2/elf/merged-bin), refuses unsupported families |
| `cache.ts` | **PROTOTYPE / tested** | plan §6.5 key contract + `fileSignature()` invalidation (delegates to `hash.ts`) |
| `diagnostics.ts` | **PROTOTYPE / tested** | clang/lld stderr → diagnostics, path mapping, WASI trap classification |
| `test-plan.mjs`, `test-pack.mjs`, `test-cache.mjs`, `test-diagnostics.mjs` | tests | Node-runnable; no wasm compile, no execution |

`test-pack.mjs` reads the **real** rp2040 pack at
`/home/danish1075/Pictures/wasm-compiler/dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd`
**read-only**. It never writes to the main folder.

## Aligned hash contract (no more prototype divergence)

`hash.ts` is a byte-for-byte port of `packs/pack-format.mjs` (read-only reference):

```
flagsHash = sha256(canonicalJSON({ defines, flags }))
canonicalJSON: object keys sorted at every level; arrays preserved in order
flags      = plan.abiFlags, or abiFlagsFrom(step argv) when a plan lacks it
```

`plan.ts::computeFlagsHash()` delegates to that shared recipe, so it now
**reproduces the real pack's hash**: the test asserts equality both with an
independently computed canonical-JSON fixture and with the actual rp2040
`plan.json` (`608479fd…f035`). Array order is part of the ABI contract, so
reordering defines or flags changes the hash. For real packs `pack.ts` still
checks `meta.flagsHash === plan.flagsHash` plus provenance before use.

Session ELF invalidation (plan §6.5) is also sha256 now:

```
fileSignature = sha256(canonicalJSON({
  files: { <sorted name>: { bytes: <length>, sha256: <bytes sha256> } },
  libs:  <sorted resolved library SHAs>,
  packs: <sorted { path: sha256 }>,
  toolchainVersion
}))
```

A changed file byte/name, library SHA, pack hash or toolchain version changes
the key; undo returns to the original key and reuses the cached ELF with **0
compiles**. The old FNV prototype hash is gone. `CACHE_KEYS.object()` also uses
sha256 over argv.

## Diagnostics mapping (prototype only)

`diagnostics.ts` parses clang `file:line:col: severity: message` and lld
`ld.lld: error: …` lines into `{file,line,col,severity,message,snippet}` with the
source/caret snippet. `mapPath()` maps:

- `/project/<tab>` → editor tab `<tab>` (editable);
- `/lib/<name>/…` → library `<name>`, **read-only** file;
- anything else (e.g. `/core/…`) → `other`, no editor jump.

Traps (plan §6.7): `classifyTrap()` treats a `WebAssembly.RuntimeError` with
**prior stderr** as a normal failed step (`trapped:true`, no crash report), and
one with **empty stderr** as a genuine tool trap, producing exactly
`compiler crashed (<tool>, <step>)`. A plain `Error` is not a trap. No frontend
diagnostic panel is wired here.

## Wired vs stubbed

- **Tested logic:** placeholder substitution, canonical flagsHash, pack
  integrity/provenance, link-step selection, artifact selection, cache
  keys/invalidation, undo reuse, diagnostics parsing and trap classification.
- **Stubbed / not wired:** actual clang/lld/objcopy execution, WASI process
  spawning (impossible by design), boolean UF2/merged-image packaging, worker
  messaging, engine loading, and any UI rendering of the parsed diagnostics.
  These are M1+ work in the frontend repo.

## Rule: no family becomes `ready` on L1 alone

An L1 result (a link that succeeds with 0 unresolved symbols and plausible
section sizes) is **not** enough to flip a family's `ready` flag. Plan §9
requires, per board × sketch cell: a report file with serial transcript and the
matrix needles, plus the matching reference run in the same engine; timing
within ±5 % for `delay`-based tests and ±20 % for cycle-tight ones. Until every
cell passes **L1 + L2**, the family stays `ready:false` and built-in examples
keep their prebuilt ELF with an explicit "compile not available for this board
yet" message. Never reuse a previous ELF when a build fails. This prototype has
produced no L1 result and no L2 evidence.

## Tests

```sh
node --experimental-strip-types --test src/compile/test-plan.mjs
node --experimental-strip-types --test src/compile/test-pack.mjs
node --experimental-strip-types --test src/compile/test-cache.mjs
node --experimental-strip-types --test src/compile/test-diagnostics.mjs
```

Node 22 executes the `.ts` files directly with `--experimental-strip-types`;
there is no TypeScript build step here.
