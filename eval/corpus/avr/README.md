# AVR corpus fixtures (`eval/corpus/avr/`)

Fixtures only. There is no engine in this lane, so **every fixture is `status:"pending"`,
`verdict:null`, `engineRun:false`, and no L2 result is claimed**. Each directory holds a
`sketch.ino` and a `fixture.json` with a named reason for the pending status.

## Needle rule (non-negotiable)

- Needle strings may only come from the canonical vocabulary copied verbatim from the main
  lane into [`../../fixtures/needles.json`](../../fixtures/needles.json). Its `quotedTokens`
  are `PICOSWEEP_TICK`, `F4SWEEP_TICK`, `F1ADC_VAL:`, `DHT_READ`, `PICO_PIO_TICK`,
  `PICO_OLED_READY`, all quoted in plan §9.2/matrix.md.
- `familyOverrides.avr` defines **no** AVR needle for any §9.2 sketch. Tokens assigned to
  rp2040 (`PICO_OLED_READY`, `PICO_PIO_TICK`) or stm32 F1 (`F1ADC_VAL:`) are not AVR
  evidence and are therefore not reused for AVR.
- Therefore all AVR fixtures have `needles: []`. An empty needle list with `status:"pending"`
  is **not a pass** — the harness must refuse an L2 verdict for them.
- **`expectedSerial` is NOT a needle vocabulary token.** It is a future byte-for-byte
  comparison target for the engine lane; it must never be promoted into `needles` or used
  to synthesize a pass. No new needle name is invented.

## Fixture → plan §9.2 mapping

| Fixture | §9.2 case | §9.2 evidence | Needles | Status / reason |
|---|---|---|---|---|
| `f-string` | custom AVR canary (not a §9.2 sketch name) | flash vs RAM placement of `F()` / `sprintf_P` / PROGMEM table | none | pending: custom canary has no canonical AVR token; `expectedSerial` is a comparison target only |
| `i2c-ssd1306` | #3 Wire scan + SSD1306 | `vramFillPercent` host-model value | none | pending: the only OLED token `PICO_OLED_READY` is rp2040-specific; the bundled core has Wire but no SSD1306 library, so only the I2C portion is exercised |
| `max7219-spi` | #4 MAX7219 over SPI | host MAX7219 digits | none | pending: plan §9.2 names host digits, not a serial needle; no MAX7219 library is bundled, so only SPI transfer is exercised |
| `pwm-led` | #6 PWM LED | host LED brightness | none | pending: the canonical PWM token `PICO_PIO_TICK` is rp2040-specific; AVR uses `analogWrite` on pin 9 |
| `adc` | #5 Pot → ADC | guest value equals host-injected voltage (±1 LSB) | none | pending: the canonical ADC token `F1ADC_VAL:` is stm32-F1-specific; no AVR ADC token exists |
| `string-heap` | #10 String + heap | transcript + no crash | none | pending: canonical vocabulary lists `string-heap` as pending — plan §9.2 quotes no needle |
| `floating-point` | #9 Floating point | printed values equal reference | none | pending: canonical vocabulary lists `floating-point` as pending — plan §9.2 quotes no needle |

## Not in this directory (and why)

- `blink`, `serial-echo` — covered by the M0 canaries in `eval/m0/avr/sketch*`; serial-echo
  has no named needle in the canonical vocabulary.
- `dht22`, `ws2812` — need DHT/NeoPixel libraries not bundled with `arduino:avr@1.8.8`;
  library packs are a later milestone. `DHT_READ` is a quoted token but belongs to a sketch
  this lane cannot yet build.
- `assembly` — `.S` tab path is not part of this seam slice.
- `wifi-connect` — not applicable to AVR boards.

## What must happen before any fixture flips to pass

1. Build the wasm toolchain and browser compile path; consume the published pack (currently
   `UNVERIFIED`).
2. Load each sketch through the real runner against the real GCC reference firmware.
3. Capture `serial.txt`, telemetry and exact needles after timestamp normalization.
4. Only then set `status`, `verdict` and needle results from measured evidence.
