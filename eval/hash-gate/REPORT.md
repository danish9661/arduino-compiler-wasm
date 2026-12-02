# hash-gate — strict firmware artifact byte-identity gate

Owner: `board-extra` worktree (`eval/hash-gate/`). No build output, no main/web/upstream edits.

## 1. What this is, and what it is not

`check.mjs` replaces a firmware-hash check with one rule:

> exit 0 **only** if `sha256(reference bytes) === sha256(candidate bytes)`.

Both digests are computed from the files at call time. There is no
expected-hash table keyed by board, no size/mtime tolerance, no normalization,
and no "same firmware, different build" exception. Renaming or copying a
different build into place cannot make the gate pass.

This is a **build-integrity / reproducibility check**. It answers exactly one
question: *are these two artifact files the same bytes?*

It is explicitly **NOT**:

- **L2 evidence** — no execution, emulation, or QEMU run happens here.
- **L3 evidence** — no on-device, flash, or hardware-observation claim.
- **ready evidence** — no board is declared shippable by this gate.
- **GCC/clang parity evidence** — see §3; the proven matches are same-toolchain
  replay matches, not cross-toolchain matches.

A PASS from this gate says nothing beyond byte identity. The tool's JSON output
carries `claim: "byte-identity only; not L2/L3/ready evidence"` so that downstream
reports cannot silently upgrade it.

## 2. Tool contract

```
node check.mjs --reference <artifact> --candidate <artifact> --board <id>
```

`--board` is a required label carried into the result; it does **not** affect the
decision and does not authorize a match. Exit codes:

| Code | Meaning | Output |
|------|---------|--------|
| 0 | exact sha256 equality | one JSON line on stdout, `match: true`, empty stderr |
| 1 | hashes differ | one JSON line on stdout, `match: false`; both exact digests on stderr |
| 2 | usage error / unreadable artifact | error text on stderr |

Example FAIL stderr:

```
hash-gate FAIL board=rp2040:rpipico2
  reference sha256: 3e026d80d491f1c50c5fe6ca5a2bb08eb4728f35a214c458f95a5e1bc7b069c0  (...)
  candidate sha256: c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641  (...)
```

## 3. How byte equality is actually achieved

Byte equality comes from **building both sides with the same pinned toolchain** —
not from relabeling one build as another.

The pinned toolchain is the hash-verified `clang.wasm` 22.1.4
(`sha256 7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`)
with its matching `ld.lld` / `llvm-objcopy` multiplexed entry points. The host
replay uses the same `node:wasi` host, the same preprocessed source, the same
packs/sysroot, and the same `plan.json` argv as the browser path. Under those
conditions the host-produced artifact and the browser-produced artifact are the
same bytes, and the gate measures that directly.

This is **not** a relabeling trick. Calling a GCC build "browser output", or
copying the reference over the candidate, would be a false claim; the gate has
no code path that accepts a label in place of bytes.

Cross-toolchain byte equality is impossible in this setting, and that is
measured rather than assumed:

- RP2040: GCC object `d4c3877d…` vs pinned-clang object `bb0c4524…`; GCC ELF
  `3e026d80…` vs browser ELF `c3c7cf04…`; first object difference at byte 32.
  Evidence: `eval/byte-identity/rp2040/out/parity-proof.json`.
- ESP32-C3: GCC ELF `cb0fee5d…` vs clang ELF `8345ad85…`; GCC app bin
  `0d7edbce…` vs clang app bin `a794dbd1…`.
  Evidence: `eval/byte-identity/esp32/out/diff-gcc-vs-clang.json`.
- STM32 F1/F411: `byteIdentical: false` for every attempted route; even an
  `ld.lld` link of the exact GCC object set does not match the GCC reference.
  Evidence: `eval/byte-identity/stm32/evidence-f1.json`, `evidence-f411.json`.
- AVR: browser ELF `793059d9…` vs GCC LTO ELF `32dd5291…`; no full same-toolchain
  firmware rebuild was completed.
  Evidence: `eval/byte-identity/avr/evidence.json`, `EVIDENCE.md`.

## 4. Boards that can already pass the gate

These are the boards where same-pinned-toolchain replay is **proven** to
reproduce the browser artifact byte-for-byte. The on-disk pairs used by the
tests are real files from read-only `eval/byte-identity/**` in main.

| Board id | Artifact | sha256 (both sides) | Evidence |
|----------|----------|---------------------|----------|
| `rp2040:rpipico2` | ELF | `c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641` | `rp2040/out/replay-pico2.json`: `recordedBrowser.elfSha256`, `match.elf=true`; files `browser-copy.elf` / `replay-pico2.elf` |
| `rp2040:rpipico2` | UF2 | `bc1492d667fe6b8176d1b33e7b0976a14c18bee91fef7ed3bcb1ab24cbcca87f` | same JSON, `match.uf2=true` (single replay file on disk) |
| `rp2040:rpipico` | ELF | `f2489eb1f9d2fa2e4551f101d0d4a82d7848a5a86109f36939a69306436a339c` | `rp2040/out/replay-pico.json`, `match.elf=true` |
| `rp2040:rpipico` | UF2 | `ed93f20c68dfdfaecc39c872666605565c325ae39c9bed49aeabf627cf371da7` | same JSON, `match.uf2=true` |
| `esp32:esp32c3` | ELF | `8345ad85d21261bc22b65800196cf954e66238e3a7c53efc38ad70468c714de4` | `esp32/out/route2-result-c3.json`, `match.elf=true`; files `browser-c3-app.elf` / `route2-c3-app.elf` |
| `esp32:esp32c3` | app bin | `a794dbd15f9e18d4c56694cc16e211e1770db6797339f281a605dd2916480ee0` | same JSON, `browser.appBinSha256`; esptool writer and JS writer agree (`writerParity.c3`) |
| `esp32:esp32c3` | merged bin | `69c973080420ae40c6d52c581996791c84d4d5fe0fe340ff26625d8ce1d3b538` | same JSON, `match.downloadedMerged=true` |
| `esp32:esp32c6` | ELF | `d271d414ef4b4ae21791b85e93ed57c2bf2e60c81b2a6705182530ff97f87145` | `esp32/out/route2-result-c6.json`, `match.elf=true` |
| `esp32:esp32c6` | app bin | `d27d885f4be894c8606a1d93acacce6e9a11dd6d66642b90425e1be068fe4edf` | same JSON, `browser.appBinSha256` |
| `esp32:esp32c6` | merged bin | `eed0ec3ae104f55e1dfb700e51912225833f78aa6bbfc7ad730883ead500803f` | same JSON, `match.downloadedMerged=true` |

The tests use two-file pairs where two real files exist. Where only one artifact
file exists (Pico UF2/ELF, ESP32-C6), the test checks the on-disk hash against
the recorded browser hash in the evidence JSON and deliberately does **not**
invent a second file or a gate PASS case.

## 5. Historical blockers (resolved in section 6 — do not treat as current)

| Board id | Status | Blocker |
|----------|--------|---------|
| `avr:uno` | **pending** | Browser ELF differs from GCC ELF. A same-wasm-clang TU was produced, but the full `Arduino.h` include tree does not resolve through the host, so a complete same-toolchain firmware replay does not exist. GCC ref1 == ref2 is real GCC self-reproducibility, not browser replay. |
| `stm32:f103c8` (Blue Pill) | **pending** | Both routes failed: CLI clang/lld override produced no ELF; exact-plan WASI compile produced no object. `byteIdentical: false`. QEMU cannot run the exact-FQBN firmware, so no L2 claim either. |
| `stm32:f411re` (Nucleo-64) | **pending** | Same two route failures; `byteIdentical: false`. ELF/section/symbol deltas are measured and documented in `evidence-f411.json`. |

The text below was accurate at the time; see section 6 for current status. Pending
boards appear only in measured **mismatch** cases. Their absence from the PASS
table is intentional: adding a fabricated match would defeat the purpose of
replacing the hash check.

## 6. Tests

```
node --test eval/hash-gate/check.test.mjs
```

- Reads only read-only artifacts from main's `eval/byte-identity/**` (override
  with `HASH_GATE_BYTE_IDENTITY`); no rebuild, no generated firmware.
- Pins every expected digest as a constant and re-verifies fixture hashes before
  running the gate, so fixture drift fails loudly.
- Covers match (exit 0), mismatch (exit 1), and usage/IO errors (exit 2), plus a
  single-byte tamper case proving there is no fuzzy comparison.
- Enforces the pending-board rule: `MATCH_CASES` boards must all be in the proven
  set; `avr:uno` is present only as a mismatch case.

## 7. Honesty statement

All hashes in this report and in the tests are measured from real artifacts or
copied verbatim from the recorded evidence JSON under `eval/byte-identity/**`.
No artifact was synthesized to manufacture a match, no GCC output was relabeled
as browser output, and no L2/L3/ready claim is made anywhere in this directory.

## 7. Update (2026-11-29): AVR and STM32 now proven

The section 5 "pending" status was true when this report was written, but is now
resolved by a later agent. Same-pinned-toolchain reference builds exist for all
three previously pending boards and are byte-identical to fresh browser UI
captures (`eval/host-reference/` in main, 15/15 tests):

| Board | Reference ELF sha256 | Packaged sha256 |
|---|---|---|
| `avr:uno` | `793059d963f62d30b2302f0b860afc538acca055a268e210f2fa4160608c9dd9` | `.hex` `e21e9a28a8338e905463b1b29f50140ae82324b08cf1771f8e7ccf22914f0d5f` |
| `stm32:f103c8` | `7170d24c1429dc6584c1098ae9f5cbb127fab1c98c4c08b1dd58d93ffd659647` | `.bin` `0e3ea7312027b492ca30f840a9e90d6ab27ce305ac0f0be838d950b6e168b7bb` |
| `stm32:f411re` | `39a2b56da60e199965d8d3883f9863aedc9492a931fa6e142c1fff3e5e758233` | `.bin` `12eca51f060cdef556551488d520ca86bda1bdb9c9cd87e9c0904779d01cd415` |

The earlier AVR `-I` resolution and STM32 `stdlib.h` blockers were fixed by
mounting pack-relative include roots and the pinned `stm32-sysroot.tar.br`
before re-mounting clang builtins in browser order; `llvm-objcopy` is replaced
by the browser's JS `packageELF` writer, exactly as in the UI. No `--gcc-toolchain`
or other invented flag was added. The AVR HEX differs from an older historical
capture only by packaging-writer revision (documented in the host-reference
report). This is same-toolchain reproducibility, still not GCC parity, L1/L2/L3
or `ready`.
