# Top-100 library store: evaluation and recommendation

**Banner: evaluation/manifest only.** This is a local, read-only study of the
existing packs plus an extended name catalogue. No pack was built, no browser
or L2 test was run, and no board `ready` flag is claimed. All pack hashes in
the manifests were recomputed from real files under the read-only main checkout
at `/home/danish1075/Pictures/wasm-compiler`.

Date of measurement: 2026-11-28 (UTC).

## 1. What exists now (measured)

| Store area | Files | Bytes | Where |
|---|---:|---:|---|
| AVR top-50 library packs | 41 | 12,483,551 | `dist/library-store/*@avr@*/pack.tar.br` |
| rp2040 library packs | 11 | 1,619,988 | `dist/library-store/rp2040/**/pack.tar.br` |
| **Library-store subtotal** | **52** | **14,103,539** | **`dist/library-store`** |
| STM32 library packs | 18 | 516,543 | `dist/stm32-libs/**/pack.tar.br` |
| **All distinct library packs on disk** | **70** | **14,620,082** | sum of the three areas |

The queue brief quoted **13,450,539 bytes** for the 52-pack store. A fresh
byte count of those same 52 files gives **14,103,539 bytes**; this document and
the manifests use the fresh measurement. A second, useful number is the sum of
the packs that are actually attributed to a named row in the four new manifests:
**64 packs / 13,495,143 bytes** (AVR 41 = 12,483,551; rp2040 5 = 495,049;
STM32 18 = 516,543; ESP32 0). The difference between 52 files and 64 rows is
because rp2040 has 11 real packs but only 5 are attributed to the published
top-50 rows (the others are SdFat, SDFS, SPI, Wire, `Servo(rp2040)` and
Adafruit NeoPixel under the rp2040 ledger's store-root accounting). No file was
duplicated to inflate either number.

All 70 packs passed `verifyPackFile`, including the family flagsHash guard.
One outlier dominates: the AVR U8g2 pack alone is **10,451,170 bytes**,
**83.7%** of the AVR store.

### Per-family row status at the current top-50 baseline

| Family | packed | installable-not-packed | not-applicable-to-family | Source of the first-50 statuses |
|---|---:|---:|---:|---|
| AVR | 41 | 8 | 1 | `dist/library-store/top50.avr.json` |
| rp2040 | 5 | 33 | 12 | `eval/m0/rp2040/top-50-store.json` |
| STM32 | 18 | 25 | 7 | `data/top-50-libraries.stm32.json` |
| ESP32 | 0 | n/a | n/a | no ESP32 library pack exists; only core packs |

After extending the catalogue to 100 names, the honest status counts are:

| Family | packed | installable-not-packed | not-applicable-to-family |
|---|---:|---:|---:|
| AVR | 41 | 50 | 9 |
| rp2040 | 5 | 72 | 23 |
| STM32 | 18 | 64 | 18 |
| ESP32 | 0 | 83 | 17 |

ESP32 has **zero** library packs: the ESP32 artifacts in `dist/packs/cores/esp32`
and `web/assets/esp32` are core packs, sysroots and overlays, not library packs.
No ESP32 row is marked packed.

## 2. Projected cost of building "all 100"

A literal 400 packs (100 x 4 families) is **not achievable honestly**: 67 of
the 400 rows are `not-applicable-to-family` (architectures exclude the family,
or there is no exact-name source). The maximum honest target is **333 packed
rows** — the existing 64 plus **269 installable-not-packed rows** (AVR 50,
rp2040 72, STM32 64, ESP32 83).

No extra pack was built in this evaluation, so the added bytes are an
**estimate, not a measurement**. Method: for each family, take the median and
the mean-excluding-the-largest-outlier of that family's real measured packs for
the rows that would be newly built; add those to the 13,495,143 measured bytes
of already-packed rows. ESP32 has no measured library packs, so it uses the
rp2040 32-bit-GCC figures as an explicitly stated proxy.

| Scenario | AVR | rp2040 | STM32 | ESP32 (proxy) | New bytes | Total store |
|---|---:|---:|---:|---:|---:|---:|
| Median-size packs | +760,050 | +3,726,144 | +576,832 | +4,295,416 | **9,358,442** | **22,853,585 B (~21.8 MiB)** |
| Mean-size packs, largest outlier removed | +2,540,450 | +5,941,800 | +1,067,200 | +6,849,575 | **16,399,025** | **29,894,168 B (~28.5 MiB)** |

So a full build roughly **doubles the on-disk store** (13.5 MB -> 22.9–29.9 MB)
and takes the number of pack builds from 64 to 333, i.e. **269 extra GCC canary
builds, about 4.2x the current build count**. Each extra pack needs a Library
Manager install, a family-specific canary compile with the core's ABI flags, a
pack build and an offline hash/flag verification. No wall-clock CI timings were
measured here, so build count and bytes — not invented minutes — are the cost
proxy. Repository and CI artifacts grow by the same bytes; the extension names
themselves cost only ~290 KB of JSON manifests (5 files, 48–69 KB each).

Because U8g2 alone is 83.7% of the AVR store, store size is driven by a handful
of heavy libraries (U8g2, U8glib, SdFat, GFX, large GUI/stack libraries such as
lvgl/TFT_eSPI). The median scenario is the better central estimate for most
small sensor/utility libraries; the mean scenario is the realistic upper case
if several heavy GUI/network stacks are built.

## 3. Browser download implication

The 14 MB figure is **local disk/CI storage**, not a browser payload.
`web/dev-server.mjs` serves a small immutable index at `/packs/store.json`
(currently **21,222 bytes**) and serves packs only from an explicit keyed
request `/packs/lib/<key>/pack.tar.br`; each response is hash/size-checked
before it is sent. The rp2040 library manifest is similarly a small keyed index
(`dist/library-store/manifest.json`, 1,558 bytes). A browser therefore fetches
only the library packs it selects, not the whole store.

Expanding the catalogue to 100 names increases index/discovery metadata and the
number of packs available on demand; it does **not** by itself make a browser
download 14 MB, 23 MB or 30 MB. Building every pack would still be a real cost
in CI storage, release artifacts and cache population. No browser run was
performed for this evaluation, so these are code-path facts, not runtime
measurements.

## 4. Recommendation

**Keep the store at the current 50-name baseline plus on-demand packing; do not
build 100 packs for every family.** Concretely:

1. Keep `data/top-100-libraries.json` as the extended *catalogue* (done: 100
   names, 50 preserved verbatim, zero pack bytes added).
2. Keep packing only the libraries that have a real, demand-driven build;
   preserve the three honest statuses in the per-family manifests and never
   mark a row `packed` without a real file, recomputed sha256 and verified
   flagsHash.
3. Revisit extra packs only with evidence of demand (selected-library
   telemetry, a failing compile, or an explicit request), one family at a time.
   The first candidates should be cheap, high-leverage ones: `SdFat` and
   `OneWire`-adjacent utilities on rp2040, and `WiFi`/`Ethernet` on AVR —
   not the multi-megabyte GUI stacks.
4. If a full 100-per-family store is ever required, budget ~23–30 MB on disk and
   269 additional family-correct canary builds, and re-run the estimator with
   measurements from the first few new packs.

## 5. The added 50 names and why each was chosen

Ranks 1–50 are the supplied ranking and are kept verbatim. Ranks 51–100 are a
**curated extension, not a measured popularity ranking**: there are no offline
download counters, so each name was checked as an exact entry in the installed
`~/.arduino15/library_index.json` (2026-11-28 snapshot; 56,655 entries) and
selected for documented category coverage of common Arduino stacks. The reason
column is the documented selection criterion; it is not a claim that the
library was built or packed.

| Rank | Library | Index category | Why chosen (documented reason) |
|---:|---|---|---|
| 51 | WiFi | Communication | Communication: Arduino official WiFi library for the Uno WiFi Rev2 / WiFi Shield; the canonical network stack after WiFiNINA/WiFiEsp. |
| 52 | Ethernet | Communication | Communication: Arduino official Ethernet shield library; canonical wired-network counterpart of WiFi. |
| 53 | ArduinoBLE | Communication | Communication: Arduino official Bluetooth Low Energy library for MKR/GIGA/Nano boards; the standard BLE API. |
| 54 | ArduinoMqttClient | Communication | Communication: official Arduino MQTT client; the maintained successor pattern to PubSubClient for Arduino boards. |
| 55 | WiFi101 | Communication | Communication: Arduino official WINC1500 driver used by MKR WiFi 1010; a common network stack in tutorials. |
| 56 | WiFiManager | Communication | Communication: widely used ESP32/ESP8266 captive-portal WiFi provisioning library. |
| 57 | GSM | Communication | Communication: Arduino official GSM shield library; canonical cellular example for AVR. |
| 58 | TinyGSM | Communication | Communication: widely used small-footprint modem library across AVR/ESP32/STM32 boards. |
| 59 | ArduinoIoTCloud | Communication | Communication: Arduino official IoT Cloud client; a top-level official connectivity library. |
| 60 | ArduinoECCX08 | Communication | Communication: official ECC508/ECC608 crypto-element library used by Arduino IoT Cloud. |
| 61 | ArduinoBearSSL | Communication | Communication: official TLS/BearSSL port used by Arduino WiFi/Ethernet stacks. |
| 62 | WebSockets | Communication | Communication: common WebSocket client/server library for Arduino and ESP boards. |
| 63 | ESPAsyncWebServer | Communication | Communication: de-facto asynchronous HTTP server for ESP32/ESP8266 projects. |
| 64 | AsyncTCP | Communication | Communication: ESP32 async TCP transport required by ESPAsyncWebServer; commonly paired with it. |
| 65 | AsyncMqttClient | Communication | Communication: non-blocking MQTT client commonly paired with the ESP async networking stack. |
| 66 | ThingSpeak | Communication | Communication: multi-family IoT data-logging library shipped across AVR, SAMD, ESP32, rp2040 and STM32. |
| 67 | Blynk | Communication | Communication: widely used mobile-app IoT library across Arduino families. |
| 68 | Adafruit MQTT Library | Communication | Communication: Adafruit IO MQTT client commonly used with ESP32/ESP8266 and Ethernet shields. |
| 69 | Adafruit FONA Library | Communication | Communication: Adafruit cellular FONA module driver; the cellular companion to GSM/TinyGSM. |
| 70 | Adafruit GPS Library | Sensors | Sensors: Adafruit interrupt-based GPS parser, a common GPS starting point. |
| 71 | TinyGPSPlus | Communication | Communication: canonical lightweight NMEA sentence parser used in GPS sketches. |
| 72 | NeoGPS | Communication | Communication: configurable low-memory GPS/GNSS parser used where TinyGPSPlus is too large. |
| 73 | RTCZero | Timing | Timing: official SAMD RTC library; the SAMD counterpart of RTClib/DS3231. |
| 74 | Arduino Low Power | Device Control | Device Control: official sleep/low-power library for SAMD and nRF52 boards. |
| 75 | ArduinoOTA | Other | Other: common over-the-air sketch upload helper for WiFi/Ethernet boards (also bundled in the ESP32 core). |
| 76 | SdFat | Data Storage | Data Storage: high-performance SD library underpinning many data-logging projects and already packed on rp2040. |
| 77 | DS3231 | Timing | Timing: popular I2C RTC driver, a common alternative/complement to RTClib. |
| 78 | TFT_eSPI | Display | Display: widely used high-performance TFT driver for ESP32/ESP8266 and other processors. |
| 79 | lvgl | Display | Display: widely embedded open-source GUI library; common on Arduino displays. |
| 80 | MsTimer2 | Timing | Timing: classic AVR Timer2 interrupt library still widely taught. |
| 81 | SimpleTimer | Timing | Timing: widely taught non-blocking multi-timer helper. |
| 82 | AccelStepper | Device Control | Device Control: de-facto stepper driver with acceleration/deceleration. |
| 83 | Adafruit PWM Servo Driver Library | Device Control | Device Control: PCA9685 16-channel PWM/servo driver, a common companion to Servo. |
| 84 | Keypad | Device Control | Device Control: canonical matrix-keypad library in Arduino tutorials. |
| 85 | Encoder | Signal Input/Output | Signal Input/Output: Paul Stoffregen’s canonical quadrature rotary-encoder library. |
| 86 | Bounce2 | Signal Input/Output | Signal Input/Output: canonical switch-debounce library. |
| 87 | AltSoftSerial | Communication | Communication: common AVR timer-based software serial alternative to SoftwareSerial. |
| 88 | TM1637 | Display | Display: ubiquitous driver for 4-digit 7-segment TM1637 modules. |
| 89 | LedControl | Display | Display: canonical MAX7219/MAX7221 LED-matrix driver. |
| 90 | Streaming | Communication | Communication: widely used C++-style `<<` output helper for Serial. |
| 91 | CircularBuffer | Data Storage | Data Storage: common ring-buffer utility for streaming sensor data. |
| 92 | Adafruit DotStar | Display | Display: APA102 LED driver, the SPI counterpart of NeoPixel/FastLED. |
| 93 | WS2812FX | Device Control | Device Control: popular WS2812/NeoPixel effects library. |
| 94 | Adafruit MPU6050 | Sensors | Sensors: canonical 6-axis IMU driver (already installed locally for Adafruit canaries). |
| 95 | Adafruit LIS3DH | Sensors | Sensors: common 3-axis accelerometer driver. |
| 96 | Adafruit TSL2591 Library | Sensors | Sensors: popular high-dynamic-range luminosity sensor driver. |
| 97 | Adafruit APDS9960 Library | Sensors | Sensors: gesture/proximity/color/light sensor driver. |
| 98 | Adafruit BNO055 | Sensors | Sensors: popular 9-DoF absolute-orientation sensor driver. |
| 99 | Adafruit BME680 Library | Sensors | Sensors: environmental sensor driver for BME680/BME688 (extends BME280 in the top 50). |
| 100 | Adafruit VEML7700 Library | Sensors | Sensors: popular ambient-light sensor driver completing the light-sensor coverage. |

## 6. Evidence files in this worktree

- `data/top-100-libraries.json` — 100 names, schema/count/rankedBy/source, per-name reason and index metadata.
- `data/top-100-libraries.avr.json`, `.rp2040.json`, `.stm32.json`, `.esp32.json` — 100 rows each with honest statuses; packed rows carry a real path, sha256, bytes and flagsHash.
- `packs/test-top100-manifest.mjs` — 40 checks: exact 100 names, no duplicates, first 50 verbatim, status/reason rules, and sha256+bytes+pack-format recomputed for every packed row. Result: `eval/top100-manifest-test.json`.
