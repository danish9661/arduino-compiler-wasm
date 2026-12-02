# GCC→clang integer-ABI translation (VERIFIED-LOCAL, not an L1 claim)

This records the concrete R8 ABI drift found in the C3 mixed-toolchain link and the fix that
was **measured locally**. It does not claim a successful link or L2.

## 1. Source of truth: pinned GCC's predefined macros

Taken from the **pinned** `riscv32-esp-elf-gcc` (Espressif toolchain 2601 / GCC 14.2.0), not
invented:

```bash
/home/danish1075/.arduino15/packages/esp32/tools/esp-rv32/2601/bin/riscv32-esp-elf-gcc \
  -dM -E -x c /dev/null | grep -E '__(U?INT32_TYPE__)'
#define __INT32_TYPE__ long int
#define __UINT32_TYPE__ long unsigned int
```

System clang 21 with the generic target reports:

```text
clang -target riscv32-unknown-elf -dM -E -x c /dev/null
#define __INT32_TYPE__ int
#define __UINT32_TYPE__ unsigned int
```

`stdint.h` in the GCC sysroot typedefs `uint32_t` from `__UINT32_TYPE__`. So a core object built
by GCC mangles the second parameter of `HardwareSerial::begin(unsigned long, uint32_t, …)` as
`m` (`unsigned long`), while a sketch compiled by generic clang mangles it as `j`
(`unsigned int`).

## 2. Sanctioned translation

For a sketch compiled by clang against this GCC-built core, the ABI-affecting builtin macros
**must** be taken from `gcc -dM -E` of the pinned toolchain and passed to clang:

```text
-D__INT32_TYPE__=long int
-D__UINT32_TYPE__=long unsigned int
```

These are compiler-builtin overrides (not source edits and not invented flags). They belong in
`plan.json`'s ABI-affecting defines, harvested with the rest of the flag set, and any pack built
with them must get a new `flagsHash` (the current measured pack hash
`05fc37d818fdfbedcd4ddd581dcfa240e7550fa55e7c91c566da772be554356a` predates them; the new
canonical plan hash is `cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2`,
computed by `packs/esp32-plan.mjs` over harvested flags + GCC-derived defines).

Preferred production form: use the Espressif fork's `riscv32-esp-elf` target so these builtins
come from the target definition itself. If a generic `riscv32-unknown-elf` target is used, the
two `-D` overrides are mandatory. Never patch `Arduino.h`/`HardwareSerial.h` or rename a symbol
to paper over the mismatch.

Do **not** extend this rule blindly to classic ESP32 Xtensa: harvest the Xtensa GCC's own
`-dM -E` values and verify per family, the same way.

## 3. Measured effect

`packs/esp32-abi-test.mjs` performs the whole experiment:

```bash
cd /tmp/opencode/wasm-m0/esp32
node packs/esp32-abi-test.mjs
```

| Object | `HardwareSerial::begin` mangled symbol |
|---|---|
| clang baseline (`sketch-c3.o`) | `U _ZN14HardwareSerial5beginEmjaabmh` |
| clang + GCC macros (`sketch-c3-int32.o`) | `U _ZN14HardwareSerial5beginEmmaabmh` |
| GCC core (`build/c3/core/core.a`) | `T _ZN14HardwareSerial5beginEmmaabmh` |

Rerunning the exact 763-token reference-order link (`SKETCH_OBJ=toolchain-probes/sketch-c3-int32.o`,
`LINK_LOG=c3-reference-order-int32.log`) changes the result from **8 unique errors** to **7**:

- `ld.lld: error: undefined symbol: HardwareSerial::begin(unsigned long, unsigned int, …)`
  → **GONE**.
- The seven layout/ASSERT errors remain (see `docs/esp32-link-recipe.md`).

Logs: `eval/m0/esp32/toolchain-probes/clang-c3-int32.log`,
`eval/m0/esp32/link-lld/c3-reference-order-int32.{argv.json,log}`.

## 4. Status

- INT32 macro hypothesis: **VERIFIED-LOCAL** (symbol match + unresolved disappears).
- Full link / L1 / L2: **NOT VERIFIED** — the seven semantic layout errors still block the link,
  and no engine is available. Do not claim an in-browser ESP32 compile from this result.
