// Corpus fixture (plan §9.2): Floating point / soft float. Fixture only, no L2 verdict.
float value = 0.0f;
void setup();
void loop();

void setup() {
  Serial.begin(9600);
}

void loop() {
  value += 0.5f;
  Serial.println(value, 2);
  delay(200);
}
