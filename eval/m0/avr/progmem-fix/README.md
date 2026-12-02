# B1 — fixing AVR `F()` / `PROGMEM` under clang (pack-local header transform)

## Evidence gathered

Local headers (`arduino:avr@1.8.8` + its pinned avr-gcc 7.3.0 toolchain):

- `avr/include/avr/pgmspace.h:98` — `#define __ATTR_PROGMEM__ __attribute__((__progmem__))`
- `avr/include/avr/pgmspace.h:113` — `#define PROGMEM __ATTR_PROGMEM__`
- `avr/include/avr/pgmspace.h:408` — `#define PSTR(s) (__extension__({static const char __c[] PROGMEM = (s); &__c[0];}))`
- `cores/arduino/WString.h:38` — `#define F(string_literal) (reinterpret_cast<const __FlashStringHelper *>(PSTR(string_literal)))`

clang 21 does **not** implement the GCC-only `progmem` attribute:
`build/probe/progmem.log` → `warning: unknown attribute 'progmem' ignored [-Wunknown-attributes]`,
so `static const char __c[] PROGMEM` lands in `.rodata` (and in the final ELF, `.data` / RAM).

Web cross-check:
- LLVM revision D96853 adds `__flash` to AVR clang as `__attribute__((address_space(1)))`,
  explicitly to put variables in `.section .progmem.data` like avr-gcc.
- LLVM issue #55921 ("Implement `progmem` attribute available in `avr-gcc`") confirms clang has no `progmem` attribute; address space 1 is the supported mechanism.
- LLVM issue #60982 confirms `reinterpret_cast` from an address-space-1 pointer to a generic pointer is rejected — this is why changing *only* `PROGMEM` is not enough.
- D78212 confirms addrspace(1) globals are placed in `.progmem.data` but -fdata-sections is not respected for them.

## The honest option chosen

A **pack-local transformed copy** of the harvested `avr/pgmspace.h`, placed *before* the
toolchain system include dirs for the clang sketch compile only. Two edits, both mechanical:

1. `__ATTR_PROGMEM__`: `__attribute__((__progmem__))` → `__attribute__((address_space(1)))`
   (this is exactly what clang's built-in `__flash` macro expands to; it puts the literal in flash).
2. `PSTR`: return `(const char *)(unsigned long)&__c[0]` instead of `&__c[0]`.
   This restores **GCC's pointer type** (generic `char *`) so the unmodified Arduino `F()`
   macro's `reinterpret_cast` still compiles. The runtime bit pattern is unchanged: on AVR a
   pointer is 16 bits, so the explicit integer round-trip preserves the flash address.
   Without this edit, compile fails with
   `reinterpret_cast from 'const __attribute__((address_space(1))) char *' to 'const __FlashStringHelper *' is not allowed`.

No `-D` / `-include` / other hand-added clang flag is used; no upstream header is edited.
This is the same category of translation already used for the GCC linker script (§7-style
pack transformation), not a source fork.

## Exact commands

```bash
GCCH=/home/danish1075/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7
CORE=/home/danish1075/.arduino15/packages/arduino/hardware/avr/1.8.8
mkdir -p eval/m0/avr/progmem-fix/include/avr
cp $GCCH/avr/include/avr/pgmspace.h eval/m0/avr/progmem-fix/include/avr/pgmspace.h
sed -i 's/#define __ATTR_PROGMEM__ __attribute__((__progmem__))/#define __ATTR_PROGMEM__ __attribute__((address_space(1)))/' \
  eval/m0/avr/progmem-fix/include/avr/pgmspace.h
# plus the PSTR generic-pointer round-trip shown in the diff below

/usr/bin/clang++ -target avr -mmcu=atmega328p -c -Os -w -std=gnu++11 \
  -fno-exceptions -ffunction-sections -fdata-sections -fno-threadsafe-statics -Wno-narrowing \
  -DF_CPU=16000000L -DARDUINO=10607 -DARDUINO_AVR_UNO -DARDUINO_ARCH_AVR \
  -I$CORE/cores/arduino -I$CORE/variants/standard \
  -isystem eval/m0/avr/progmem-fix/include \
  -isystem $GCCH/lib/gcc/avr/7.3.0/include \
  -isystem $GCCH/lib/gcc/avr/7.3.0/include-fixed \
  -isystem $GCCH/avr/include \
  eval/m0/avr/build/sketch/nolto/sketch/sketch.ino.cpp -o /tmp/pmfix-test.o
# object now has .progmem.data (0x14 = 20 bytes), no .rodata literal sections

ld.lld23 -T build/link/avr5-lld.xn --gc-sections -Tdata 0x800100 \
  build/link/crtatmega328p.o /tmp/pmfix-test.o build/strip/core-stripped.a \
  -Lbuild/strip --start-group -lgcc -lm -lc -latmega328p --end-group \
  -o progmem-fix/build/app.elf
llvm-objcopy -O ihex progmem-fix/build/app.elf progmem-fix/build/app.hex
```

## Before / after (F() canary)

| Build | .text | .data | .bss | RAM | F() literal addresses | hex bytes |
|---|---:|---:|---:|---:|---|---:|
| no-LTO GCC baseline | 2684 | 22 | 170 | **192** | `0x0068`, `0x006e` (flash) | 7635 |
| clang, untransformed header (before) | 2688 | 42 | 170 | **212** | `0x00800100`, `0x0080010e` (RAM) | 7696 |
| clang, transformed header copy (after) | 2708 | 22 | 170 | **192** | `0x0068`, `0x0076` (flash) | 7709 |

After-fix hex sha256: `c28db9c957de113a52bc1b76c641a072cc1b37b49ad1f1610ed79ecfb4fb7809`.
No strong unresolved symbols.

## Integrity

- Upstream `avr/include/avr/pgmspace.h` sha256 **before and after**:
  `5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45` — **untouched**.
- Transformed pack copy sha256: `d3308d89895f616571188180f59ca6c539dc05b85221d7510c2c7b23a7b5d9c6`.
- Diff against upstream: exactly two lines (`__ATTR_PROGMEM__` and `PSTR`).
- Line 405's doxygen-only `PSTR` definition is deliberately left alone (never compiled).

## Caveat

This fixes *placement* (L1 correctness). It does not turn on L2: there is no engine in this
worktree, and the final artifact still requires the LLD-compatible linker-script copy and
lld ≥ 23 (see `toolchain-notes.md`). clang also does not implement `-fdata-sections` for
addrspace(1) globals (D78212), so all `F()` literals share one `.progmem.data` section —
harmless at 20 bytes, but relevant for larger sketches.
