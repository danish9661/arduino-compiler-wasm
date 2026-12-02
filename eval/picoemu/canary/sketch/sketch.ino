// Offline picoemu L2 canary: emit a real fixture needle over UART0 and USB CDC.
// The needle string is from eval/fixtures/needles.json (PICOSWEEP_TICK).
void setup() {
  Serial1.begin(115200); // UART0 TX = GP0
  Serial.begin(115200);  // USB CDC
}

void loop() {
  Serial1.println("PICOSWEEP_TICK");
  Serial.println("PICOSWEEP_TICK");
  delay(100);
}
