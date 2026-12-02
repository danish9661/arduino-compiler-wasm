#line 1 "/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/f411/sketch/sketch.ino"
// M0 seam canary: Blink + Serial for NUCLEO_F411RE (hard-float F4).
// Every function is declared before use: the .ino prototype pass is M1 work,
// so this canary is valid C++ as written.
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
  Serial.println(F("F4SWEEP_TICK boot"));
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
    // Exercise the hard-float ABI with a real FP operation + libc formatter.
    const float seconds = static_cast<float>(ticks) * 0.5f;
    Serial.print(F("F4SWEEP_TICK "));
    Serial.println(seconds, 2);
  }

  delay(1);
}

