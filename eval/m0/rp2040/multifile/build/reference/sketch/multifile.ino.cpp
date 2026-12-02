#include <Arduino.h>
#line 1 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/multifile.ino"
// Multi-tab canary: main tab calls a function defined in a LATER tab and a
// helper .cpp, so the Arduino prototype pass is genuinely exercised.
#include "helper.h"

const int MF_PIN = LED_BUILTIN;

#line 7 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/multifile.ino"
void setup();
#line 15 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/multifile.ino"
void loop();
#line 2 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/tab_a.ino"
float tabA(int value);
#line 2 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/tab_b.ino"
int tabB();
#line 7 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/multifile.ino"
void setup() {
  Serial.begin(115200);
  pinMode(MF_PIN, OUTPUT);
  Serial.println(tabA(7));
  Serial.println(tabB());
  Serial.println(helperAdd(2, 3));
}

void loop() {
  delay(1000);
}

#line 1 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/tab_a.ino"
// Tab A: defined after use in the main tab (prototype pass required).
float tabA(int value) {
  return value * 1.5f;
}

#line 1 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multifile/multifile/tab_b.ino"
// Tab B: another function defined after use.
int tabB() {
  return 42;
}

