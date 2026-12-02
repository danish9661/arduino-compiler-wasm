#line 1 "/home/danish1075/Pictures/wasm-compiler/eval/m0/rp2040/ssd1306/ssd1306.ino"
// SSD1306 + Wire seam: exercises the core pack's api/HardwareI2C.h shim,
// which includes ../../../ArduinoCore-API/api/HardwareI2C.h.
#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_ADDR 0x3c

// Use the all-small-int constructor: GCC and clang disagree on whether
// uint32_t is unsigned long or unsigned int on ARM, so avoid cross-TU
// uint32_t signatures (a known ABI seam, unrelated to the header overlay).
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, 18, 19, 20, -1, 21);

#line 17 "/home/danish1075/Pictures/wasm-compiler/eval/m0/rp2040/ssd1306/ssd1306.ino"
void setup();
#line 30 "/home/danish1075/Pictures/wasm-compiler/eval/m0/rp2040/ssd1306/ssd1306.ino"
void loop();
#line 17 "/home/danish1075/Pictures/wasm-compiler/eval/m0/rp2040/ssd1306/ssd1306.ino"
void setup() {
  Serial.begin(115200);
  Wire.begin();
  if (display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    display.clearDisplay();
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(0, 0);
    display.println(F("rp2040 overlay OK"));
    display.display();
  }
}

void loop() {
  Wire.requestFrom((uint8_t)OLED_ADDR, (uint8_t)1);
  (void)Wire.read();
  delay(200);
}

