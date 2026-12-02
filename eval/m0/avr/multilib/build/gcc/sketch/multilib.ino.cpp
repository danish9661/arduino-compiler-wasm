#include <Arduino.h>
#line 1 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/multilib/multilib.ino"
// Four simultaneous real Arduino libraries: Wire (I2C), SPI, EEPROM, SoftwareSerial.
// Built for arduino:avr:uno; used only as an L1 build seam fixture (no L2 claim).
#include <Wire.h>
#include <SPI.h>
#include <EEPROM.h>
#include <SoftwareSerial.h>

SoftwareSerial softUart(2, 3);

#line 10 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/multilib/multilib.ino"
void setup();
#line 18 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/multilib/multilib.ino"
void loop();
#line 10 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/multilib/multilib.ino"
void setup() {
  Serial.begin(9600);
  Wire.begin();
  SPI.begin();
  EEPROM.write(0, 0x5A);
  softUart.begin(9600);
}

void loop() {
  const uint8_t v = EEPROM.read(0);
  Wire.beginTransmission(0x3C);
  Wire.write(v);
  Wire.endTransmission();
  SPI.transfer(v);
  softUart.write(v);
  delay(10);
}

