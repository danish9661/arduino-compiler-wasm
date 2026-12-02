#line 1 "/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/f1/sketch/sketch.ino"
// M0 seam canary: Blink + Serial for BLUEPILL_F103C8 (Cortex-M3, soft-float F1).
// Every function is declared before use: the .ino prototype pass is M1 work,
// so this canary is valid C++ as written. No float literals are used on purpose:
// this board's ABI is soft-float (do NOT reuse the F411 -mfpu/-mfloat-abi=hard flags).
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
  Serial.println(F("F1SWEEP_TICK boot"));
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
    // Soft-float board: keep the transcript integer-only.
    Serial.print(F("F1SWEEP_TICK "));
    Serial.println(ticks);
  }

  delay(1);
}

