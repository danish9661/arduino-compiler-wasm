# pack100-stm — 100 library rows per STM32 FQBN

Scope: the two STM32 FQBNs in read-only main `data/fqbns.json`:

| FQBN | slug | flagsHash source |
|---|---|---|
| `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | `stm32-genf1-bluepill-f103c8` | `eval/m0/stm32/f1/build/harvest/plan.json` — the real F1 core pack flagsHash `5509950b…` |
| `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | `stm32-nucleo64-nucleo-f411re` | `eval/m0/stm32/biglibs/build/harvest/plan.json` / `docs/stm32-top50-store.md` — the documented library-store flagsHash `7cea0993…` (no browser core pack exists for this board) |

**No L2/ready claim.** This is filesystem/ABI evidence only: real `pack.tar.br`
files, recomputed byte counts and sha256, and packs verified offline against the
FQBN's documented flagsHash. It is not a browser-download manifest and does not
imply board execution or a simulator result.

## Results

| FQBN | rows | packed | installable-not-packed | not-applicable-to-family | packed bytes |
|---|---:|---:|---:|---:|---:|
| F1 Blue Pill (`5509950b…`) | 100 | **63** | 19 | 18 | **12,145,017** |
| F411 Nucleo (`7cea0993…`) | 100 | **63** | 19 | 18 | **12,220,898** |
| **total** | **200** | **126** | **38** | **36** | **24,365,915** |

Of the 63 packed rows per board, 18 F411 packs are the real pre-existing GCC
packs from main's `dist/stm32-libs/` (reopened, rehashed, re-verified); the
remaining 45 F1 + 45 F411 packs were built here with arduino-cli for the exact
FQBN. Every packed row's sha256/bytes/flagsHash was recomputed from the real
file by `packs/test-pack100-stm.mjs` — **33/33 checks pass** (`eval/pack100/test.json`).

## Failures (named, honest)

19 installable-not-packed rows per FQBN (identical set) kept a named reason in
the manifest and `eval/pack100/<slug>.json`; **no hash or bytes are fabricated**:

- **No Library Manager entry and no core-bundled source** (4): Adafruit PN532
  Library, Sensirion SHT31, Arduino Modbus, Arduino MQTT — installable via a
  documented URL+sha in the catalogue, but not installed/pinned locally.
- **Download/install failed** (1): SdFat@2.3.1 — `arduino-cli lib install`
  reported "Library not found"; the cached index has no matching release.
- **Real canary compile failed for every candidate header** (12): ArduinoJson,
  U8glib, CapacitiveSensor, TimerOne, TimerThree, EnableInterrupt, ArduinoBLE,
  ArduinoIoTCloud, Blynk, lvgl, MsTimer2, Encoder — the pinned GCC rejected the
  unmodified library source for this board/family.
- **No objects produced from library sources** (2): WiFi101, Streaming —
  header-only include path resolved to core/Arduino headers, not the library.

These rows stay `installable-not-packed`. The 18 `not-applicable-to-family` rows
are the existing honest hardware/protocol reasons (HID, WiFiNINA, motor shields,
etc.), unchanged from main.

## Method (no fabricated hashes)

For every `installable-not-packed` row of the main 100-row manifest:

1. **Pin.** Versions come from main's documented store pins (`web/libraries.json`,
   derived from the family stores) or the cached Arduino Library Manager index.
   The five libraries bundled with STM32 core 2.12.0 (EEPROM, SPI, Wire,
   SoftwareSerial, Servo) are pinned to the installed core's versions (Servo
   `1.1.2`, not the index's `1.3.0`), matching main's real F411 store.
2. **Install.** `arduino-cli lib install <name>@<version>` writes into this
   worktree's scratch (custom `scratch/arduino-cli.yaml`; cores stay in the
   shared `~/.arduino15`). Dependencies are installed by arduino-cli too.
3. **Compile.** A real canary sketch including the library header is compiled
   with `arduino-cli compile --fqbn <exact FQBN> --build-path <scratch build>`.
   The real `compile_commands.json` and pinned GCC `.o` files are used. No
   upstream library or core source was edited.
4. **Pack.** Objects from the target library only and all headers verbatim are
   serialized with the canonical serializer `pack-format.mjs::serializePack`
   (deterministic USTAR + brotli, same as main's stores). `plan.json` carries
   the FQBN's harvested ABI flags/defines read from the existing artifact, so
   `flagsHash` is recomputed from real flag arrays — never invented. Source
   sha256 is the sha of the exact arduino-cli-downloaded ZIP (or a canonical
   hash of the installed source tree for core-bundled libs).
5. **Verify.** `verifyPackBuffer(buf, {expectedFlagsHash})` must pass with zero
   errors. Bytes and sha256 are recomputed from the written file for manifests
   and reports.
6. **Failures** keep a named reason; non-packed rows never claim a pack/sha/
   bytes/flagsHash.

The 18 pre-existing F411 packs carry a source sha derived from their own
embedded `meta.sourceHashes`, so every packed row records a real source identity.

## Files written in this worktree

- `data/fqbns/stm32-genf1-bluepill-f103c8/libraries.json` — 100 rows, canonical order
- `data/fqbns/stm32-nucleo64-nucleo-f411re/libraries.json` — 100 rows, canonical order
- `dist/packs100/stm32/<slug>/<library>/<version>/<flagsHash[:8]>/pack.tar.br` — real packs
- `eval/pack100/<slug>.json` — per-FQBN report (packed names, bytes, named failures, per-row evidence)
- `eval/pack100/summary.json`, `eval/pack100/test.json` — totals and test result
- `packs/build-pack100-stm.mjs`, `packs/test-pack100-stm.mjs` — builder and offline validator

No files in read-only main or the web tree were edited. Scratch directories were
removed after the build and verification. Existing STM32 tests
(`node --test packs/test-stm32-library-store.mjs` in main) remain unaffected.

## Commands

```sh
node packs/build-pack100-stm.mjs        # real installs + compiles + packs + reports
node packs/test-pack100-stm.mjs         # offline validation; writes eval/pack100/test.json
```

## Final section — SSD1306 dependency closure (Wire+SPI+GFX+SSD1306+BusIO)

**Symptom reproduced:** with those five libraries selected, the browser link
failed with `undefined symbol: Adafruit_SSD1306::begin(unsigned char, unsigned
char, bool, bool)`. A real arduino-cli canary using all five libraries was built
for each FQBN (`scratch/sketches/ssd1306/ssd1306.ino`, since removed after
evidence harvest); both native reference builds linked successfully and their
`ssd1306.ino.map` files show the symbol defined by
`libraries/Adafruit_SSD1306/Adafruit_SSD1306.cpp.o`.

**Harvest:** from each real `compile_commands.json` + link map, 13 library
objects per FQBN were taken — SSD1306 1, GFX 4, BusIO 4, Wire 2, SPI 2. Every
object was already present in the corresponding pack and is **byte-for-byte
identical** to the reference object (sha256 verified), so **0 new object bytes
were fabricated**. The gap was the pack metadata: none of the STM32 library
plans listed their objects. All five packs per FQBN were re-serialized
deterministically with `plan.artifacts.objects` (and `plan.objects`) listing
every object; flags/defines still come from the FQBN's documented harvest plan,
so `flagsHash` is unchanged. Two consecutive rebuilds produced the same ten
pack sha256 values.

| FQBN | new pack sha256 (first 12) | bytes |
|---|---|---:|
| F1 | SSD1306 `6eebffc4a0f2` · GFX `99fa1292e66d` · BusIO `ce32a4c26ac1` · Wire `48bef018eb2e` · SPI `985d3e638297` | 11,535 · 202,769 · 10,900 · 10,617 · 7,673 |
| F411 | SSD1306 `2d8bbfbb64a1` · GFX `208d8950d9aa` · BusIO `fff8ec1e82ed` · Wire `e3d5ba8026ae` · SPI `a84c0566b6a8` | 11,533 · 233,492 · 10,900 · 10,773 · 7,723 |

Full hashes are in `eval/pack100/ssd1306-<slug>.json` and the updated
100-row manifests; total packed bytes are now 12,148,210 (F1) and 12,223,529
(F411).

**Link evidence:** `eval/pack100/ssd1306/<tag>/link-evidence.json` records the
verbatim `--verbose` link argv, 193/189 sha256-checked real inputs (core
objects, sketch objects, linker scripts, toolchain archives) and the 13
reference library-object hashes. `packs/test-stm-ssd1306-deps.mjs` re-links
offline with the plan-listed pack objects:
- F1: exit 0, valid 32-bit ARM EXEC ELF, 59,336 B, **0 unresolved library symbols**;
- F411: exit 0, valid 32-bit ARM EXEC ELF, 64,388 B, **0 unresolved library symbols**;
- negative control (same argv with the plan-listed objects omitted) fails and
  reproduces the exact reported `Adafruit_SSD1306::begin(...)` error on both.

**Tests:** `packs/test-stm-ssd1306-deps.mjs` 16/16;
`packs/test-pack100-stm.mjs` 33/33; main `packs/verify.mjs` 63/63 (F1) and
50/50 (F411); main `node --test packs/test-stm32-library-store.mjs` 7/7 (main
files were restored byte-for-byte after an accidental path redirect during the
first rebuild attempt). Scratch removed.

**Blockers (honest):** no browser/L2/ready claim. In read-only main
`web/full-worker.js`, the STM32 path (`stmBuild`) still consumes only the core
plan's `directObjects` and does **not** read library packs'
`plan.artifacts.objects`; this work makes the packs conform to the linker
contract and proves a real link with it, but consuming that field for STM32 is
a web-side change outside this worktree. F411 also still has no browser core
pack, so its library packs remain firmware-side evidence only.
