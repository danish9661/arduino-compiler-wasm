# First-run benchmark protocol (required by plan §10)

This document is the procedure. **No timing result exists in this worktree.**
`eval/bench-first-run.mjs --dry-run` only checks that the script contains these
steps and prints the named blockers; it emits no numbers and no verdict.

## Preflight (must pass before any measurement)

```bash
curl -fsS http://localhost:5173         # Vite dev server alive
curl -fsS http://localhost:5000/api/health  # backend reference builder alive
export TMPDIR=TEMP=TMP=<repo>/.tmp-vitest
```

Both health checks must succeed. If the app cannot serve or the engine adapter
is a stub (`ADAPTER_PRESENT=false`), stop: do not report a number.

## Fresh profile

1. Launch Chromium with a **brand-new empty `--user-data-dir`** (no reused
   Cache API, IndexedDB or HTTP cache). Record the directory and Chromium build.
2. Confirm origin storage is empty: clear site data for the app origin, then
   verify `navigator.storage` / Cache API has no `toolchain/<version>` or
   `cores/<family>/...` entries.
3. Serve toolchain, packs, catalog with `Cache-Control: public,
   max-age=31536000, immutable` and an accurate `Content-Length` on the
   brotli-compressed `clang.wasm` (plan §5.1/§5.5).

## New tab + third edit (unthrottled)

1. Open a **new tab** to the app URL (`--url`, default `http://localhost:5173`).
2. Load a sketch that exercises the compile path (not a `fixed-bin` board).
3. Wait for the toolchain + core pack + catalog fetches to finish; record wire
   bytes from the network panel (`toolchain`, `pack`, `catalog` separately).
4. Press Run and record `t_cold` = wall clock from click to artifact accepted
   by the runner (not merely "ELF produced").
5. Make the **third edit**: change one literal in the sketch, press Run again,
   record `t_edit`. The first two edits warm the JIT/cache and are discarded.
6. Repeat steps 1–5 in a fresh profile **three times**; report the **median of 3**
   for `t_cold` and `t_edit`, with min/max in parentheses.

## Throttled profile

Repeat the full fresh-profile / new-tab / third-edit sequence with CDP applied
**before** navigation:

```
Emulation.setCPUThrottlingRate        { rate: 4 }       // 4x CPU slowdown
Network.emulateNetworkConditions      { offline: false,
                                        latency: 40,   // ms
                                        downloadThroughput: 20e6/8,  // B/s = 2,500,000
                                        uploadThroughput:   ... }
```

Report the same median-of-3 `t_cold`/`t_edit` plus the measured wire bytes.
Compare to plan §10's reference: 6.1–7.8 s unthrottled cold, 14.8–16.1 s throttled
(external reference, measured 2026-10-26), and the ≤12 s desktop cold target.

## What must be in the report

- Chromium version, profile creation method, exact `--url`.
- Per-run: toolchain bytes, pack bytes, catalog bytes, `t_cold`, `t_edit`,
  Cache API hit/miss after the first run, trapped/failed steps.
- Median of 3 and min/max for each of the two profiles.
- Board/FQBN, core version, toolchain version, pack sha256 + flagsHash.

If any build fails, report the failure and discard the old artifact (agent.md
§1.1); a failed run is never counted as a fast run.

## Current blockers in this worktree

- No `OpenHW-studio-frontend` repo or built app → no `--url` target.
- No `node_modules` / served assets.
- Engine adapter is a stub → no runner to accept artifacts.

Until those exist, `node eval/bench-first-run.mjs --dry-run` is the only
supported invocation; it checks structure and prints the blockers above.
