// Browser-built L2 canary: real fixture needle, repeated over Serial.
void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.println("PICOSWEEP_TICK");
  delay(100);
}
