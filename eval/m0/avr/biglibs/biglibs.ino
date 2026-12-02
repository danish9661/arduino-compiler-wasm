// BIG-libs AVR firmware fixture: TEN real libraries exercised in one sketch.
// L1 build evidence only (clang + ld.lld against published packs); no L2.
// HID from the example set is deliberately omitted: its API is #if USBCON
// (32u4 only) and is not applicable to the Uno FQBN used here.
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <EEPROM.h>
#include <SoftwareSerial.h>
#include <Servo.h>
#include <Stepper.h>
#include <LiquidCrystal.h>
#include <Adafruit_NeoPixel.h>
#include <Adafruit_SSD1306.h>

SoftwareSerial swSerial(2, 3);
Servo servo;
Stepper stepper(200, 4, 5, 6, 7);
LiquidCrystal lcd(12, 11, 10, A0, A1, A2);
Adafruit_NeoPixel pixels(8, A3, NEO_GRB + NEO_KHZ800);
Adafruit_SSD1306 display(128, 32, &Wire, -1);

void setup() {
  // Wire
  Wire.begin();
  Wire.beginTransmission(0x3C);
  Wire.write(0x00);
  Wire.endTransmission();

  // SPI
  SPI.begin();
  SPI.transfer(0x5A);

  // EEPROM
  EEPROM.write(0, 0xA5);
  (void)EEPROM.read(0);

  // SoftwareSerial
  swSerial.begin(9600);
  swSerial.print("biglibs");

  // Servo
  servo.attach(9);
  servo.write(90);

  // Stepper
  stepper.setSpeed(30);
  stepper.step(10);

  // LiquidCrystal
  lcd.begin(16, 2);
  lcd.print("BIG");

  // Adafruit NeoPixel
  pixels.begin();
  pixels.setPixelColor(0, pixels.Color(12, 34, 56));
  pixels.show();

  // Adafruit SSD1306 (depends on GFX + Wire + SPI)
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  display.clearDisplay();
  display.print("BIG");
  display.display();
}

void loop() {
  static uint16_t n = 0;
  ++n;
  pixels.setPixelColor(1, pixels.Color(n & 0xFF, 0, 0));
  display.clearDisplay();
  display.print(n);
  display.display();
  delay(50);
}
