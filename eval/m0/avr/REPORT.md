# M0 AVR seam proof — REPORT

**Verdict: L1 pass + progmem fix verified** — L1 build seam proven; L2 not claimed.

Family `avr`, FQBN `arduino:avr:uno`, core `arduino:avr@1.8.8`. All commands in [`run.sh`](run.sh); machine-readable evidence in [`report.json`](report.json).

## What worked

1. Real GCC core rebuilt with `-fno-lto` via `--build-property` only: reference `core.a` 347868 B (LTO IR), no-LTO `core.a` 485448 B (plain objects).
2. Sketch compiled by **clang version 21.1.8** with `-target avr -mmcu=atmega328p` from harvested flags; 0 errors. Object: 5388 B (sha256 `146a6852ceb38176b96e117c3646a16ae79f7d4d37473a6032fafbf22634f8a2`).
3. **LLD 23.1.1** linked the clang object with GCC `core.a` + GCC `libgcc/libc/libm/libatmega328p`; 0 strong unresolved symbols (the one weak `serialEvent()` is also present in the GCC reference); `llvm-objcopy -O ihex` produced a valid Intel hex. Needed: LLD-compatible copy of `avr5.xn` and debug-stripped pack copies.
4. Independent cross-check: the same clang object also links through **avr-gcc** with the no-LTO core; text sizes match LLD exactly (2688 B).

## Measured numbers

| Build | .text | .data | .bss | RAM | hex bytes | sha256 (first 16) |
|---|---:|---:|---:|---:|---:|---|
| blink_serial_F — reference LTO GCC | 2232 | 22 | 170 | 192 | 6367 | `e8ed81048630ac48` |
| blink_serial_F — no-LTO GCC | 2684 | 22 | 170 | 192 | 7635 | `66d5395053e569a6` |
| blink_serial_F — clang + lld23 | 2688 | 42 | 170 | 212 | 7696 | `c154e453d3a16367` |
| blink_serial_plain — reference LTO GCC | 2166 | 42 | 170 | 212 | 6236 | `360237e86eb8ceab` |
| blink_serial_plain — no-LTO GCC | 2618 | 42 | 170 | 212 | 7504 | `551f6a37e23d3f2a` |
| blink_serial_plain — clang + lld23 | 2642 | 42 | 170 | 212 | 7578 | `d10010e461e68aa6` |
| wide_progmem_string — reference LTO GCC | 4776 | 28 | 206 | 234 | 13534 | `6fd14a8e4b1ea600` |
| wide_progmem_string — no-LTO GCC | 5648 | 28 | 206 | 234 | 15980 | `28e0363815a61e1a` |
| wide_progmem_string — clang + lld23 | 5614 | 76 | 206 | 282 | 16021 | `816e2de83236fe3c` |

- **blink_serial_F** (candidate): vs no-LTO GCC text +4 B (0.15%), RAM +20 B (10.42%); hex bytes differ at 2490 addresses. vs LTO reference text 20.43% (expected: LTO removes dead code).
- **blink_serial_plain** (candidate): vs no-LTO GCC text +24 B (0.92%), RAM +0 B (0%); hex bytes differ at 2343 addresses. vs LTO reference text 21.98% (expected: LTO removes dead code).
- **wide_progmem_string** (UNFIXED candidate): vs no-LTO GCC text -34 B (-0.6%), RAM +48 B (20.51%) — **explicit call-out: this pre-fix RAM delta (20.51%) is beyond the ±10% L1 band; the transformed build below returns it to 0%**; hex bytes differ at 5417 addresses. vs LTO reference text 17.55% (expected: LTO removes dead code).

### B1 fix — transformed pack-local `avr/pgmspace.h`

Without the fix, clang ignores `__attribute__((progmem))` and puts the two `F()` literals in RAM (`.data` 42, RAM 212). The pack-local transformed copy in [`progmem-fix/`](progmem-fix/) maps `__ATTR_PROGMEM__` to `__attribute__((address_space(1)))` and makes `PSTR` return a generic pointer (explicit integer round-trip) so the unmodified Arduino `F()` cast still compiles. **No `-D` flags, no upstream header edits.**

| Canary | Stage | .data | RAM | F() literal addresses | hex bytes |
|---|---|---:|---:|---|---:|
| blink_serial_F | no-LTO GCC | 22 | 192 | flash (compiler) | 7635 |
| blink_serial_F | clang, before fix | 42 | 212 | 0x00800100, 0x0080010e (RAM) | 7696 |
| blink_serial_F | clang, after fix | 22 | 192 | 0x00000076, 0x00000068 | 7709 |
| blink_serial_plain | no-LTO GCC | 42 | 212 | flash (compiler) | 7504 |
| blink_serial_plain | clang, before fix | 42 | 212 | n/a | 7578 |
| blink_serial_plain | clang, after fix | 42 | 212 | n/a (no F() literals) | 7578 |
| wide_progmem_string | no-LTO GCC | 28 | 234 | flash (compiler) | 15980 |
| wide_progmem_string | clang, before fix | 76 | 282 | n/a | 16021 |
| wide_progmem_string | clang, after fix | 28 | 234 | 0x00000074, 0x00000068 | 16025 |

All canaries reach RAM parity with the no-LTO GCC build: **true**. Upstream avr/pgmspace.h sha256 unchanged: `5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45`. See progmem-fix/README.md and toolchain-notes.md.

## Wider AVR regression — `sprintf_P()` + static `PROGMEM` table + `String`

Canary: [`sketch-wide/`](sketch-wide/). Built with the transform and linked with LLD 23.1.1 (LLD 22.x also verified separately).

| Build | .text | .data | .bss | RAM | hex bytes |
|---|---:|---:|---:|---:|---:|
| no-LTO GCC | 5648 | 28 | 206 | 234 | 15980 |
| clang + transform + lld23 | 5664 | 28 | 206 | 234 | 16025 |

Deltas vs no-LTO GCC: text **+16 B (0.28%)**, data **0 B**, bss **0 B**, RAM **0 B (0%)**. **No delta beyond the existing ±10% L1 RAM band** (measured 0%): within band.

Flash-literal addresses after fix: 0x00000074, 0x00000068 (all below 0x8000, i.e. flash, not RAM).
LLD 22 cross-link of the same fixed object: **LLD 22.1.2 (/checkout/src/llvm-project/llvm 1cb4e3833c1919c2e6fb579a23ac0e2b22587b7e) (compatible with GNU linkers)**, .text 5664 B — matches the LLD 23 result (true).

## B2 fix — pack-local LLD linker script

[packs/avr-linker-script.mjs](../../packs/avr-linker-script.mjs) copies the harvested `avr5.xn` to `build/pack-script/avr5.xn` and rewrites only `KEEP(SORT(*)(.ctors/.dtors))` → `KEEP(*(...))`. Upstream sha `064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954` unchanged; transformed sha `e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422`. The wide canary links with **both** LLD versions using this script:

| lld | binary sha256 | wide .text | wide .data/.bss | wide hex sha256 |
|---|---|---:|---|---|
| LLD 22.1.2 (/checkout/src/llvm-project/llvm 1cb4e3833c1919c2e6fb579a23ac0e2b22587b7e) (compatible with GNU linkers) | `ea88b7aee7d7e11517e87384635785872b0c7d4edab15ba2e9be2c71eb359fdb` | 5664 | 28/206 | `04234961c5f7f8b2df3d377f10de8293a03f49d243acd45bb766f5574e145c40` |
| LLD 23.1.1 (/checkout/src/llvm-project/llvm 1b9c0d5ff9bbe7634aead059efe6b11a7eeba145) (compatible with GNU linkers) | `ce0c705ade118b0de51c877112f08b312341a0e4127c057b77302748c7ce424d` | 5664 | 28/206 | `04234961c5f7f8b2df3d377f10de8293a03f49d243acd45bb766f5574e145c40` |

**B2 status: fixed in pack-local script copy** — see packs/test-avr-linker-script.mjs.

## AVR core pack (immutable, verified)

Built by [`packs/build-cores-avr.mjs`](../../packs/build-cores-avr.mjs) with the canonical pack-format contract: `dist/packs/cores/avr/1.8.8/arduino-avr-uno/c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03/pack.tar.br`.

| Field | Value |
|---|---|
| pack bytes | 950205 (0.906 MiB) |
| sha256 | `c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224` |
| flagsHash | `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03` |
| files | 420 |
| `node packs/verify.mjs dist/packs` | PASS |

Measured cold-size impact: AVR pack **950,205 B** vs the rp2040 pack **14,679,678 B** — **6.47%** of the size (~15.4× smaller). At **20 Mbit/s** (= 2,500,000 B/s) that is **0.38 s** vs **5.872 s** of download, a **5.492 s** arithmetic difference. This is *byte arithmetic only* — **no browser timing claim**; plan §10's ≤12 s cold budget remains UNVERIFIED for AVR (no toolchain/engine here). Rebuilds are byte-identical (deterministic ar/USTAR/metadata).


## Board coverage (real packs, same canonical serializer)

| FQBN | bytes | sha256 | flagsHash | MCU / script | verify |
|---|---:|---|---|---|---|
| arduino:avr:leonardo | 968,415 | `68c53f0bceac9007db3c49ae3e41b78a1b441163bf764f1097e2774b36617eb3` | `5556439be5b84f94857f6704d230021112903aea80b952d995288f21f0bdb284` | atmega32u4 / avr5.xn | PASS |
| arduino:avr:mega:cpu=atmega2560 | 960,675 | `f09e455fc01c5535c51e12d0ec0f56c4f8fddf013e2fc99f7c85f676b074eceb` | `1f9bcfad6ab7c543a0926243b096e95e7530884d7dde172ecf13834564d47110` | atmega2560 / avr6.xn | PASS |
| arduino:avr:nano:cpu=atmega328old | 951,384 | `384ec62a3c9eb36e14a51bb917b312049a7a29aaa3436c4e9294463a5649be72` | `7ea73029e8b29ab6a38e3c0608f7a51585aad666e8c7c371c792ec30724510e8` | atmega328p / avr5.xn | PASS |
| arduino:avr:uno | 950,205 | `c4c2bd78accec627fb0082d5b1fc318448e7c33d0d5888e29b05492fa73ad224` | `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03` | atmega328p / avr5.xn | PASS |

`arduino:avr:attiny85` has **no pack**: `arduino-cli` returns `Invalid FQBN: board arduino:avr:attiny85 not found` (it is absent from this core's `boards.txt`; ATTinyCore is a separate package). The hook keeps a named stub with that exact error — no flags guessed. Leonardo is harvested as a real pack with its USB defines. All L2 gates for every board remain **UNVERIFIED**.

## Catalog / resolver contract

`dist/packs/catalog.json` (schema 1) lists **5** AVR libraries with core flagsHash `c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03`. Every row has `verified.avr:false`: L1 pack consumption was measured, but there is no L2 report, so no row is promoted. `packs/test-catalog.mjs` → **41/41 PASS** (pack sha256/bytes, flagsHash parity, no fake verification, named skip path). Client-side resolver contract is in `docs/avr-catalog.md`; no `src/compile` file was edited by this lane.
Resolver prototype `packs/library-resolve.mjs` → **14/14 PASS** (dependency BFS with cycle detection, arch filter, sha256/bytes/flagsHash checks, named errors for GitHub/zip tiers). GitHub-SHA and zip tiers remain named stubs in docs/avr-library-tiers.md.

## Golden vectors (reference identity, not L2)

`eval/golden/avr/<board>/<sketch>/{sha256.json,sizes.json}` holds **9** vectors from real `arduino-cli` reference builds (4 boards + 5 library canaries). `packs/test-golden-avr.mjs` → **146/146 PASS**. No binary is copied into `eval/golden/`; `serial.txt`/`telemetry.json` are absent with `status:"pending"`. Golden hashes identify reference firmware (L1 identity) and are **not L2 evidence**; see docs/avr-golden.md.

## Evidence checker (not an engine)

packs/avr-evidence-check.mjs validates fixture evidence presence, transcript normalization and canonical needle vocabulary; it refuses pass/fail when serial.txt/telemetry.json are missing and rejects invented needle names. packs/test-avr-evidence-check.mjs → **10/10 PASS**, 8th aggregate suite. **No L2 verdict is produced**; all fixture and board L2 cells remain UNVERIFIED and ready stays false.

## Multi-file sketch (tab merge + prototypes)

`packs/preprocess-avr.mjs` merged multifile.ino + helpers.ino and generated 1 prototype(s). Against arduino-cli's generated sketch, clang-compiled symbols matched exactly (shapeMatch=true, missing=0, extra=0); normalized line overlap 20/20 (not byte equality by design). Candidate L1: `pass`, .text 1.48%, RAM 0%, 0 strong unresolved. No L2.

## Big firmware

`eval/m0/avr/bigfirmware/bigfirmware.ino` (167 lines, 64 dispatched functions + 128-byte PROGMEM table + sprintf_P + String + float + Serial) on `arduino:avr:uno`: no-LTO GCC .text 9446 B vs clang+pack 10040 B (6.29%), RAM 234 -> 234 (0%), flash 10068/32256 B. L1: `pass`. Hex sha256 GCC `37777fab822b82d0a7a37e9deaae4f89ceaa4c966f414e773bd072af13b46337`, clang `d85349e6ec6e6193b7561084ee262aa91763519b3e54d3e8bfbc4dcb5f4aad92`. No L2.

## Local library store

`packs/library-store.mjs` (key `name@version@family@flagsHash`) prewarms 5 catalog packs, verifies immutably, and is used by the resolver as catalog-first/store-second. `packs/test-library-store.mjs` → **14/14 PASS** (tamper detection, fallback, named errors). No runtime server; `verified.avr` stays false.

## Release gate

`packs/avr-release-gate.mjs` audits agent.md §1 and plan §9/§14: verdict **blocked**, `ready:false` always. `packs/test-avr-release-gate.mjs` → **9/9 PASS**, including a forged `ready=true` that exits non-zero. No L2 report, no ready flag; see docs/avr-release-gate.md.

## `-fpermissive` / clang library enumeration (5 bundled libraries)

Each library's real `compile_commands.json` was translated per §7 with **`-w` removed**, then every TU was compiled by clang 21.1.8 twice: with harvested headers and with the pack-local `pgmspace.h` transform. See docs/avr-fpermissive.md for exact diagnostics.

| Library | TUs | harvested affected / errors / warnings | with pack transform affected / errors / warnings |
|---|---:|---|---|
| EEPROM | 1 | 1 / 0 / 6 | 0 / 0 / 0 |
| HID | 2 | 2 / 0 / 12 | 0 / 0 / 0 |
| SoftwareSerial | 2 | 2 / 0 / 15 | 1 / 0 / 3 |
| SPI | 2 | 2 / 0 / 12 | 0 / 0 / 0 |
| Wire | 3 | 2 / 0 / 13 | 1 / 0 / 1 |
| **total** | **10** | **9 / 0 / 58** | **2 / 0 / 4** |

**0 files affected by dropping `-fpermissive`, 0 errors.** With the pack transform only 4 harmless `unknown attribute 'externally_visible'` warnings remain (SoftwareSerial.cpp ×3, Wire/twi.c ×1). This is an L1 enumeration only; L2 for these libraries is **UNVERIFIED**.

## Corpus fixture / L2 pending

Added [`eval/corpus/avr/f-string/sketch.ino`](../../corpus/avr/f-string/sketch.ino) with fixture [`fixture.json`](../../corpus/avr/f-string/fixture.json). Needles: **none — the canonical AVR vocabulary defines none for this custom canary; status pending**. `expectedSerial` values are future comparison targets, **not** invented needle names. Fixture only — no engine here, so **no serial trace, no verdict**. All fixtures use the canonical vocabulary in `eval/fixtures/needles.json` (copied verbatim from the main lane).

| Corpus fixture | status | needles | reason (short) |
|---|---|---|---|
| adc | pending | none | The only ADC needle in the canonical vocabulary is F1ADC_VAL:, which belongs to stm32 F1 (eval/fixtures/needles. |
| f-string | pending | none | This is a custom AVR canary, not one of the plan §9. |
| floating-point | pending | none | plan §9. |
| i2c-ssd1306 | pending | none | No AVR needle for this sketch in the canonical vocabulary (eval/fixtures/needles. |
| max7219-spi | pending | none | plan §9. |
| pwm-led | pending | none | The only PWM needle in the canonical vocabulary is PICO_PIO_TICK, an rp2040 token (eval/fixtures/needles. |
| string-heap | pending | none | plan §9. |

No L2 verdict is produced by any fixture; browser pack consumption and all L2 gates remain UNVERIFIED.

## Blockers (exact evidence)

### B1 — clang ignores AVR __attribute__((progmem)) — RESOLVED

Arduino F() depends on PROGMEM -> __attribute__((progmem)). clang 21 warns "unknown attribute 'progmem' ignored"; the literals land in .rodata/.data (RAM) instead of .progmem.data (flash): .data 42 vs 22 and _ZZ5setupE3__c at 0x00800100 in the unfixed F() candidate vs 0x0000006e in the GCC build.

**Resolution:** eval/m0/avr/progmem-fix/: transformed COPY of avr/pgmspace.h maps __ATTR_PROGMEM__ to __attribute__((address_space(1))) (clang's __flash mechanism) and PSTR returns a generic pointer via an explicit integer round-trip so the unmodified F() reinterpret_cast compiles. No -D flags, no upstream header edits. After fix: .data 22, RAM 192, literals at 0x0068/0x0076 (flash).

### B2 — ld.lld (19, 22 and 23) rejects GNU KEEP(SORT(*)(...)) in avr5.xn — RESOLVED

Exact: ld.lld: error: avr5.xn:118: ) expected, but got ( >>> KEEP(SORT(*)(.ctors)) ; same at line 119 for .dtors.

**Resolution:** packs/avr-linker-script.mjs produces a NEW pack-local copy build/pack-script/avr5.xn (sha e01cb19c461f5969caee3dcf3cf69417731e92c09eacdaa0ed29f2311e7cd422) by translating the two KEEP(SORT(*)(...)) lines. Upstream avr5.xn sha 064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954 unchanged. Both lld 22.1.2 and 23.1.1 link the wide canary with identical .text.

### B3 — LLD 19 has a broken AVR R_AVR_7_PCREL range check; all lld reject debug relocations

With adapted script, lld 19 reports "relocation R_AVR_7_PCREL out of range: 66 is not in [-64, 63]" (Print.cpp.o) and 86 (wiring.c.o, __vector_16). The 7-bit branch range is in instruction words: [-128, 126]; fixed upstream by llvm commit 5ae8567 (PR #92695). Unstripped GCC objects additionally hit "unknown relocation (31)/(32)" = R_AVR_DIFF16/R_AVR_DIFF32 in .debug_* even with lld 23.

**Needed:** lld >= 22 with the upstream AVR range-check fix (22.1.2, 22.1.8 and 23.1.1 all tested PASS) plus -g0 / --strip-debug on packed objects. See toolchain-notes.md.

```
ld.lld: error: /home/danish1075/Pictures/wasm-compiler/eval/m0/avr/build/link/avr5.xn:118: ) expected, but got (
>>>     KEEP(SORT(*)(.ctors))
>>>                 ^
ld.lld: warning: cannot find entry symbol _start; not setting start address
ld.lld: error: /home/danish1075/Pictures/wasm-compiler/eval/m0/avr/build/strip/core-stripped.a(Print.cpp.o):(function Print::printNumber(unsigned long, unsigned char): .text._ZN5Print11printNumberEmh+0x50): relocation R_AVR_7_PCREL out of range: 66 is not in [-64, 63]; references section '.text._ZN5Print11printNumberEmh'
ld.lld: error: /home/danish1075/Pictures/wasm-compiler/eval/m0/avr/build/strip/core-stripped.a(wiring.c.o):(function __vector_16: .text.__vector_16+0x30): relocation R_AVR_7_PCREL out of range: 86 is not in [-64, 63]; references section '.text.__vector_16'
lld19 adapted exit=1
/home/danish1075/Pictures/wasm-compiler/eval/m0/avr/build/probe/progmem.c:1:31: warning: unknown attribute 'progmem' ignored [-Wunknown-attributes]
    1 | const char x[] __attribute__((progmem)) = "abc";
      |                               ^~~~~~~
1 warning generated.
clang progmem exit=0
```

## Flags

Harvested from `compile_commands.json` (26 entries). Dropped per §7: `-fpermissive`, `-flto`, `-fno-fat-lto-objects`, `-fuse-linker-plugin` (also removed `-flto` from `compiler.c.elf.flags`); renamed `-Wno-error=narrowing` → `-Wno-narrowing`; added `-target avr` and the avr-gcc builtin `-isystem` dirs. No other flag changed; no flag was added to fix a failure.

## Rollback / next step

AVR `ready` stays false (no engine, so no L2). B1 is resolved by the pack-local header transform and B2 by the pack-local LLD script copy. Remaining: (a) require lld ≥ 22 with the AVR range-check fix plus stripped pack objects (B3, see toolchain-notes.md — the planned Espressif 22.1.4 Xtensa fork is a likely single-artifact solution); (b) publish both pack-local transforms in the core pack; (c) run §9 L2 on the engine with the f-string needles.
