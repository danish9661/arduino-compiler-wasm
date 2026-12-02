// Corpus fixture: AVR F() / PROGMEM string path (plan §9.2).
// FIXTURE ONLY — no engine in this lane, so no L2 verdict is produced here.
// Needles are declared in fixture.json next to this file.

#include <stdio.h>

char fstr_buf[24];

void setup() {
  Serial.begin(9600);
  Serial.println(F("AVR-M0-CANARY"));
}

void loop() {
  // F/PSTR format is read from flash by avr-libc sprintf_P (LPM), not from RAM.
  sprintf_P(fstr_buf, PSTR("FSTRING_OK:%lu"), millis() / 1000UL);
  Serial.println(fstr_buf);
  Serial.print(F("SPRINTF_P="));
  Serial.println(fstr_buf);
  Serial.println(F("TABLE=AVR-WIDE"));
  String s = F("STR:");
  s += millis() / 1000UL;
  Serial.println(s);
  delay(1000);
}
