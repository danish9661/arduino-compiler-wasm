#line 1 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multilib/sketch/sketch.ino"
// Multi-library seam sketch: THREE real STM32 core libraries at once —
// Wire (I2C) + SPI + EEPROM — plus the core's HardwareSerial.
// All functions are declared before use. Compiled by arduino-cli for the
// reference; only this preprocessed sketch is recompiled by clang.
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <EEPROM.h>

static volatile uint8_t g_i2c = 0;
static volatile uint8_t g_spi = 0;
static uint8_t g_eeprom = 0;

#line 14 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multilib/sketch/sketch.ino"
void setup();
#line 23 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multilib/sketch/sketch.ino"
void loop();
#line 14 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multilib/sketch/sketch.ino"
void setup() {
  Serial.begin(115200);
  Wire.begin();
  SPI.begin();
  g_eeprom = EEPROM.read(0);
  EEPROM.write(0, (uint8_t)(g_eeprom + 1));
  Serial.println(F("MULTILIB boot"));
}

void loop() {
  Wire.beginTransmission(0x3C);
  Wire.write(0x00);
  g_i2c = Wire.endTransmission();
  g_spi = SPI.transfer(0x5A);
  EEPROM.write(1, g_spi);
  Serial.print(F("i2c="));
  Serial.print(g_i2c);
  Serial.print(F(" spi="));
  Serial.println(g_spi);
  digitalWrite(LED_BUILTIN, (g_spi & 1) ? HIGH : LOW);
  delay(1000);
}

