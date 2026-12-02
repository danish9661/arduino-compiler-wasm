# STM32 multi-file sketches and big firmware (M0 maintenance)

All commands run from `/tmp/opencode/wasm-m0/stm32`. Nothing here is wired into
`src/compile/`, no `clang.wasm` was built here, and **no L2 execution** was
measured. This is native clang + ld.lld evidence only.

## 1. Multi-tab `.ino` preprocessing

### Fixture layout

```
eval/m0/stm32/multifile/sketch/
  sketch.ino   # main tab: includes helper.h, calls functions from later tabs
  alpha.ino    # alphabetically first extra tab; defines computeValue()
  zeta.ino     # defines offsetValue and helperFunction()
  helper.h     # declares helperCppValue()
  helper.cpp   # normal user source compiled separately by arduino-cli
```

### Commands

```sh
# ORACLE: real arduino-cli build (generates sketch.ino.cpp + its .o)
/home/danish1075/bin/arduino-cli compile \
  --fqbn 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE' \
  --build-path eval/m0/stm32/multifile/build/reference \
  --verbose eval/m0/stm32/multifile/sketch

# our preprocessor + clang compile + symbol comparison
node eval/m0/stm32/multifile/verify.mjs
```

`verify.mjs` runs `packs/preprocess-ino.mjs`, compiles the generated `.cpp` with
clang using flags harvested from the oracle's `compile_commands.json`, compiles
`helper.cpp` with clang too, and compares `arm-none-eabi-nm` symbol sets against
the oracle objects.

### Result (`eval/m0/stm32/multifile/multifile.json`)

- Arduino-cli generated prototypes for all five tab-defined functions:
  `setup`, `loop`, `computeValue`, `helperFunction` (plus `offsetValue` is a
  global and needs an explicit `extern` in `alpha.ino` — normal C++ rule).
- Our generated source is **not byte-identical** to the oracle
  (`byteIdentical: false`), because the oracle uses absolute `#line` paths and
  inserts prototypes after the first tab's leading content while ours uses
  basenames and inserts immediately after `#include <Arduino.h>`.
- **Symbols match exactly**: defined and undefined sets of
  `sketch.ino.cpp.o` are identical to the GCC-built oracle object;
  `helper.cpp` symbols also match. Verdict: `symbolComparison.pass: true`.

### Prototype-pass limitations (prototype, not production)

The pass handles top-level C-style function definitions and skips templates,
class members, control keywords, and functions already declared in any tab.
It does **not** yet handle: default arguments moved to prototypes,
`#if`-guarded functions (the prototype must inherit the guard), multi-line
signatures, trailing-return types, lambdas, function-pointer returns, or
`constexpr`/`auto` return deduction. Those are M1 work in the real frontend.
`.cpp`/`.h` files are not joined — arduino-cli compiles them separately, and
our fixture does the same.

## 2. Big firmware

`eval/m0/stm32/bigfirmware/sketch/sketch.ino` is 1,195 lines / 22 KB: 120
numbered functions, a 256-entry `uint32_t` const table, a 64-entry `float`
table, `String`, float/serial output and `delay`. It fits F411 flash (3 %
reported by arduino-cli).

```sh
node eval/m0/stm32/bigfirmware/run.mjs
```

The runner: builds the reference with arduino-cli (verbose, giving the exact
link line), compiles only the sketch with clang using harvested flags, and
links with `ld.lld` directly against the real GCC-built core objects plus
newlib-nano/libgcc. Result: `eval/m0/stm32/bigfirmware/bigfirmware.json`.

| Metric | Reference GCC | Candidate clang/lld | Δ % |
|---|---:|---:|---:|
| `.text` | 15,172 | 15,388 | +1.4237 |
| `.data` | 128 | 128 | 0 |
| `.bss` | 1,036 | 1,036 | 0 |
| `.rodata` | 2,476 | 2,476 | 0 |
| `.init_array` | 16 | 16 | 0 |

- Unresolved (hard) symbols: **0** in both.
- ELF valid, ARM, hard-float ABI; 187 unmodified GCC-built objects on the link line.
- sha256 reference `702dd2ad37726ba6f953f7ab1abbd6659bbc518a84a9a7e296345f8dd7b7a266`;
  candidate `d3ecb134b462d660d5c6511fe234306e38f8cd3c8b91f6dfb70737fdb0b7868b`.
- Verdict: **L1-build pass** (`level: L1`, `l2Claim: false`).

## 3. What is NOT proved

- No `clang.wasm`/WASI browser path is used or wired: `src/compile/` contains
  prototypes only, and the real frontend repo is absent from this worktree.
- No engine execution, serial transcript or telemetry: **L2 is not claimed**.
  An L1 build delta does not make a family `ready`.
- CI 9/9 acceptance for our own `clang-v1` artifact is still pending;
  locally `--check` remains `0/9` because no `clang.wasm` was built here.
