# AVR CI workflow — what it proves

Workflow: `.github/workflows/avr.yml` (this worktree only). It runs on `ubuntu-latest`,
pins `arduino-cli 1.5.1` and `arduino:avr@1.8.8`, fixes `SOURCE_DATE_EPOCH=0`, and preflights
disk (≥5 GB), node, the CLI version, the installed core and the tool paths before building
anything. The lane's scripts use absolute tool paths from the authoring machine; the
preflight installs a documented symlink shim for the runner (no source, pack or core is
edited by the shim). Parameterising those paths is a future cleanup, not a CI blocker.

## Exact runner steps

1. `actions/checkout@v4`.
2. Preflight: `df -h`, node version, download/install pinned `arduino-cli 1.5.1`,
   `core update-index`, `core install arduino:avr@1.8.8`, apt `clang llvm lld`,
   rustup `1.96.0` (LLD 22.1.2) and `stable` (LLD 23.x), create tool-path symlinks.
3. Rebuild the four core packs: `node packs/build-cores-avr.mjs --fqbn <uno|nano|mega|leonardo>`.
4. `node packs/build-libs-avr.mjs --all`, `node packs/build-catalog-avr.mjs`,
   `node packs/test-catalog.mjs`.
5. `node packs/build-golden-avr.mjs`, `node packs/test-golden-avr.mjs`.
6. `node eval/m0/avr/libs-consumption.mjs`.
7. `node packs/test-avr-all.mjs` — 9 suites, expected 9/9 and 77/77 checks.
8. Refuse `ready:true` without L2: grep for the flag, `node packs/avr-release-gate.mjs`,
   `node packs/test-avr-release-gate.mjs` (forged-ready negative case).
9. Append an explicit **no L2** summary to `$GITHUB_STEP_SUMMARY`.
10. `actions/upload-artifact@v4` publishes `dist/packs/**`, `eval/golden/avr/**`,
    `eval/m0/avr/*.json`, `REPORT.md`, `README.md`.

## What CI proves (LOCAL/CI-verifiable)

- Deterministic core packs for 4 boards and 5 library packs; canonical `verify.mjs` gate.
- Catalog integrity (sha256/bytes/flagsHash parity, no fake `verified:true`).
- Reference golden identity (hash + section sizes) from real `arduino-cli` firmware.
- Native clang↔GCC L1 seams: 0 strong undefined, sizes inside plan §9.1 bands.
- Resolver, evidence-checker and release-gate contract tests; no `ready:true` is allowed.

## What remains CI-ONLY / UNVERIFIED

| Gate | Status | Why |
|---|---|---|
| `clang.wasm` + WASI host build | UNVERIFIED | toolchain job not in this lane; no browser module |
| Browser pack consumption through `src/compile` | CI-ONLY | frontend lane owns the runtime; resolver here is a prototype |
| Engine L2 (serial transcript, needles, telemetry) | UNVERIFIED | no engine in CI workflow; no `serial.txt`/`telemetry.json` generated |
| L3 physical hardware | UNVERIFIED | no real board |
| `npm run build` for the frontend | CI-ONLY | not run here (no `src/compile` edits) |
| Family/board `ready` | always false | release gate refuses without L1+L2 serial/needle reports |

The workflow **never claims L2**; its step summary says so explicitly, and the golden hashes
are reference identity, not runtime evidence (`docs/avr-golden.md`).

## Rollback / core bump

A core bump changes three coupled things; roll back by reverting the version string:

1. Core version: `AVR_CORE_VERSION` in the workflow and `coreVersion` in the pack builders.
2. `flagsHash`: recompute from the new `compile_commands.json`; the pack directory name
   changes (old pack stays immutable — never overwrite). The catalog is regenerated from
   the new packs, so every library row's hash path and `coreFlagsHash` change with it.
3. Golden vectors: re-run `node packs/build-golden-avr.mjs` and `node packs/test-golden-avr.mjs`
   so `eval/golden/avr/**` reflects the new real reference firmware; record old vs new
   sha256 in `REPORT.md`.

Rollback string: set the core version back to the previous pinned value (e.g. `1.8.8`),
rebuild packs/catalog/golden from that version, and keep AVR `ready:false` until an engine L2
run exists. A mismatched `flagsHash` is stop-the-line: refuse to link/report, never reuse a
previous ELF.
