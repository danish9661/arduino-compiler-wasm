# Multi-file sketch tabs

Compile artifacts only: reference clang.wasm (NOT our build); **no engine run,
no L2, no `ready` claim**.

## Fixture layout

The acceptance fixture (`web/test-multifile.mjs`) uses four tabs:

| Tab | Role |
|---|---|
| `main.ino` | first TU; `#include "util.h"` resolves to the mounted header |
| `helpers.ino` | second `.ino`, prepended to the Arduino sketch TU after main |
| `util.h` | mounted in the VFS at `/build/util.h`, never compiled alone |
| `util.cpp` | compiled as its **own translation unit** and linked with all objects |

These mirror the shape of main `eval/m0/{avr,stm32,rp2040}/multifile` fixtures.

## Preprocessor (`web/preprocess.js`)

One `#include <Arduino.h>` is injected, main tab first, other tabs alphabetical,
one `#line 1 "tab.ext"` marker per tab, and a conservative prototype block for
simple one-line free functions. Quoted includes of tab headers are mapped to the
exact VFS path (the prototype WASI host does not wander `-I` directories).

**Documented gaps — named, never silently guessed:** default arguments,
`#if`-guarded functions, multi-line signatures, template signatures and class
member functions are not prototyped. A sketch using them must declare them
itself; otherwise clang reports its exact diagnostic. `PREPROCESS_GAPS`
exports the list and the UI includes it in the report data.

## Build, cache, download

- each `.cpp`/`.c` tab is compiled with the **selected FQBN's harvested plan
  argv**; its object is linked with the sketch and core/library objects;
- per-TU steps show `name`, `ms`, `bytes`, `sha256`; diagnostics map back to
  `tab.ext:line` via `#line`;
- each TU is cached by `sha256(tab text)+argv`; the FQBN cache key includes all
  tab names and sources, so removing a tab invalidates it and re-adding the
  exact same set restores reuse;
- tabs persist per FQBN in IndexedDB and survive reload;
- download-all ZIP contains every tab plus manifest/plan/log/report/artifact.

`node web/test-multifile.mjs` → **14/14 PASS** (`MULTIFILE-REPORT.json`): two
clang TUs, no unresolved symbols, `#line` diagnostic on `util.cpp:1`, edit
recompiles, remove changes key, re-add restores cache, persistence, ZIP entries.
