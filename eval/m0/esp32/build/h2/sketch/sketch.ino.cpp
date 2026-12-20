#line 1 "/home/danish1075/Pictures/wasm-compiler/scratch/harvest-esp32/esp32h2/sketch/sketch.ino"
#include <Arduino.h>
#line 2 "/home/danish1075/Pictures/wasm-compiler/scratch/harvest-esp32/esp32h2/sketch/sketch.ino"
void setup();
#line 3 "/home/danish1075/Pictures/wasm-compiler/scratch/harvest-esp32/esp32h2/sketch/sketch.ino"
void loop();
#line 2 "/home/danish1075/Pictures/wasm-compiler/scratch/harvest-esp32/esp32h2/sketch/sketch.ino"
void setup(){pinMode(LED_BUILTIN,OUTPUT);}
void loop(){digitalWrite(LED_BUILTIN,!digitalRead(LED_BUILTIN));delay(500);}

