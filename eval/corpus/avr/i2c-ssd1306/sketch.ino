// Corpus fixture (plan §9.2): Wire/I2C portion of the i2c-ssd1306 case.
// Fixture only — no engine here, no L2 verdict. SSD1306 needs a library pack.
#include <Wire.h>

byte addr;
void setup();
void loop();

void setup() {
  Serial.begin(9600);
  Wire.begin();
}

void loop() {
  for (addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.print("I2C_DEVICE:");
      Serial.println(addr, HEX);
      delay(200);
    }
  }
  delay(1000);
}
