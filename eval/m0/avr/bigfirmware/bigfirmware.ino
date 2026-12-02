// Large AVR canary: 64 dispatched functions, PROGMEM table, String, float, Serial.
#include <stdio.h>
#include <avr/pgmspace.h>

static const uint8_t big_table[128] PROGMEM = {
3,10,17,24,31,38,45,52,59,66,73,80,87,94,101,108,115,122,129,136,143,150,157,164,171,178,185,192,199,206,213,220,227,234,241,248,255,6,13,20,27,34,41,48,55,62,69,76,83,90,97,104,111,118,125,132,139,146,153,160,167,174,181,188,195,202,209,216,223,230,237,244,251,2,9,16,23,30,37,44,51,58,65,72,79,86,93,100,107,114,121,128,135,142,149,156,163,170,177,184,191,198,205,212,219,226,233,240,247,254,5,12,19,26,33,40,47,54,61,68,75,82,89,96,103,110,117,124
};
unsigned long counter = 0;
char line_buf[32];
void setup(); void loop();
uint16_t dispatch(uint16_t x, uint8_t which);
uint16_t table_checksum();

uint16_t fn00(uint16_t x) { return (x * 3u + 0u) ^ (x >> 2); }
uint16_t fn01(uint16_t x) { return (x * 3u + 1u) ^ (x >> 2); }
uint16_t fn02(uint16_t x) { return (x * 3u + 2u) ^ (x >> 2); }
uint16_t fn03(uint16_t x) { return (x * 3u + 3u) ^ (x >> 2); }
uint16_t fn04(uint16_t x) { return (x * 3u + 4u) ^ (x >> 2); }
uint16_t fn05(uint16_t x) { return (x * 3u + 5u) ^ (x >> 2); }
uint16_t fn06(uint16_t x) { return (x * 3u + 6u) ^ (x >> 2); }
uint16_t fn07(uint16_t x) { return (x * 3u + 7u) ^ (x >> 2); }
uint16_t fn08(uint16_t x) { return (x * 3u + 8u) ^ (x >> 2); }
uint16_t fn09(uint16_t x) { return (x * 3u + 9u) ^ (x >> 2); }
uint16_t fn10(uint16_t x) { return (x * 3u + 10u) ^ (x >> 2); }
uint16_t fn11(uint16_t x) { return (x * 3u + 11u) ^ (x >> 2); }
uint16_t fn12(uint16_t x) { return (x * 3u + 12u) ^ (x >> 2); }
uint16_t fn13(uint16_t x) { return (x * 3u + 13u) ^ (x >> 2); }
uint16_t fn14(uint16_t x) { return (x * 3u + 14u) ^ (x >> 2); }
uint16_t fn15(uint16_t x) { return (x * 3u + 15u) ^ (x >> 2); }
uint16_t fn16(uint16_t x) { return (x * 3u + 16u) ^ (x >> 2); }
uint16_t fn17(uint16_t x) { return (x * 3u + 17u) ^ (x >> 2); }
uint16_t fn18(uint16_t x) { return (x * 3u + 18u) ^ (x >> 2); }
uint16_t fn19(uint16_t x) { return (x * 3u + 19u) ^ (x >> 2); }
uint16_t fn20(uint16_t x) { return (x * 3u + 20u) ^ (x >> 2); }
uint16_t fn21(uint16_t x) { return (x * 3u + 21u) ^ (x >> 2); }
uint16_t fn22(uint16_t x) { return (x * 3u + 22u) ^ (x >> 2); }
uint16_t fn23(uint16_t x) { return (x * 3u + 23u) ^ (x >> 2); }
uint16_t fn24(uint16_t x) { return (x * 3u + 24u) ^ (x >> 2); }
uint16_t fn25(uint16_t x) { return (x * 3u + 25u) ^ (x >> 2); }
uint16_t fn26(uint16_t x) { return (x * 3u + 26u) ^ (x >> 2); }
uint16_t fn27(uint16_t x) { return (x * 3u + 27u) ^ (x >> 2); }
uint16_t fn28(uint16_t x) { return (x * 3u + 28u) ^ (x >> 2); }
uint16_t fn29(uint16_t x) { return (x * 3u + 29u) ^ (x >> 2); }
uint16_t fn30(uint16_t x) { return (x * 3u + 30u) ^ (x >> 2); }
uint16_t fn31(uint16_t x) { return (x * 3u + 31u) ^ (x >> 2); }
uint16_t fn32(uint16_t x) { return (x * 3u + 32u) ^ (x >> 2); }
uint16_t fn33(uint16_t x) { return (x * 3u + 33u) ^ (x >> 2); }
uint16_t fn34(uint16_t x) { return (x * 3u + 34u) ^ (x >> 2); }
uint16_t fn35(uint16_t x) { return (x * 3u + 35u) ^ (x >> 2); }
uint16_t fn36(uint16_t x) { return (x * 3u + 36u) ^ (x >> 2); }
uint16_t fn37(uint16_t x) { return (x * 3u + 37u) ^ (x >> 2); }
uint16_t fn38(uint16_t x) { return (x * 3u + 38u) ^ (x >> 2); }
uint16_t fn39(uint16_t x) { return (x * 3u + 39u) ^ (x >> 2); }
uint16_t fn40(uint16_t x) { return (x * 3u + 40u) ^ (x >> 2); }
uint16_t fn41(uint16_t x) { return (x * 3u + 41u) ^ (x >> 2); }
uint16_t fn42(uint16_t x) { return (x * 3u + 42u) ^ (x >> 2); }
uint16_t fn43(uint16_t x) { return (x * 3u + 43u) ^ (x >> 2); }
uint16_t fn44(uint16_t x) { return (x * 3u + 44u) ^ (x >> 2); }
uint16_t fn45(uint16_t x) { return (x * 3u + 45u) ^ (x >> 2); }
uint16_t fn46(uint16_t x) { return (x * 3u + 46u) ^ (x >> 2); }
uint16_t fn47(uint16_t x) { return (x * 3u + 47u) ^ (x >> 2); }
uint16_t fn48(uint16_t x) { return (x * 3u + 48u) ^ (x >> 2); }
uint16_t fn49(uint16_t x) { return (x * 3u + 49u) ^ (x >> 2); }
uint16_t fn50(uint16_t x) { return (x * 3u + 50u) ^ (x >> 2); }
uint16_t fn51(uint16_t x) { return (x * 3u + 51u) ^ (x >> 2); }
uint16_t fn52(uint16_t x) { return (x * 3u + 52u) ^ (x >> 2); }
uint16_t fn53(uint16_t x) { return (x * 3u + 53u) ^ (x >> 2); }
uint16_t fn54(uint16_t x) { return (x * 3u + 54u) ^ (x >> 2); }
uint16_t fn55(uint16_t x) { return (x * 3u + 55u) ^ (x >> 2); }
uint16_t fn56(uint16_t x) { return (x * 3u + 56u) ^ (x >> 2); }
uint16_t fn57(uint16_t x) { return (x * 3u + 57u) ^ (x >> 2); }
uint16_t fn58(uint16_t x) { return (x * 3u + 58u) ^ (x >> 2); }
uint16_t fn59(uint16_t x) { return (x * 3u + 59u) ^ (x >> 2); }
uint16_t fn60(uint16_t x) { return (x * 3u + 60u) ^ (x >> 2); }
uint16_t fn61(uint16_t x) { return (x * 3u + 61u) ^ (x >> 2); }
uint16_t fn62(uint16_t x) { return (x * 3u + 62u) ^ (x >> 2); }
uint16_t fn63(uint16_t x) { return (x * 3u + 63u) ^ (x >> 2); }

uint16_t dispatch(uint16_t x, uint8_t which) {
  switch (which) {
    case 0: return fn00(x);
    case 1: return fn01(x);
    case 2: return fn02(x);
    case 3: return fn03(x);
    case 4: return fn04(x);
    case 5: return fn05(x);
    case 6: return fn06(x);
    case 7: return fn07(x);
    case 8: return fn08(x);
    case 9: return fn09(x);
    case 10: return fn10(x);
    case 11: return fn11(x);
    case 12: return fn12(x);
    case 13: return fn13(x);
    case 14: return fn14(x);
    case 15: return fn15(x);
    case 16: return fn16(x);
    case 17: return fn17(x);
    case 18: return fn18(x);
    case 19: return fn19(x);
    case 20: return fn20(x);
    case 21: return fn21(x);
    case 22: return fn22(x);
    case 23: return fn23(x);
    case 24: return fn24(x);
    case 25: return fn25(x);
    case 26: return fn26(x);
    case 27: return fn27(x);
    case 28: return fn28(x);
    case 29: return fn29(x);
    case 30: return fn30(x);
    case 31: return fn31(x);
    case 32: return fn32(x);
    case 33: return fn33(x);
    case 34: return fn34(x);
    case 35: return fn35(x);
    case 36: return fn36(x);
    case 37: return fn37(x);
    case 38: return fn38(x);
    case 39: return fn39(x);
    case 40: return fn40(x);
    case 41: return fn41(x);
    case 42: return fn42(x);
    case 43: return fn43(x);
    case 44: return fn44(x);
    case 45: return fn45(x);
    case 46: return fn46(x);
    case 47: return fn47(x);
    case 48: return fn48(x);
    case 49: return fn49(x);
    case 50: return fn50(x);
    case 51: return fn51(x);
    case 52: return fn52(x);
    case 53: return fn53(x);
    case 54: return fn54(x);
    case 55: return fn55(x);
    case 56: return fn56(x);
    case 57: return fn57(x);
    case 58: return fn58(x);
    case 59: return fn59(x);
    case 60: return fn60(x);
    case 61: return fn61(x);
    case 62: return fn62(x);
    case 63: return fn63(x);
    default: return 0;
  }
}

uint16_t table_checksum() {
  uint16_t s = 0;
  for (uint8_t i = 0; i < 128; i++) s += pgm_read_byte(&big_table[i]);
  return s;
}

void setup() { Serial.begin(9600); }

void loop() {
  counter++;
  uint16_t v = dispatch((uint16_t)(counter & 0xffff), (uint8_t)(counter % 64));
  sprintf_P(line_buf, PSTR("V:%u C:%u"), v, table_checksum());
  Serial.println(line_buf);
  String s = F("F:");
  s += (float)v / 3.0f;
  Serial.println(s);
  delay(100);
}
