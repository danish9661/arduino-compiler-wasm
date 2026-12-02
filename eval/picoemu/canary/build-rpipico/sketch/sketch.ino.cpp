#include <Arduino.h>
#line 1 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/picoemu/canary/sketch/sketch.ino"
// Offline picoemu L2 canary: emit a real fixture needle over UART0 and USB CDC.
// The needle string is from eval/fixtures/needles.json (PICOSWEEP_TICK).
#line 3 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/picoemu/canary/sketch/sketch.ino"
void setup();
#line 8 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/picoemu/canary/sketch/sketch.ino"
void loop();
#line 3 "/home/danish1075/Pictures/wasm-worktrees/pico2-wokwi/eval/picoemu/canary/sketch/sketch.ino"
void setup() {
  Serial1.begin(115200); // UART0 TX = GP0
  Serial.begin(115200);  // USB CDC
}

void loop() {
  Serial1.println("PICOSWEEP_TICK");
  Serial.println("PICOSWEEP_TICK");
  delay(100);
}

