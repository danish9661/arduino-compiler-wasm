# rp2040 family verdict matrix

Status vocabulary is deliberately limited to **VERIFIED-LOCAL** (built and
verified in this worktree with native clang/ld.lld, offline verifier passing)
and **UNVERIFIED** (not performed here). There is no `PASS` or `GREEN` value:
this lane does not run the engine, so it cannot award L2 or a `ready` gate.

| Board / FQBN | Core pack | Pruned pack | Supplement | L1 build seam | L2 execution | `ready` |
|---|---|---|---|---|---|---|
| pico `rp2040:rp2040:rpipico` | VERIFIED-LOCAL | VERIFIED-LOCAL | VERIFIED-LOCAL | VERIFIED-LOCAL | UNVERIFIED | **false** |
| pico W `rp2040:rp2040:rpipicow` | VERIFIED-LOCAL | VERIFIED-LOCAL | UNVERIFIED | VERIFIED-LOCAL | UNVERIFIED | **false** |
| pico 2 `rp2040:rp2040:rpipico2` | VERIFIED-LOCAL | VERIFIED-LOCAL | UNVERIFIED | VERIFIED-LOCAL | UNVERIFIED | **false** |
| pico 2 W `rp2040:rp2040:rpipico2w` | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED | **false** |
| Wiznet 5500 / 6300 `rp2040:rp2040:wiznet_*` | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED | **false** |
| RP32 `rp2040:rp2040:rpipico2:arch=riscv` | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED | UNVERIFIED | **false** |

## What each VERIFIED-LOCAL value means here

- **Core pack** — real `arduino-cli 1.5.1` / `rp2040:rp2040@6.0.0` harvest;
  `node packs/verify.mjs dist/packs` checks every sha256 and flagsHash (8/8 OK).
  Bytes/sha/flagsHash per board are in `docs/packaging.md`.
- **Pruned pack** — for pico, pico W and pico 2: clang-`-M` include reachability
  + archived members from the union of GNU ld and ld.lld maps, q11 brotli,
  self-contained against the canary with 0 strong undefined globals. Sizes and
  hashes before/after are in `docs/packaging.md`; per-board evidence is in
  `eval/m0/rp2040/boards/<board>/seam.json` (board-seam.mjs). Pico 2 was pruned
  with its own `thumbv8m-none-eabi` + harvested softfp flags, not pico's flags.
- **Supplement** — only for pico: signature `7ce963048446…`, a 105,981 B delta
  and a 2,088,075 B full pack; the I2C/Wire sketch links against both. The
  merge reference (`packs/supplement-merge.mjs`) reproduces the contract in
  `docs/supplement-runtime.md`.
- **L1 build seam** — pico, pico W and pico 2 VERIFIED-LOCAL. All three native
  clang/ld.lld links complete with 0 strong undefined symbols.
    - pico: `.text` 52,048 → 51,872 (−0.35 %), RAM 8,916 → 8,760 (−1.75 %).
    - pico W: `.text` 82,376 → ~82,241 (−0.04 %), RAM 69,596 → 69,432
      (−0.24 %). Fixed by carrying the reference's direct core object list
      (`plan.directObjects`) into the candidate.
    - pico 2: `.text` 49,580 → 49,488 (−0.19 %), RAM 9,684 → 9,680
      (−0.04 %). Fixed by a PACK-LOCAL transformed linker script: the GNU-ld
      colon pattern `EXCLUDE_FILE(*libgcc.a: …)` is not matched by ld.lld, so
      the pack copy uses `*libgcc.a*` (lld matches the archive-member string).
      That routes libgcc's softfp/division helpers into `.data` (RAM) exactly
      as GNU ld does. No upstream script was edited; `flagsHash` unchanged.
      Verified with **both ld.lld 19.0.1 and 23.1.1** — identical deltas;
      evidence in `eval/m0/rp2040/boards/pico2/seam.json` and
      `seam-lld23.json` (`roots.json`: 0 missing roots; 7 benign relocated
      sections remain, none affecting the gate).
- **L2** — UNVERIFIED everywhere. No frontend repo, app URL or engine adapter
  exists in this worktree; no serial transcript or telemetry was captured.

## Gaps that keep every `ready=false`

- pico W and pico 2 have core + pruned packs and passing L1 seams but no
  supplements and no runtime evidence.
- pico 2 W is a named stub (RP2350 + CYW43 boot2/OTA profile not implemented).
- The browser benchmark is pending (`docs/benchmark-protocol.md`);
  `eval/bench-first-run.mjs --dry-run` checks structure only and emits no
  timing or verdict.
- `src/compile/plan.ts` (frontend lane) must implement the supplement merge
  before any browser-side build is possible.

`ready` may only be set after every board's corpus cell reaches L1+L2 with a
committed report (plan §9.6). This lane cannot make that determination.
