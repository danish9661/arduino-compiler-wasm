#include <Arduino.h>
#line 1 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/probe-libs/SoftwareSerial/SoftwareSerial.ino"
#include <SoftwareSerial.h>
SoftwareSerial probe(2, 3);
#line 3 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/probe-libs/SoftwareSerial/SoftwareSerial.ino"
void setup();
#line 4 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/probe-libs/SoftwareSerial/SoftwareSerial.ino"
void loop();
#line 3 "/tmp/opencode/wasm-m0/avr/eval/m0/avr/probe-libs/SoftwareSerial/SoftwareSerial.ino"
void setup() { probe.begin(9600); }
void loop() {}

