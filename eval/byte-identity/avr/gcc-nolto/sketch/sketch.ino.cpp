#include <Arduino.h>
#line 1 "/home/danish1075/Pictures/wasm-worktrees/avr/dist/byte-identity/sketch/sketch.ino"
// Browser-built AVR L2 canary (unique marker forces a fresh browser compile).
// BROWSER-CANDIDATE-L2-AVR
// Every function is declared before use (prototype pass is M1 work).

const int LED_PIN = 13;
unsigned long counter = 0;

void setup();
void loop();
void blink_once();

void setup() {
  pinMode(LED_PIN, OUTPUT);
  Serial.begin(9600);
  Serial.println(F("AVR-M0-CANARY"));
}

void loop() {
  blink_once();
  counter++;
  Serial.print(F("TICK "));
  Serial.println(counter);
  delay(200);
}

void blink_once() {
  digitalWrite(LED_PIN, HIGH);
  delay(200);
  digitalWrite(LED_PIN, LOW);
}

