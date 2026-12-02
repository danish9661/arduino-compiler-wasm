#include <Arduino.h>
#line 1 "/home/danish1075/Pictures/wasm-compiler/eval/m0/esp32/sketch/sketch.ino"
// M0 canary for esp32:esp32:esp32 (Xtensa LX6).
// Self-contained: every function is declared before use (the Arduino prototype
// pass is deferred to M1 per plan.md §6.3).
const int LED_PIN = 2;

void setup();
void loop();
void blinkOnce(int pin, int ms);

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  blinkOnce(LED_PIN, 100);
  Serial.println("M0_ESP32_CANARY");
  delay(900);
}

void blinkOnce(int pin, int ms) {
  digitalWrite(pin, HIGH);
  delay(ms);
  digitalWrite(pin, LOW);
  delay(ms);
}

