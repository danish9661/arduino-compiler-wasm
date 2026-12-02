// Corpus fixture (plan §9.2): String + heap. Fixture only, no L2 verdict.
unsigned long counter = 0;
void setup();
void loop();

void setup() {
  Serial.begin(9600);
}

void loop() {
  counter++;
  String s = "STR:";
  s += counter;
  s += ":ok";
  Serial.println(s);
  delay(200);
}
