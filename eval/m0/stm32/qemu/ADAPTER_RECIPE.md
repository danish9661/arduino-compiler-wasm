# STM32 QEMU L2 adapter — feasibility result (lane m0/stm32)

## Verdict

- **Exact FQBN firmware (F103C8 / F411RE): NOT RUNNABLE** on the four installed
  QEMU 10.1.5 machines. `ADAPTER_PRESENT=false` stays correct for
  `eval/adapters/engine.mjs`; do not wire a fake adapter into `eval/run.mjs`.
- **A real, QEMU-adapted canary built with our compiler IS runnable** and emits
  `F4SWEEP_TICK` on the real QEMU USART2. It is **not** the unmodified board
  firmware and is **not** an L2 pass for `NUCLEO_F411RE`.

## Reproduce the real captured needle

```sh
cd /home/danish1075/Pictures/wasm-worktrees/stm32
node eval/m0/stm32/qemu/build-canary.mjs
node eval/m0/stm32/qemu/probe.mjs \
  --elf eval/m0/stm32/qemu/qemu-canary.elf \
  --machine netduinoplus2 \
  --out eval/m0/stm32/qemu/evidence/canary-qmp \
  --seconds 2 --telemetry
```

Equivalent raw QEMU invocation (USART2 is `serial_hd(1)`, hence two `-serial`):

```sh
timeout 3 /usr/bin/qemu-system-arm -M netduinoplus2 \
  -kernel eval/m0/stm32/qemu/qemu-canary.elf \
  -nographic -monitor none -serial none -serial file:serial.txt
```

Captured `evidence/canary-qmp/serial.txt` (real guest UART bytes, CR kept):

```
F4SWEEP_TICK boot
F4SWEEP_TICK 1
F4SWEEP_TICK 2
F4SWEEP_TICK 3
```

`needles.json` is generated from the exact read-only fixture vocabulary
(`familyOverrides.stm32.blink = ["F4SWEEP_TICK"]`): `{"F4SWEEP_TICK": true}`.
`telemetry.json` captures QMP-read RCC/USART registers and before/after SHA.

Firmware SHA (identical before and after the run, also in `build.json` and
`telemetry.json`):
`388d3dd2e88f9026b26cb5f15cd935798cc67631d9d932d2c13faf10b5ed8539`
(156380 bytes).

The canary uses the harvested F411 core objects, syslibs and linker script,
with the sketch compiled by `/usr/bin/clang++` and linked by `ld.lld` using the
exact harvested argv. Its only deviation is a sketch-level strong override of
the WEAK `SystemClock_Config()`, setting `SystemCoreClock = 168000000` to match
QEMU's fixed SYSCLK. This is required because QEMU's RCC model never asserts
ready bits.

## Precise blocker for exact FQBN firmware

See `blocker.json` and `evidence/blockers/*/telemetry.json`. In short:

- `netduinoplus2` / `olimex-stm32-h405`: unmodified F411 candidate
  (`b97f6294…`, entry `0x080031c5`, SP `0x20020000`) loads and runs
  `SystemInit`, but `HAL_RCC_OscConfig()` times out waiting for HSERDY/PLLRDY
  (RCC_CR reads `0x00050001`: HSEON|HSEBYP|HSION, no ready bits). Trace shows a
  self-branch at `0x08002236`. Zero serial bytes. QEMU 10.1.5
  `hw/misc/stm32_rcc.c` implements only reset/enable registers; board code
  fixes SYSCLK at 168 MHz instead of the F411RE's 96 MHz HSE-bypass target.
- `netduino2`: F103C8 firmware (`3e9bf7a0…`, entry `0x08002d05`, SP
  `0x20005000`) is soft-float Cortex-M3, but the machine is an STM32F205 with
  SYSCLK fixed at 120 MHz, different USART/RCC maps; same RCC-ready blocker.
  Zero serial bytes.
- `stm32vldiscovery`: 8 KB SRAM (`0x20000000-0x20001fff`) cannot host the
  F103C8 ELF's initial SP `0x20005000`; early fault. RCC is an unimplemented
  device. Zero serial bytes.

## Adapter recipe if a faithful runner/machine becomes available

1. Keep the main stub untouched (`ADAPTER_PRESENT=false` until a real client
   path exists). Provide a worktree adapter module selected by
   `OPENHW_ENGINE_ADAPTER`; it exports `ADAPTER_PRESENT=true`,
   `EngineUnavailable`, and `runInEngine({artifactPath, family, board, sketch,
   mode, workDir})`.
2. Map board → QEMU machine only when the machine truly matches the FQBN's
   flash/SRAM/RCC/USART; otherwise throw `EngineUnavailable` with the named
   mismatch. Never downgrade to a different firmware silently.
3. Spawn `/usr/bin/qemu-system-arm -M <machine> -kernel <artifact> -nographic
   -monitor none` with one `-serial file:` backend per USART; select the
   backend wired to the firmware's `Serial` UART (USART2 is `serial_hd(1)` on
   F405 machines). Write exactly the captured bytes to `evidence/serial.txt`.
4. Read peripheral state over QMP (`human-monitor-command` / `xp`) and write
   `evidence/telemetry.json` with machine, kernel SHA before/after, UART
   channel bytes, RCC/USART registers and QEMU version.
5. Read `eval/fixtures/needles.json` (read-only), take the exact
   `familyOverrides[family][sketch]` tokens, verify each is in `quotedTokens`,
   and write `{"<token>": <seen in serial>}` to `evidence/needles.json`.
6. Return `{artifactPath, serialPath, telemetryPath, needlesPath, toolchain}`.
   Never emit a verdict from the adapter; `eval/run.mjs` owns that gate.
7. To satisfy plan §9.4, the artifact must come from the real frontend compile
   client. `src/compile/client.ts` here is an explicit prototype that refuses
   builds, so without a frontend repo no adapter can honestly claim L2.

## Tests

`node --test eval/m0/stm32/qemu/test-qemu.mjs` → **5/5 pass**: exact needle
vocabulary; four unmodified-FQBN probes print zero bytes and preserve SHA;
QEMU-adapted canary prints `F4SWEEP_TICK` with unchanged SHA; main stub still
refuses L2; blocker banner stays `BLOCKED`/no-L2/no-ready.
