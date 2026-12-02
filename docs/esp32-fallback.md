# ESP32 §11 fallback reference — honest prebuilt ELF path

No UI repository exists in this worktree. `packs/esp32-fallback.mjs` is a **reference module**
for the main lane: it encodes the behaviour required by plan §11 when a family is not `ready`.

## Contract

`resolveEsp32Fallback({ ready, buildResult, prebuiltIndex, fqbn, sketch })`:

| Situation | Result |
|---|---|
| `ready=false`, browser build failed (or not attempted) | selects `prebuiltIndex["<fqbn>/<sketch>"]` and sets `message` to exactly **"compile not available in browser for this board yet; running prebuilt firmware"**; `buildOk` stays `false`; `level='PREBUILT'`; `claims={L1:false,L2:false}` |
| `ready=false`, browser build succeeded | still uses the prebuilt ELF and the honest message — a not-ready family does not expose in-page compile (plan §11/D6) |
| `ready=true`, build failed | **throws `FallbackError('READY_BUILD_FAILED')`** — a ready family must report the failure, never silently swap in older firmware (agent.md §1.1) |
| `ready=true`, build succeeded | uses the candidate ELF, no message |
| missing prebuilt | throws `FallbackError('NO_PREBUILT')` naming the exact `<fqbn>/<sketch>` key |

`assertNotRelabelled(result)` throws `FAKE_PASS` if a prebuilt fallback is ever marked
`buildOk:true`, and `FAKE_LEVEL` if it claims L1 or L2.

## Test evidence

`node packs/test-esp32-fallback.mjs` → **ALL PASS** (13 checks): exact prebuilt sha for classic
(`f991c441…`) and C3 (`e72f0b11…`), exact message string, failure preserved, no level claims,
ready-family refusal, missing-prebuilt error, and the forged-pass guard. This proves the
reference contract only — it is not a browser run.

## R1 thunk result is unchanged (measured with the real fork)

`packs/esp32-thunk-probes.mjs` exercised the out-of-range `call8` fixture with the **downloaded,
sha-verified Espressif clang/lld 22.1.4** (`eval/m0/esp32/native-seam/thunk-probes/results.json`,
20 combinations logged):

- Compile options accepted: baseline `-mcpu=esp32 -fintegrated-as`,
  `-mtext-section-literals`, `-Xclang -target-feature -Xclang +call8`,
  `-Xclang -target-feature -Xclang +density`, and `-mlongcalls` (accepted but **unused**, with
  `argument unused during compilation`). `-mcmodel=medium|large` are rejected by the target.
- Link options probed: `-T far.ld`, `-T far.ld --pic-veneer`, `-T far.ld --emit-relocs`, and
  `--section-start=.text.caller=0x40000000 --section-start=.text.far=0x40100000`.
- **No combination produced a thunk** (`thunk:false` in all 20 results). All script-mode links
  fail with `R_XTENSA_SLOT0_OP out of range: 262143 is not in [-131072, 131071]`; some
  `--section-start` runs additionally report `improper alignment for relocation
  R_XTENSA_SLOT0_OP: 0x2 is not aligned to 4 bytes`. Binary strings contain Xtensa relocations
  but no Xtensa thunk/veneer insertion path (only COFF/ARM thunks).

**Conclusion: R1 is confirmed with the correct fork. No flag fix exists in this version.**
Classic ESP32 therefore runs the prebuilt ELF and displays the exact message above; no L1/L2 is
claimed.
