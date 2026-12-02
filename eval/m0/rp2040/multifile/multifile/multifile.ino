// Multi-tab canary: main tab calls a function defined in a LATER tab and a
// helper .cpp, so the Arduino prototype pass is genuinely exercised.
#include "helper.h"

const int MF_PIN = LED_BUILTIN;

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
