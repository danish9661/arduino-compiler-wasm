# pack100-avr — real library packs for all four AVR FQBNs

Every packed row below is backed by a real pack built from unmodified arduino-cli installed library source (or the bundled AVR core library), with real avr-gcc canary objects and flagsHash/argv inherited from the read-only core pack. No upstream source was edited. No L2/ready/browser claim.

| FQBN | flagsHash | packed | installable-not-packed | not-applicable | packed bytes |
|---|---|---:|---:|---:|---:|
| arduino:avr:uno | `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03` | 81 | 10 | 9 | 14774714 |
| arduino:avr:nano:cpu=atmega328old | `7ea73029e8b29ab6a38e3c0608f7a51585aad666e8c7c371c792ec30724510e8` | 81 | 10 | 9 | 14807996 |
| arduino:avr:mega:cpu=atmega2560 | `1f9bcfad6ab7c543a0926243b096e95e7530884d7dde172ecf13834564d47110` | 83 | 8 | 9 | 15336534 |
| arduino:avr:leonardo | `5556439be5b84f94857f6704d230021112903aea80b952d995288f21f0bdb284` | 82 | 9 | 9 | 14831518 |

**Total packed rows:** 327 &nbsp; **Total packed bytes:** 59750762

## Failures (honest named reasons)

### arduino:avr:uno

- **#28 Adafruit Motor Shield V2** (no pinned version): no exact Library Manager entry named "Adafruit Motor Shield V2"; no source was invented or substituted under a different name
- **#29 Adafruit Wave Shield** (no pinned version): no exact Library Manager entry named "Adafruit Wave Shield"; no source was invented or substituted under a different name
- **#32 TimerThree** (1.1): installed TimerThree@1.1 but no canary header compiled for arduino:avr:uno with the core pack flags (TimerThree.h): TIMSK0 | Error during build: exit status 1 | Used library Version Path | TimerThree   1.1     /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/TimerThree | Used platform Version Path | arduino:avr   1.8.8   /home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8
- **#45 Adafruit PN532 Library** (no pinned version): no exact Library Manager entry named "Adafruit PN532 Library"; no source was invented or substituted under a different name
- **#48 Sensirion SHT31** (no pinned version): no exact Library Manager entry named "Sensirion SHT31"; no source was invented or substituted under a different name
- **#49 Arduino Modbus** (no pinned version): no exact Library Manager entry named "Arduino Modbus"; no source was invented or substituted under a different name
- **#50 Arduino MQTT** (no pinned version): no exact Library Manager entry named "Arduino MQTT"; no source was invented or substituted under a different name
- **#53 ArduinoBLE** (2.1.1): Installed ArduinoBLE@2.1.1 (with Arduino_SpiNINA dependency) but no canary header compiled for arduino:avr:uno with the core pack flags (ArduinoBLE.h): scratch/libraries/ArduinoBLE/src/utility/HCI.cpp:122: undefined reference to 'HCITransport' (collect2: error: ld returned 1 exit status)
- **#61 ArduinoBearSSL** (1.8.0): installed ArduinoBearSSL@1.8.0 but no canary header compiled for arduino:avr:uno with the core pack flags (ArduinoBearSSL.h): Error during build: text section exceeds available space in board | ArduinoBearSSL 1.8.0   /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/ArduinoBearSSL | Used platform Version Path | arduino:avr   1.8.8   /home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8
- **#79 lvgl** (9.6.0): installed lvgl@9.6.0 but no canary header compiled for arduino:avr:uno with the core pack flags (lvgl.h): /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl/src/../include/lvgl/3d/../config/lv_conf_internal.h:147:18: fatal error: ../../../../lv_conf.h: No such file or directory | Error during build: exit status 1 | lvgl         9.6.0   /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl | Used platform

### arduino:avr:nano:cpu=atmega328old

- **#28 Adafruit Motor Shield V2** (no pinned version): no exact Library Manager entry named "Adafruit Motor Shield V2"; no source was invented or substituted under a different name
- **#29 Adafruit Wave Shield** (no pinned version): no exact Library Manager entry named "Adafruit Wave Shield"; no source was invented or substituted under a different name
- **#32 TimerThree** (1.1): installed TimerThree@1.1 but no canary header compiled for arduino:avr:nano:cpu=atmega328old with the core pack flags (TimerThree.h): /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/TimerThree/TimerThree.h:47:2: error: 'TCCR3B' was not declared in this scope | /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/TimerThree/TimerThree.h:47:15: error: 'WGM33' was not declared in this scope | /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/
- **#45 Adafruit PN532 Library** (no pinned version): no exact Library Manager entry named "Adafruit PN532 Library"; no source was invented or substituted under a different name
- **#48 Sensirion SHT31** (no pinned version): no exact Library Manager entry named "Sensirion SHT31"; no source was invented or substituted under a different name
- **#49 Arduino Modbus** (no pinned version): no exact Library Manager entry named "Arduino Modbus"; no source was invented or substituted under a different name
- **#50 Arduino MQTT** (no pinned version): no exact Library Manager entry named "Arduino MQTT"; no source was invented or substituted under a different name
- **#53 ArduinoBLE** (2.1.1): Installed ArduinoBLE@2.1.1 (with Arduino_SpiNINA dependency) but no canary header compiled for arduino:avr:nano:cpu=atmega328old with the core pack flags (ArduinoBLE.h): scratch/libraries/ArduinoBLE/src/utility/HCI.cpp:122: undefined reference to 'HCITransport' (collect2: error: ld returned 1 exit status)
- **#61 ArduinoBearSSL** (1.8.0): installed ArduinoBearSSL@1.8.0 but no canary header compiled for arduino:avr:nano:cpu=atmega328old with the core pack flags (ArduinoBearSSL.h): Error during build: text section exceeds available space in board | ArduinoBearSSL 1.8.0   /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/ArduinoBearSSL | Used platform Version Path | arduino:avr   1.8.8   /home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8
- **#79 lvgl** (9.6.0): installed lvgl@9.6.0 but no canary header compiled for arduino:avr:nano:cpu=atmega328old with the core pack flags (lvgl.h): /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl/src/../include/lvgl/3d/../config/lv_conf_internal.h:147:18: fatal error: ../../../../lv_conf.h: No such file or directory | Error during build: exit status 1 | lvgl         9.6.0   /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl | Used platform

### arduino:avr:mega:cpu=atmega2560

- **#28 Adafruit Motor Shield V2** (no pinned version): no exact Library Manager entry named "Adafruit Motor Shield V2"; no source was invented or substituted under a different name
- **#29 Adafruit Wave Shield** (no pinned version): no exact Library Manager entry named "Adafruit Wave Shield"; no source was invented or substituted under a different name
- **#45 Adafruit PN532 Library** (no pinned version): no exact Library Manager entry named "Adafruit PN532 Library"; no source was invented or substituted under a different name
- **#48 Sensirion SHT31** (no pinned version): no exact Library Manager entry named "Sensirion SHT31"; no source was invented or substituted under a different name
- **#49 Arduino Modbus** (no pinned version): no exact Library Manager entry named "Arduino Modbus"; no source was invented or substituted under a different name
- **#50 Arduino MQTT** (no pinned version): no exact Library Manager entry named "Arduino MQTT"; no source was invented or substituted under a different name
- **#53 ArduinoBLE** (2.1.1): Installed ArduinoBLE@2.1.1 (with Arduino_SpiNINA dependency) but no canary header compiled for arduino:avr:mega:cpu=atmega2560 with the core pack flags (ArduinoBLE.h): scratch/libraries/ArduinoBLE/src/utility/HCI.cpp:122: undefined reference to 'HCITransport' (collect2: error: ld returned 1 exit status)
- **#79 lvgl** (9.6.0): installed lvgl@9.6.0 but no canary header compiled for arduino:avr:mega:cpu=atmega2560 with the core pack flags (lvgl.h): /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl/src/../include/lvgl/3d/../config/lv_conf_internal.h:147:18: fatal error: ../../../../lv_conf.h: No such file or directory | Error during build: exit status 1 | lvgl         9.6.0   /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl | Used platform

### arduino:avr:leonardo

- **#28 Adafruit Motor Shield V2** (no pinned version): no exact Library Manager entry named "Adafruit Motor Shield V2"; no source was invented or substituted under a different name
- **#29 Adafruit Wave Shield** (no pinned version): no exact Library Manager entry named "Adafruit Wave Shield"; no source was invented or substituted under a different name
- **#45 Adafruit PN532 Library** (no pinned version): no exact Library Manager entry named "Adafruit PN532 Library"; no source was invented or substituted under a different name
- **#48 Sensirion SHT31** (no pinned version): no exact Library Manager entry named "Sensirion SHT31"; no source was invented or substituted under a different name
- **#49 Arduino Modbus** (no pinned version): no exact Library Manager entry named "Arduino Modbus"; no source was invented or substituted under a different name
- **#50 Arduino MQTT** (no pinned version): no exact Library Manager entry named "Arduino MQTT"; no source was invented or substituted under a different name
- **#53 ArduinoBLE** (2.1.1): Installed ArduinoBLE@2.1.1 (with Arduino_SpiNINA dependency) but no canary header compiled for arduino:avr:leonardo with the core pack flags (ArduinoBLE.h): scratch/libraries/ArduinoBLE/src/utility/HCI.cpp:122: undefined reference to 'HCITransport' (collect2: error: ld returned 1 exit status)
- **#61 ArduinoBearSSL** (1.8.0): installed ArduinoBearSSL@1.8.0 but no canary header compiled for arduino:avr:leonardo with the core pack flags (ArduinoBearSSL.h): Error during build: text section exceeds available space in board | ArduinoBearSSL 1.8.0   /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/ArduinoBearSSL | Used platform Version Path | arduino:avr   1.8.8   /home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8
- **#79 lvgl** (9.6.0): installed lvgl@9.6.0 but no canary header compiled for arduino:avr:leonardo with the core pack flags (lvgl.h): /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl/src/../include/lvgl/3d/../config/lv_conf_internal.h:147:18: fatal error: ../../../../lv_conf.h: No such file or directory | Error during build: exit status 1 | lvgl         9.6.0   /home/danish1075/Pictures/wasm-worktrees/pack100-avr/scratch/pack100/user/libraries/lvgl | Used platform

## Sources read (unchanged)

- `packs/pack-format.mjs` sha256 `da9ceebd7e4f6ad6382c50400644e9d9e06da8372ca06a818c051dc8031bb2c3`
- `packs/verify.mjs` sha256 `f1ba38b7c6f5f8ba40ce27c3990eebbd5c9f03b884e42af8067a541d50bdbcff`
- `data/top-100-libraries.json` sha256 `b0163286103a11d14d4d24f1ce0d4b210de2e0f3b4d4be1081cc41ea7129824f`
- `data/top-100-libraries.avr.json` sha256 `b9676ee28dc1fc5fcbfa99ef56f0b63c238b452405a7d7b474ac014b0329f29d`
- `data/fqbns.json` sha256 `4a69419908409e35b400559470cdc9067385ad727f3b0123b40bcdfaa0e14f2f`

Packs live under `eval/pack100/packs/<slug>/`. Verify offline with `node <main>/packs/verify.mjs eval/pack100/packs` and `node packs/test-pack100-avr.mjs`.
