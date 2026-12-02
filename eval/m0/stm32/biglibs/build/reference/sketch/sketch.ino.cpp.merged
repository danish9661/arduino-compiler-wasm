#line 1 "/home/danish1075/Pictures/wasm-worktrees/stm32/eval/m0/stm32/biglibs/sketch/sketch.ino"
// M0 "big libs" canary: NINE real STM32F411 libraries at once, all taken from
// the 18 packed STM32 library rows (fqbn Nucleo_64 / NUCLEO_F411RE):
//   Wire, SPI, EEPROM, Servo, SoftwareSerial, Adafruit NeoPixel,
//   Adafruit GFX Library, Adafruit SSD1306, RTClib
// (Adafruit BusIO is pulled in as the SSD1306 dependency.)
// Every function is declared before use; only the sketch is recompiled by clang.
#include <Arduino.h>
#include <Wire.h>
#include <SPI.h>
#include <EEPROM.h>
#include <Servo.h>
#include <SoftwareSerial.h>
#include <Adafruit_NeoPixel.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <RTClib.h>

void setup();
void loop();

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64

static Adafruit_NeoPixel pixels(2, PB_0, NEO_GRB + NEO_KHZ800);
static Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
static RTC_DS1307 rtc;
static Servo servo;
static SoftwareSerial swSerial(PA_9, PA_10);
static volatile uint8_t g_i2c = 0;
static volatile uint8_t g_spi = 0;
static uint8_t g_eeprom = 0;
static uint32_t g_ticks = 0;

void setup() {
  Serial.begin(115200);
  Wire.begin();
  SPI.begin();
  g_eeprom = EEPROM.read(0);
  EEPROM.write(0, (uint8_t)(g_eeprom + 1));
  pixels.begin();
  pixels.setPixelColor(0, pixels.Color(0, 32, 64));
  pixels.show();
  servo.attach(PB_1);
  servo.write(90);
  swSerial.begin(9600);
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  rtc.begin();
  Serial.println(F("BIGLIBS boot"));
}

void loop() {
  const uint32_t now = millis();
  g_ticks++;

  Wire.beginTransmission(0x3C);
  Wire.write((uint8_t)(g_ticks & 0xff));
  g_i2c = Wire.endTransmission();
  g_spi = SPI.transfer((uint8_t)(g_ticks & 0xff));
  EEPROM.write(1, (uint8_t)g_spi);

  pixels.setPixelColor(1, pixels.Color(g_spi, 0, 64));
  pixels.show();
  servo.write((int)(g_spi % 180));
  swSerial.print(F("sw="));
  swSerial.println(g_spi);

  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 0);
  display.print(F("tick "));
  display.println(g_ticks);
  display.display();

  DateTime dt = rtc.now();
  Serial.print(F("BIGLIBS tick="));
  Serial.print(g_ticks);
  Serial.print(F(" i2c="));
  Serial.print(g_i2c);
  Serial.print(F(" spi="));
  Serial.print(g_spi);
  Serial.print(F(" y="));
  Serial.println(dt.year());

  delay(100);
}

