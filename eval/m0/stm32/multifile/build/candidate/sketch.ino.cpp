#include <Arduino.h>
#line 4 "sketch.ino"
void setup();
#line 13 "sketch.ino"
void loop();
#line 4 "alpha.ino"
int computeValue(int x);
#line 4 "zeta.ino"
void helperFunction();
#line 1 "sketch.ino"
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
#line 1 "alpha.ino"
// Alphabetically before zeta.ino; defines computeValue used by the main tab.
extern int offsetValue;

int computeValue(int x) {
  return x * 3 + offsetValue;
}
#line 1 "zeta.ino"
// Later tab: global used by alpha, function used by main.
int offsetValue = 2;

void helperFunction() {
  digitalWrite(LED_BUILTIN, HIGH);
}
