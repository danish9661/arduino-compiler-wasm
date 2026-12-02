// Big-firmware sketch: a real AVR Uno sketch using EIGHT libraries from the
// main lane's AVR library store (EEPROM, Wire, SPI, Servo, Stepper,
// LiquidCrystal, RTClib, Adafruit BusIO via RTClib's I2CDevice include).
// No Arduino core source is edited; all library headers/objects come from the
// immutable verified packs.
export const BIG_SKETCH = `#include <Arduino.h>
#include <EEPROM.h>
#include <Wire.h>
#include <SPI.h>
#include <Servo.h>
#include <Stepper.h>
#include <LiquidCrystal.h>
#include <RTClib.h>

Servo bigServo;
Stepper bigStepper(200, 2, 3);
LiquidCrystal bigLcd(12, 11, 5, 4, 3, 2);
RTC_Millis bigRtc;

void setup() {
  Serial.begin(9600);
  EEPROM.write(0, 42);
  Wire.begin();
  SPI.begin();
  bigServo.attach(9);
  bigStepper.step(10);
  bigLcd.begin(16, 2);
  bigRtc.begin(DateTime(F(__DATE__), F(__TIME__)));
  EEPROM.write(1, (int)EEPROM.read(0));
}

void loop() {
  bigServo.write(90);
  bigLcd.print(bigRtc.now().year());
  delay(20);
}
`;

// Core-only RP2040 Pico blink: the main lane has no RP2040 library packs, so
// this family is attempted with its real core packs only (no library claim).
export const RP2040_SKETCH = `#include <Arduino.h>

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, HIGH);
}

void loop() {
  digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
  delay(20);
}
`;

// STM32F1 canary from eval/m0/stm32/f1/sketch/sketch.ino (Blink + Serial,
// integer-only, soft-float safe). Included verbatim, not rewritten.
export const STM32_SKETCH = `// M0 seam canary: Blink + Serial for BLUEPILL_F103C8 (Cortex-M3, soft-float F1).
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
    Serial.print(F("F1SWEEP_TICK "));
    Serial.println(ticks);
  }

  delay(1);
}
`;

// Real ESP32 canary (self-contained, like eval/m0/esp32/sketch/sketch.ino):
// every function is declared before use; the Arduino prototype-prepass is not
// part of this browser slice. Compiled with the pack's own plan.json argv.
export const ESP32_SKETCH = `#include <Arduino.h>

const int LED_PIN = 2;

void setup();
void loop();
void blinkOnce(int pin, int ms);

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  blinkOnce(LED_PIN, 100);
  Serial.println("M0_ESP32_CANARY");
  delay(900);
}

void blinkOnce(int pin, int ms) {
  digitalWrite(pin, HIGH);
  delay(ms);
  digitalWrite(pin, LOW);
  delay(ms);
}
`;

export const BIG_LIBRARIES = [
  'EEPROM@2.0', 'Wire@1.0', 'SPI@1.0', 'Servo@1.3.0',
  'Stepper@1.1.3', 'LiquidCrystal@1.0.7', 'RTClib@2.1.4', 'Adafruit BusIO@1.17.4',
];
