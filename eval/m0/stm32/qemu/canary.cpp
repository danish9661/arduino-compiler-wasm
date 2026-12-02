// QEMU-ONLY canary — NOT the unmodified NUCLEO_F411RE firmware.
//
// Built with the harvested F411 core pack objects + our clang/ld.lld flags.
// SystemClock_Config() is WEAK in the real STM32duino core (variant_NUCLEO_F411RE.cpp).
// We override it at sketch level so the guest does not wait on HSERDY/PLLRDY:
// QEMU's stm32.rcc is a register-only stub (hw/misc/stm32_rcc.c: "only reset
// and enable registers are implemented") and never asserts either ready bit.
// QEMU netduinoplus2 fixes SYSCLK at 168 MHz; the real F411RE runs at 96 MHz
// from HSE bypass. This override is a QEMU-machine adaptation, not a board-
// faithful firmware, and MUST NOT be used to claim L2 for the FQBN.
#include <Arduino.h>

extern "C" void SystemClock_Config(void) {
  SystemCoreClock = 168000000UL;   // netduinoplus2 / olimex-stm32-h405 SYSCLK
  HAL_InitTick(0);                 // re-arm SysTick for the new SystemCoreClock
}

void setup();
void loop();

static uint32_t ticks = 0;
static uint32_t last = 0;

void setup() {
  Serial.begin(115200);            // USART2 (PA2/PA3) -> QEMU serial_hd(1)
  last = millis();
  Serial.println(F("F4SWEEP_TICK boot"));
}

void loop() {
  const uint32_t now = millis();
  if (now - last >= 1000) {
    last = now;
    ++ticks;
    Serial.print(F("F4SWEEP_TICK "));
    Serial.println(ticks);
  }
  delay(1);
}
