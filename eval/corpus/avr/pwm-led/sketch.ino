// Corpus fixture (plan §9.2): PWM LED. Fixture only, no L2 verdict.
int duty = 0;
void setup();
void loop();

void setup() {
  Serial.begin(9600);
  pinMode(9, OUTPUT);
}

void loop() {
  duty = (duty + 8) % 256;
  analogWrite(9, duty);
  Serial.println(duty);
  delay(20);
}
