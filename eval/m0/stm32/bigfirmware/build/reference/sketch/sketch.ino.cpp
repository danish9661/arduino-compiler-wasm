#line 1 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
// Long STM32F411 sketch: many functions, large const tables, String/float/serial.
#include <Arduino.h>

#define T 256
#define FCNT 64

const uint32_t BIG_TABLE[T] PROGMEM = {
  0x9e3779b9u,
  0x8u,
  0xa2598adbu,
  0x449114aau,
  0xe6ea9f7du,
  0x892219ccu,
  0x2b7ba39fu,
  0xcdb32a6eu,
  0x6f8cb431u,
  0x11c43e80u,
  0xb01db953u,
  0x52554322u,
  0xf4aecdf5u,
  0x96e65444u,
  0x393fde17u,
  0xdb7758e6u,
  0x7d40e2a9u,
  0x1f986d78u,
  0x81d1f7cbu,
  0x2029719au,
  0xc262f86du,
  0x64bb823cu,
  0x6f30c8fu,
  0xa8cc975eu,
  0x4b041121u,
  0xed5d9bf0u,
  0x8f952243u,
  0x31eeac12u,
  0xd02636e5u,
  0x727fb0b4u,
  0x14b73b07u,
  0xb680c5d6u,
  0x58d84f99u,
  0xfb11d668u,
  0x9d69503bu,
  0x3fa2da8au,
  0xa1fa655du,
  0x4033ef2cu,
  0xe20b69ffu,
  0x8444f04eu,
  0x269c7a11u,
  0xc8d504e0u,
  0x6b2e8eb3u,
  0xd660902u,
  0xafbf93d5u,
  0x51f71da4u,
  0xf3c0a477u,
  0x92182ec6u,
  0x3451a889u,
  0xd6a93358u,
  0x78e2bd2bu,
  0x1b3a47fau,
  0xbd73ce4du,
  0x5f4b481cu,
  0xc184d2efu,
  0x63dc5cbeu,
  0x215e701u,
  0xa46d61d0u,
  0x46a6eba3u,
  0xe8fe7272u,
  0x8b37fcc5u,
  0x2d008694u,
  0xcf580167u,
  0x71918b36u,
  0x13e915f9u,
  0xb2229c48u,
  0x547a261bu,
  0xf6b3a0eau,
  0x988b2abdu,
  0x3ac4b50cu,
  0xdd1c3fdfu,
  0x7f55b9aeu,
  0xe1ad4071u,
  0x83e6cac0u,
  0x223e5493u,
  0xc477df62u,
  0x664f5935u,
  0x898e384u,
  0xaad06a57u,
  0x4d29f426u,
  0xef617ee9u,
  0x91baf8b8u,
  0x33f3830bu,
  0xd5cb0ddau,
  0x740497adu,
  0x165c1e7cu,
  0xb89598cfu,
  0x5aed229eu,
  0xfd26ad61u,
  0x9f7e3730u,
  0x1b7b183u,
  0xa38f3852u,
  0x45d8c225u,
  0xe4104cf4u,
  0x8669d747u,
  0x28a15116u,
  0xcafadbd9u,
  0x6d3265a8u,
  0xf0bec7bu,
  0xb14376cau,
  0x539cf09du,
  0xf5d47b6cu,
  0x942d053fu,
  0x36668f8eu,
  0xd8be1651u,
  0x7af79020u,
  0x1ccf1af3u,
  0xbf18a542u,
  0x21502f15u,
  0xc3a9a9e4u,
  0x65e133b7u,
  0x43aba06u,
  0xa67244c9u,
  0x484bce98u,
  0xea83496bu,
  0x8cdcd33au,
  0x2f145d8du,
  0xd16de45cu,
  0x73a56e2fu,
  0x15fee8feu,
  0xb4367341u,
  0x560ffd10u,
  0xf85887e3u,
  0x9a9001b2u,
  0x3ce98805u,
  0xdf2112d4u,
  0x417a9ca7u,
  0xe3b22776u,
  0x858ba139u,
  0x27c32b88u,
  0xc61cb25bu,
  0x68543c2au,
  0xaadc6fdu,
  0xace5414cu,
  0x4f3ecb1fu,
  0xf17655eeu,
  0x934fdfb1u,
  0x35876600u,
  0xd7d0e0d3u,
  0x76286aa2u,
  0x1861f575u,
  0xbab97fc4u,
  0x5cf2f997u,
  0xfecb8066u,
  0x61030a29u,
  0x35c94f8u,
  0xa5941f4bu,
  0x47ed991au,
  0xe62523edu,
  0x887eadbcu,
  0x2ab6340fu,
  0xcc8fbedeu,
  0x6ec738a1u,
  0x1110c370u,
  0xb3684dc3u,
  0x55a1d792u,
  0xf7f95e65u,
  0x9632d834u,
  0x380a6287u,
  0xda43ed56u,
  0x7c9b7719u,
  0x1ed4f1e8u,
  0x812c7bbbu,
  0x2365020au,
  0xc5be8cddu,
  0x67f616acu,
  0x9cf917fu,
  0xa8071bceu,
  0x4a50a591u,
  0xeca82c60u,
  0x8ee1b633u,
  0x31393082u,
  0xd372bb55u,
  0x754a4524u,
  0x1783cff7u,
  0xb9db5646u,
  0x5814d009u,
  0xfa6c5ad8u,
  0x9ca5e4abu,
  0x3efd6f7au,
  0xa136e9cdu,
  0x430e739cu,
  0xe547fa6fu,
  0x8790843eu,
  0x29e80e81u,
  0xc8218950u,
  0x6a791323u,
  0xcb29df2u,
  0xae8a2445u,
  0x50c3ae14u,
  0xf31b28e7u,
  0x9554b2b6u,
  0x37ac3d79u,
  0xd9e5c7c8u,
  0x783d419bu,
  0x1a76c86au,
  0xbc4e523du,
  0x5e87dc8cu,
  0xc0df675fu,
  0x6328e12eu,
  0x5606bf1u,
  0xa7b9f240u,
  0x49f17c13u,
  0xebca06e2u,
  0x8a0380b5u,
  0x2c5b0b04u,
  0xce9495d7u,
  0x70ec1fa6u,
  0x1325a669u,
  0xb57d2038u,
  0x57b6aa8bu,
  0xf98e355au,
  0x9bc7bf2du,
  0x3a1f39fcu,
  0xdc68c04fu,
  0x7ea04a1eu,
  0xe0f9d4e1u,
  0x83315eb0u,
  0x250ad903u,
  0xc74263d2u,
  0x699beda5u,
  0xbd37474u,
  0xaa2cfec7u,
  0x4c647896u,
  0xeebd0359u,
  0x90f68d28u,
  0x32ce17fbu,
  0xd5079e4au,
  0x775f181du,
  0x19a8a2ecu,
  0xbbe02cbfu,
  0x5a39b70eu,
  0xfc7131d1u,
  0x9e4abba0u,
  0x824273u,
  0xa2dbccc2u,
  0x45135695u,
  0xe76cd164u,
  0x89a45b37u,
  0x2bfde586u,
  0xca356c49u,
  0x6c0ef618u,
  0xe4670ebu,
  0xb09ffabau,
  0x52e8850du,
  0xf5200fdcu,
  0x977989afu,
  0x39b1107eu,
  0xdb8a9ac1u,
  0x7dc22490u,
  0x1c1baf63u,
  0xbe532932u,
  0x20acb385u,
  0xc2e43a54u,
  0x653dc427u,
  0x7754ef6u
};

const float F_TABLE[FCNT] PROGMEM = {
  0.500000f,
  0.625000f,
  0.750000f,
  0.875000f,
  1.000000f,
  1.125000f,
  1.250000f,
  1.375000f,
  1.500000f,
  1.625000f,
  1.750000f,
  1.875000f,
  2.000000f,
  2.125000f,
  2.250000f,
  2.375000f,
  2.500000f,
  2.625000f,
  2.750000f,
  2.875000f,
  3.000000f,
  3.125000f,
  3.250000f,
  3.375000f,
  3.500000f,
  3.625000f,
  3.750000f,
  3.875000f,
  4.000000f,
  4.125000f,
  4.250000f,
  4.375000f,
  4.500000f,
  4.625000f,
  4.750000f,
  4.875000f,
  5.000000f,
  5.125000f,
  5.250000f,
  5.375000f,
  5.500000f,
  5.625000f,
  5.750000f,
  5.875000f,
  6.000000f,
  6.125000f,
  6.250000f,
  6.375000f,
  6.500000f,
  6.625000f,
  6.750000f,
  6.875000f,
  7.000000f,
  7.125000f,
  7.250000f,
  7.375000f,
  7.500000f,
  7.625000f,
  7.750000f,
  7.875000f,
  8.000000f,
  8.125000f,
  8.250000f,
  8.375000f
};

static uint32_t g_accum = 0;
static uint16_t g_round = 0;

#line 336 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn0(uint32_t x);
#line 342 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn1(uint32_t x);
#line 348 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn2(uint32_t x);
#line 354 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn3(uint32_t x);
#line 360 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn4(uint32_t x);
#line 366 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn5(uint32_t x);
#line 372 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn6(uint32_t x);
#line 378 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn7(uint32_t x);
#line 384 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn8(uint32_t x);
#line 390 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn9(uint32_t x);
#line 396 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn10(uint32_t x);
#line 402 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn11(uint32_t x);
#line 408 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn12(uint32_t x);
#line 414 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn13(uint32_t x);
#line 420 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn14(uint32_t x);
#line 426 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn15(uint32_t x);
#line 432 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn16(uint32_t x);
#line 438 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn17(uint32_t x);
#line 444 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn18(uint32_t x);
#line 450 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn19(uint32_t x);
#line 456 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn20(uint32_t x);
#line 462 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn21(uint32_t x);
#line 468 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn22(uint32_t x);
#line 474 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn23(uint32_t x);
#line 480 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn24(uint32_t x);
#line 486 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn25(uint32_t x);
#line 492 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn26(uint32_t x);
#line 498 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn27(uint32_t x);
#line 504 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn28(uint32_t x);
#line 510 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn29(uint32_t x);
#line 516 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn30(uint32_t x);
#line 522 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn31(uint32_t x);
#line 528 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn32(uint32_t x);
#line 534 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn33(uint32_t x);
#line 540 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn34(uint32_t x);
#line 546 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn35(uint32_t x);
#line 552 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn36(uint32_t x);
#line 558 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn37(uint32_t x);
#line 564 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn38(uint32_t x);
#line 570 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn39(uint32_t x);
#line 576 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn40(uint32_t x);
#line 582 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn41(uint32_t x);
#line 588 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn42(uint32_t x);
#line 594 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn43(uint32_t x);
#line 600 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn44(uint32_t x);
#line 606 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn45(uint32_t x);
#line 612 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn46(uint32_t x);
#line 618 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn47(uint32_t x);
#line 624 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn48(uint32_t x);
#line 630 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn49(uint32_t x);
#line 636 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn50(uint32_t x);
#line 642 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn51(uint32_t x);
#line 648 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn52(uint32_t x);
#line 654 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn53(uint32_t x);
#line 660 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn54(uint32_t x);
#line 666 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn55(uint32_t x);
#line 672 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn56(uint32_t x);
#line 678 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn57(uint32_t x);
#line 684 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn58(uint32_t x);
#line 690 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn59(uint32_t x);
#line 696 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn60(uint32_t x);
#line 702 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn61(uint32_t x);
#line 708 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn62(uint32_t x);
#line 714 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn63(uint32_t x);
#line 720 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn64(uint32_t x);
#line 726 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn65(uint32_t x);
#line 732 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn66(uint32_t x);
#line 738 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn67(uint32_t x);
#line 744 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn68(uint32_t x);
#line 750 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn69(uint32_t x);
#line 756 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn70(uint32_t x);
#line 762 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn71(uint32_t x);
#line 768 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn72(uint32_t x);
#line 774 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn73(uint32_t x);
#line 780 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn74(uint32_t x);
#line 786 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn75(uint32_t x);
#line 792 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn76(uint32_t x);
#line 798 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn77(uint32_t x);
#line 804 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn78(uint32_t x);
#line 810 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn79(uint32_t x);
#line 816 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn80(uint32_t x);
#line 822 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn81(uint32_t x);
#line 828 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn82(uint32_t x);
#line 834 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn83(uint32_t x);
#line 840 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn84(uint32_t x);
#line 846 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn85(uint32_t x);
#line 852 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn86(uint32_t x);
#line 858 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn87(uint32_t x);
#line 864 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn88(uint32_t x);
#line 870 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn89(uint32_t x);
#line 876 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn90(uint32_t x);
#line 882 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn91(uint32_t x);
#line 888 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn92(uint32_t x);
#line 894 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn93(uint32_t x);
#line 900 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn94(uint32_t x);
#line 906 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn95(uint32_t x);
#line 912 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn96(uint32_t x);
#line 918 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn97(uint32_t x);
#line 924 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn98(uint32_t x);
#line 930 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn99(uint32_t x);
#line 936 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn100(uint32_t x);
#line 942 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn101(uint32_t x);
#line 948 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn102(uint32_t x);
#line 954 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn103(uint32_t x);
#line 960 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn104(uint32_t x);
#line 966 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn105(uint32_t x);
#line 972 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn106(uint32_t x);
#line 978 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn107(uint32_t x);
#line 984 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn108(uint32_t x);
#line 990 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn109(uint32_t x);
#line 996 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn110(uint32_t x);
#line 1002 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn111(uint32_t x);
#line 1008 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn112(uint32_t x);
#line 1014 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn113(uint32_t x);
#line 1020 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn114(uint32_t x);
#line 1026 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn115(uint32_t x);
#line 1032 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn116(uint32_t x);
#line 1038 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn117(uint32_t x);
#line 1044 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn118(uint32_t x);
#line 1050 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn119(uint32_t x);
#line 1056 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
void setup();
#line 1062 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
void loop();
#line 336 "/tmp/opencode/wasm-m0/stm32/eval/m0/stm32/bigfirmware/sketch/sketch.ino"
uint32_t fn0(uint32_t x) {
  uint32_t y = x ^ 0x0u;
  y = (y << 3) | (y >> 29);
  return y + 0 + BIG_TABLE[0%T];
}

uint32_t fn1(uint32_t x) {
  uint32_t y = x ^ 0x11111111u;
  y = (y << 3) | (y >> 29);
  return y + 1 + BIG_TABLE[1%T];
}

uint32_t fn2(uint32_t x) {
  uint32_t y = x ^ 0x22222222u;
  y = (y << 3) | (y >> 29);
  return y + 2 + BIG_TABLE[2%T];
}

uint32_t fn3(uint32_t x) {
  uint32_t y = x ^ 0x33333333u;
  y = (y << 3) | (y >> 29);
  return y + 3 + BIG_TABLE[3%T];
}

uint32_t fn4(uint32_t x) {
  uint32_t y = x ^ 0x44444444u;
  y = (y << 3) | (y >> 29);
  return y + 4 + BIG_TABLE[4%T];
}

uint32_t fn5(uint32_t x) {
  uint32_t y = x ^ 0x55555555u;
  y = (y << 3) | (y >> 29);
  return y + 5 + BIG_TABLE[5%T];
}

uint32_t fn6(uint32_t x) {
  uint32_t y = x ^ 0x66666666u;
  y = (y << 3) | (y >> 29);
  return y + 6 + BIG_TABLE[6%T];
}

uint32_t fn7(uint32_t x) {
  uint32_t y = x ^ 0x77777777u;
  y = (y << 3) | (y >> 29);
  return y + 7 + BIG_TABLE[7%T];
}

uint32_t fn8(uint32_t x) {
  uint32_t y = x ^ 0x88888888u;
  y = (y << 3) | (y >> 29);
  return y + 8 + BIG_TABLE[8%T];
}

uint32_t fn9(uint32_t x) {
  uint32_t y = x ^ 0x99999999u;
  y = (y << 3) | (y >> 29);
  return y + 9 + BIG_TABLE[9%T];
}

uint32_t fn10(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaaau;
  y = (y << 3) | (y >> 29);
  return y + 10 + BIG_TABLE[10%T];
}

uint32_t fn11(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbbbu;
  y = (y << 3) | (y >> 29);
  return y + 11 + BIG_TABLE[11%T];
}

uint32_t fn12(uint32_t x) {
  uint32_t y = x ^ 0xccccccccu;
  y = (y << 3) | (y >> 29);
  return y + 12 + BIG_TABLE[12%T];
}

uint32_t fn13(uint32_t x) {
  uint32_t y = x ^ 0xddddddddu;
  y = (y << 3) | (y >> 29);
  return y + 13 + BIG_TABLE[13%T];
}

uint32_t fn14(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeeeeu;
  y = (y << 3) | (y >> 29);
  return y + 14 + BIG_TABLE[14%T];
}

uint32_t fn15(uint32_t x) {
  uint32_t y = x ^ 0xffffffffu;
  y = (y << 3) | (y >> 29);
  return y + 15 + BIG_TABLE[15%T];
}

uint32_t fn16(uint32_t x) {
  uint32_t y = x ^ 0x11111110u;
  y = (y << 3) | (y >> 29);
  return y + 16 + BIG_TABLE[16%T];
}

uint32_t fn17(uint32_t x) {
  uint32_t y = x ^ 0x22222221u;
  y = (y << 3) | (y >> 29);
  return y + 17 + BIG_TABLE[17%T];
}

uint32_t fn18(uint32_t x) {
  uint32_t y = x ^ 0x33333332u;
  y = (y << 3) | (y >> 29);
  return y + 18 + BIG_TABLE[18%T];
}

uint32_t fn19(uint32_t x) {
  uint32_t y = x ^ 0x44444443u;
  y = (y << 3) | (y >> 29);
  return y + 19 + BIG_TABLE[19%T];
}

uint32_t fn20(uint32_t x) {
  uint32_t y = x ^ 0x55555554u;
  y = (y << 3) | (y >> 29);
  return y + 20 + BIG_TABLE[20%T];
}

uint32_t fn21(uint32_t x) {
  uint32_t y = x ^ 0x66666665u;
  y = (y << 3) | (y >> 29);
  return y + 21 + BIG_TABLE[21%T];
}

uint32_t fn22(uint32_t x) {
  uint32_t y = x ^ 0x77777776u;
  y = (y << 3) | (y >> 29);
  return y + 22 + BIG_TABLE[22%T];
}

uint32_t fn23(uint32_t x) {
  uint32_t y = x ^ 0x88888887u;
  y = (y << 3) | (y >> 29);
  return y + 23 + BIG_TABLE[23%T];
}

uint32_t fn24(uint32_t x) {
  uint32_t y = x ^ 0x99999998u;
  y = (y << 3) | (y >> 29);
  return y + 24 + BIG_TABLE[24%T];
}

uint32_t fn25(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaa9u;
  y = (y << 3) | (y >> 29);
  return y + 25 + BIG_TABLE[25%T];
}

uint32_t fn26(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbbau;
  y = (y << 3) | (y >> 29);
  return y + 26 + BIG_TABLE[26%T];
}

uint32_t fn27(uint32_t x) {
  uint32_t y = x ^ 0xcccccccbu;
  y = (y << 3) | (y >> 29);
  return y + 27 + BIG_TABLE[27%T];
}

uint32_t fn28(uint32_t x) {
  uint32_t y = x ^ 0xdddddddcu;
  y = (y << 3) | (y >> 29);
  return y + 28 + BIG_TABLE[28%T];
}

uint32_t fn29(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeeedu;
  y = (y << 3) | (y >> 29);
  return y + 29 + BIG_TABLE[29%T];
}

uint32_t fn30(uint32_t x) {
  uint32_t y = x ^ 0xfffffffeu;
  y = (y << 3) | (y >> 29);
  return y + 30 + BIG_TABLE[30%T];
}

uint32_t fn31(uint32_t x) {
  uint32_t y = x ^ 0x1111110fu;
  y = (y << 3) | (y >> 29);
  return y + 31 + BIG_TABLE[31%T];
}

uint32_t fn32(uint32_t x) {
  uint32_t y = x ^ 0x22222220u;
  y = (y << 3) | (y >> 29);
  return y + 32 + BIG_TABLE[32%T];
}

uint32_t fn33(uint32_t x) {
  uint32_t y = x ^ 0x33333331u;
  y = (y << 3) | (y >> 29);
  return y + 33 + BIG_TABLE[33%T];
}

uint32_t fn34(uint32_t x) {
  uint32_t y = x ^ 0x44444442u;
  y = (y << 3) | (y >> 29);
  return y + 34 + BIG_TABLE[34%T];
}

uint32_t fn35(uint32_t x) {
  uint32_t y = x ^ 0x55555553u;
  y = (y << 3) | (y >> 29);
  return y + 35 + BIG_TABLE[35%T];
}

uint32_t fn36(uint32_t x) {
  uint32_t y = x ^ 0x66666664u;
  y = (y << 3) | (y >> 29);
  return y + 36 + BIG_TABLE[36%T];
}

uint32_t fn37(uint32_t x) {
  uint32_t y = x ^ 0x77777775u;
  y = (y << 3) | (y >> 29);
  return y + 37 + BIG_TABLE[37%T];
}

uint32_t fn38(uint32_t x) {
  uint32_t y = x ^ 0x88888886u;
  y = (y << 3) | (y >> 29);
  return y + 38 + BIG_TABLE[38%T];
}

uint32_t fn39(uint32_t x) {
  uint32_t y = x ^ 0x99999997u;
  y = (y << 3) | (y >> 29);
  return y + 39 + BIG_TABLE[39%T];
}

uint32_t fn40(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaa8u;
  y = (y << 3) | (y >> 29);
  return y + 40 + BIG_TABLE[40%T];
}

uint32_t fn41(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbb9u;
  y = (y << 3) | (y >> 29);
  return y + 41 + BIG_TABLE[41%T];
}

uint32_t fn42(uint32_t x) {
  uint32_t y = x ^ 0xcccccccau;
  y = (y << 3) | (y >> 29);
  return y + 42 + BIG_TABLE[42%T];
}

uint32_t fn43(uint32_t x) {
  uint32_t y = x ^ 0xdddddddbu;
  y = (y << 3) | (y >> 29);
  return y + 43 + BIG_TABLE[43%T];
}

uint32_t fn44(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeeecu;
  y = (y << 3) | (y >> 29);
  return y + 44 + BIG_TABLE[44%T];
}

uint32_t fn45(uint32_t x) {
  uint32_t y = x ^ 0xfffffffdu;
  y = (y << 3) | (y >> 29);
  return y + 45 + BIG_TABLE[45%T];
}

uint32_t fn46(uint32_t x) {
  uint32_t y = x ^ 0x1111110eu;
  y = (y << 3) | (y >> 29);
  return y + 46 + BIG_TABLE[46%T];
}

uint32_t fn47(uint32_t x) {
  uint32_t y = x ^ 0x2222221fu;
  y = (y << 3) | (y >> 29);
  return y + 47 + BIG_TABLE[47%T];
}

uint32_t fn48(uint32_t x) {
  uint32_t y = x ^ 0x33333330u;
  y = (y << 3) | (y >> 29);
  return y + 48 + BIG_TABLE[48%T];
}

uint32_t fn49(uint32_t x) {
  uint32_t y = x ^ 0x44444441u;
  y = (y << 3) | (y >> 29);
  return y + 49 + BIG_TABLE[49%T];
}

uint32_t fn50(uint32_t x) {
  uint32_t y = x ^ 0x55555552u;
  y = (y << 3) | (y >> 29);
  return y + 50 + BIG_TABLE[50%T];
}

uint32_t fn51(uint32_t x) {
  uint32_t y = x ^ 0x66666663u;
  y = (y << 3) | (y >> 29);
  return y + 51 + BIG_TABLE[51%T];
}

uint32_t fn52(uint32_t x) {
  uint32_t y = x ^ 0x77777774u;
  y = (y << 3) | (y >> 29);
  return y + 52 + BIG_TABLE[52%T];
}

uint32_t fn53(uint32_t x) {
  uint32_t y = x ^ 0x88888885u;
  y = (y << 3) | (y >> 29);
  return y + 53 + BIG_TABLE[53%T];
}

uint32_t fn54(uint32_t x) {
  uint32_t y = x ^ 0x99999996u;
  y = (y << 3) | (y >> 29);
  return y + 54 + BIG_TABLE[54%T];
}

uint32_t fn55(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaa7u;
  y = (y << 3) | (y >> 29);
  return y + 55 + BIG_TABLE[55%T];
}

uint32_t fn56(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbb8u;
  y = (y << 3) | (y >> 29);
  return y + 56 + BIG_TABLE[56%T];
}

uint32_t fn57(uint32_t x) {
  uint32_t y = x ^ 0xccccccc9u;
  y = (y << 3) | (y >> 29);
  return y + 57 + BIG_TABLE[57%T];
}

uint32_t fn58(uint32_t x) {
  uint32_t y = x ^ 0xdddddddau;
  y = (y << 3) | (y >> 29);
  return y + 58 + BIG_TABLE[58%T];
}

uint32_t fn59(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeeebu;
  y = (y << 3) | (y >> 29);
  return y + 59 + BIG_TABLE[59%T];
}

uint32_t fn60(uint32_t x) {
  uint32_t y = x ^ 0xfffffffcu;
  y = (y << 3) | (y >> 29);
  return y + 60 + BIG_TABLE[60%T];
}

uint32_t fn61(uint32_t x) {
  uint32_t y = x ^ 0x1111110du;
  y = (y << 3) | (y >> 29);
  return y + 61 + BIG_TABLE[61%T];
}

uint32_t fn62(uint32_t x) {
  uint32_t y = x ^ 0x2222221eu;
  y = (y << 3) | (y >> 29);
  return y + 62 + BIG_TABLE[62%T];
}

uint32_t fn63(uint32_t x) {
  uint32_t y = x ^ 0x3333332fu;
  y = (y << 3) | (y >> 29);
  return y + 63 + BIG_TABLE[63%T];
}

uint32_t fn64(uint32_t x) {
  uint32_t y = x ^ 0x44444440u;
  y = (y << 3) | (y >> 29);
  return y + 64 + BIG_TABLE[64%T];
}

uint32_t fn65(uint32_t x) {
  uint32_t y = x ^ 0x55555551u;
  y = (y << 3) | (y >> 29);
  return y + 65 + BIG_TABLE[65%T];
}

uint32_t fn66(uint32_t x) {
  uint32_t y = x ^ 0x66666662u;
  y = (y << 3) | (y >> 29);
  return y + 66 + BIG_TABLE[66%T];
}

uint32_t fn67(uint32_t x) {
  uint32_t y = x ^ 0x77777773u;
  y = (y << 3) | (y >> 29);
  return y + 67 + BIG_TABLE[67%T];
}

uint32_t fn68(uint32_t x) {
  uint32_t y = x ^ 0x88888884u;
  y = (y << 3) | (y >> 29);
  return y + 68 + BIG_TABLE[68%T];
}

uint32_t fn69(uint32_t x) {
  uint32_t y = x ^ 0x99999995u;
  y = (y << 3) | (y >> 29);
  return y + 69 + BIG_TABLE[69%T];
}

uint32_t fn70(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaa6u;
  y = (y << 3) | (y >> 29);
  return y + 70 + BIG_TABLE[70%T];
}

uint32_t fn71(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbb7u;
  y = (y << 3) | (y >> 29);
  return y + 71 + BIG_TABLE[71%T];
}

uint32_t fn72(uint32_t x) {
  uint32_t y = x ^ 0xccccccc8u;
  y = (y << 3) | (y >> 29);
  return y + 72 + BIG_TABLE[72%T];
}

uint32_t fn73(uint32_t x) {
  uint32_t y = x ^ 0xddddddd9u;
  y = (y << 3) | (y >> 29);
  return y + 73 + BIG_TABLE[73%T];
}

uint32_t fn74(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeeeau;
  y = (y << 3) | (y >> 29);
  return y + 74 + BIG_TABLE[74%T];
}

uint32_t fn75(uint32_t x) {
  uint32_t y = x ^ 0xfffffffbu;
  y = (y << 3) | (y >> 29);
  return y + 75 + BIG_TABLE[75%T];
}

uint32_t fn76(uint32_t x) {
  uint32_t y = x ^ 0x1111110cu;
  y = (y << 3) | (y >> 29);
  return y + 76 + BIG_TABLE[76%T];
}

uint32_t fn77(uint32_t x) {
  uint32_t y = x ^ 0x2222221du;
  y = (y << 3) | (y >> 29);
  return y + 77 + BIG_TABLE[77%T];
}

uint32_t fn78(uint32_t x) {
  uint32_t y = x ^ 0x3333332eu;
  y = (y << 3) | (y >> 29);
  return y + 78 + BIG_TABLE[78%T];
}

uint32_t fn79(uint32_t x) {
  uint32_t y = x ^ 0x4444443fu;
  y = (y << 3) | (y >> 29);
  return y + 79 + BIG_TABLE[79%T];
}

uint32_t fn80(uint32_t x) {
  uint32_t y = x ^ 0x55555550u;
  y = (y << 3) | (y >> 29);
  return y + 80 + BIG_TABLE[80%T];
}

uint32_t fn81(uint32_t x) {
  uint32_t y = x ^ 0x66666661u;
  y = (y << 3) | (y >> 29);
  return y + 81 + BIG_TABLE[81%T];
}

uint32_t fn82(uint32_t x) {
  uint32_t y = x ^ 0x77777772u;
  y = (y << 3) | (y >> 29);
  return y + 82 + BIG_TABLE[82%T];
}

uint32_t fn83(uint32_t x) {
  uint32_t y = x ^ 0x88888883u;
  y = (y << 3) | (y >> 29);
  return y + 83 + BIG_TABLE[83%T];
}

uint32_t fn84(uint32_t x) {
  uint32_t y = x ^ 0x99999994u;
  y = (y << 3) | (y >> 29);
  return y + 84 + BIG_TABLE[84%T];
}

uint32_t fn85(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaa5u;
  y = (y << 3) | (y >> 29);
  return y + 85 + BIG_TABLE[85%T];
}

uint32_t fn86(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbb6u;
  y = (y << 3) | (y >> 29);
  return y + 86 + BIG_TABLE[86%T];
}

uint32_t fn87(uint32_t x) {
  uint32_t y = x ^ 0xccccccc7u;
  y = (y << 3) | (y >> 29);
  return y + 87 + BIG_TABLE[87%T];
}

uint32_t fn88(uint32_t x) {
  uint32_t y = x ^ 0xddddddd8u;
  y = (y << 3) | (y >> 29);
  return y + 88 + BIG_TABLE[88%T];
}

uint32_t fn89(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeee9u;
  y = (y << 3) | (y >> 29);
  return y + 89 + BIG_TABLE[89%T];
}

uint32_t fn90(uint32_t x) {
  uint32_t y = x ^ 0xfffffffau;
  y = (y << 3) | (y >> 29);
  return y + 90 + BIG_TABLE[90%T];
}

uint32_t fn91(uint32_t x) {
  uint32_t y = x ^ 0x1111110bu;
  y = (y << 3) | (y >> 29);
  return y + 91 + BIG_TABLE[91%T];
}

uint32_t fn92(uint32_t x) {
  uint32_t y = x ^ 0x2222221cu;
  y = (y << 3) | (y >> 29);
  return y + 92 + BIG_TABLE[92%T];
}

uint32_t fn93(uint32_t x) {
  uint32_t y = x ^ 0x3333332du;
  y = (y << 3) | (y >> 29);
  return y + 93 + BIG_TABLE[93%T];
}

uint32_t fn94(uint32_t x) {
  uint32_t y = x ^ 0x4444443eu;
  y = (y << 3) | (y >> 29);
  return y + 94 + BIG_TABLE[94%T];
}

uint32_t fn95(uint32_t x) {
  uint32_t y = x ^ 0x5555554fu;
  y = (y << 3) | (y >> 29);
  return y + 95 + BIG_TABLE[95%T];
}

uint32_t fn96(uint32_t x) {
  uint32_t y = x ^ 0x66666660u;
  y = (y << 3) | (y >> 29);
  return y + 96 + BIG_TABLE[96%T];
}

uint32_t fn97(uint32_t x) {
  uint32_t y = x ^ 0x77777771u;
  y = (y << 3) | (y >> 29);
  return y + 97 + BIG_TABLE[97%T];
}

uint32_t fn98(uint32_t x) {
  uint32_t y = x ^ 0x88888882u;
  y = (y << 3) | (y >> 29);
  return y + 98 + BIG_TABLE[98%T];
}

uint32_t fn99(uint32_t x) {
  uint32_t y = x ^ 0x99999993u;
  y = (y << 3) | (y >> 29);
  return y + 99 + BIG_TABLE[99%T];
}

uint32_t fn100(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaa4u;
  y = (y << 3) | (y >> 29);
  return y + 100 + BIG_TABLE[100%T];
}

uint32_t fn101(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbb5u;
  y = (y << 3) | (y >> 29);
  return y + 101 + BIG_TABLE[101%T];
}

uint32_t fn102(uint32_t x) {
  uint32_t y = x ^ 0xccccccc6u;
  y = (y << 3) | (y >> 29);
  return y + 102 + BIG_TABLE[102%T];
}

uint32_t fn103(uint32_t x) {
  uint32_t y = x ^ 0xddddddd7u;
  y = (y << 3) | (y >> 29);
  return y + 103 + BIG_TABLE[103%T];
}

uint32_t fn104(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeee8u;
  y = (y << 3) | (y >> 29);
  return y + 104 + BIG_TABLE[104%T];
}

uint32_t fn105(uint32_t x) {
  uint32_t y = x ^ 0xfffffff9u;
  y = (y << 3) | (y >> 29);
  return y + 105 + BIG_TABLE[105%T];
}

uint32_t fn106(uint32_t x) {
  uint32_t y = x ^ 0x1111110au;
  y = (y << 3) | (y >> 29);
  return y + 106 + BIG_TABLE[106%T];
}

uint32_t fn107(uint32_t x) {
  uint32_t y = x ^ 0x2222221bu;
  y = (y << 3) | (y >> 29);
  return y + 107 + BIG_TABLE[107%T];
}

uint32_t fn108(uint32_t x) {
  uint32_t y = x ^ 0x3333332cu;
  y = (y << 3) | (y >> 29);
  return y + 108 + BIG_TABLE[108%T];
}

uint32_t fn109(uint32_t x) {
  uint32_t y = x ^ 0x4444443du;
  y = (y << 3) | (y >> 29);
  return y + 109 + BIG_TABLE[109%T];
}

uint32_t fn110(uint32_t x) {
  uint32_t y = x ^ 0x5555554eu;
  y = (y << 3) | (y >> 29);
  return y + 110 + BIG_TABLE[110%T];
}

uint32_t fn111(uint32_t x) {
  uint32_t y = x ^ 0x6666665fu;
  y = (y << 3) | (y >> 29);
  return y + 111 + BIG_TABLE[111%T];
}

uint32_t fn112(uint32_t x) {
  uint32_t y = x ^ 0x77777770u;
  y = (y << 3) | (y >> 29);
  return y + 112 + BIG_TABLE[112%T];
}

uint32_t fn113(uint32_t x) {
  uint32_t y = x ^ 0x88888881u;
  y = (y << 3) | (y >> 29);
  return y + 113 + BIG_TABLE[113%T];
}

uint32_t fn114(uint32_t x) {
  uint32_t y = x ^ 0x99999992u;
  y = (y << 3) | (y >> 29);
  return y + 114 + BIG_TABLE[114%T];
}

uint32_t fn115(uint32_t x) {
  uint32_t y = x ^ 0xaaaaaaa3u;
  y = (y << 3) | (y >> 29);
  return y + 115 + BIG_TABLE[115%T];
}

uint32_t fn116(uint32_t x) {
  uint32_t y = x ^ 0xbbbbbbb4u;
  y = (y << 3) | (y >> 29);
  return y + 116 + BIG_TABLE[116%T];
}

uint32_t fn117(uint32_t x) {
  uint32_t y = x ^ 0xccccccc5u;
  y = (y << 3) | (y >> 29);
  return y + 117 + BIG_TABLE[117%T];
}

uint32_t fn118(uint32_t x) {
  uint32_t y = x ^ 0xddddddd6u;
  y = (y << 3) | (y >> 29);
  return y + 118 + BIG_TABLE[118%T];
}

uint32_t fn119(uint32_t x) {
  uint32_t y = x ^ 0xeeeeeee7u;
  y = (y << 3) | (y >> 29);
  return y + 119 + BIG_TABLE[119%T];
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.println(F("BIGFIRMWARE boot"));
}

void loop() {
  uint32_t v = g_accum;
  for (uint16_t i = 0; i < T; i++) v ^= BIG_TABLE[i];
  v += fn0(v);
  v += fn1(v);
  v += fn2(v);
  v += fn3(v);
  v += fn4(v);
  v += fn5(v);
  v += fn6(v);
  v += fn7(v);
  v += fn8(v);
  v += fn9(v);
  v += fn10(v);
  v += fn11(v);
  v += fn12(v);
  v += fn13(v);
  v += fn14(v);
  v += fn15(v);
  v += fn16(v);
  v += fn17(v);
  v += fn18(v);
  v += fn19(v);
  v += fn20(v);
  v += fn21(v);
  v += fn22(v);
  v += fn23(v);
  v += fn24(v);
  v += fn25(v);
  v += fn26(v);
  v += fn27(v);
  v += fn28(v);
  v += fn29(v);
  v += fn30(v);
  v += fn31(v);
  v += fn32(v);
  v += fn33(v);
  v += fn34(v);
  v += fn35(v);
  v += fn36(v);
  v += fn37(v);
  v += fn38(v);
  v += fn39(v);
  v += fn40(v);
  v += fn41(v);
  v += fn42(v);
  v += fn43(v);
  v += fn44(v);
  v += fn45(v);
  v += fn46(v);
  v += fn47(v);
  v += fn48(v);
  v += fn49(v);
  v += fn50(v);
  v += fn51(v);
  v += fn52(v);
  v += fn53(v);
  v += fn54(v);
  v += fn55(v);
  v += fn56(v);
  v += fn57(v);
  v += fn58(v);
  v += fn59(v);
  v += fn60(v);
  v += fn61(v);
  v += fn62(v);
  v += fn63(v);
  v += fn64(v);
  v += fn65(v);
  v += fn66(v);
  v += fn67(v);
  v += fn68(v);
  v += fn69(v);
  v += fn70(v);
  v += fn71(v);
  v += fn72(v);
  v += fn73(v);
  v += fn74(v);
  v += fn75(v);
  v += fn76(v);
  v += fn77(v);
  v += fn78(v);
  v += fn79(v);
  v += fn80(v);
  v += fn81(v);
  v += fn82(v);
  v += fn83(v);
  v += fn84(v);
  v += fn85(v);
  v += fn86(v);
  v += fn87(v);
  v += fn88(v);
  v += fn89(v);
  v += fn90(v);
  v += fn91(v);
  v += fn92(v);
  v += fn93(v);
  v += fn94(v);
  v += fn95(v);
  v += fn96(v);
  v += fn97(v);
  v += fn98(v);
  v += fn99(v);
  v += fn100(v);
  v += fn101(v);
  v += fn102(v);
  v += fn103(v);
  v += fn104(v);
  v += fn105(v);
  v += fn106(v);
  v += fn107(v);
  v += fn108(v);
  v += fn109(v);
  v += fn110(v);
  v += fn111(v);
  v += fn112(v);
  v += fn113(v);
  v += fn114(v);
  v += fn115(v);
  v += fn116(v);
  v += fn117(v);
  v += fn118(v);
  v += fn119(v);
  g_accum = v;
  g_round++;
  String msg = String(v);
  Serial.print(F("BIGFIRMWARE "));
  Serial.print(msg);
  Serial.print(F(" avg="));
  Serial.println(F_TABLE[v % FCNT], 4);
  digitalWrite(LED_BUILTIN, (g_round & 1) ? HIGH : LOW);
  delay(1000);
}

