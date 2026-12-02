#include <Arduino.h>
// Second canary for the sketch-scoped long tail: I2C / SSD1306-style address
// probe using Wire. All functions declared before use (prototype pass is M1).
// Uses only the real rp2040 core + its Wire library; no library source edits.

#include <Wire.h>
#include <hardware/i2c.h>

void m0_i2c_probe();

void setup() {
  Serial.begin(115200);
  Wire.begin();
  m0_i2c_probe();
}

void loop() {
  delay(1000);
}

void m0_i2c_probe() {
  Wire.beginTransmission(0x3C);
  Wire.endTransmission();
  Serial.println("M0-I2C-WIRE");
}
