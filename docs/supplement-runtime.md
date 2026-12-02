# Supplement runtime contract (`src/compile/plan.ts`)

The **frontend lane owns** `OpenHW-studio-frontend/src/compile/plan.ts`. This
document is the exact contract the reference implementation in
`packs/supplement-merge.mjs` exercises. Do not reimplement flag parsing here.

## Keys and fetches

```
baseKey        = (family, fqbn, coreVersion, flagsHash)
baseURL        = /cores/<family>/<coreVersion>/<fqbn-slug>/<flagsHash[:8]>/pack.tar.br
supplementKey  = (family, flagsHash, sketchSignature, mode)
supplementURL  = /supplement/<family>/<flagsHash>/<sketchSignature[:12]>/<mode>/pack.tar.br
mode           = delta | full
```

`sketchSignature = sha256(canonicalJSON({ source: <.ino text>, includes:
[[name, sha256(bytes)], ...] sorted by name }))` — computed by the prototype
pass before fetching. All fetches are Cache-API backed and immutable (plan §5.5).

## Steps, in order

1. **Resolve** `sketchSignature` from the project files. Compute the supplement
   URL. Never guess a different signature: a miss is a named error, not a
   fallback.
2. **Verify the base pin.** Read `supplement.meta.basePackSha256`; hash the
   cached base pack bytes. If they differ, refuse:
   `SupplementMergeError: base pack hash mismatch: …`. Do not re-fetch or
   silently use the full 14.68 MB pack.
3. **Verify flagsHash.** Recompute from the project plan; compare with
   `basePlan.flagsHash` and `supplement.meta.flagsHash` / `plan.flagsHash`.
   Any difference is a stop-the-line error (agent.md §1.4).
4. **Verify the supplement offline** with the same checks as
   `packs/verify.mjs` (every sha256, no unreferenced file, schema, flagsHash).
   No network during a build once cached.
5. **Materialize** `base files + supplement files` into the in-memory FS,
   supplement wins on key collisions. Create empty directories for every
   `-I`/`-isystem` path in the merged include list (tar carries no empty dirs).
6. **Merge plans** with `mergeSupplementPlans({ basePlan, deltaPlan,
   baseObjects, libraries, out })`:
   - `flagsHash` must be identical; `abiFlags` must be identical.
   - `includes` and `defines`: dedupe **preserving order**; `-isystem` and
     `-I` are TWO-token flags — dedupe the pair, never the bare flag token.
   - objects: `baseObjects` then `deltaPlan.extraObjs`, dedupe by normalized
     path (strip leading `/`). No duplicate object may reach `ld.lld`.
   - fill `{{IN}}`, `{{OUT}}`, `{{INCLUDES}}`, `{{DEFINES}}`, `{{OBJS}}`,
     `{{LIBS}}`, `{{LINKER_SCRIPT}}`; no placeholder may remain in the link
     argv. Compile argv intentionally keeps `{{IN}}`/`{{OUT}}` for the caller.
7. **Compile** the generated TU with `clang.wasm` using `compileArgv`. If a
   header cannot be opened and its name appears in `meta.omitted.headers`,
   throw `OmittedPackFileError` with that full name — never continue with a
   different include root.
8. **Link with `ld.lld` directly** (no driver, no `-Wl,`) using `linkArgv`.
   `extraObjs` are appended to `{{OBJS}}` — they include compiled library
   objects (`obj/lib/<Lib>/*.o`) and individual archive members
   (`obj/extra/<archive>/<member>`). If a needed symbol remains undefined and
   maps to `meta.omitted.objects` or `.archiveMembers`, throw a named error.
9. **Package** with `llvm-objcopy` (`objcopyArgv`), then UF2 via plan §6.6
   (out of M0 scope; not claimed here).

## Failure rules

- No supplement, or a supplement whose signature does not match: named error.
  **Never** fall back to the accepted 14,679,678 B pack implicitly. Falling
  back is only allowed when the user explicitly selects the full pack as base.
- Base hash mismatch, flagsHash mismatch, ABI-flag difference: refuse to link.
- Omitted file requested: `OmittedPackFileError` naming the exact file.
- A failed build discards the previous artifact (agent.md §1.1).

## Reference test

`node packs/test-supplement-merge.mjs` runs the merge against the **real**
base pack + 106 KB delta from `dist/packs`, checks dedupe and stop-the-line
errors, then executes the merged compile+link with native clang/ld.lld and
asserts an ARM soft-float ELF with 0 undefined globals. This is the behaviour
`plan.ts` must reproduce; the frontend lane owns the TypeScript implementation.
