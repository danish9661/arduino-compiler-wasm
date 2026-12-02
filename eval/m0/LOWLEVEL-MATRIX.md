# Low-level / hardware-adjacent browser matrix (M0 evidence)

Real browser UI at `http://127.0.0.1:8791/`, real clang.wasm/lld, real immutable core packs from
read-only `main`. `main/web` was byte-pinned to `<worktree>/web-pin` for the run and verified
unchanged at the end (`pinnedWebUnchanged: true`). No core/library/source edits, no L2 claim.
Evidence: `lowlevel-matrix.json`; deterministic replay: `node --test eval/m0/lowlevel-matrix.test.mjs`.

## Case table

| Board | Case | Result | First stderr / named error | ELF |
|---|---|---|---|---|
| f1 | `stm32-hal-direct` (`stm32yyxx_hal.h`) | FAIL | `sketch.ino:1:10: fatal error: 'stm32yyxx_hal.h' file not found` | — |
| f411 | `stm32-hal-direct` (`stm32yyxx_hal.h`) | FAIL | same fatal error (`<built-in>:479` preamble) | — |
| f1 | `stm32-hal-family` (`stm32f1xx_hal.h`) | ok | — | 154348 B · `efdd5a50…` |
| f411 | `stm32-hal-family` (`stm32f4xx_hal.h`) | ok | — | 155004 B · `f2ae205a…` |
| uno | `avr-avrlibc-direct` | FAIL | `ld.lld: error: undefined symbol: __builtin_avr_delay_cycles(unsigned long)` | — |
| uno | `avr-avrlibc-regs` (no `util/delay.h`) | ok | — | 18368 B · `39f8a1e5…` |
| pico | `rp2040-sdk-direct` | ok | — | 2410488 B · `f0d5ac97…` |
| uno | `inline-asm` | ok | — | 18252 B · `0b07b0d6…` |
| f1 | `inline-asm` | ok | — | 154232 B · `c56ed5cb…` |
| f411 | `inline-asm` | ok | — | 154888 B · `9368d228…` |
| uno | `asm-tab` (`.S`) | named refusal | `invalid tab name: asm.S` (unhandled page error) | — |

All 11 cells: 7 ok, 4 failed/named; zero browser console errors; zero retries. Full step lists,
full stderr, ELF sha256 and per-cell timings are in `lowlevel-matrix.json`.

## Real findings

1. **`stm32yyxx_hal.h` does not exist in either real STM32 core pack.** The packs ship
   `stm32f1xx_hal.h` / `stm32f4xx_hal.h` plus `stm32yyxx_hal.c` objects. With the literal
   include, clang stops at the sketch TU: `fatal error: 'stm32yyxx_hal.h' file not found`.
   Family-specific HAL includes plus direct `HAL_GPIO_TogglePin`, `HAL_Delay` and
   `__HAL_RCC_GPIOA_CLK_ENABLE()` compile *and link* on both F1 and F411 — no undefined HAL
   symbols. Exact stderr is preserved in the JSON.
2. **AVR `<util/delay.h>` `_delay_ms()` fails at link.** clang emits a call to GCC's AVR
   builtin `__builtin_avr_delay_cycles(unsigned long)`; the pack does not define it and lld
   reports it undefined from `/build/sketch.o:(setup)` and `:(loop)`. `<avr/io.h>`,
   `<avr/interrupt.h>`, `ISR(INT0_vect)`, `sei()` and direct DDRB/PORTB writes all link fine
   when Arduino `delay()` is used instead. This is a real named compiler/pack gap, not hidden.
3. **`.S` tabs are unsupported by name, but the refusal is not shown in the UI.** The
   `+ add tab` prompt only accepts `.ino/.cpp/.c/.h` and shows `Invalid or duplicate tab name`
   for `asm.S`; a programmatically injected `.S` tab throws `invalid tab name: asm.S`
   (PreprocessError) synchronously out of `runFullBuild()`. The page stays at status `idle`,
   `#named-error` stays hidden, no result is produced, and the only signal is an unhandled
   promise rejection in the page error log. No assembly function from a `.S` tab can be
   compiled or linked through this UI.
4. **RP2040 SDK direct includes work**: `hardware/gpio.h`, `pico/stdlib.h`, `gpio_init`,
   `gpio_put`, `gpio_get`, `sleep_ms` compile and link on Pico with no undefined symbols.
5. **GCC inline asm works on AVR and STM32**: `asm volatile` with `nop` and a register
   `mov` constraint compiles and links on Uno, F1 and F411.

## Reproduce

```bash
# from this worktree, with the byte-pinned web on :8791 already serving:
node eval/m0/lowlevel-matrix.mjs
node --test eval/m0/lowlevel-matrix.test.mjs
```
