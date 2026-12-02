#include <Arduino.h>
#line 1 "/home/danish1075/Pictures/wasm-worktrees/board-extra/eval/m0/board-extra/attiny85/sketch/sketch.ino"
// Board-extra L1 canary: ATTinyCore:avr:attinyx5:chip=85 (ATtiny85, AVR).
// No Serial on ATtiny85; plain blink + integer counter, no F()/PROGMEM.
const int LED_PIN = 4;
unsigned long counter = 0;
void setup();
void loop();
void blink_once();
void setup() {
  pinMode(LED_PIN, OUTPUT);
}
void loop() {
  blink_once();
  counter++;
  delay(200);
}
void blink_once() {
  digitalWrite(LED_PIN, HIGH);
  delay(50);
  digitalWrite(LED_PIN, LOW);
}

