# AVR lane handoff — frontend / CI

One page. No L2 claim, no ready flag. Worktree `/tmp/opencode/wasm-m0/avr`, branch `m0/avr`.

## Artifact inventory (all real, verified)

**4 core packs** — `dist/packs/cores/avr/1.8.8/<slug>/<flagsHash>/pack.tar.br`, flagsHash
`c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03`:

| board slug | bytes | pack sha256 |
|---|---:|---|
| `arduino-avr-uno` | 950,205 | `c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224` |
| `arduino-avr-nano-cpu-atmega328old` | 951,384 | `384ec62a3c9eb36e14a51bb917b312049a7a29aaa3436c4e9294463a5649be72` |
| `arduino-avr-mega-cpu-atmega2560` | 960,675 | `f09e455fc01c5535c51e12d0ec0f56c4f8fddf013e2fc99f7c85f676b074eceb` |
| `arduino-avr-leonardo` | 968,415 | `68c53f0bceac9007db3c49ae3e41b78a1b441163bf764f1097e2774b36617eb3` |

**5 library packs** — `dist/packs/libs/<slug>/<version>/avr/<flagsHash>/pack.tar.br`:
EEPROM 2.0 / 3,374 B / `8b1d03cf47ef7b7b53004f9a8c3377aadd812610e30c5dc27b32c3a5eb075205`;
HID 1.0 / 4,668 B / `f6db97834fe4b4a5d9376ddffa08064f54fc9f4db0468402367a262f8c914d1b`;
SoftwareSerial 1.0 / 9,614 B / `042f4e3e8fda6a81bf1816673a4532f119f5f971e56de2ed849d97de63b276a1`;
SPI 1.0 / 7,174 B / `1418069cd9fd948ff25d17653b053ae15f07829ea865b71afaeeb6bb3868743c`;
Wire 1.0 / 16,651 B / `8d89a590cd057051d457c3b7df08aca34e78d61e94f12e9c5c97b9b1ebefc76c`.

**Catalog:** `dist/packs/catalog.json` (schema 1, 5 rows, all `verified.avr:false`).
**Golden:** `eval/golden/avr/**/{sha256.json,sizes.json}` — 9 vectors, no binaries.
**Corpus:** `eval/corpus/avr/**` — 7 fixtures, all `status:"pending"`, empty needles;
`eval/fixtures/needles.json` is the canonical vocabulary.
**Reports:** `eval/m0/avr/{report.json,REPORT.md,all-tests.json,FREEZE.md}`; per-topic JSON:
`seam-other-boards`, `libs`, `fpermissive`, `library-resolve`, `golden-test`,
`evidence-check`, `release-gate`, `ci-workflow-check`.

## Reproduce from clean

```bash
cd /tmp/opencode/wasm-m0/avr
for b in arduino:avr:uno arduino:avr:nano:cpu=atmega328old \
         arduino:avr:mega:cpu=atmega2560 arduino:avr:leonardo; do
  node packs/build-cores-avr.mjs --fqbn "$b"
done
node packs/build-libs-avr.mjs --all
node packs/build-catalog-avr.mjs && node packs/test-catalog.mjs
node packs/build-golden-avr.mjs && node packs/test-golden-avr.mjs
bash eval/m0/avr/run.sh
node eval/m0/avr/seam-other-boards.mjs
node eval/m0/avr/libs-consumption.mjs
node packs/test-avr-all.mjs          # 10 suites, 77/77 checks, 9 packs
node packs/avr-release-gate.mjs      # always BLOCKED, ready=false
```

CI equivalent: `.github/workflows/avr.yml` (pins CLI 1.5.1 / core 1.8.8,
`SOURCE_DATE_EPOCH=0`, 5 GB disk preflight, tool-path shim, artifact upload).

## Status split

- **VERIFIED-LOCAL:** deterministic core/library packs and `verify.mjs` 9/9; catalog 41/41;
  resolver 14/14; L1 seams for 4 boards + 5 library packs (0 strong undefined, RAM parity);
  golden 146/146; fpermissive enumeration; evidence-checker 10/10; release gate 9/9.
- **CI-ONLY:** frontend `npm run build`; browser pack consumption through `src/compile`;
  the wasm toolchain build job; the actual `ready` flag (owned by the frontend/CI lane).
- **UNVERIFIED:** engine L2 (serial/telemetry/needles), L3 hardware, wasm toolchain in-page,
  attiny85 (no board definition in `arduino:avr@1.8.8`).

## Rollback string

A core bump changes exactly three coupled things: **core version → `flagsHash` → golden
regeneration**. Revert the core version pin (e.g. back to `1.8.8`), rebuild packs/catalog,
re-run `packs/build-golden-avr.mjs` + `test-golden-avr.mjs`, and record old vs new sha256 in
`REPORT.md`. Packs are immutable: never overwrite an existing hash directory; a flagsHash
mismatch is stop-the-line. AVR `ready` stays `false` until serial+needle L2 reports exist.
