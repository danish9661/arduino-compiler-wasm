#include <Arduino.h>
void setup();
void loop();
#line 1 "main.ino"

void setup();
void loop();

void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.println("M0_ESP32_CANARY");
  delay(200);
}

