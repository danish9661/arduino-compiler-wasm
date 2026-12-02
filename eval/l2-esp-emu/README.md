# ESP32 L2 runner survey and real canary (lane m0/esp32-wokwi)

Scope: L2 simulator execution only. **No L3 / physical-hardware claim, no `ready` claim.** All files here are inside this worktree; main, web and upstream were not edited. No token was requested, printed or stored.

## Runner found: yes, for RISC-V variants (C3/C6); no for classic/S3

| Candidate runner | Result | Evidence (names/paths only) |
|---|---|---|
| `wokwi-cli` | **NOT available now** | Not on PATH; prior evidence used `/tmp/opencode/wokwi-cli/wokwi-cli`, which no longer exists. `~/.wokwi/bin` and `~/.wokwi/tmp` are empty. No `@wokwi/*` in `npm root -g` (`~/.npm-global/lib/node_modules`) or `npm cache ls`. No `WOKWI_*` env var in this session (only `PWD` matched). |
| `qemu-system-xtensa`, `qemu-system-riscv32` | **NOT installed** | Only `qemu-system-i386`, `qemu-system-x86_64`, `qemu-system-aarch64`, `qemu-system-arm` exist under `/usr/bin`; no xtensa/riscv32 packages in `dpkg -l`. |
| `esp-emu` | **FOUND and working offline** | `/home/danish1075/.local/bin/esp-emu`, version `0.39.0`. Embedded ROM ELFs; supports `esp32c3, esp32c6, esp32h2, esp32p4, esp32s31`. Real canary below. |
| classic ESP32 / ESP32-S3 | **NO runner** | `esp-emu --chip esp32` and `--chip esp32s3` both reject with `Unknown --chip ... Supported: esp32c3, esp32c6, esp32h2, esp32p4, esp32s31`. These are Xtensa; `esp32s31` is a different RISC-V chip. |

`esp-emu` P4 probe: boots the P4 merged reference image and emits the ROM banner but **no needle** with its default ROM settings (`/tmp/opencode/p4-serial.txt`, `/tmp/opencode/p4-emu.log`). No P4 pass is claimed here.

## Real canary (reference firmware, C3 and C6)

Runner: `esp-emu` with `RUST_LOG=info`, stdout = pure UART, stderr = emulator INFO. `--exit-on M0_ESP32_CANARY` stops on the first real needle. Firmware sha256 measured immediately before and after each run; no `--save-state`.

| Chip | Firmware (merged flash image) | sha256 before = after | Exit | Needle | Evidence |
|---|---|---|---:|---:|---|
| esp32c3 | `eval/wokwi/esp32-c3/sketch.ino.merged.bin` | `4ed17e96f0cb8051a92da0b279a00d8a7d5a044820f24f76ee73e74ad4a8fda9` | 0 | 1 | `evidence/esp32c3/{serial.txt,telemetry.json,needles.json,emulator.log}` |
| esp32c6 | `eval/wokwi/esp32-c6/sketch.ino.merged.bin` | `2177cd58a49cc26f673427fee23ab609245564ea9df876f67ef190a31b59ba9a` | 0 | 1 | `evidence/esp32c6/{serial.txt,telemetry.json,needles.json,emulator.log}` |

Both serial transcripts start with the genuine chip ROM banner (`ESP-ROM:esp32c3-api1-20210207` / `ESP-ROM:esp32c6-20220919`) and contain `M0_ESP32_CANARY` from the executed sketch. The C3 UART transcript is byte-identical across two runs; telemetry is deterministic. Telemetry records real host state parsed from emulator stderr (ROM image, reset PC/SP, network backend, soft-AP state, exit-on hit).

Reproduce: `node eval/l2-esp-emu/run-canary.mjs` and `node --test eval/l2-esp-emu/test-canary.mjs` (5/5 tests pass).

## Why the existing Wokwi evidence cannot mark our artifacts L2-pass

Existing evidence: main `eval/wokwi/L2-REPORT.md`, this worktree's `docs/esp32-variants-wokwi.md` and `eval/wokwi/esp32-variants-results.json`, plus `eval/wokwi/*/serial.txt` and `wokwi-run.log`. Firmware hashes it actually used:

| Board | `sketch.ino.bin` sha256 (app image actually run by Wokwi) | Source |
|---|---|---|
| classic esp32 | `bfbc3481d6c927d33536f345a9276825cb72822370d8cf7a47fbab5fa75cf86d` (L2-REPORT only prints the truncated `f86aff6cd0a22743`) | main `eval/wokwi/esp32/` |
| esp32-c3 | `0d7edbce62147b1f14a24f5533971bc4472640ed5e789d96dc0c2518696136d6` | main + worktree `eval/wokwi/esp32-c3/` |
| esp32-s3 | `f228cd9c6a362ec39b34b6e40abd7a52fa8468305d44a7ec8a59794f050d0688` | main + worktree `eval/wokwi/esp32-s3/` |
| esp32-c6 | `894378ccfbee2e763774b196b37b25d30aab66d4fe31aedb06a39f8ac5a5f49b` | main + worktree `eval/wokwi/esp32-c6/` |
| esp32-p4 | `6e297d095d6d2f50b03a01597e009de21a018cd99704d40de922ef1d4281ecab` | main + worktree `eval/wokwi/esp32-p4/` |

Merged images also exist (C3 `4ed17e96…`, C6 `2177cd58…`, S3 `65989a12…`); these are what the new esp-emu canary runs.

It is insufficient for a current candidate L2 verdict because:

1. **Wrong artifact class.** Those are native `arduino-cli` GCC reference firmware (C3/S3/C6 copied from main `eval/m0/esp32/build/{c3,s3,c6}`, P4 compiled with `esp32:esp32:esp32p4`, all `esp32:esp32@3.3.10`). They are not browser-built candidates. Main `eval/m0/esp32/REPORT.md` records classic/S3 with no candidate ELF/image and C3/C6 with clang objects but no parity link, so no browser-built ESP32 candidate artifact exists to run.
2. **Wrong runner path today.** That evidence came from Wokwi CLI 0.29.1 with an operator-supplied token. Neither that CLI nor any token is present now, so it cannot be reproduced here; the new esp-emu canary is a different runner and still uses reference firmware.
3. **Incomplete §9.5 evidence.** Wokwi dirs have `serial.txt` and `wokwi-run.log` but no `telemetry.json` or `needles.json`; `eval/run.mjs` requires all three for *both* reference and candidate.
4. **Needle vocabulary mismatch.** Main `eval/fixtures/needles.json` has `familyOverrides.esp32.blink = []` and no `M0_ESP32_CANARY`; the Wokwi needle is not a seeded candidate needle for this harness.
5. **Harness cannot build an ESP32 candidate.** `eval/run.mjs` `BOARDS` has no ESP32 FQBN mapping, and `browserCandidate()` passes `reference.artifact` to the adapter, not a browser-built artifact.
6. Wokwi is a simulator (the L2-REPORT says so itself); none of it is L3 or `ready`.

## Blocker + minimal adapter shape for a genuine candidate L2

Still blocked: `ADAPTER_PRESENT=false` in main `eval/adapters/engine.mjs`; `runInEngine()` throws `EngineUnavailable`; `eval/run.mjs` refuses anything stronger than `verdict:"blocked"`. This worktree's test asserts that stub remains.

A genuine candidate L2 requires, in order:

1. A browser-built candidate artifact for the target (none exists today). Classic/S3 additionally need an Xtensa backend + lld with parity; no Xtensa emulator is installed. C3/C6 need a semantic-parity link; esp-emu then gives a real offline execution path. For classic/S3 via Wokwi instead: a working `wokwi-cli` binary plus an operator-supplied token through the environment (never in chat or files).
2. An adapter at `eval/adapters/engine.mjs` (or `OPENHW_ENGINE_ADAPTER`) exporting `ADAPTER_PRESENT = true` and `runInEngine({ artifactPath, family, board, sketch, mode, workDir })` that:
   - loads `artifactPath` through the same client path the app uses (`src/compile/client.ts` seam; frontend repo absent here),
   - for C3/C6 can use `esp-emu --chip <c3|c6> --firmware <merged> --timeout 10s --exit-on <needle> --log-color never` with `RUST_LOG=info` (see `run-canary.mjs` for exact capture and sha-before/after checks),
   - writes `workDir/evidence/serial.txt` (real UART transcript), `telemetry.json` (runner/host state + sha before/after + exit status), `needles.json` (`{ "<exact vocabulary needle>": true|false }`),
   - returns `{ artifactPath, serialPath, telemetryPath, needlesPath, toolchain }`.
3. Seed the exact needle in `eval/fixtures/needles.json` from matrix evidence (do not invent tokens), add ESP32 FQBNs to `eval/run.mjs` `BOARDS`, and pass a real candidate artifact path instead of `reference.artifact`.
4. Run reference and candidate through the same adapter, compare timestamp-normalised serials and needles, and only then emit an L2 verdict. Until then: `blocked`.
