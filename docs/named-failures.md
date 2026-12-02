# Named failures — classification and real fixes

**Banner: filesystem/ABI evidence only.** No browser run, no serial trace, no engine
link, no L1/L2, no `ready` claim. Nothing in read-only main, `plan.md`, `agent.md`,
`web/`, or upstream library/core source was edited. All writes are in this permanent
worktree (`m0/fix-named-r1`).

## Scope and method

The four pack100 reports (`docs/pack100-avr.md`, `docs/pack100-rp.md`,
`docs/pack100-stm.md`, `docs/pack100-esp.md`) and the exact per-FQBN failure rows in
read-only main `eval/pack100/<slug>.json` were analysed. **203 named failures** were
classified row-by-row in `data/named-failures-classification.json`:

- **FIXABLE** — wrong pinned version, library obtainable from unmodified
  core-bundled source, a missing define/config harvestable from a documented
  example, or an install/dependency retry.
- **INHERENT** — no Library Manager entry, GCC-only compile/link failure,
  board-inapplicable library, user secrets / `lv_conf.h` / `BLYNK_TEMPLATE_ID`,
  or RISC-V with no core pack to supply `flagsHash`.

For the 18 FIXABLE rows, real fixes were attempted and succeeded: the pinned
version was installed with `arduino-cli 1.5.1`, a real canary sketch was compiled
for the exact FQBN using the documented header/config (never a patch to library
source), the pack was serialized with main's canonical
`packs/pack-format.mjs::serializePack`, `flagsHash`/`abiFlags`/`defines` were
inherited unchanged from that FQBN's real core pack, and every pack was checked
with `verifyPackBuffer({expectedFlagsHash})` **and** main
`packs/verify.mjs` before being written. Bytes and sha256 in the worktree
manifests were recomputed from the written files. INHERENT rows kept their exact
named reason from main.

## Before / after counts

`packed / installable-not-packed / not-applicable` (each manifest still has
exactly 100 rows in canonical order):

| FQBN | before | after | delta |
|---|---|---|---|
| `arduino:avr:uno` | 77 / 14 / 9 | 80 / 11 / 9 | +3 packed |
| `arduino:avr:nano:cpu=atmega328old` | 77 / 14 / 9 | 80 / 11 / 9 | +3 packed |
| `arduino:avr:mega:cpu=atmega2560` | 79 / 12 / 9 | 82 / 9 / 9 | +3 packed |
| `arduino:avr:leonardo` | 78 / 13 / 9 | 81 / 10 / 9 | +3 packed |
| `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | 63 / 19 / 18 | 66 / 16 / 18 | +3 packed |
| `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | 63 / 19 / 18 | 66 / 16 / 18 | +3 packed |
| `esp32:esp32:esp32` | 75 / 8 / 17 | 75 / 8 / 17 | none |
| `esp32:esp32:esp32s3` | 75 / 8 / 17 | 75 / 8 / 17 | none |
| `esp32:esp32:esp32c3` | 75 / 8 / 17 | 75 / 8 / 17 | none |
| `esp32:esp32:esp32c6` | 72 / 11 / 17 | 72 / 11 / 17 | none |
| `rp2040:rp2040:rpipico2:arch=riscv` | 0 / 77 / 23 | 0 / 77 / 23 | none |

| Family | named failures | FIXABLE → fixed | INHERENT | packed before → after | installable before → after |
|---|---:|---:|---:|---:|---:|
| AVR | 53 | 12 → 12 | 41 | 311 → 323 | 53 → 41 |
| STM32 | 38 | 6 → 6 | 32 | 126 → 132 | 38 → 32 |
| ESP32 | 35 | 0 | 35 | 297 → 297 | 35 → 35 |
| RP2040 RISC-V | 77 | 0 | 77 | 0 → 0 | 77 → 77 |
| **Total** | **203** | **18 → 18** | **185** | **734 → 752** | **203 → 185** |

## The 18 real fixes

| Fix kind | Rows | What was actually done |
|---|---:|---|
| wrong pinned version | 10 | `FastLED` 3.10.10 → **3.9.0** (3.10.10's `4 << 16` breaks AVR's 16-bit `int`; 4 rows); `WebSockets` 2.7.2 → **1.3.0** (2.x header explicitly rejects AVR; `WebSockets@1.3.0` + its documented `Ethernet@2.0.2` dependency compiled; 4 rows); `SdFat` 2.3.1 → **2.3.0** (2.3.1 has no Library Manager release; 2 STM32 rows). |
| missing define/config from a documented example | 8 | `TinyGSM` (4 AVR rows): canary defined `TINY_GSM_MODEM_SIM800`, the modem token declared in `examples/WebClient/WebClient.ino`; `ArduinoJson` (2 STM32 rows): public header `ArduinoJson.h`, not `Configuration.hpp`; `Streaming` (2 STM32 rows): public header `Streaming.h`, not `Arduino.h`. No library file was changed. |
| install retry / dependency | 0 net | Covered under WebSockets above (installed the documented `Ethernet` dependency); all other install-retry candidates were attempted and failed honestly (see below). |
| unmodified core-bundled source | 0 | No named failure needed this path — core-bundled libraries were already packed in the earlier lanes. |

New packs live at `dist/named-fixes/<slug>/<library>/<version>/<flagsHash12>/pack.tar.br`.
Object counts: FastLED 52, WebSockets 6, TinyGSM 0 (header-only), ArduinoJson 0
(header-only), SdFat 45, Streaming 0 (header-only). Zero-object rows say so in
their `canary.json`/`objects` field and are not claimed to link.

## Remaining inherent reasons (185 rows)

| Subtype | Rows | Concrete reasons (verbatim cause, all rows keep the exact original text) |
|---|---:|---|
| RISC-V no core pack | 77 | `rp2040:rp2040:rpipico2:arch=riscv`: no core pack was available in the pack100 manifests to supply `flagsHash`; refusing to invent ABI flags (immutable-pack / stop-the-line rule). Firmware-supported, simulator-limited. |
| board-inapplicable | 41 | `ArduinoBearSSL` (3 AVR): text section exceeds available space; `TimerThree` (4: 2 AVR 328 + 2 STM32): `TCCR3B`/`WGM33`/`TIMSK0` absent on 328, AVR-only `known_16bit_timers.h` absent on STM32; `CapacitiveSensor` (6): AVR-only `IO_REG_TYPE`; `EnableInterrupt` (6): `#error Unsupported Arduino platform`; `MsTimer2` (6): `#error ... only works on AVR architecture`; `WiFiEsp` (4) and `LedControl` (4): AVR-only `avr/pgmspace.h`; `WiFi101` (2), `Encoder` (2), `TimerOne` (2), `ArduinoIoTCloud` (2): AVR-only headers / no ConnectionHandler for the board. |
| no Library Manager entry | 32 | `Adafruit Motor Shield V2` (4), `Adafruit Wave Shield` (4), `Adafruit PN532 Library` (6), `Sensirion SHT31` (6), `Arduino Modbus` (6), `Arduino MQTT` (6): no exact Library Manager entry; no source was invented or substituted under a different name. |
| requires user secret / `lv_conf.h` / `BLYNK_TEMPLATE_ID` | 20 | `lvgl` (10) always needs the user's `lv_conf.h`; `Blynk` (10) requires `BLYNK_TEMPLATE_ID`/`BLYNK_TEMPLATE_NAME` (AVR) and board-specific BLE/transport config. These are user-owned configuration, not packable source. |
| GCC-only compile/link failure | 15 | `ArduinoBLE` (6): precompiled `utility/objs.a` leaves `HCITransport` undefined on every attempted FQBN/version; `ESPAsyncWebServer` (4): `mbedtls_md5_*_ret` absent from the pinned ESP32 3.3.10 mbedtls; `U8glib` (2): incompatible pointer type in `u8g_com_arduino_t6963.c`; `TFT_eSPI` (1), `OneWire` (1), `DallasTemperature` (1): ESP32-C6 GPIO register-struct API mismatch. No library or core source was patched. |

## Attempts that failed (kept INHERENT, with evidence)

Real canary attempts were made before keeping these rows inherent:

- `U8glib@1.19.1` with the documented `U8glib.h` header → GCC rejects
  `u8g_com_arduino_t6963.c:127` (incompatible `volatile uint8_t*` assignment).
- `ESPAsyncWebServer@3.1.0` with documented `AsyncTCP@1.1.4`/`ESPAsyncTCP@1.2.4`
  installed → GCC rejects `WebAuthentication.cpp:74` (`mbedtls_md5_starts_ret`
  not declared by the pinned core).
- `TFT_eSPI@2.5.43` with the correct `TFT_eSPI.h` header on ESP32-C6 → GCC
  rejects GPIO register assignment in the pinned core's `gpio_struct.h`.
- `ArduinoBLE@2.1.1` and `@1.5.0` on all AVR and STM32 FQBNs → link or
  `#error Unsupported board selected!`; the precompiled archive is unusable.
- `Blynk`, `lvgl`: user config/secrets; no config was fabricated.
- `WebSockets@1.3.0` needed `Ethernet@2.0.2`; that dependency install is the
  fix recorded above, not an invented flag.

## Verification

```
$ node /home/danish1075/Pictures/wasm-compiler/packs/verify.mjs dist/named-fixes
verify: 18/18 packs OK
$ node packs/test-named-fixes.mjs
test-named-fixes: manifests=17 rows=1700 fixed=18 inherent=185 packsReopened=18 bytes=8080646 errors=0
PASS named-fix integrity
```

`eval/named-fixes-test.json` records the machine-readable totals. The test
re-opens every new pack, recomputes bytes/sha256, checks meta/plan/flagsHash
against the manifest and the FQBN's real core flagsHash, confirms the canary
evidence, asserts inherent rows kept their verbatim named reason with `pack:null`,
and checks all 17 manifests are exactly 100 canonical rows.

## Rollback / open issues

Rollback is the worktree manifests plus the immutable key
`name@version@family@flagsHash`; no published pack was mutated. Open: L1/L2 and
browser download are unverified; zero-object packs do not prove a link; RISC-V
still has no manifest `flagsHash`. None of these is a `ready` claim.
