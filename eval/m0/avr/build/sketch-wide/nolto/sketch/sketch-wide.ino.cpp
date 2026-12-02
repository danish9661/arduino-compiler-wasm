#include <Arduino.h>
#line 1 "/home/danish1075/Pictures/wasm-compiler/eval/m0/avr/sketch-wide/sketch-wide.ino"
// Wider AVR regression canary: F() literals, sprintf_P(PSTR(...)), a static
// PROGMEM table read with pgm_read_byte, and Arduino String (from the GCC core).
// All functions declared before use (prototype pass is M1).

#include <stdio.h>
#include <avr/pgmspace.h>

const int LED_PIN = 13;
unsigned long counter = 0;
char wide_buf[32];

// Non-string flash object: "AVR-WIDE" in program memory.
static const uint8_t wide_table[] PROGMEM = {
  0x41, 0x56, 0x52, 0x2D, 0x57, 0x49, 0x44, 0x45
};

void setup();
void loop();
void report_wide();

void setup() {
  pinMode(LED_PIN, OUTPUT);
  Serial.begin(9600);
  Serial.println(F("AVR-M0-WIDE"));
}

void loop() {
  counter++;
  report_wide();
  delay(200);
}

void report_wide() {
  // avr-libc sprintf_P reads the format string from flash via LPM.
  sprintf_P(wide_buf, PSTR("P:%lu"), counter);
  Serial.print(F("SPRINTF_P="));
  Serial.println(wide_buf);

  // Static PROGMEM table read back explicitly.
  char t[9];
  for (uint8_t i = 0; i < 8; i++) t[i] = (char)pgm_read_byte(&wide_table[i]);
  t[8] = 0;
  Serial.print(F("TABLE="));
  Serial.println(t);

  // String class comes from the real GCC-built Arduino core.
  String s = F("STR:");
  s += counter;
  Serial.println(s);
}

