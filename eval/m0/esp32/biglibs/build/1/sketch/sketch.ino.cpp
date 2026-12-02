#include <Arduino.h>
#line 1 "/home/danish1075/Pictures/wasm-worktrees/esp32/eval/m0/esp32/biglibs/sketch/sketch.ino"
// Big-firmware ESP32 canary: eight REAL arduino-esp32@3.3.10 core libraries.
// NATIVE-ONLY evidence; no L1-in-browser claim, no L2, ready remains false.
#include <WiFi.h>
#include <HTTPClient.h>
#include <WebServer.h>
#include <SPI.h>
#include <Wire.h>
#include <SD.h>
#include <FS.h>
#include <Preferences.h>

static WebServer server(80);
static HTTPClient http;
static Preferences prefs;
volatile uint32_t biglibsSink = 0;

#line 17 "/home/danish1075/Pictures/wasm-worktrees/esp32/eval/m0/esp32/biglibs/sketch/sketch.ino"
void setup();
#line 58 "/home/danish1075/Pictures/wasm-worktrees/esp32/eval/m0/esp32/biglibs/sketch/sketch.ino"
void loop();
#line 17 "/home/danish1075/Pictures/wasm-worktrees/esp32/eval/m0/esp32/biglibs/sketch/sketch.ino"
void setup() {
  Serial.begin(115200);

  // WiFi
  WiFi.mode(WIFI_STA);
  WiFi.begin("biglibs-ssid", "biglibs-password");
  biglibsSink += WiFi.status();

  // HTTPClient
  http.begin("http://example.invalid/biglibs");
  biglibsSink += http.GET();
  http.end();

  // WebServer
  server.on("/", []() { server.send(200, "text/plain", "biglibs"); });
  server.begin();

  // SPI
  SPI.begin();
  biglibsSink += SPI.transfer(0x5A);

  // Wire (I2C)
  Wire.begin();
  Wire.beginTransmission(0x3C);
  Wire.write(0x00);
  biglibsSink += Wire.endTransmission();

  // SD + FS (SD.open returns a FS::File)
  if (SD.begin(5)) {
    File f = SD.open("/biglibs.txt", FILE_READ);
    if (f) { biglibsSink += f.size(); f.close(); }
  }
  biglibsSink += (uint32_t)(SD.cardType() != CARD_NONE);

  // Preferences (NVS)
  prefs.begin("biglibs", false);
  prefs.putInt("count", biglibsSink);
  biglibsSink += prefs.getInt("count", 0);
  prefs.end();
}

void loop() {
  server.handleClient();
  delay(1000);
}

