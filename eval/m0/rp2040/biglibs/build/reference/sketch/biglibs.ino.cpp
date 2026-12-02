#line 1 "/home/danish1075/Pictures/wasm-worktrees/rp2040/eval/m0/rp2040/biglibs/biglibs.ino"
// RP2040 big-firmware seam: EIGHT real libraries in one sketch.
//   Wire (core) + SPI (core) + Adafruit NeoPixel (contributed) + Servo (core)
//   + Stepper (contributed) + OneWire (contributed) + SD (core)
//   + Adafruit GFX (contributed, GFXcanvas16).
// No upstream library or core source is edited. Compile/link flags come from
// the pinned pico core pack plan.json; the only added flags are the determinism
// flags from packs/rp2040-deterministic.mjs (debug metadata only).
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <Adafruit_NeoPixel.h>
#include <Servo.h>
#include <Stepper.h>
#include <OneWire.h>
#include <SD.h>
#include <Adafruit_GFX.h>

#define NEO_PIN 16u
#define NEO_COUNT 8u
#define SERVO_PIN 17u
#define SD_CS 21u

Adafruit_NeoPixel strip(NEO_COUNT, NEO_PIN, NEO_GRB + NEO_KHZ800);
Servo servo;
Stepper stepper(200, 18, 19);
OneWire oneWire(20);
GFXcanvas16 canvas(16, 16);

static uint8_t foundAddr[8];
static uint16_t pixel = 0;

#line 32 "/home/danish1075/Pictures/wasm-worktrees/rp2040/eval/m0/rp2040/biglibs/biglibs.ino"
void setup();
#line 47 "/home/danish1075/Pictures/wasm-worktrees/rp2040/eval/m0/rp2040/biglibs/biglibs.ino"
void loop();
#line 32 "/home/danish1075/Pictures/wasm-worktrees/rp2040/eval/m0/rp2040/biglibs/biglibs.ino"
void setup() {
  Serial.begin(115200);
  Wire.begin();
  SPI.begin();
  strip.begin();
  servo.attach(SERVO_PIN);
  stepper.setSpeed(12);
  canvas.fillScreen(0x001f);
  canvas.drawPixel(0, 0, 0xf800);
  if (SD.begin(SD_CS)) {
    File f = SD.open("/biglibs.txt", FILE_WRITE);
    if (f) { f.println("biglibs rp2040"); f.close(); }
  }
}

void loop() {
  Wire.requestFrom((uint8_t)0x3c, (uint8_t)1);
  (void)Wire.read();
  (void)SPI.transfer(0x5a);
  strip.setPixelColor(pixel % NEO_COUNT, (uint8_t)(pixel & 0xff), 32, 64);
  strip.show();
  servo.write((int)(pixel % 180));
  stepper.step(4);
  if (oneWire.search(foundAddr)) oneWire.reset_search();
  else oneWire.reset();
  canvas.drawPixel(pixel % 16, (pixel / 16) % 16, 0x07e0);
  pixel++;
  delay(50);
}

