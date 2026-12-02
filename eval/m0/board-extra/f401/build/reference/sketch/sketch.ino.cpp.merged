#line 1 "/home/danish1075/Pictures/wasm-worktrees/board-extra/eval/m0/board-extra/f401/sketch/sketch.ino"
// Board-extra L1 canary: Nucleo F401RE (Cortex-M4, hard-float fpv4-sp-d16).
// Function prototypes are explicit (the .ino prototype pass is out of scope);
// the float transcript exercises the board's hard-float ABI read from boards.txt.
#include <Arduino.h>

void setup();
void loop();

static const uint32_t BLINK_INTERVAL_MS = 250;
static const uint32_t REPORT_INTERVAL_MS = 1000;
static uint32_t lastBlink = 0;
static uint32_t lastReport = 0;
static uint32_t ticks = 0;
static bool ledOn = false;

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(115200);
  lastBlink = millis();
  lastReport = millis();
  Serial.println(F("F401SWEEP boot"));
}

void loop() {
  const uint32_t now = millis();
  if (now - lastBlink >= BLINK_INTERVAL_MS) {
    lastBlink = now;
    ledOn = !ledOn;
    digitalWrite(LED_BUILTIN, ledOn ? HIGH : LOW);
  }
  if (now - lastReport >= REPORT_INTERVAL_MS) {
    lastReport = now;
    ++ticks;
    const float scaled = static_cast<float>(ticks) * 1.5f;
    Serial.print(F("F401SWEEP "));
    Serial.println(scaled);
  }
  delay(1);
}

