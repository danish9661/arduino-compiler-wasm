// Main tab. Functions defined in later tabs are used before declaration.
#include "helper.h"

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
