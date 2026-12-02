# AVR PROGMEM pack-local transform (`packs/avr-progmemo.mjs`)

Sanctioned in plan §7 as a **pack-local transform** (not an upstream source edit and not a
hand-added compiler flag). It lets a sketch compiled by clang use Arduino AVR `F()` /
`PROGMEM` with the same RAM placement as the real GCC-built core.

## Why it exists

- `arduino:avr@1.8.8` ships avr-libc `avr/pgmspace.h` where
  `#define __ATTR_PROGMEM__ __attribute__((__progmem__))` (line 98) and
  `#define PSTR(s) ({static const char __c[] PROGMEM = (s); &__c[0];})` (line 408).
- Arduino core `WString.h:38` defines `F(s)` as
  `reinterpret_cast<const __FlashStringHelper *>(PSTR(s))`.
- clang 21 has **no** `progmem` attribute: `warning: unknown attribute 'progmem' ignored`,
  so `__c` lands in `.rodata`/`.data` (RAM) instead of `.progmem.data` (flash). Measured on
  the canary: `.data` 42 / RAM 212 instead of GCC's `.data` 22 / RAM 192, with the literals
  at `0x00800100` instead of `0x0068` — an L2 failure waiting to happen.
- clang's supported mechanism is address space 1 (`__flash` →
  `__attribute__((address_space(1)))`; LLVM D96853, issue #55921). But clang forbids
  `reinterpret_cast` from an addrspace(1) pointer to a generic pointer (LLVM issue #60982),
  so changing `PROGMEM` alone breaks the unmodified Arduino `F()` macro.

## Algorithm (two mechanical edits, idempotent)

Input: a **harvested include tree** directory (normally
`~/.arduino15/packages/arduino/tools/avr-gcc/<ver>/avr/include`), output: a separate
directory belonging to the pack. Only `avr/pgmspace.h` is read and copied.

| # | From | To |
|---|---|---|
| 1 | `#define __ATTR_PROGMEM__ __attribute__((__progmem__))` | `#define __ATTR_PROGMEM__ __attribute__((address_space(1)))` |
| 2 | `# define PSTR(s) (__extension__({static const char __c[] PROGMEM = (s); &__c[0];}))` | `# define PSTR(s) (__extension__({static const char __c[] PROGMEM = (s); (const char *)(unsigned long)&__c[0];}))` |

Edit 1 makes clang emit `.progmem.data` (flash). Edit 2 restores **GCC's pointer type**:
a generic `const char *` pointing at the same 16-bit flash address. On AVR the explicit
integer round-trip preserves the bit pattern; `Print::print(const __FlashStringHelper*)`
and `sprintf_P()` still read it with LPM. The doxygen-only `PSTR` definition is untouched.

Idempotence rule: each rule requires exactly one old-form *or* one new-form occurrence.
Old → new is applied; new-only is recorded as `alreadyApplied` and the file is not
rewritten. Anything else throws (no guessing). Applying the tool to its own output yields
byte-identical bytes.

## Safety / provenance

- The tool refuses any output path inside `~/.arduino15`, any in-place transform
  (`out ⊆ src`), and any output that is an ancestor of the source. Upstream is read-only.
- A manifest records `sha256.before`, `sha256.after`, applied rule ids, expected pinned sha
  (option `--expect-sha256`), and `upstreamWriteAttempted: false`.
- Pinned upstream `avr/pgmspace.h` sha256:
  `5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45`.
- Verified transformed sha256:
  `d3308d89895f616571188180f59ca6c539dc05b85221d7510c2c7b23a7b5d9c6`.
- Upstream sha was measured before and after every run and did not change.

## Usage

```bash
node packs/avr-progmemo.mjs \
  --src $HOME/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7/avr/include \
  --out build/progmem-fix --rel avr/pgmspace.h \
  --manifest build/progmem-fix/manifest.json \
  --expect-sha256 5e8af74a13ecaf167738a51d5c1179d523d35057fc13d4ac0114e07f41c50f45
```

The clang sketch compile puts `-isystem build/progmem-fix` **before** the avr-gcc system
`-isystem` dirs (include order is part of the ABI contract). `eval/m0/avr/run.sh` calls this
module; no copy of the transform logic is kept in the shell script.

## Verification

```bash
node packs/test-avr-progmemo.mjs
```

Checks: pinned sha; first pass applies exactly two rules; second pass is a byte-identical
no-op; transformed bytes match the verified prototype; refusal to write upstream or in
place; upstream sha unchanged; canary rebuild via `run.sh`; every canary's fixed build has
RAM parity with the no-LTO GCC build and no strong undefined symbols; verdict string.

Measured canary results (all three canaries in `eval/m0/avr/`):
- F() canary: `.data` 42 → **22**, RAM 212 → **192** (GCC baseline 192), literals
  `0x00800100` → **`0x0068`/`0x0076`** (flash).
- Plain-string control: RAM 212 = GCC 212 (unchanged by the transform).
- Wider regression (`sprintf_P` + static `PROGMEM` table + `String`): GCC RAM 234,
  clang+transform+LLD RAM **234**, `.text` +16 B (+0.28%) — within the ±10% L1 RAM band.
  The *unfixed* version of that sketch was +48 B RAM (+20.51%, out of band), which is the
  regression the transform removes.

## Limits

- This is a **placement** fix, not an L2 proof: no engine in this lane, no serial trace.
- clang does not implement `-fdata-sections` for addrspace(1) globals (LLVM D78212): all
  `F()` literals share one `.progmem.data` section. Fine for a canary; watch it for large
  sketch tables.
- Any other avr-libc header using `__progmem__` directly (rather than through `PROGMEM`)
  is not covered by this transform; the wider regression sketch exercises `sprintf_P` and a
  static `PROGMEM` table to bound that risk.
