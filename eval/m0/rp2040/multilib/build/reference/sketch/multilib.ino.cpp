#line 1 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multilib/multilib/multilib.ino"
// Multi-library seam canary: three REAL libraries in one sketch.
//   Wire (core pack) + SPI (core library, real pack) + Adafruit NeoPixel
//   (installed contributed library, real pack). No upstream source is edited.
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <Adafruit_NeoPixel.h>

#define NEO_PIN 16u
#define NEO_COUNT 8u

Adafruit_NeoPixel strip(NEO_COUNT, NEO_PIN, NEO_GRB + NEO_KHZ800);

#line 14 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multilib/multilib/multilib.ino"
void setup();
#line 23 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multilib/multilib/multilib.ino"
void loop();
#line 14 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/multilib/multilib/multilib.ino"
void setup() {
  Serial.begin(115200);
  Wire.begin();
  SPI.begin();
  strip.begin();
  strip.setPixelColor(0, (uint8_t)16, (uint8_t)32, (uint8_t)64);
  strip.show();
}

void loop() {
  Wire.requestFrom((uint8_t)0x3c, (uint8_t)1);   // I2C bus traffic
  (void)Wire.read();
  (void)SPI.transfer(0x5a);                      // SPI bus traffic
  strip.setPixelColor(1, (uint8_t)64, (uint8_t)32, (uint8_t)16);
  strip.show();
  delay(200);
}

