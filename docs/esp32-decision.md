# ESP32 formal go/no-go decision (M0/M2 evidence, 2026-11-27)

## Verdict: **NO-GO for in-browser ESP32 compile; GO for prebuilt-ELF fallback**

All four boards keep `ready=false`: `esp32:esp32:esp32`, `esp32:esp32:esp32c3`,
`esp32:esp32:esp32s3`, `esp32:esp32:esp32c6`. The last two are named stubs with no harvest
profile. No L1 or L2 in-browser claim is made anywhere in this lane.

## Evidence behind the decision

1. **R1 confirmed with the correct fork.** The published `esp-22.1.4_20260825` x86_64 Linux
   tarball (430,529,640 B, sha256 `4700ed4eb331d70d2e8b0846a233b299f43f958d2ab824ce886764d8bd6eb0a1`)
   was downloaded and sha-verified. Its clang lists `xtensa` and its lld links an e_machine-94
   object (2 of 3 M1 checks PASS), but `packs/esp32-thunk-probes.mjs` ran **20 compile/link
   combinations** and **no combination emitted a CALL8 thunk**:
   `R_XTENSA_SLOT0_OP out of range: 262143 is not in [-131072, 131071]`. Accepted compiler
   options (`-mtext-section-literals`, `+call8`, `+density`, `-mlongcalls` unused) and rejected
   ones (`-mcmodel=medium|large`) are recorded in
   `eval/m0/esp32/native-seam/thunk-probes/results.json`. Binary inspection found no Xtensa
   thunk/veneer insertion path. **No flag fix exists in this version.**
2. **Native seam layout blocked.** With the real clang, the classic canary compiles from the
   harvested plan (exit 0). The real lld rejects GNU-ld-only script constructs (`.rtc.dummy`
   location-counter backwards, IRAM0 fit/LMA overflows) with 0 unresolved symbols but no ELF and
   no image parity (`eval/m0/esp32/native-seam/`).
3. **Everything else is reference-side only.** Deterministic core packs verify 3/3 with
   `flagsHash=cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`; app/merged
   images are byte-exact; the C3 pruner links with 0 unresolved globals using diagnostic scripts.
   These prove packaging, not compilation in the browser.

## Fallback behaviour (plan §11 / D6)

When `ready=false` and a browser build fails (or is not exposed), the runner selects the
prebuilt ELF for the **same sketch + FQBN** and emits exactly:

> compile not available in browser for this board yet; running prebuilt firmware

`packs/esp32-fallback.mjs` preserves `buildOk=false`, never claims L1/L2, throws
`READY_BUILD_FAILED` if a ready family's build fails (no silent swap), and throws `NO_PREBUILT`
if the mapping is absent. `packs/test-esp32-fallback.mjs` passes 13/13.

## Rollback string (one per board)

The fallback is selected by the prebuilt ELF artifact key; changing this string rolls the
firmware back without touching the compiler path:

```text
esp32:esp32:esp32     -> prebuilt:esp32:esp32:esp32/blink@sha256:f991c441f989d6382150b3bbf8d8332e2432ad25e23687c512d2f5f5756a0169
esp32:esp32:esp32c3   -> prebuilt:esp32:esp32:esp32c3/blink@sha256:e72f0b115b9ff596e159b8936ea97173d5ce70948cc3c2022a5d163268cfe868
```

Golden identity vectors for both keys (plus merged/app/boot artifacts, section sizes and
core/CLI/flagsHash provenance) are in `eval/golden/esp32/<board>/blink/`; no binaries are copied,
and serial/telemetry are explicitly `status:"pending"`. `packs/test-esp32-golden.mjs` recomputes
all hashes and rejects binaries/fake L2 evidence.

## What would reverse the decision

1. A newer lld (fork release after `esp-22.1.4_20260825`) with real `R_XTENSA_SLOT0_OP` veneer
   insertion — the 20-probe fixture must produce a thunk and `toolchain/check-xtensa.sh` must
   report all three checks PASS.
2. Linker-script layout parity with GNU ld: section offsets (`.flash.appdesc`, `.flash.rodata`,
   `.eh_frame`, `_heap_start`) must match the reference map, and the IDF ASSERTs must pass without
   diagnostic stripping.
3. L1 corpus green (0 unresolved, sizes within plan §9.3 bounds) and L2 serial/telemetry needles
   on an engine. Only then may the owning lane flip `ready` for a board.

Until all three hold, ESP32 runs prebuilt firmware and the UI says compile is not available.
