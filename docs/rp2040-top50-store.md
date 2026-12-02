# rp2040 top-50 library store (offline, immutable) — native lane

**Banner: NATIVE ONLY — not browser.** This lane has no engine or frontend; nothing
here claims L2, runtime execution, or `ready:true` for any pico board.

`data/top-50-libraries.json` pins the **exact 50 names, in the supplied order**.
`packs/rp2040-library-store.mjs` (extended copy in this worktree; the main-lane
file was read only) derives a status for each row from measured evidence — the
status is never hand-written.

## Status rules (honest by construction)

| Status | Rule | Evidence recorded per row |
|---|---|---|
| `packed` | A **real** rp2040 library pack exists, verifies offline, and carries the pico core `flagsHash` (`608479fd…`) | pack path, bytes, real sha256, flagsHash, `verified:true` |
| `installable-not-packed` | No such pack, but the exact name exists in the Arduino Library Manager index (`~/.arduino15/library_index.json`) with `*` / `rp2040` architectures, or is installed in the pinned core / user libraries with compatible architectures | index name + architectures, or local path + declared name + architectures |
| `not-applicable-to-family` | Neither of the above: no exact-name compatible pack, installed library, or index entry (e.g. AVR-only `TimerOne`, `U8glib`, or a name absent from the index) | reason, index architectures if any, near-name candidates (clearly labelled, never treated as a match) |

"Installable" means Library Manager exposes that exact name for rp2040; it does
**not** claim the attached shield/hardware is present. Near-name hits such as
`Adafruit Motor Shield V2 Library` for `Adafruit Motor Shield V2` are recorded as
`nearMatches` only — they are not silently promoted to an exact match.

## Packs that are actually real (3)

| Library | Pack | Bytes | sha256 |
|---|---|---:|---|
| Wire 1.0 | main-lane `dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br` | 43,355 | `f2d46b6b76db2df3c51705f3fd1c2d013c3c52923a7527b4d3c97f059414687e` |
| SPI 1.0 | this worktree `dist/libs/spi/1.0/rp2040/608479fd/pack.tar.br` | 73,490 | `3e0bba921e61a1d8b4023f3a890c2b974037fef2270fbb645059098ebe9751e7` |
| Adafruit NeoPixel 1.15.5 | this worktree `dist/libs/neopixel/1.15.5/rp2040/608479fd/pack.tar.br` | 51,752 | `4ff1d5e8a2c294f0502c7cd6b77e651883f9602b453ab64aa18e6f3951b9e8de` |

Each was built by `eval/m0/rp2040/multilib/tools/build-lib-packs.mjs` from
**verbatim installed headers and the GCC objects arduino-cli produced** for the
three-library canary. Every pack passes `verifyPackBuffer` with the expected
`flagsHash`; nothing is fabricated. The AVR library packs under
`dist/packs/libs/*/avr/…` are rejected by the flagsHash guard, never mixed in.

## Measured status counts (2026-11-28)

| Status | Count |
|---|---:|
| `packed` | 3 |
| `installable-not-packed` | 35 |
| `not-applicable-to-family` | 12 |
| **total** | **50** |

Full per-row evidence: `eval/m0/rp2040/top-50-store.json`.
The 12 not-applicable rows are: HID, SoftwareSerial, U8glib, Adafruit Motor
Shield V2, Adafruit Wave Shield, TimerOne, TimerThree, NewPing, Adafruit PN532
Library, Sensirion SHT31, Arduino Modbus, Arduino MQTT.

## Commands

```bash
node packs/rp2040-library-store.mjs top50 eval/m0/rp2040/top-50-store.json
node packs/rp2040-library-store.mjs top50-list
node packs/rp2040-library-store.mjs top50-verify
node packs/test-top50-store.mjs
```

`top50` prewarms every discovered real rp2040 pack into `dist/library-store`,
lists all 50 derived rows, verifies the store offline, and writes the report.
The original `prewarm|list|verify` CLI and exported API are unchanged.

`packs/test-top50-store.mjs` → **6/6 pass**: exact 50 names/order, three statuses
only, `packed` rows' hashes independently recomputed from the actual pack bytes
and verified offline, non-packed rows never claim a pack/hash, store verify, and
saved-report freshness. No runtime server, no L2.

## Board honesty / re-run totals

This fresh worktree contains only `plan.md` and `agent.md` from the earlier
session; the per-board evidence files referenced by the read-only main-lane
`seam.json` are absent. Re-running from this worktree (cwd = worktree) therefore
gave: `test-family-all.mjs` **6/15 pass, 9 fail** (all failures are missing
`referenceElf` / `candidate/app.elf` / reference link-log artifacts under
`/tmp/opencode/wasm-m0/rp2040/...`, not new build failures);
`test-prune-pack.mjs` **7/7**; `test-rp2040-library-store.mjs` **7/7**.
Nothing was fabricated to turn those 9 failures green. **pico-w and pico2 remain
unverified in this worktree, `ready:false`, L2 unclaimed**; the pico findings
here are L1/native only.
