// Control canary: identical to sketch/sketch.ino but with plain string
// literals instead of F(), to isolate clang's ignored `progmem` attribute.
// All functions are declared before use (prototype pass is M1).

const int LED_PIN = 13;
unsigned long counter = 0;

void setup();
void loop();
void blink_once();

void setup() {
  pinMode(LED_PIN, OUTPUT);
  Serial.begin(9600);
  Serial.println("AVR-M0-CANARY");
}

void loop() {
  blink_once();
  counter++;
  Serial.print("TICK ");
  Serial.println(counter);
  delay(200);
}

void blink_once() {
  digitalWrite(LED_PIN, HIGH);
  delay(200);
  digitalWrite(LED_PIN, LOW);
}
