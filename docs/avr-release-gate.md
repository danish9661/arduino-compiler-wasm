# AVR release gate audit

`packs/avr-release-gate.mjs` audits `agent.md` §1 and `plan.md` §9/§14 against the evidence
actually produced in this worktree. It is an **auditor, not an enabler**: its result is always
`verdict:"blocked"`, `ready:false`, even if all local checks were green. No board or family
flag is flipped.

Status legend: **LOCAL-VERIFIED** = measured here; **CI-ONLY** = requires the frontend CI/runtime
lane; **UNVERIFIED** = no engine/serial/hardware evidence here.

| Gate | Status | Evidence / reason |
|---|---|---|
| §1.1 never fake a build / engine parity | UNVERIFIED | no engine run, no `eval/report/avr` serial trace; only L1 artifacts exist |
| §1.2 no runtime compile server | CI-ONLY | native `arduino-cli` at CI time only; runtime worker is another lane |
| §1.3 real cores only | LOCAL-VERIFIED | `report.json`: GCC `arduino:avr@1.8.8` `core.a`, no replacement runtime |
| §1.4 immutable content-addressed packs | LOCAL-VERIFIED | `dist/packs/**/pack.tar.br`, `verify.mjs` 9/9, deterministic shas in `docs/avr-pack.md` |
| §1.5 flags from plan.json | LOCAL-VERIFIED | harvested `compile_commands.json`; no hand-added ABI flags; flagsHash `c258fcb9…` |
| §1.6 engines read-only | LOCAL-VERIFIED | no engine file touched by this lane |
| §1.7 evidence or it did not happen | UNVERIFIED | L1 reports exist; L2 evidence absent |
| §1.8 `npm run build` green | CI-ONLY | frontend build not run here (no `src/compile` edits) |
| §1.9 no pushes/branch switches | LOCAL-VERIFIED | branch `m0/avr`, no commits/pushes |
| §1.10 no source edits during e2e/eval | LOCAL-VERIFIED | no e2e here; harness builds are sequential |
| §1.11 no core/library source edits | LOCAL-VERIFIED | upstream header/script/library shas unchanged; transforms on copies only |
| §9.1 L1 build (4 boards) | LOCAL-VERIFIED | `seam-other-boards.json`: 0 strong undefined, `.text` +1.12%/−2.28%/+0.6%, RAM parity |
| §9.1 L1 library packs | LOCAL-VERIFIED | `libs.json`: 5 packs consumed, Δ RAM 0, 0 strong undefined |
| §9.1 golden hashes | LOCAL-VERIFIED | 9 vectors in `eval/golden/avr/**`, `golden-test.json` 146/146 |
| §9.2 corpus + needles | UNVERIFIED | all fixtures `pending`, empty needles; no canonical AVR needle token exists |
| §9.3 L2 execution | UNVERIFIED | no `serial.txt`, no `telemetry.json`, no engine; evidence checker is shape-only |
| §9.3 L3 hardware | UNVERIFIED | no physical board run |
| §9.4 harness through `src/compile` | CI-ONLY | prototype resolver/packs only; no frontend runtime harness here |
| §9.6 family ready gate | UNVERIFIED | L2 cells fail; AVR `ready` must stay false |
| §14 M0 native seam | LOCAL-VERIFIED | AVR L1 seam measured; M0 L2 for stm32/pico is another lane |
| §14 M3 AVR family | UNVERIFIED | `-fpermissive` enumeration verified, corpus L2 pending |

## Commands

```bash
node packs/avr-release-gate.mjs                       # exits 0, prints BLOCKED, writes release-gate.json
node packs/test-avr-release-gate.mjs                  # 9/9 cases incl. forged-ready negative case
```

## Forgery refusal

If any file (default `eval/m0/avr/ready.json`, overridable with `--ready <path>`) contains
`ready:true`, the gate **exits non-zero** and writes a violation unless there are real
`eval/report/avr/**` files with `verdict:"pass"`, `level:"L2"`, `serialMatch:true`, every
needle `true`, and on-disk `serial.txt`/`telemetry.json`. Even with those files, this lane's
auditor still returns `ready:false`: the frontend/CI gate owns the actual flag.

Negative test result: `ready=true` with no L2 reports →
`REFUSE: ready=true found without L1+L2 serial/needle reports`, exit 1.

All 21 checks and the verdict are recorded in `eval/m0/avr/release-gate.json`; the test
summary is in `eval/m0/avr/release-gate-test.json`.
