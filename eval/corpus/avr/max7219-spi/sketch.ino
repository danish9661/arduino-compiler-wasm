// Corpus fixture (plan §9.2): SPI portion of the MAX7219 case.
// Fixture only — no engine here, no L2 verdict. No MAX7219 library bundled.
#include <SPI.h>

byte digits[8] = {0, 1, 2, 3, 4, 5, 6, 7};
void setup();
void loop();
void shift_out(byte value);

void setup() {
  Serial.begin(9600);
  SPI.begin();
  pinMode(10, OUTPUT);
}

void loop() {
  for (byte i = 0; i < 8; i++) shift_out(digits[i]);
  Serial.println("SPI_FRAME_SENT");
  delay(500);
}

void shift_out(byte value) {
  digitalWrite(10, LOW);
  SPI.transfer(value);
  digitalWrite(10, HIGH);
}
