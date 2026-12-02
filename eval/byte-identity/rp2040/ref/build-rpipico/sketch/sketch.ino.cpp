#include <Arduino.h>
#line 1 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/parity/ref/sketch/sketch.ino"
// Browser-built L2 canary: real fixture needle, repeated over Serial.
#line 2 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/parity/ref/sketch/sketch.ino"
void setup();
#line 6 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/parity/ref/sketch/sketch.ino"
void loop();
#line 2 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/parity/ref/sketch/sketch.ino"
void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.println("PICOSWEEP_TICK");
  delay(100);
}

