#include <Arduino.h>
#line 1 "/tmp/opencode/wasm-m0/rp2040/dist/packs/.work/rp2040-rp2040-rpipicow/canary/canary.ino"
// M0 seam-proof canary for rp2040 (ARM, thumbv6m, soft float).
// Blink + Serial. All functions are declared before use: the Arduino
// prototype pass that arduino-cli performs is out of scope until M1,
// so this sketch must compile as-is once <Arduino.h> is prepended.
// Kept dependency-free (core + libc only, no libraries).

const int M0_LED_PIN = LED_BUILTIN;
const unsigned long M0_BLINK_MS = 250;

// Declarations before use (no prototype pass needed).
void m0_emit(const char *tag);
void m0_toggle();

#line 14 "/tmp/opencode/wasm-m0/rp2040/dist/packs/.work/rp2040-rp2040-rpipicow/canary/canary.ino"
void setup();
#line 20 "/tmp/opencode/wasm-m0/rp2040/dist/packs/.work/rp2040-rp2040-rpipicow/canary/canary.ino"
void loop();
#line 14 "/tmp/opencode/wasm-m0/rp2040/dist/packs/.work/rp2040-rp2040-rpipicow/canary/canary.ino"
void setup() {
  Serial.begin(115200);
  pinMode(M0_LED_PIN, OUTPUT);
  m0_emit("M0-SEAM-RP2040-INIT");
}

void loop() {
  digitalWrite(M0_LED_PIN, HIGH);
  m0_emit("M0-HIGH");
  delay(M0_BLINK_MS);
  digitalWrite(M0_LED_PIN, LOW);
  m0_emit("M0-LOW");
  delay(M0_BLINK_MS);
  m0_toggle();
}

void m0_emit(const char *tag) {
  Serial.println(tag);
}

void m0_toggle() {
  // Marker helper to exercise a user-defined, non-setup/loop function.
  (void)M0_BLINK_MS;
}

