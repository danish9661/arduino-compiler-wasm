/**
 * Minimal Zephyr API compatibility headers for in-browser compilation.
 *
 * NOTE: This is NOT upstream Zephyr RTOS (no `west`, Kconfig, CMake, or
 * devicetree compiler `dtc`). It provides lightweight header shims so simple
 * Zephyr-style sketches (`k_msleep`, `printk`, `k_uptime_get`, basic GPIO)
 * compile on top of the selected board's real Arduino/SDK core inside Chrome.
 */

export const ZEPHYR_COMPAT_ROOT = '/zephyr-compat';

export const ZEPHYR_COMPAT_HEADERS = Object.freeze({
  'zephyr/sys/printk.h': `#pragma once
#include <stdio.h>
#include <stdarg.h>
#ifdef __cplusplus
extern "C" {
#endif
static inline void printk(const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  vprintf(fmt, ap);
  va_end(ap);
}
#ifdef __cplusplus
}
#endif
`,
  'zephyr/kernel.h': `#pragma once
#include <stdint.h>
#include <stddef.h>
#include <zephyr/sys/printk.h>
#if defined(ARDUINO)
#  include <Arduino.h>
#endif
#ifdef __cplusplus
extern "C" {
#endif
static inline int32_t k_msleep(int32_t ms) {
#if defined(ARDUINO)
  delay((unsigned long)(ms > 0 ? ms : 0));
#else
  (void)ms;
#endif
  return 0;
}
static inline void k_sleep_ms(int32_t ms) { (void)k_msleep(ms); }
static inline int64_t k_uptime_get(void) {
#if defined(ARDUINO)
  return (int64_t)millis();
#else
  return 0;
#endif
}
static inline void k_yield(void) {
#if defined(ARDUINO) && !defined(__AVR__)
  yield();
#endif
}
#define K_MSEC(ms) (ms)
#define K_SECONDS(s) ((s) * 1000)
#ifdef __cplusplus
}
#endif
`,
  'zephyr/drivers/gpio.h': `#pragma once
#include <stdint.h>
#if defined(ARDUINO)
#  include <Arduino.h>
#endif
#ifdef __cplusplus
extern "C" {
#endif
#ifndef GPIO_INPUT
#  define GPIO_INPUT 0
#endif
#ifndef GPIO_OUTPUT
#  define GPIO_OUTPUT 1
#endif
#ifndef GPIO_OUTPUT_ACTIVE
#  define GPIO_OUTPUT_ACTIVE 3
#endif
#ifndef GPIO_OUTPUT_INACTIVE
#  define GPIO_OUTPUT_INACTIVE 1
#endif
struct device { int _unused; };
struct gpio_dt_spec {
  const struct device *port;
  uint32_t pin;
  uint32_t dt_flags;
};
static inline int gpio_pin_configure(const struct device *port, uint32_t pin, uint32_t flags) {
  (void)port;
#if defined(ARDUINO)
  pinMode((uint8_t)pin, (flags & GPIO_OUTPUT) ? OUTPUT : INPUT);
  if ((flags & GPIO_OUTPUT_ACTIVE) == GPIO_OUTPUT_ACTIVE) digitalWrite((uint8_t)pin, HIGH);
#else
  (void)pin; (void)flags;
#endif
  return 0;
}
static inline int gpio_pin_set(const struct device *port, uint32_t pin, int value) {
  (void)port;
#if defined(ARDUINO)
  digitalWrite((uint8_t)pin, value ? HIGH : LOW);
#else
  (void)pin; (void)value;
#endif
  return 0;
}
static inline int gpio_pin_toggle(const struct device *port, uint32_t pin) {
  (void)port;
#if defined(ARDUINO)
  digitalWrite((uint8_t)pin, digitalRead((uint8_t)pin) ? LOW : HIGH);
#else
  (void)pin;
#endif
  return 0;
}
static inline int gpio_pin_get(const struct device *port, uint32_t pin) {
  (void)port;
#if defined(ARDUINO)
  return digitalRead((uint8_t)pin);
#else
  (void)pin;
  return 0;
#endif
}
static inline int gpio_is_ready_dt(const struct gpio_dt_spec *spec) {
  return spec != NULL;
}
static inline int gpio_pin_configure_dt(const struct gpio_dt_spec *spec, uint32_t flags) {
  return spec ? gpio_pin_configure(spec->port, spec->pin, flags) : -1;
}
static inline int gpio_pin_set_dt(const struct gpio_dt_spec *spec, int value) {
  return spec ? gpio_pin_set(spec->port, spec->pin, value) : -1;
}
static inline int gpio_pin_toggle_dt(const struct gpio_dt_spec *spec) {
  return spec ? gpio_pin_toggle(spec->port, spec->pin) : -1;
}
#ifdef __cplusplus
}
#endif
`,
});

export function usesZephyrHeaders(source) {
  return /#\s*include\s*[<"]zephyr\//m.test(String(source ?? ''));
}

export function mountZephyrCompatHeaders(filesMap, enc = new TextEncoder()) {
  if (!filesMap) return ZEPHYR_COMPAT_ROOT;
  for (const [rel, content] of Object.entries(ZEPHYR_COMPAT_HEADERS)) {
    filesMap.set(`${ZEPHYR_COMPAT_ROOT}/${rel}`, enc.encode(content));
  }
  return ZEPHYR_COMPAT_ROOT;
}
