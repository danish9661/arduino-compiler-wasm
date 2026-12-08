# Browser test — FQBN firmware UI

Generated 2026-12-08T14:26:17.214Z · `node web/test-browser.mjs` · Chrome `/usr/bin/google-chrome` via playwright-core.

## Provenance

The toolchain is the **hash-pinned clang-v3 reference** (`clang.wasm` sha `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`), **NOT our build**.
Compile artifacts only: **no L2 verification, no board/family ready claim**. The only public compile path is FQBN selection + board options.

## Timings

| Run | Worker time | Wall time |
|---|---|---|
| cold (Uno big firmware) | 3138 ms worker / 3293 ms wall |
| warm (unchanged source → 0 compiles) | 3138 ms worker / 190 ms wall |
| edit (new source → recompile) | 700 ms worker / 1057 ms wall |

## Artifacts

| Run | ELF |
|---|---|
| cold | 26332 B · `26086483ebed90e7325f18da1336490d4845bb6748d42457972f44c10b747deb` |
| edit | 26332 B · `78d76b3b42985668a20f7444bce9da6486806137dac5c215dd11b32388971a21` |

## Assertions

| Result | Check | Detail |
|---|---|---|
| PASS | dev server /api/health | clang-v3 reference files verified: clang.wasm, include.tgz |
| PASS | server serves the pinned reference hash | 7546c54c07c3… |
| PASS | health lists exactly clang.wasm + include.tgz (no bundle.json) | clang.wasm, include.tgz |
| PASS | UI loads with honest provenance banner | reference clang.wasm; no L2 / no ready |
| PASS | editor, FQBN/example selects, full Run and progress present |  |
| PASS | legacy Build mode / Target triple controls removed | no legacy controls in DOM |
| PASS | FQBN dropdown lists all 15 verified boards | 15 options |
| PASS | Uno example sketch loaded from real eval/m0 canary | AVR big-firmware demo |
| PASS | AVR Run produces ELF bytes | 26332 B, sha 26086483ebed…, 3138 ms worker / 3293 ms wall |
| PASS | cold build fetched clang.wasm exactly once | 1 request(s) |
| PASS | browser never requests bundle.json | 0 request(s) |
| PASS | build steps report exact ms timings | clang (plan.json) → sketch.o:1605ms ld.lld (plan.json) → app.elf:146ms js packager → uno.hex:11ms |
| PASS | arduino-cli style flash/RAM report printed | Sketch uses 8,332 bytes (25%) of program storage space. Maximum is 32,256 bytes. \| Global variables use 8,751 bytes (427%) of dynamic memory, leaving -6,703 bytes for local variables. Maximum is 2,048 bytes. |
| PASS | unchanged source = 0 compile steps | steps=0, source=unchanged |
| PASS | warm Run issues no clang.wasm request | 1 total request(s) |
| PASS | edit then Run recompiles with a new artifact | 700 ms, new sha 78d76b3b4298… |
| PASS | edit Run reuses cached clang.wasm (no request) | 1 total request(s) |
| PASS | Cache API reported a hit or worker-cached module | module in worker (loaded via cache-miss) |
| PASS | failed build shows exact stderr and drops the old artifact |  |
| PASS | no browser console or page errors | console=[] page=[] |

Total: **20/20 passed, 0 failed**.
Screenshot: `/tmp/opencode/frontend.png`.
Console errors: 0; page errors: 0.
clang.wasm network requests: 1.
