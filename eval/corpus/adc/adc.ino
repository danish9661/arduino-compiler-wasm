// Pot -> ADC canary for BLUEPILL_F103C8 (plan.md §9.2 sketch 5).
// The L2 host injects a fixed 1650 mV on A0 (ADC channel 0) through
// stm32f1-emu; the converted value is printed under the seeded
// F1ADC_VAL: needle from eval/fixtures/needles.json. No needle is invented.
void setup() {
  Serial.begin(115200);
}

void loop() {
  int value = analogRead(A0);
  Serial.print("F1ADC_VAL:");
  Serial.println(value);
  delay(100);
}
