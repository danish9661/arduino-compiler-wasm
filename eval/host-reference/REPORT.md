# Local reference builder — host/browser byte identity (measured)

Worktree `/home/danish1075/Pictures/wasm-worktrees/stm32`, branch `m0/stm32-fix1`.
No main/web/upstream edits, no commits, no `ready` flag, no L1/L2/L3 claim.

**Result: all three requested boards are host↔browser byte-identical** (ELF and
packaged firmware). This is *not* GCC parity: both sides are built by the same
pinned `clang.wasm` + `ld.lld` guest. Hash equality is therefore the expected
outcome for a correct reference builder, and each hash below was measured from
real bytes.

| Board | ELF sha256 | Packaged sha256 | Verdict |
|---|---|---|---|
| F1 `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | `7170d24c1429dc6584c1098ae9f5cbb127fab1c98c4c08b1dd58d93ffd659647` (159084 B) | bin `0e3ea7312027b492ca30f840a9e90d6ab27ce305ac0f0be838d950b6e168b7bb` (12796 B) | host-browser-byte-identical |
| F411 `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | `39a2b56da60e199965d8d3883f9863aedc9492a931fa6e142c1fff3e5e758233` (159692 B) | bin `12eca51f060cdef556551488d520ca86bda1bdb9c9cd87e9c0904779d01cd415` (14080 B) | host-browser-byte-identical |
| AVR Uno `arduino:avr:uno` | `793059d963f62d30b2302f0b860afc538acca055a268e210f2fa4160608c9dd9` (19796 B) | hex `e21e9a28a8338e905463b1b29f50140ae82324b08cf1771f8e7ccf22914f0d5f` (11880 B) | host-browser-byte-identical |

The AVR ELF also matches the earlier independent browser capture
(`main/eval/adapters-avr/browser-candidate/browser-canary.elf`). Its *historical*
HEX differs (`dc745201…`, CRLF, no extended-address record) because that file
came from an older packaging-writer revision. The comparison here is against the
freshly captured browser artifact from the current UI, in the same run.

## Exact scripts

- `eval/host-reference/capture-browser.mjs` — Playwright capture from the real UI
  at `http://127.0.0.1:8791/` (read-only main/web + main/eval). Saves the ELF,
  packaged HEX/BIN, the *exact* `steps[].argv`, `window.__fullPreprocessed.source`,
  tabs and UI options under `eval/host-reference/capture/`.
- `eval/host-reference/build.mjs` — reusable local reference builder. Derives argv
  from the real pack `plan.json` and **asserts** it equals the browser argv, then
  replays it through `main/web/wasi.js` with the same VFS order and packages with
  `main/web/elf-package.js`. Writes artifacts to `out/` and `evidence-<board>.json`.
- `eval/host-reference/test-evidence.mjs` — 15 deterministic `node --test`
  assertions over the recorded evidence (no rebuild).

Evidence: `eval/host-reference/evidence-f1.json`, `evidence-f411.json`,
`evidence-avr-uno.json`; captures: `capture/*.json` + `capture/*.elf|bin|hex`;
replays: `out/*.elf` + `out/*.bin|hex`.

## Reproduction

```bash
# dev server from read-only main (if http://127.0.0.1:8791/ is down)
cd /home/danish1075/Pictures/wasm-compiler && node web/dev-server.mjs --port 8791 &

cd /home/danish1075/Pictures/wasm-worktrees/stm32
node eval/host-reference/capture-browser.mjs --board=f1
node eval/host-reference/capture-browser.mjs --board=f411
node eval/host-reference/capture-browser.mjs --board=avr-uno
node eval/host-reference/build.mjs --board=f1        # separate processes:
node eval/host-reference/build.mjs --board=f411     # an 80 MB wasm can trip
node eval/host-reference/build.mjs --board=avr-uno  # node's wasi segfault path
node eval/host-reference/build.mjs --all            # same, one child per board
node --test eval/host-reference/test-evidence.mjs   # 15/15 pass
```

## What made the previously reported blockers disappear

1. **AVR “full replay blocked by VFS `-I` resolution”** — the old attempt used
   *harvested absolute host* `-I` paths against `eval/wasi-host/wasi.mjs`. The
   browser does not do that: it expands the core/library packs' pack-relative
   include roots (`-I/include/core`, `-I/include/variant`, `-I/include/<lib>` …)
   against a mounted VFS. Replaying that exact argv through the browser's own
   `web/wasi.js` host resolves every include; no host path and no `-isystem` is
   needed. The AVR build uses 9 packs (core + EEPROM/SPI/Wire/Servo/
   LiquidCrystal/Stepper/Adafruit BusIO/RTClib), all hash-verified from read-only
   main manifests.
2. **STM32 “exact plan argv lacked GCC C headers under WASI”** — the browser mounts
   the pinned `web/stm32-sysroot.tar.br` (sha `2208b80d…`) at `/usr/include`
   *before* re-mounting clang's own `/usr/include/__*` and `arm_(acle|neon)`*
   builtins so clang's headers win. The earlier attempt used `node:wasi` with
   host GCC paths plus an extra `-isystem`, which is a different VFS/argv and
   cannot match the browser. With the browser's mount order, the *unmodified*
   plan argv works: no `-isystem`, no `--gcc-toolchain`, no GCC shim. Note the
   `-D__INT32_TYPE__=long int` / `-D__UINT32_TYPE__=long unsigned int` warnings
   come from the plan itself (browser shows them too); they are not added here.
3. **llvm-objcopy** — the plan's `objcopy` step is replaced by the browser's JS
   section-scoped writer (`web/elf-package.js:packageELF`), exactly as in the UI;
   the reference WASI tool's `llvm-objcopy` cannot write `/build/app.bin`.

## Verification details

- Pinned toolchain: `clang.wasm` sha `7546c54c…666e5` (80735841 B) and
  `include.tgz` `0298d7c9…31c1d`. Both verified on every run; `bundle.json` is
  not part of the reference set.
- `argvDerivationMatch: true` for all boards: derived-from-pack argv == browser
  argv, byte for byte (including the trailing UI option `-D` tokens on F1).
- Every tool step exited 0 and its object/ELF sha equals the browser's own
  recorded step sha. Two independent local builds per board produced identical
  ELF and packaged hashes (`determinism.identical: true`).
- Page errors and console errors were empty in every capture.
- Scope: compile/link artifacts only. No engine run, no L2, no L3, `ready=false`.
