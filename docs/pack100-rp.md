# pack100-rp — RP2040 library packs for the top-100 manifest

**Status: filesystem/ABI evidence only.** No browser run, no serial trace, no
engine link, no L2, no `ready` claim. No upstream source, plan, agent, main or
web file was edited; all writes are in this permanent worktree
(`wasm-worktrees/pack100-rp`).

## What was built

For each RP2040 FQBN in read-only main `data/fqbns.json`, every row marked
`installable-not-packed` in the 100-row manifest was attempted:

* Library sources were installed with `arduino-cli 1.5.1` into this worktree's
  scratch user directory (pinned version from main `data/top-100-libraries.json`),
  or taken verbatim from the installed `rp2040@6.0.0` core when no Library
  Manager release exists at that version (e.g. `EEPROM`, `SPI`, `Wire`, `Servo`).
* A real canary sketch was compiled for that exact FQBN with arduino-cli. Where
  it compiled, the library's genuine GCC objects were collected, stripped with
  `llvm-objcopy --strip-debug` and included in the pack. Where the canary could
  not compile (missing `lv_conf.h`, missing third-party dependency headers,
  broken upstream examples), the pack carries only verbatim source/headers and
  the exact canary stderr in `canary.json` — a named, honest reason, never a
  fabricated object.
* Every pack was serialized with the canonical serializer from read-only main
  `packs/pack-format.mjs` and verified offline. `meta.flagsHash`,
  `plan.flagsHash` and the manifest row's `flagsHash` all equal the real core
  pack's hash for that FQBN. `sha256` and byte counts were recomputed from the
  written file; source trees were hashed from their verbatim installed bytes.
* The per-FQBN manifests were rewritten in place with exactly 100 canonical
  rows and correct counts. Failure rows carry named reasons.

## Results

| FQBN | packed | installable-not-packed | not-applicable | packed bytes | GCC-object packs | header-only packs |
|---|---:|---:|---:|---:|---:|---:|
| `rp2040:rp2040:rpipico` | 77 | 0 | 23 | 39,307,683 | 63 | 14 |
| `rp2040:rp2040:rpipicow` | 77 | 0 | 23 | 39,312,278 | 63 | 14 |
| `rp2040:rp2040:rpipico2` (ARM) | 77 | 0 | 23 | 39,263,287 | 63 | 14 |
| `rp2040:rp2040:rpipico2:arch=riscv` | 0 | 77 | 23 | 0 | 0 | 0 |
| **Total** | **231** | **77** | **92** | **117,883,248** | **189** | **42** |

All 400 rows across four manifests are present in canonical order. The 92
`not-applicable-to-family` rows are unchanged honest statuses from main, not
missing rows.

### flagsHashes (read from the real core packs, never invented)

| FQBN | core flagsHash |
|---|---|
| `rp2040:rp2040:rpipico` | `608479fd51c49e37f95057349a0ede8808a51ae583848aee584981ffe9d3f035` |
| `rp2040:rp2040:rpipicow` | `eda4c5910afee1ddd1bd2058b213206f681b70f4b0f556cd8531c0ef140bfba7` |
| `rp2040:rp2040:rpipico2` (ARM) | `b29d72771a850c510c1e3f9bd81ddce25322c1b6bb5a1254ce60bcdde0ed25e5` |
| `rp2040:rp2040:rpipico2:arch=riscv` | none — blocker below |

## Failures and named blockers

### RP2350 RISC-V (`rp2040:rp2040:rpipico2:arch=riscv`)

All 77 installable rows carry the named blocker:

> No core pack for `rp2040:rp2040:rpipico2:arch=riscv` (data/fqbns.json:
> noCorePackReason). arduino-cli builds real RISC-V firmware, but no core pack
> exists to supply `flagsHash`; refusing to invent ABI flags.
> Firmware-supported, simulator-limited; no L2 or ready claim.

This is deliberate: packing libraries against an invented RISC-V flagsHash
would violate the immutable-pack/stop-the-line rule (agent.md §1.4). The
manifest keeps every row with a named reason and `pack: null`.

### Header-only packs (ARM / Pico / Pico W / Pico 2)

14 rows per core-packed FQBN are real, offline-verified source/header packs
with zero GCC objects because the arduino-cli canary could not compile the
upstream header in isolation. Each pack's `canary.json` records the exact
compile stderr; the manifests point at the pack with `objectCount: 0` and a
reason saying so. These are not claimed to link — see the no-L2 banner.

Transient install failures (network HEAD timeouts from
`downloads.arduino.cc`) were retried in later batches; no row was left with a
transient failure on the three core-packed FQBNs.

## Verification

```
$ node packs/test-pack100-rp.mjs
rp2040-rp2040-rpipico: rows=100 packed=77 installable=0 n/a=23 bytes=39307683
rp2040-rp2040-rpipicow: rows=100 packed=77 installable=0 n/a=23 bytes=39312278
rp2040-rp2040-rpipico2: rows=100 packed=77 installable=0 n/a=23 bytes=39263287
rp2040-rp2040-rpipico2-arch-riscv: rows=100 packed=0 installable=77 n/a=23 bytes=0
TOTAL fqbns=4 rows=400 packed=231 installable=77 n/a=92 bytes=117883248 verifiedPacks=231 errors=0
PASS pack100-rp integrity
```

`packs/test-pack100-rp.mjs` re-opens every packed row's file, recomputes bytes
and sha256, checks the embedded meta/plan flagsHash against the real core pack,
runs the canonical `verifyPackFile`, checks identity/version/source sha, and
ensures every non-packed row has a named reason. Machine-readable output:
`eval/pack100/test-results.json`. Per-FQBN reports: `eval/pack100/<slug>.json`.

## Files in this worktree

* `data/fqbns/<slug>/libraries.json` — the four updated 100-row manifests.
* `dist/pack100/<slug>/<library>/<version>/<flags8>/pack.tar.br` — 231 real
  packs; `pack.json` beside each carries bytes/sha/flagsHash/sourceSha.
* `dist/pack100/build-ledger.json`, `dist/pack100/sources.json` — build record
  and source provenance.
* `packs/build-pack100-rp.mjs`, `packs/test-pack100-rp.mjs` — builder and gate.
* `eval/pack100/` — reports and test results.
* Scratch directories (CLI config, installed libraries, sketches, canary build
  trees, logs) were removed after the final verification.

## Rollback / open issues

* Rollback is the per-FQBN manifest plus the immutable pack key
  `name@version@family@flagsHash`; no published pack was mutated.
* Open: no core pack for RISC-V configuration (above); no engine/L2 evidence;
  header-only packs do not prove a link. These remain honest limitations, not
  `ready` claims.
