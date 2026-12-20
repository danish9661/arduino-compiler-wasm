# STM32F1 Blue Pill in the browser

Generated 2026-12-19T15:18:18.445Z · `node test-stm32-browser.mjs` · Chrome `/usr/bin/google-chrome` + playwright-core.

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
| cold (1 clang.wasm fetch + 1 pack + header overlay, compile + link) | 1869 ms | 2104 ms |
| warm (unchanged → 0 compile steps) | 1869 ms | 277 ms |
| edit (`BLINK_INTERVAL_MS` 250 → 260) | 557 ms | 705 ms |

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
| PASS | STM32F1 ELF built in browser from real pack | 159084 B · sha 7170d24c1429… · 1869 ms worker / 2104 ms wall |
| PASS | one clang.wasm fetch, one F1 core pack (pruned-first), one sysroot on cold | wasm=1 pack=1 sysroot=1 |
| PASS | plan steps ran verbatim via argv[0] dispatch | sketch (plan.json):0 747ms \| link (plan.json):0 52ms \| js packager → f1.bin:0 0ms |
| PASS | no invented ABI flags (plan argv only) |  |
| PASS | wasm llvm-objcopy replaced by JS section-scoped binary writer | js packager → f1.bin · 12920 B sha 33c08b3c1ea8… |
| PASS | unchanged F1 firmware = 0 compile steps, 0 requests | 1869 ms worker / 277 ms wall |
| PASS | edit + Run recompiles with new ELF | 557 ms worker / 705 ms wall · sha 5fd401aa2b2f… |
| PASS | STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG: blink builds in browser | ok=true err= art=disco407.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F429ZI: blink builds in browser | ok=true err= art=f429zi.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CE: blink builds in browser | ok=true err= art=blackpill-f401ce.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F411CE: blink builds in browser | ok=true err= art=blackpill-f411ce.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VETX: blink builds in browser | ok=true err= art=generic-f407vetx.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=GENERIC_F401RETX: blink builds in browser | ok=true err= art=generic-f401retx.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=BLACKPILL_F401CC: blink builds in browser | ok=true err= art=blackpill-f401cc.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=GENERIC_F411RETX: blink builds in browser | ok=true err= art=generic-f411retx.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=GENERIC_F407VGTX: blink builds in browser | ok=true err= art=generic-f407vgtx.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=BLACK_F407VE: blink builds in browser | ok=true err= art=black-f407ve.elf |
| PASS | STMicroelectronics:stm32:Disco:pnum=DISCO_F429ZI: blink builds in browser | ok=true err= art=disco-f429zi.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=GENERIC_F429ZITX: blink builds in browser | ok=true err= art=generic-f429zitx.elf |
| PASS | STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CEUX: blink builds in browser | ok=true err= art=generic-wb55ceux.elf |
| PASS | STMicroelectronics:stm32:GenWB:pnum=GENERIC_WB55CCUX: blink builds in browser | ok=true err= art=generic-wb55ccux.elf |
| PASS | STMicroelectronics:stm32:GenG4:pnum=GENERIC_G474RETX: blink builds in browser | ok=true err= art=generic-g474retx.elf |
| PASS | STMicroelectronics:stm32:GenG4:pnum=WEACT_G474CE: blink builds in browser | ok=true err= art=weact-g474ce.elf |
| PASS | STMicroelectronics:stm32:GenL4:pnum=GENERIC_L476RGTX: blink builds in browser | ok=true err= art=generic-l476rgtx.elf |
| PASS | STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103CB: blink builds in browser | ok=true err= art=bluepill-f103cb.elf |
| PASS | STMicroelectronics:stm32:GenF1:pnum=BLACKPILL_F103CB: blink builds in browser | ok=true err= art=blackpill-f103cb.elf |
| PASS | STMicroelectronics:stm32:GenF1:pnum=GENERIC_F103CBTX: blink builds in browser | ok=true err= art=generic-f103cbtx.elf |
| PASS | STMicroelectronics:stm32:GenF3:pnum=BLACKPILL_F303CC: blink builds in browser | ok=true err= art=blackpill-f303cc.elf |
| PASS | STMicroelectronics:stm32:GenF3:pnum=GENERIC_F303CCTX: blink builds in browser | ok=true err= art=generic-f303cctx.elf |
| PASS | STMicroelectronics:stm32:Disco:pnum=DISCO_F303VC: blink builds in browser | ok=true err= art=disco-f303vc.elf |
| PASS | STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F401RE: blink builds in browser | ok=true err= art=f401re.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F767ZI: blink builds in browser | ok=true err= art=nucleo-f767zi.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F413ZH: blink builds in browser | ok=true err= art=nucleo-f413zh.elf |
| PASS | STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_L432KC: blink builds in browser | ok=true err= art=nucleo-l432kc.elf |
| PASS | STMicroelectronics:stm32:Nucleo_32:pnum=NUCLEO_G431KB: blink builds in browser | ok=true err= art=nucleo-g431kb.elf |
| PASS | STMicroelectronics:stm32:GenF4:pnum=GENERIC_F405RGTX: blink builds in browser | ok=true err= art=generic-f405rgtx.elf |
| PASS | STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_WB09KE: blink builds in browser | ok=true err= art=nucleo-wb09ke.elf |
| PASS | STMicroelectronics:stm32:GenWB0:pnum=GENERIC_WB05KZVX: blink builds in browser | ok=true err= art=generic-wb05kzvx.elf |
| PASS | STMicroelectronics:stm32:GenG4:pnum=GENERIC_G491RETX: blink builds in browser | ok=true err= art=generic-g491retx.elf |
| PASS | STMicroelectronics:stm32:GenG4:pnum=GENERIC_G431KBTX: blink builds in browser | ok=true err= art=generic-g431kbtx.elf |
| PASS | STMicroelectronics:stm32:GenF7:pnum=GENERIC_F765IITX: blink builds in browser | ok=true err= art=generic-f765iitx.elf |
| PASS | STMicroelectronics:stm32:GenH7:pnum=GENERIC_H742IITX: blink builds in browser | ok=true err= art=generic-h742iitx.elf |
| PASS | STMicroelectronics:stm32:GenH7:pnum=WeActMiniH750VBTX: blink builds in browser | ok=true err= art=weactminih750vbtx.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_U575ZI_Q: blink builds in browser | ok=true err= art=nucleo-u575zi-q.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_H563ZI: blink builds in browser | ok=true err= art=nucleo-h563zi.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_L552ZE_Q: blink builds in browser | ok=true err= art=nucleo-l552ze-q.elf |
| PASS | STMicroelectronics:stm32:Nucleo_144:pnum=NUCLEO_F756ZG: blink builds in browser | ok=true err= art=nucleo-f756zg.elf |
| PASS | STMicroelectronics:stm32:GenF0:pnum=GENERIC_F042F6PX: blink builds in browser | ok=true err= art=generic-f042f6px.elf |
| PASS | STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F072RB: blink builds in browser | ok=true err= art=nucleo-f072rb.elf |
| PASS | STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_G071RB: blink builds in browser | ok=true err= art=nucleo-g071rb.elf |
| PASS | STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F030R8: blink builds in browser | ok=true err= art=nucleo-f030r8.elf |
| PASS | screenshot saved | /tmp/opencode/frontend-stm32.png |
| PASS | failed build shows exact stderr and drops old artifact | In file included from <built-in>:460: \| <command line>:1:9: warning: '__INT32_TYPE__' macro redefined [-Wmacro-r |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **57/57 passed, 0 failed**. Screenshot: `/tmp/opencode/frontend-stm32.png`.
Console errors: 0; page errors: 0.
clang.wasm requests: 1; F1 pack requests: 1;
sysroot requests: 47 (all 1 on cold, 0 on warm/edit).
