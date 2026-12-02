#include <Arduino.h>
#line 1 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
// Big-firmware canary: many functions, large const arrays, Wire + SPI,
// String and float. All helpers are declared before use.
#include <Wire.h>
#include <SPI.h>

const uint8_t BIG_TABLE[256] = {
  0x0b,
  0x30,
  0x55,
  0x7a,
  0x9f,
  0xc4,
  0xe9,
  0x0e,
  0x33,
  0x58,
  0x7d,
  0xa2,
  0xc7,
  0xec,
  0x11,
  0x36,
  0x5b,
  0x80,
  0xa5,
  0xca,
  0xef,
  0x14,
  0x39,
  0x5e,
  0x83,
  0xa8,
  0xcd,
  0xf2,
  0x17,
  0x3c,
  0x61,
  0x86,
  0xab,
  0xd0,
  0xf5,
  0x1a,
  0x3f,
  0x64,
  0x89,
  0xae,
  0xd3,
  0xf8,
  0x1d,
  0x42,
  0x67,
  0x8c,
  0xb1,
  0xd6,
  0xfb,
  0x20,
  0x45,
  0x6a,
  0x8f,
  0xb4,
  0xd9,
  0xfe,
  0x23,
  0x48,
  0x6d,
  0x92,
  0xb7,
  0xdc,
  0x01,
  0x26,
  0x4b,
  0x70,
  0x95,
  0xba,
  0xdf,
  0x04,
  0x29,
  0x4e,
  0x73,
  0x98,
  0xbd,
  0xe2,
  0x07,
  0x2c,
  0x51,
  0x76,
  0x9b,
  0xc0,
  0xe5,
  0x0a,
  0x2f,
  0x54,
  0x79,
  0x9e,
  0xc3,
  0xe8,
  0x0d,
  0x32,
  0x57,
  0x7c,
  0xa1,
  0xc6,
  0xeb,
  0x10,
  0x35,
  0x5a,
  0x7f,
  0xa4,
  0xc9,
  0xee,
  0x13,
  0x38,
  0x5d,
  0x82,
  0xa7,
  0xcc,
  0xf1,
  0x16,
  0x3b,
  0x60,
  0x85,
  0xaa,
  0xcf,
  0xf4,
  0x19,
  0x3e,
  0x63,
  0x88,
  0xad,
  0xd2,
  0xf7,
  0x1c,
  0x41,
  0x66,
  0x8b,
  0xb0,
  0xd5,
  0xfa,
  0x1f,
  0x44,
  0x69,
  0x8e,
  0xb3,
  0xd8,
  0xfd,
  0x22,
  0x47,
  0x6c,
  0x91,
  0xb6,
  0xdb,
  0x00,
  0x25,
  0x4a,
  0x6f,
  0x94,
  0xb9,
  0xde,
  0x03,
  0x28,
  0x4d,
  0x72,
  0x97,
  0xbc,
  0xe1,
  0x06,
  0x2b,
  0x50,
  0x75,
  0x9a,
  0xbf,
  0xe4,
  0x09,
  0x2e,
  0x53,
  0x78,
  0x9d,
  0xc2,
  0xe7,
  0x0c,
  0x31,
  0x56,
  0x7b,
  0xa0,
  0xc5,
  0xea,
  0x0f,
  0x34,
  0x59,
  0x7e,
  0xa3,
  0xc8,
  0xed,
  0x12,
  0x37,
  0x5c,
  0x81,
  0xa6,
  0xcb,
  0xf0,
  0x15,
  0x3a,
  0x5f,
  0x84,
  0xa9,
  0xce,
  0xf3,
  0x18,
  0x3d,
  0x62,
  0x87,
  0xac,
  0xd1,
  0xf6,
  0x1b,
  0x40,
  0x65,
  0x8a,
  0xaf,
  0xd4,
  0xf9,
  0x1e,
  0x43,
  0x68,
  0x8d,
  0xb2,
  0xd7,
  0xfc,
  0x21,
  0x46,
  0x6b,
  0x90,
  0xb5,
  0xda,
  0xff,
  0x24,
  0x49,
  0x6e,
  0x93,
  0xb8,
  0xdd,
  0x02,
  0x27,
  0x4c,
  0x71,
  0x96,
  0xbb,
  0xe0,
  0x05,
  0x2a,
  0x4f,
  0x74,
  0x99,
  0xbe,
  0xe3,
  0x08,
  0x2d,
  0x52,
  0x77,
  0x9c,
  0xc1,
  0xe6,
};

const char BIG_TEXT[] = "0123456789abcdef" "0123456789abcdef" "0123456789abcdef";

#line 267 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn00(float x);
#line 268 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn01(float x);
#line 269 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn02(float x);
#line 270 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn03(float x);
#line 271 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn04(float x);
#line 272 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn05(float x);
#line 273 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn06(float x);
#line 274 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn07(float x);
#line 275 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn08(float x);
#line 276 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn09(float x);
#line 277 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn10(float x);
#line 278 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn11(float x);
#line 279 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn12(float x);
#line 280 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn13(float x);
#line 281 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn14(float x);
#line 282 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn15(float x);
#line 283 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn16(float x);
#line 284 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn17(float x);
#line 285 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn18(float x);
#line 286 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn19(float x);
#line 287 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn20(float x);
#line 288 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn21(float x);
#line 289 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn22(float x);
#line 290 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn23(float x);
#line 291 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn24(float x);
#line 292 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn25(float x);
#line 293 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn26(float x);
#line 294 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn27(float x);
#line 295 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn28(float x);
#line 296 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn29(float x);
#line 297 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn30(float x);
#line 298 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn31(float x);
#line 299 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn32(float x);
#line 300 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn33(float x);
#line 301 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn34(float x);
#line 302 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn35(float x);
#line 303 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn36(float x);
#line 304 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn37(float x);
#line 305 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn38(float x);
#line 306 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn39(float x);
#line 308 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
String bigString(int n);
#line 315 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
void setup();
#line 323 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
void loop();
#line 267 "/tmp/opencode/wasm-m0/rp2040/eval/m0/rp2040/bigfirmware/bigfirmware/bigfirmware.ino"
float bigFn00(float x) { return x * 0.5f + BIG_TABLE[0] * 0.01f; }
float bigFn01(float x) { return x * 1.5f + BIG_TABLE[1] * 0.01f; }
float bigFn02(float x) { return x * 2.5f + BIG_TABLE[2] * 0.01f; }
float bigFn03(float x) { return x * 3.5f + BIG_TABLE[3] * 0.01f; }
float bigFn04(float x) { return x * 4.5f + BIG_TABLE[4] * 0.01f; }
float bigFn05(float x) { return x * 5.5f + BIG_TABLE[5] * 0.01f; }
float bigFn06(float x) { return x * 6.5f + BIG_TABLE[6] * 0.01f; }
float bigFn07(float x) { return x * 7.5f + BIG_TABLE[7] * 0.01f; }
float bigFn08(float x) { return x * 8.5f + BIG_TABLE[8] * 0.01f; }
float bigFn09(float x) { return x * 9.5f + BIG_TABLE[9] * 0.01f; }
float bigFn10(float x) { return x * 10.5f + BIG_TABLE[10] * 0.01f; }
float bigFn11(float x) { return x * 11.5f + BIG_TABLE[11] * 0.01f; }
float bigFn12(float x) { return x * 12.5f + BIG_TABLE[12] * 0.01f; }
float bigFn13(float x) { return x * 13.5f + BIG_TABLE[13] * 0.01f; }
float bigFn14(float x) { return x * 14.5f + BIG_TABLE[14] * 0.01f; }
float bigFn15(float x) { return x * 15.5f + BIG_TABLE[15] * 0.01f; }
float bigFn16(float x) { return x * 16.5f + BIG_TABLE[16] * 0.01f; }
float bigFn17(float x) { return x * 17.5f + BIG_TABLE[17] * 0.01f; }
float bigFn18(float x) { return x * 18.5f + BIG_TABLE[18] * 0.01f; }
float bigFn19(float x) { return x * 19.5f + BIG_TABLE[19] * 0.01f; }
float bigFn20(float x) { return x * 20.5f + BIG_TABLE[20] * 0.01f; }
float bigFn21(float x) { return x * 21.5f + BIG_TABLE[21] * 0.01f; }
float bigFn22(float x) { return x * 22.5f + BIG_TABLE[22] * 0.01f; }
float bigFn23(float x) { return x * 23.5f + BIG_TABLE[23] * 0.01f; }
float bigFn24(float x) { return x * 24.5f + BIG_TABLE[24] * 0.01f; }
float bigFn25(float x) { return x * 25.5f + BIG_TABLE[25] * 0.01f; }
float bigFn26(float x) { return x * 26.5f + BIG_TABLE[26] * 0.01f; }
float bigFn27(float x) { return x * 27.5f + BIG_TABLE[27] * 0.01f; }
float bigFn28(float x) { return x * 28.5f + BIG_TABLE[28] * 0.01f; }
float bigFn29(float x) { return x * 29.5f + BIG_TABLE[29] * 0.01f; }
float bigFn30(float x) { return x * 30.5f + BIG_TABLE[30] * 0.01f; }
float bigFn31(float x) { return x * 31.5f + BIG_TABLE[31] * 0.01f; }
float bigFn32(float x) { return x * 32.5f + BIG_TABLE[32] * 0.01f; }
float bigFn33(float x) { return x * 33.5f + BIG_TABLE[33] * 0.01f; }
float bigFn34(float x) { return x * 34.5f + BIG_TABLE[34] * 0.01f; }
float bigFn35(float x) { return x * 35.5f + BIG_TABLE[35] * 0.01f; }
float bigFn36(float x) { return x * 36.5f + BIG_TABLE[36] * 0.01f; }
float bigFn37(float x) { return x * 37.5f + BIG_TABLE[37] * 0.01f; }
float bigFn38(float x) { return x * 38.5f + BIG_TABLE[38] * 0.01f; }
float bigFn39(float x) { return x * 39.5f + BIG_TABLE[39] * 0.01f; }

String bigString(int n) {
  String s = BIG_TEXT;
  s += String(n);
  s += String(bigFn00(n), 3);
  return s;
}

void setup() {
  Serial.begin(115200);
  Wire.begin();
  SPI.begin();
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.println(bigString(1));
}

void loop() {
  float acc = 0.0f;
  for (int i = 0; i < 40; i++) {
    switch (i) {
      case 0: acc += bigFn00(i + 1); break;
      case 1: acc += bigFn01(i + 1); break;
      case 2: acc += bigFn02(i + 1); break;
      case 3: acc += bigFn03(i + 1); break;
      case 4: acc += bigFn04(i + 1); break;
      case 5: acc += bigFn05(i + 1); break;
      case 6: acc += bigFn06(i + 1); break;
      case 7: acc += bigFn07(i + 1); break;
      case 8: acc += bigFn08(i + 1); break;
      case 9: acc += bigFn09(i + 1); break;
      case 10: acc += bigFn10(i + 1); break;
      case 11: acc += bigFn11(i + 1); break;
      case 12: acc += bigFn12(i + 1); break;
      case 13: acc += bigFn13(i + 1); break;
      case 14: acc += bigFn14(i + 1); break;
      case 15: acc += bigFn15(i + 1); break;
      case 16: acc += bigFn16(i + 1); break;
      case 17: acc += bigFn17(i + 1); break;
      case 18: acc += bigFn18(i + 1); break;
      case 19: acc += bigFn19(i + 1); break;
      case 20: acc += bigFn20(i + 1); break;
      case 21: acc += bigFn21(i + 1); break;
      case 22: acc += bigFn22(i + 1); break;
      case 23: acc += bigFn23(i + 1); break;
      case 24: acc += bigFn24(i + 1); break;
      case 25: acc += bigFn25(i + 1); break;
      case 26: acc += bigFn26(i + 1); break;
      case 27: acc += bigFn27(i + 1); break;
      case 28: acc += bigFn28(i + 1); break;
      case 29: acc += bigFn29(i + 1); break;
      case 30: acc += bigFn30(i + 1); break;
      case 31: acc += bigFn31(i + 1); break;
      case 32: acc += bigFn32(i + 1); break;
      case 33: acc += bigFn33(i + 1); break;
      case 34: acc += bigFn34(i + 1); break;
      case 35: acc += bigFn35(i + 1); break;
      case 36: acc += bigFn36(i + 1); break;
      case 37: acc += bigFn37(i + 1); break;
      case 38: acc += bigFn38(i + 1); break;
      case 39: acc += bigFn39(i + 1); break;
    }
  }
  Serial.println(acc, 4);
  digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
  delay(200);
}

