#include <Arduino.h>
#line 1 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/sketch.ino"
// Main tab. Functions defined in later tabs are used before declaration.
#include "helper.h"

#line 4 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/sketch.ino"
void setup();
#line 13 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/sketch.ino"
void loop();
#line 4 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/alpha.ino"
int computeValue(int x);
#line 4 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/zeta.ino"
void helperFunction();
#line 4 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/sketch.ino"
void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  int v = computeValue(7);
  Serial.println(v);
  Serial.println(helperCppValue(v));
  helperFunction();
}

void loop() {
  delay(1000);
}

#line 1 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/alpha.ino"
// Alphabetically before zeta.ino; defines computeValue used by the main tab.
extern int offsetValue;

int computeValue(int x) {
  return x * 3 + offsetValue;
}

#line 1 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/multifile/sketch/zeta.ino"
// Later tab: global used by alpha, function used by main.
int offsetValue = 2;

void helperFunction() {
  digitalWrite(LED_BUILTIN, HIGH);
}

