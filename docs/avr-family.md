# AVR family verdict matrix (per board × gate)

Evidence-only. A cell is `VERIFIED-LOCAL` only when a command was run in this worktree and
its artifact is recorded; otherwise `UNVERIFIED`. There is **no aggregated pass** and no
board is `ready`. L2 requires an engine, which does not exist here.

| Board (FQBN) | Pack built + `verify.mjs` | L1 native seam (clang sketch + GCC core + lld → hex) | L2 needle run | Browser pack consumption | `ready` |
|---|---|---|---|---|---|
| uno — `arduino:avr:uno` | **VERIFIED-LOCAL** — 950,205 B, sha `c4c2bd78…`, flagsHash `c258fcb9…` | **VERIFIED-LOCAL** — 3 canaries: F() 2,708 B `.text`/192 B RAM, plain 2,642/212, wide 5,664/234; 0 errors, 0 strong undefined; lld 22.1.2 + 23.1.1 | **UNVERIFIED** — fixtures pending, no serial/telemetry | **UNVERIFIED** — no wasm toolchain/browser | **`false`** |
| nano — `arduino:avr:nano:cpu=atmega328old` | **VERIFIED-LOCAL** — 951,384 B, sha `384ec62a…`, flagsHash `7ea73029…` | **VERIFIED-LOCAL** — `seam-other-boards.json`: `.text` 2,714 vs GCC 2,684 (+1.12%), RAM 192 = 192, 0 strong undefined, lld exit 0 | **UNVERIFIED** | **UNVERIFIED** | **`false`** |
| mega — `arduino:avr:mega:cpu=atmega2560` | **VERIFIED-LOCAL** — 960,675 B, sha `f09e455f…`, flagsHash `1f9bcfad…` | **VERIFIED-LOCAL** — `.text` 3,338 vs 3,416 (−2.28%), RAM 192 = 192, 0 strong undefined, lld exit 0 (avr6 script/libs) | **UNVERIFIED** | **UNVERIFIED** | **`false`** |
| leonardo — `arduino:avr:leonardo` | **VERIFIED-LOCAL** — 968,415 B, sha `68c53f0b…`, flagsHash `5556439b…` | **VERIFIED-LOCAL** — `.text` 5,052 vs 5,022 (+0.6%), RAM 156 = 156, 0 strong undefined, lld exit 0 (quoted USB defines tokenized) | **UNVERIFIED** | **UNVERIFIED** | **`false`** |
| attiny85 — `arduino:avr:attiny85` | **UNVERIFIED — BLOCKED** — no pack exists | **UNVERIFIED** | **UNVERIFIED** | **UNVERIFIED** | **`false`** |

**Evidence checker is ready but no L2 result exists.** `packs/avr-evidence-check.mjs`
validates fixture evidence shape, transcript normalization and canonical needle vocabulary
(`eval/fixtures/needles.json`); it refuses pass/fail when `serial.txt`/`telemetry.json` are
missing and rejects invented needle names. `packs/test-avr-evidence-check.mjs` → 10/10 cases,
and it is the 8th suite in the aggregate (8/8). The checker is **not an engine**: every L2
cell above remains `UNVERIFIED` and every `ready` flag stays `false`.

## Per-gate evidence and reasons

### Pack built + verified
`node packs/build-cores-avr.mjs --fqbn <FQBN>` for each of the four harvestable boards;
`node packs/verify.mjs dist/packs` → **4/4 packs OK**. Board identity (mcu, F_CPU, variant,
bootloader) is harvested from `boards.txt`; linker script/`-Tdata` from the pinned avr-gcc
device spec. Pack bytes are deterministic (`SOURCE_DATE_EPOCH` default 0, no absolute
provenance paths, `ar rcsD`, canonical USTAR). See `docs/avr-pack.md` for sizes/shas.

### L1 native seam
All four harvestable boards were compiled with clang 21 and linked with lld 23 against the
real no-LTO GCC `core.a` from their own pack. Uno uses three canaries (F(), plain, wide);
nano/mega/leonardo use the F() canary measured by `eval/m0/avr/seam-other-boards.mjs`, with
exact commands, unresolved counts and deltas in `seam-other-boards.json`. Every measured
board has 0 strong undefined symbols and is inside the plan §9.1 L1 bands (`.text`
+25%/−10%, RAM ±10%). A pack alone is still not an L1 result — the seam was measured, not
inferred from shared provenance.

### L2 needle run
`eval/corpus/avr/*/fixture.json` are all `status:"pending"` with empty `needles` and
reasons. No engine, no `serial.txt`, no telemetry. Tokens are limited to the canonical
vocabulary in `eval/fixtures/needles.json`; none is invented. The new evidence checker can
validate such files when the engine lane supplies them (10/10 synthetic cases), but it does
not generate them or declare a verdict. No L2 result for any board.

### Browser pack consumption
No `clang.wasm`, WASI host or browser in this lane. `packs/verify.mjs` is only the offline
equivalent; it does not prove the runtime fetches, caches or honours `flagsHash`.

### `ready` flag
Explicitly `false` for **every** board, including those with VERIFIED-LOCAL pack/L1 cells.
The M2 gate (`docs/avr-m2.md`) requires L2 for the corpus plus browser pack consumption;
neither exists. There is no partial or implied readiness.

## attiny85 blocker (exact)

```
$ arduino-cli compile -b arduino:avr:attiny85 <sketch> --build-path <dir>
Error during build: Invalid FQBN: board arduino:avr:attiny85 not found
(exit 1)

$ arduino-cli board details -b arduino:avr:attiny85
Error getting board details: Unknown FQBN: board arduino:avr:attiny85 not found
```

`arduino:avr@1.8.8/boards.txt` has no `attiny85` entry — ATtiny85 support lives in the
separate ATTinyCore package. The family hook therefore keeps a named stub with these exact
errors and fabricates no flags, no defines and no linker script.

## Open gates to flip any cell

1. L1 seams are now measured for all four boards (`seam-other-boards.json`); no further L1 gate remains open for them.
2. Run the corpus fixtures through the engine, capture needles/serial/telemetry → L2.
3. Publish packs and consume them through the real browser compile path → browser gate.
4. Only then consider `ready` for that board; until then it stays `false`.
