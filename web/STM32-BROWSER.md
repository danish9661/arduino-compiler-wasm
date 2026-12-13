# STM32F1 Blue Pill in the browser

Generated 2026-12-13T02:09:16.465Z · `node test-stm32-browser.mjs` · Chrome `/usr/bin/google-chrome` + playwright-core.

## Banner / provenance

**clang.wasm is the hash-pinned clang-v3 REFERENCE artifact (sha `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`), NOT our build.**
The core pack (3,373,789 B, sha `8ed7121555716d366c58aaf44d4ebe19044aa05d8814fb90438f0fc21e0a5422`) is real main-lane CI output, also not our build.
The C/C++ header overlay is a hash-pinned tar of the **pinned xpack-arm-none-eabi-gcc 14.2.1**
newlib + libstdc++ headers (assembled by `build-stm32-sysroot.mjs`; no header is authored or edited).
Three C++ wrappers (`cstdlib`, `cmath`, `bits/std_abs.h`) come from same-version ESP 14.2.0
libstdc++ because GCC 14.2.1's `#include_next` wrappers cannot resolve in the single system
directory this reference clang searches; clang's own builtins (`arm_acle.h`, `__stddef_*.h`) are
kept from clang's resource headers (`include.tgz`). All other headers are the STM32 pin.
This is a **compile/link result only**: **no engine run, no L2 verification, no family ready flag**.

Plan `steps[]` were used verbatim: `sketch:clang`, `link:ld.lld`, `objcopy:llvm-objcopy`;
tokens `{{IN}}/{{OUT}}/{{INCLUDES}}/{{DEFINES}}/{{OBJS}}/{{LIBS}}/{{LINK_SCRIPT}}` expanded from the
pack's own `plan.json`. No `-isystem`/`--gcc-toolchain` flag was added. The pack's path-clean
contract was enforced in the worker (absolute host paths refuse the build).

## Speed

| Run | Worker time | Wall time |
|---|---|---|
| cold (1 clang.wasm fetch + 1 pack + header overlay, compile + link) | 1861 ms | 2075 ms |
| warm (unchanged → 0 compile steps) | 1861 ms | 261 ms |
| edit (`BLINK_INTERVAL_MS` 250 → 260) | 535 ms | 681 ms |

Cold ELF: **159084 bytes**, sha256
`7170d24c1429dc6584c1098ae9f5cbb127fab1c98c4c08b1dd58d93ffd659647`, magic `7f454c46`.

`llvm-objcopy -O binary` is dispatched via argv[0] as the plan's third step. In the reference WASI
tool it fails with the exact stderr `llvm-objcopy: error: '/build/app.bin': Function not implemented`
(the same tool limitation is recorded in main `eval/wasi-host`). It is reported verbatim as a
warning; the ELF is kept and **no .bin is claimed**.

## Assertions

| Result | Check | Detail |
|---|---|---|
| PASS | health verifies reference toolchain + F1 pack | F1 sha 8ed712155571… |
| PASS | honest banner |  |
| PASS | F1 canary sketch loaded |  |
| PASS | STM32F1 ELF built in browser from real pack | 159084 B · sha 7170d24c1429… · 1861 ms worker / 2075 ms wall |
| PASS | one clang.wasm fetch, one F1 core pack (pruned-first), one sysroot on cold | wasm=1 pack=1 sysroot=1 |
| PASS | plan steps ran verbatim via argv[0] dispatch | sketch (plan.json):0 726ms \| link (plan.json):0 53ms \| js packager → f1.bin:0 0ms |
| PASS | no invented ABI flags (plan argv only) |  |
| PASS | wasm llvm-objcopy replaced by JS section-scoped binary writer | js packager → f1.bin · 12920 B sha 33c08b3c1ea8… |
| PASS | unchanged F1 firmware = 0 compile steps, 0 requests | 1861 ms worker / 261 ms wall |
| PASS | edit + Run recompiles with new ELF | 535 ms worker / 681 ms wall · sha 5fd401aa2b2f… |
| PASS | STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG: blink builds in browser | ok=true err= art=disco407.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI: blink builds in browser | ok=true err= art=f429zi.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE: blink builds in browser | ok=true err= art=blackpill-f401ce.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE: blink builds in browser | ok=true err= art=blackpill-f411ce.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX: blink builds in browser | ok=true err= art=generic-f407vetx.elf |
| PASS | screenshot saved | /tmp/opencode/frontend-stm32.png |
| PASS | failed build shows exact stderr and drops old artifact | In file included from <built-in>:479: \| <command line>:1:9: warning: '__INT32_TYPE__' macro redefined [-Wmacro-r |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **18/18 passed, 0 failed**. Screenshot: `/tmp/opencode/frontend-stm32.png`.
Console errors: 0; page errors: 0.
clang.wasm requests: 1; F1 pack requests: 1;
sysroot requests: 8 (all 1 on cold, 0 on warm/edit).
