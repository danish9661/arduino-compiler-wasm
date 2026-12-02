# Host reference builder (hash-check contract)

A single entry script rebuilds, on the host, the **same firmware bytes the browser UI
build button produced** for the four recorded canaries. It turns the byte-identity proofs into
a reusable reference for a replacement system that checks candidates by sha256.

Scope: **compile artifacts only**. This is host/browser reproducibility evidence, not a compile
service, not GCC parity, not a hardware run, not L2/L3, and explicitly **no `ready` claim**.

## Contract (read this before using the output)

1. The **reference** is the bytes produced by `build-reference.mjs` from the *same sketch source*
   with the pinned toolchain, the unmodified `plan.json` from the pinned core pack, the browser's
   preprocess step and the browser's JS image writer. The manifest records sha256 of every output.
2. A **candidate** passes if and only if `sha256(candidate bytes) === sha256(reference bytes)` —
   full 64-character lowercase hex digests, compared verbatim.
3. **No fuzzy size comparison.** Equal byte counts, equal magic bytes, equal section names, equal
   serial output or "close enough" differences are never accepted as a substitute for hash
   equality. A one-byte change in a same-size file is a failure. Truncated/prefix digests and
   case-folded comparisons are not used.
4. If the given `--source` is not the recorded canary source, the reference is a *new* reference:
   its `match` fields will be `false` against the recorded browser hashes and `verdict` will say
   so. That is a source change, not a builder defect. Never relabel it as a match.
5. No `ready` flag, no L3 claim, no family gate change follows from this evidence.

## Usage

```sh
# RP2040 (canary source used by the browser proof)
node eval/host-reference/build-reference.mjs \
  --family rp2040 --board pico  --source eval/picoemu/candidate/sketch.ino --out /tmp/ref/pico
node eval/host-reference/build-reference.mjs \
  --family rp2040 --board pico2 --source eval/picoemu/candidate/sketch.ino --out /tmp/ref/pico2

# ESP32 (canary source recorded in main eval/l2-esp-emu/candidate/canary.ino)
node eval/host-reference/build-reference.mjs \
  --family esp32 --board c3 --source /home/danish1075/Pictures/wasm-compiler/eval/l2-esp-emu/candidate/canary.ino --out /tmp/ref/c3
node eval/host-reference/build-reference.mjs \
  --family esp32 --board c6 --source /home/danish1075/Pictures/wasm-compiler/eval/l2-esp-emu/candidate/canary.ino --out /tmp/ref/c6
```

Add `--check` to make a mismatch against the recorded browser hashes a non-zero exit (useful in
CI). Valid pairs: `rp2040` → `pico|pico2`, `esp32` → `c3|c6`. Only `--out` is written; all other
inputs are read read-only from main (`WASM_COMPILER_MAIN`, default
`/home/danish1075/Pictures/wasm-compiler`) and the out-of-repo toolchain cache
(`WASM_COMPILER_TOOLCHAIN`, default
`/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3`).

Outputs in `<out>`:

| Family | Files (plus board-named aliases) |
|---|---|
| rp2040 | `app.elf` (`<board>.elf`), `firmware.uf2` (`<board>.uf2`), `reference.json` |
| esp32 | `app.elf` (`<board>.elf`), `app.bin`, `merged.bin` (`<board>-merged.bin`), `reference.json` |

`reference.json` holds source/preprocessed hashes, verified input pins, plan identity, step
hashes, artifact hashes, recorded browser hashes, `match` booleans, `verdict` and the banner
`Host/browser reproducibility only. NOT GCC parity. No L3, no ready.`

## What is reused (never reimplemented)

- `eval/byte-identity/rp2040/reproduce-browser.mjs`: pruned/full pack mount order, `plan.json`
  token expansion, `web/wasi.js` host, `web/preprocess.js` (tab name `main.ino`) and
  `web/elf-package.js` (`packageELF`, including the browser's boot2 lookup).
- `eval/byte-identity/esp32/route2-wasm-host.mjs`: core/sysroot/overlay pins, plan include
  remapping, option-token harvest from `web/board-options.json`, linker driver-token filter,
  C6 `.fini_array` discard + `--no-check-sections`, and the JS esptool-compatible image writer
  (`makeEspImage` / `mergeEspImage`) with its exact offsets.
- Both families run the same hash-pinned `clang.wasm` guest compiled once per invocation. The
  plan itself comes from the packs; this script does not invent compiler or linker arguments.

The browser's preprocessed ESP32 source (`browser-c3-preprocessed.cpp`, sha `01849e31…`) was
verified byte-equal to the deterministic `preprocess.js` output for the canary, so the builder
derives it from `--source` rather than reading a browser capture.

## Recorded browser hashes (source of truth: main evidence)

| Board | ELF sha256 | Firmware sha256 | Scope |
|---|---|---|---|
| pico | `f2489eb1f9d2fa2e4551f101d0d4a82d7848a5a86109f36939a69306436a339c` (2,457,876 B) | `ed93f20c68dfdfaecc39c872666605565c325ae39c9bed49aeabf627cf371da7` UF2 (141,824 B) | `eval/picoemu/candidate/pico/` |
| pico2 | `c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641` (2,374,608 B) | `bc1492d667fe6b8176d1b33e7b0976a14c18bee91fef7ed3bcb1ab24cbcca87f` UF2 (141,312 B) | `eval/picoemu/candidate/pico2/` |
| c3 | `8345ad85d21261bc22b65800196cf954e66238e3a7c53efc38ad70468c714de4` (10,340,632 B) | `69c973080420ae40c6d52c581996791c84d4d5fe0fe340ff26625d8ce1d3b538` merged.bin (4,194,304 B); app.bin `a794dbd15f9e18d4c56694cc16e211e1770db6797339f281a605dd2916480ee0` | `eval/l2-esp-emu/candidate/build-metadata.json` |
| c6 | `d271d414ef4b4ae21791b85e93ed57c2bf2e60c81b2a6705182530ff97f87145` (10,559,128 B) | `eed0ec3ae104f55e1dfb700e51912225833f78aa6bbfc7ad730883ead500803f` merged.bin (4,194,304 B); app.bin `d27d885f4be894c8606a1d93acacce6e9a11dd6d66642b90425e1be068fe4edf` | same metadata, `esp32c6` board |

Pinned inputs (all verified inside the builder): `clang.wasm`
`7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`,
`include.tgz` `0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d`
(`bundle.json` is not part of the reference set),
ESP32 core `flagsHash` `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`,
sysroot `746d0ca227068aa735d6f1f70dd6d428f7e8efd2141c5db0dbb667be6637831d`, C3 overlay
`13f1400e5ddc136d61443814a04ba8e42ad644ee05dac5d414e8c61c8031a2fb` (C6 has no overlay).

## Test (no browser rebuild)

```sh
node --test eval/host-reference/reference.test.mjs
```

Result: **6 pass / 0 fail** (CLI guard; one rebuild+hash test per board; hash-check contract
test). Each board test rebuilds the reference, recomputes sha256 from the bytes on disk, compares
to the recorded browser hashes from main, and compares raw bytes to the recorded browser artifact
files where present (`pico*.elf/uf2`, `esp32c*/merged.bin`). The contract test flips one byte in a
same-size UF2 and asserts the hash changes and a size-only comparison would be rejected.

Sources that must be preserved for byte identity: editor tab name `main.ino` (it is embedded in
DWARF `.debug_line_str`), the RP2040 boot2 lookup (`/boot2.bin`, `/lnk/boot2.bin` — both absent,
so no prepended blob), and the C6 link shim. Changing any of these yields a different reference,
which must be reported as a mismatch, not hidden.

## Library-using firmware hash check (2026-11-29)

The same-toolchain hash gate also works with real libraries, not only canaries.

| Board | Sketch | Browser ELF sha256 | Local reference | Packaged sha256 | Match |
|---|---|---|---|---|---|
| `arduino:avr:uno` | `#include <Wire.h>` + `Wire.begin()` | `6fbff85c3672aa563db49f5c1564886b16feb4ffc0ccce2c4bd3dd3af3a0360a` | same | HEX `f42ab1d3ba4ceda32a4233b23c95c72a54d597554c1c045d926f2958bc11a19f` | yes |
| `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | same Wire sketch | `ab133390cef1975d4541fe2582a164f63ba98429ac5b18ba4558bcd527dab599` | same | BIN `9e908ff7dff01f29b5c603f06add62d2b78013dca2c422a32e8bb92d4ad440dc` | yes |

Captures: `capture/avr-uno-wire.json`, `capture/f411-wire.json`. Rebuild with
`node eval/host-reference/build.mjs --board=avr-uno --capture=avr-uno-wire`
(or `--board=f411 --capture=f411-wire`). The builder reads the library pack
paths/hashes from the real per-FQBN 100-row manifest, so no flag or hash is
hand-written. Custom captures never overwrite canonical evidence artifacts.
This is byte-identity of the compile artifacts only — no L1/L2/L3 or `ready`.
