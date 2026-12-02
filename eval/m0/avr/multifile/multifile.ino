// Main tab: calls a function defined in a later tab (prototype pass needed).
// Also uses a helper .cpp/.h tab from the sketch directory.
#include "util.h"

void setup();
void loop();

void setup() {
  Serial.begin(9600);
  Serial.println(addValues(2, 3));
  reportFromHelper();
}

void loop() {
  Serial.println(addValues(millis() / 1000UL, 1));
  delay(1000);
}
