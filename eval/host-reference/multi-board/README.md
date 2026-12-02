# Five-board, two-library same-toolchain hash gate

Scope: **compile artifacts only**. A REAL browser UI build (`http://127.0.0.1:8791/`,
`#fqbn` + two checked rows from that board's 100-row library manifest + `#build-firmware`)
is captured with its exact clang/ld.lld argv and artifact bytes. A LOCAL reference then
replays the **captured argv** with the same hash-pinned `clang.wasm`/lld, the same
`web/wasi.js` host, the same pack mounts and the same JS image writers. SHA-256 is
compared as 64-character lowercase hex, verbatim. No size/magic/prefix comparison.
This is **not GCC parity, not L1/L2/L3, no `ready` claim**.

Sketch (all boards), libraries selected from the 100-row table: `SPI` + `Wire`.

```cpp
#include <SPI.h>
#include <Wire.h>
void setup() { SPI.begin(); Wire.begin(); }
void loop() { delay(100); }
```

| Board | FQBN | Browser ELF = local ELF (sha256) | Packaged artifact = local (sha256) | app.bin (ESP32) |
|---|---|---|---|---|
| pico | `rp2040:rp2040:rpipico` | `735d7eae8ee2244298e71f501a1e7ddf63675fe343e571b37b2f4bd27f36f727` | UF2 `ef83045b53e0f98ae01f8aab88626211d1f7ffb42d2da16b394b3e5a759f32da` | — |
| pico2 | `rp2040:rp2040:rpipico2` | `47121c2a76c2ee2362313c93be3557953717bbd5ea1fecf80db7fce5ae0f8a8e` | UF2 `c8a3b50f33fa8caf5b365090f94e60407529e58247ef18d3f8a7256ba3482840` | — |
| esp32c3 | `esp32:esp32:esp32c3` | `02a747e4ba8640ef6288abb57a218ea8959a8d4f303226fc96a6fc00841a527f` | merged.bin `6eeba829a81d6489f51adea5ba3e72956e07e02332a29ead7cd46a0c7265105e` | `98d95a1dc350c2e7463d9a6c547cd1824b4a5b50ad020c82f4673b6a50117c1a` |
| esp32c6 | `esp32:esp32:esp32c6` | `e4e6cc02ac369d4f63db9cadfcb869640d90d51dcf91557d4b294c0652b48258` | merged.bin `9849496b25a0b5bef53c774af3aa177db67f89c7bf5d0406bff006471d9191d9` | `cd4f77680762bdde54b5c189e5b0275921dd792f131ba78c0cb8a2c770c6ce8f` |
| f1 | `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | `da498adafd7cca1eca335bc6fffb5a9b2dbccd7674381a682b4a8f28b865fd40` | BIN `510e370d926f7f480c175ddca57e74e19f251e1065b1387fa429696794e6941d` | — |

All five: `verdict=host-browser-byte-identical`, `argvDerivationMatch=true`,
`determinism.identical=true` (two independent local builds), `blockers=[]`.

## Files (this worktree only)

- `capture.mjs` — live-UI capture; writes `capture/<board>-spi-wire.{json,elf,bin|merged.bin}`.
- `build.mjs` — extended local reference builder (f1/f411/avr-uno + pico/pico2/esp32c3/esp32c6);
  writes `out/<board>-spi-wire.*` and `evidence-<board>-spi-wire.json`.
- `hash-gate.test.mjs` — deterministic offline hash gate; `REBUILD=1` also replays all five builds.
- `evidence-summary.json` — per-board hashes and totals (5 matched / 0 unmatched).
- `evidence-<board>-spi-wire.json` — full argv, pack pins, step hashes, determinism, blockers.

## Reproduce

```sh
cd eval/host-reference/multi-board
node capture.mjs                      # requires dev server at 127.0.0.1:8791
node build.mjs --board=pico --capture=pico-spi-wire   # per board
node --test hash-gate.test.mjs        # 7 pass / 0 fail offline
REBUILD=1 node --test hash-gate.test.mjs  # 12 pass / 0 fail incl. fresh rebuilds
```

No blocker remains for the five boards. Notes encountered and resolved locally:
RP2040 must derive argv from the **pruned** core plan (as `full-worker.js` does) and
mount pruned before full; ESP32 aux packs have no `plan.json`; STM32/AVR core pack
identity comes from `data/fqbns.json`, not `web/board-runtime.json`.
Main/ was never edited; no commits or pushes were made.
