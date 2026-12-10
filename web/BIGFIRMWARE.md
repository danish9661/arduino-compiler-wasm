# Big firmware in the browser — AVR Uno

Generated 2026-12-09T13:59:34.603Z · `node test-bigfirmware.mjs` · Chrome `/usr/bin/google-chrome` + playwright-core.
Server spawned by the test from this worktree; `/api/health` verified the pinned reference toolchain and pack routes.

## Banner / provenance

**clang.wasm is the hash-pinned `clang-v3` REFERENCE artifact (sha `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`), NOT our build.**
Core and library packs are real CI output from main `dist/packs` / `dist/library-store`, also not our build.
This is a **compile/link result only**: **no engine run, no L2 verification, no board/family ready claim**.

## Workload

- Board: `arduino:avr:uno` (ATmega328p, 16 MHz), real core pack (950,205 B compressed, 420 files).
- **Eight** real library packs from the AVR store: EEPROM, Wire, SPI, Servo, Stepper, LiquidCrystal, RTClib, Adafruit BusIO (RTClib's `Adafruit_I2CDevice.h` dependency).
- Sketch includes and calls all eight; compile and link argv come from the core pack's own `plan.json`; every pack's sha256 and flagsHash are verified in the worker before mounting.
- One fresh `WebAssembly.Instance` per tool step; WASI preopens `/usr/include`, `/project`, `/build`.

## Speed

| Run | Worker time | Wall time (UI round-trip) |
|---|---|---|
| cold (1 clang.wasm fetch + 9 pack fetches/verification + compile + link) | 778 ms | 847 ms |
| warm (unchanged → 0 compile steps) | 778 ms | 258 ms |
| edit (`delay(20)` → `delay(25)`, recompile) | 155 ms | 273 ms |

### RP2040 Pico (real full + pruned core packs, core-only blink)

| Run | Worker time | Wall time |
|---|---|---|
| cold (2 new packs, compile + link) | 2752 ms | 2983 ms |
| warm (unchanged → 0 compile steps) | 2752 ms | 396 ms |
| edit (`delay(20)` → `delay(25)`) | 533 ms | 889 ms |

Cold AVR artifact: 26332 B, sha256 `26086483ebed90e7325f18da1336490d4845bb6748d42457972f44c10b747deb`, ELF magic `7f454c46`.
Cold RP2040 artifact: 2416316 B, sha256 `978b05dff5caf4d4866e5f5d137d2428ee760941255dde41c429d73758b2001d`.

`llvm-objcopy -O ihex` is dispatched via argv[0] as an optional step; the reference clang.wasm fails it
under WASI with the exact stderr `Function not implemented` (the same failure occurs under node:wasi
control in main `eval/wasi-host`). Its stderr is shown verbatim as a warning; the ELF is kept and no hex
is claimed.

## Assertions

| Result | Check | Detail |
|---|---|---|
| PASS | dev server /api/health with real pack routes | /home/danish1075/Pictures/wasm-compiler |
| PASS | reference clang.wasm hash | 7546c54c07c3… |
| PASS | honest provenance banner |  |
| PASS | big FQBN example loads 8-library sketch | 8 includes |
| PASS | AVR Uno big firmware built in browser | 26332 B · sha 26086483ebed… · 778 ms worker / 847 ms wall |
| PASS | exactly one clang.wasm fetch on cold build | 1 |
| PASS | nine real CI packs verified (core + 8 libs) | EEPROM, SPI, Wire, Servo, LiquidCrystal, Stepper, Adafruit BusIO, RTClib; 9 pack requests |
| PASS | compile + link steps ran via argv[0] dispatch | clang:0 314ms \| ld.lld:0 41ms \| js:0 2ms |
| PASS | unchanged big firmware = 0 compile steps | 778 ms worker / 258 ms wall |
| PASS | warm run issues no clang.wasm or pack requests | wasm=1 packs=9 |
| PASS | edit + Run recompiles big firmware | 155 ms worker / 273 ms wall · new sha 78d76b3b4298… |
| PASS | edit reuses cached clang.wasm and packs | wasm=1 packs=9 |
| PASS | big-firmware screenshot saved | /tmp/opencode/frontend-big.png |
| PASS | failed big build shows exact stderr and drops artifact | main.ino:15:15: error: expected expression \|    15 \| void nope() { @@@ } \|       \|               ^ \| 1 error generat |
| PASS | RP2040 Pico blink built from real pruned core pack | 2416316 B · sha 978b05dff5ca… · pruned pack 2355764 B · fallback=false · 2752 ms worker / 2983 ms wall |
| PASS | RP2040 uses cached module and fetches pruned pack + family layer (no full core pack) | wasm=1 packs=11 |
| PASS | RP2040 compile + link via plan argv | clang:0 471ms \| ld.lld:0 65ms \| js:0 1ms \| js:0 1ms |
| PASS | RP2040 warm run = 0 compile steps, 0 requests | 2752 ms worker / 396 ms wall |
| PASS | RP2040 edit + Run recompiles | 533 ms worker / 889 ms wall · new sha 961e238cab4a… |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **20/20 passed, 0 failed**. Screenshots: `/tmp/opencode/frontend-big.png` (AVR),
`/tmp/opencode/frontend-rp2040.png` (RP2040).
Console errors: 0; page errors: 0.
clang.wasm requests: 1 (1 cold, 0 warm/edit); pack requests: 11 (9 AVR + 2 RP2040 pruned delta/family layer, 0 on any warm/edit).

## Other families

- **RP2040 Pico — built in browser from its pruned pack.** The layered pruned pack
  (board delta 2,355,764 B on the 7,610,025 B family-pruned layer) loaded with no
  standalone full-core-pack request and no fallback; the blink ELF
  `978b05dff5caf4d4866e5f5d137d2428ee760941255dde41c429d73758b2001d` is the same artifact the
  full pack produced. The plan's own includes, defines, directObjects and libraries drove
  clang/lld. Core-only blink: the main lane has no RP2040 library packs, so no 6-library claim.
  No boot2/UF2 packaging, no engine run, no L2/ready.
- **STM32 F1 (Blue Pill) — RESOLVED by the STM32 lane and built in browser.**
  The earlier blocker (plan with no steps[] and absolute host includes) is gone in the regenerated
  pack (3,373,834 B, sha 8ed71215…, flagsHash 5509950b…). See STM32-BROWSER.md for the measured
  F1 canary ELF, cold/warm/edit timings, exact plan-steps argv and the honest objcopy warning.
  No engine run, L2 or ready claim.
