# Adversarial UI correctness suite

Drives the **real browser UI** at `http://127.0.0.1:8791/` and records exact
statuses, sha256s and messages to `evidence.json`. No edits to main, `web/`
or upstream; this worktree owns the suite only.

```bash
node tests/adversarial/adversarial.mjs
```

The runner uses the already-running dev server; if `/api/health` is down it
starts `node web/dev-server.mjs` from main and stops it afterwards. Chrome is
`/usr/bin/google-chrome` (override with `CHROME_PATH`), target with
`ADVERSARIAL_BASE`, main checkout with `MAIN_ROOT`. Dependencies are read from
main's `web/node_modules` (`playwright-core`, `fflate`) because this worktree
has no installed packages.

Each case uses a **fresh browser context**, fixed source bytes and a fixed
mtime ZIP fixture, so no IndexedDB state or wall-clock value leaks between
cases. Evidence is overwritten on each run.

## Cases

1. `stale-artifact` — valid Uno build shows an artifact; a rebuild with an
   unclosed `{` must be `FAILED`, show the exact clang stderr verbatim, hide
   the artifact and remove the old SHA from the DOM (including `innerHTML`,
   `innerText` and the CLI report).
2. `cache-poison` — build A, build B, restore A under the same FQBN: assert the
   result-cache hit returns A's exact SHA with 0 compile steps (never B's).
   Then change a library selection: assert a different artifact or a named
   error, never A's cached SHA.
3. `bad-lib-selection` — for one `installable-not-packed` and one
   `not-applicable-to-family` row, assert disabled input, exact status and
   exact reason; then tamper with the exposed selection set and assert no pack
   is silently substituted (build SHA stays at the core-only baseline and
   `libraries` is empty).
4. `zip-mismatch` — a wrong `zip:sha256:` manifest must give
   `E_ZIP_HASH_MISMATCH` with exact expected/actual hashes, no ZIP object and
   no visible artifact. `zip-mismatch-after-prior-artifact` repeats it after a
   successful firmware build as a strict UI-state hygiene probe; its two
   failing checks are documented as finding F1 (state residue, not a compiler
   lie).
5. `fqbn-switch` — select Uno libraries, build, switch to Pico with the same
   source: assert the library table is the Pico FQBN's exact 100 rows and
   counts, selection/checkboxes are empty, source is preserved, and the Pico
   build carries no Uno library pack.

## Honesty

Compile artifacts only. The toolchain is the hash-pinned reference
`clang.wasm`; no engine run, no L2 verification and no board/family ready
claim. Every reported SHA and message is read from the live page, not
synthesised.
