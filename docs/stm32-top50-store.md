# STM32 top-50 library store (offline, immutable)

This store covers the **50 most-used Arduino libraries**. It is a developer/CI
on-disk store: no runtime server, no network during a build, no source edits.
`packs/stm32-library-store.mjs` is the implementation; `data/top-50-libraries.json`
is the catalogue; every `packed` row is backed by a real `pack.tar.br` built
from **unmodified installed library sources** and GCC-built objects produced by
`arduino-cli` for `NUCLEO_F411RE` (STM32 core 2.12.0).

## Honest status vocabulary

- `packed` — a real, verified pack exists. Its sha256/bytes/flagsHash are in the
  catalogue and re-verified offline by `node packs/stm32-library-store.mjs verify`.
- `installable-not-packed` — installable/available (Library Manager or the
  installed core) but **no pack was built** here. Either it was not attempted in
  this slice or its real arduino-cli build failed; the row's note says which.
  It is never silently treated as available at build time.
- `not-applicable-to-family` — hardware/protocol or architecture is absent from
  this STM32F4 board/family (reason in the row).

**No L2 claim:** these are build/integrity artifacts only. No board execution,
serial trace, or family `ready` flag is implied.

## Summary

- Rows: **50** (verification: PASS)
- Packed: **18**; installable-not-packed: **25**;
  not-applicable-to-family: **7**
- Shared harvested flagsHash: `7cea09935768c973858fdce86e8cc8f31bc707f0dd3df980cc2823a276ee7dd7` (from `compile_commands.json`, no hand-added ABI flags)

## All 50 rows

| # | Library | Status | Evidence |
|---:|---|---|---|
| 1 | EEPROM | `packed` | `dist/libs/stm32/eeprom/2.0.1/7cea0993/pack.tar.br` · 5185 B · `e8374e85ce7313ffeede9b2d80ed8c82260bb9b3a296eea95beb8243c530c7e2` · 1 obj / 2 hdr |
| 2 | HID | `not-applicable-to-family` | AVR USB HID library; STM32 HID lives in the core USBDevice library, not this AVR library. |
| 3 | SoftwareSerial | `packed` | `dist/libs/stm32/softwareserial/1.0.0/7cea0993/pack.tar.br` · 6409 B · `a909c31fab602279a138b97d8cb4d2bea6a21bdf3c52c06a6af6d0c7c3ad0c6e` · 1 obj / 1 hdr |
| 4 | SPI | `packed` | `dist/libs/stm32/spi/1.1.0/7cea0993/pack.tar.br` · 7136 B · `5404b0c42b02d98a23324f963863b29c0b384bdb9f042bbe82ca6f0bb66f8b7a` · 2 obj / 2 hdr |
| 5 | Wire | `packed` | `dist/libs/stm32/wire/1.0.0/7cea0993/pack.tar.br` · 10218 B · `a7c3fe37de4482dc1174dc29228926d4b557b2e765cae87c8111ccd2f1ba8559` · 2 obj / 2 hdr |
| 6 | Servo | `packed` | `dist/libs/stm32/servo/1.1.2/7cea0993/pack.tar.br` · 5679 B · `2f149e7485e87078cf5d616827b522546346f5850fd5bba12017d9dbfb79ab06` · 1 obj / 2 hdr |
| 7 | LiquidCrystal | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 8 | Stepper | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 9 | SD | `packed` | `dist/libs/stm32/sd/1.3.0/7cea0993/pack.tar.br` · 42175 B · `75c17dc60847cf03e25f43a6c4d38b372ab676b1beac0cb81dfd52ed17dcfb59` · 5 obj / 8 hdr |
| 10 | FastLED | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 11 | Adafruit NeoPixel | `packed` | `dist/libs/stm32/adafruitneopixel/1.15.5/7cea0993/pack.tar.br` · 13347 B · `fa9cb9cbae5807e8617479468acc38a2764842869d7e13d941a44d11a472f6fe` · 6 obj / 2 hdr |
| 12 | Adafruit GFX Library | `packed` | `dist/libs/stm32/adafruitgfxlibrary/2.0.0/7cea0993/pack.tar.br` · 233062 B · `da4586bac0c68bf2f3f6007e4cdd369a66b3f9b38f697e05bedb18e303adb2be` · 4 obj / 75 hdr |
| 13 | Adafruit SSD1306 | `packed` | `dist/libs/stm32/adafruitssd1306/2.5.17/7cea0993/pack.tar.br` · 10942 B · `abc51a119a41adbbad1aff4c83210070e0256095c8ab65a89bf98783228d43a9` · 1 obj / 2 hdr |
| 14 | Adafruit BusIO | `packed` | `dist/libs/stm32/adafruitbusio/1.17.4/7cea0993/pack.tar.br` · 10432 B · `4f3620915883c6315df0e8a561e1a83c53f8255247838eef310342c6d8beb3bb` · 4 obj / 5 hdr |
| 15 | Adafruit Unified Sensor | `packed` | `dist/libs/stm32/adafruitunifiedsensor/1.1.15/7cea0993/pack.tar.br` · 8442 B · `9aa6382412200b8240f93d9bbe4e7f1dcd3def70c6ca49454edf5aa527d5c96d` · 1 obj / 1 hdr |
| 16 | DHT sensor library | `packed` | `dist/libs/stm32/dhtsensorlibrary/1.4.7/7cea0993/pack.tar.br` · 7679 B · `e0e8aafd295af8d15099f38a3f0a6b2fd0b04144d9371434b635b2c1518ff370` · 2 obj / 2 hdr |
| 17 | ArduinoJson | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 18 | PubSubClient | `packed` | `dist/libs/stm32/pubsubclient/2.8/7cea0993/pack.tar.br` · 8824 B · `d0e913a574754d4306239e2555d11f1dd3f6ed38c00358187bde983f243eff44` · 1 obj / 1 hdr |
| 19 | IRremote | `packed` | `dist/libs/stm32/irremote/4.7.1/7cea0993/pack.tar.br` · 110524 B · `256e9d9a54e5da786450412bc474304187705e28ab85c59cd4eec705eaf628b2` · 0 obj / 39 hdr |
| 20 | U8glib | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 21 | U8g2 | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 22 | NeoPixelBus by Makuna | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 23 | Adafruit BME280 Library | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 24 | Adafruit BMP280 Library | `packed` | `dist/libs/stm32/adafruitbmp280library/3.0.0/7cea0993/pack.tar.br` · 7815 B · `11c5bc576f8981651dec60558a637d52ba1e69925d50cfd78b66a76aac6301ac` · 1 obj / 1 hdr |
| 25 | Adafruit SHT31 Library | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 26 | Adafruit MCP9808 Library | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 27 | Adafruit ADS1X15 | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 28 | Adafruit Motor Shield V2 | `not-applicable-to-family` | Requires the Adafruit Motor Shield V2 hardware; not present on this board. |
| 29 | Adafruit Wave Shield | `not-applicable-to-family` | Requires the Adafruit Wave Shield (AVR-oriented audio hardware). |
| 30 | CapacitiveSensor | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 31 | TimerOne | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 32 | TimerThree | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 33 | EnableInterrupt | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 34 | NewPing | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 35 | OneWire | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 36 | DallasTemperature | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 37 | RTClib | `packed` | `dist/libs/stm32/rtclib/2.1.4/7cea0993/pack.tar.br` · 13893 B · `ded974cdc8e484610f98c62cbc4033a5e33c2c7b910a5d2cb5744c617fdb42cc` · 7 obj / 1 hdr |
| 38 | Time | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 39 | ArduinoHttpClient | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 40 | WiFiNINA | `not-applicable-to-family` | Requires an NINA WiFi module/shield; NUCLEO_F411RE has no such radio. |
| 41 | WiFiEsp | `not-applicable-to-family` | Requires an ESP8266 WiFi shield; NUCLEO_F411RE has no such radio. |
| 42 | Adafruit ILI9341 | `packed` | `dist/libs/stm32/adafruitili9341/1.6.4/7cea0993/pack.tar.br` · 5578 B · `0c178dfa3740256614e143054dfa92ed5d10f42539a35bc7b7dfd48f94bcd8fd` · 1 obj / 1 hdr |
| 43 | Adafruit ST7735 and ST7789 Library | `packed` | `dist/libs/stm32/adafruitst7735andst7789library/1.11.0/7cea0993/pack.tar.br` · 9203 B · `89379cfb6a87e0b5aafafd0330e702b8c3da686bfc5c8e40dc4f4f0b04c0a44b` · 4 obj / 4 hdr |
| 44 | Adafruit RGB LCD Shield Library | `not-applicable-to-family` | Requires the Adafruit RGB LCD Shield hardware. |
| 45 | Adafruit PN532 Library | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 46 | Adafruit VS1053 Library | `not-applicable-to-family` | Requires a VS1053 audio breakout; not present on this board. |
| 47 | SparkFun BME280 | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 48 | Sensirion SHT31 | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 49 | Arduino Modbus | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |
| 50 | Arduino MQTT | `installable-not-packed` | Available via the Arduino Library Manager index / known catalog, but not installed or packed in this slice. Resolve from the immutable URL+sha256; no pack is claimed here. |

## Verified pack layout

```
dist/libs/stm32/<name>/<version>/<flagsHash[:8]>/pack.tar.br
  meta.json, plan.json, include/<name>/**, obj/<name>/**, library.properties, LICENSE
```

`verify()` recomputes every sha256, re-verifies each pack with its expected
`flagsHash`, rejects a mismatched pack identity, refuses a non-packed row that
claims a pack, and requires the 50 names to match the required set exactly.
A tampered pack fails with a named error; it is never silently used.

## Commands

```sh
node packs/stm32-library-store.mjs build    # rebuild real packs + catalogue + this doc
node packs/stm32-library-store.mjs list
node packs/stm32-library-store.mjs verify   # non-zero on any mismatch
node packs/stm32-library-store.mjs stats
node --test packs/test-stm32-library-store.mjs
```
