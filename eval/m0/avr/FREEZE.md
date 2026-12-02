# AVR lane — FREEZE

**Date:** 2026-11-27 (Fri)
**Worktree:** `/tmp/opencode/wasm-m0/avr`, branch `m0/avr` (no commits/pushes made by this lane)

## Final aggregate (`packs/test-avr-all.mjs`)

```
10/10 suites passed; 77/77 checks; 9 packs verified
wrote eval/m0/avr/all-tests.json
```

Per-suite exit codes/totals are in `all-tests.json`. The 10 suites are:
progmemo (12), linker-script (15), family-hook (17), determinism (14), pack-verify (9 packs),
run.sh (marker), seam-other-boards (marker), evidence-check (10), release-gate (9),
release-gate-cli (marker).

## Pack shas (canonical, immutable)

flagsHash for all packs: `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03`

| Pack | bytes | sha256 |
|---|---:|---|
| core uno | 950,205 | `c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224` |
| core nano (atmega328old) | 951,384 | `384ec62a3c9eb36e14a51bb917b312049a7a29aaa3436c4e9294463a5649be72` |
| core mega (atmega2560) | 960,675 | `f09e455fc01c5535c51e12d0ec0f56c4f8fddf013e2fc99f7c85f676b074eceb` |
| core leonardo | 968,415 | `68c53f0bceac9007db3c49ae3e41b78a1b441163bf764f1097e2774b36617eb3` |
| lib EEPROM 2.0 | 3,374 | `8b1d03cf47ef7b7b53004f9a8c3377aadd812610e30c5dc27b32c3a5eb075205` |
| lib HID 1.0 | 4,668 | `f6db97834fe4b4a5d9376ddffa08064f54fc9f4db0468402367a262f8c914d1b` |
| lib SoftwareSerial 1.0 | 9,614 | `042f4e3e8fda6a81bf1816673a4532f119f5f971e56de2ed849d97de63b276a1` |
| lib SPI 1.0 | 7,174 | `1418069cd9fd948ff25d17653b053ae15f07829ea865b71afaeeb6bb3868743c` |
| lib Wire 1.0 | 16,651 | `8d89a590cd057051d457c3b7df08aca34e78d61e94f12e9c5c97b9b1ebefc76c` |

`node packs/verify.mjs dist/packs` → 9/9 packs OK. Golden vectors: 9, `golden-test.json`
146/146. Catalog: 5 rows, `test-catalog.mjs` 41/41. No `ready:true` found in
`eval/m0/avr`, `eval/corpus` or `dist/packs`.

## Freeze statement

This lane will **not** modify upstream Arduino core or library source (all transforms are
copy-only inside this worktree), will **not** hand-add ABI flags, and will **not** flip any
board or family `ready` flag without real L2 serial + needle reports from an engine. L2,
browser pack consumption and the wasm toolchain remain **UNVERIFIED**. CI workflow
`.github/workflows/avr.yml` parses and enforces the same refusal.

From here onward: maintenance only — re-run `packs/test-avr-all.mjs` and report regressions.
No new feature work without a new instruction.
