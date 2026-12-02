// Corpus fixture (plan §9.2): Pot -> ADC. Fixture only, no L2 verdict.
int reading = 0;
void setup();
void loop();

void setup() {
  Serial.begin(9600);
}

void loop() {
  reading = analogRead(A0);
  Serial.println(reading);
  delay(100);
}
