# How it works — end to end

This explains the path from "user picks a board and types a sketch" to "a downloadable
firmware image", and the rules that keep every claim honest. All statements here are read
from the actual files in this repo (`data/fqbns.json`, `docs/packaging.md`,
`docs/stm32-browser-contract.md`, `src/compile/README.md`, `web/elf-package.js`,
`web/esp32-image.js`, `eval/m0/*`). The build path itself runs **no engine**: it produces an
artifact. Execution evidence is a separate, later step.

## 1. FQBN registry → board selection

`data/fqbns.json` is an **evaluation registry**, not a download manifest. It lists
**70 FQBNs** and maps each one to:

- the family (`avr`, `rp2040`, `stm32`, `esp32`, `renesas`), board label and core version;
- a hash-pinned core pack (`repoPath`, `bytes`, `sha256`, `flagsHash`);
- a per-FQBN 100-row library manifest (`data/fqbns/<slug>/libraries.json`);
- optional `support` metadata (`firmwareSupported`, `simulatorSupported`).

Its own note is explicit: *"Browser downloads only the packs selected for the board the
user picks; a 100-row manifest is not a 100-pack download."* Nothing in this registry is
L2 or `ready` evidence.

## 2. 100-row library manifests

`data/top-100-libraries.json` is the canonical 100-name library list (with family variants
`data/top-100-libraries.{avr,rp2040,stm32,esp32}.json`). For every FQBN,
`packs/build-fqbn-libraries.mjs` reproduces **100 rows** classified into three buckets:

- `packed` — a real GCC-built, hash-pinned library pack exists;
- `installable-not-packed` — the library is applicable but no pack was built (a named
  status, never silently dropped);
- `not-applicable-to-family` — the library does not apply to this board family.

Totals from the registry: **7,000 canonical rows** (70 × 100), plus **570 extension rows**
across ESP32, RP2040, STM32, and Renesas Uno R4 (**5,342 packed entries** in `libraries/index.json`).
The browser UI shows these rows; selecting a library mounts that library's pinned pack into the build.

### Family extensions (Core-bundled & Wireless / HID)

The canonical list stays exactly 100 names. Core-bundled SDK libraries and family-specific
wireless/HID libraries that the canonical list cannot express are carried in an `extensions`
array on each board's per-FQBN manifest, after the canonical rows:

- **ESP32 (`3.3.10`)**: `BLE` (`BLEDevice.h`), `WiFi` (`WiFi.h`, with `Network`), `USB` (ESP32-S3
  native USB HID), `NimBLE-Arduino 2.6.0`, `ESP32 HID Keyboard 1.0.1`, plus all remaining
  core-bundled libraries that compile cleanly (`AsyncUDP`, `BluetoothSerial`, `DNSServer`,
  `ESP_I2S`, `ESP_NOW`, `ESPmDNS`, `FFat`, `FS`, `HTTPClient`, `LittleFS`, `Network`,
  `Preferences`, `SD_MMC`, `SPIFFS`, `Ticker`, `Update`, `WebServer`, `WiFiProv`, etc.).
- **RP2040 (`6.0.0`)**: `rpipicow` and `rpipico2w` are built with `ipbtstack=ipv4btcble` and
  ship official `WiFi`, `BLE`, `KeyboardBLE`, `MouseBLE`, `Keyboard`, `Mouse`, plus the
  remaining core-bundled libraries (`WebServer`, `HTTPClient`, `LittleFS`, `FatFS`, `I2S`,
  `PWMAudio`, `BTstackLib`, `SerialBT`, `KeyboardBT`, `MouseBT`, `lwIP_*`, etc.).
- **STM32 (`2.12.0`)**: `CMSIS_DSP`, `IWatchdog`, `RGB_LED_TLC59731`, `SrcWrapper`,
  `USBDevice`, and `VirtIO`.

`extensions` rows carry `"extension": true` and ranks 101–103; `rows`, `count` and `counts`
still describe the canonical 100, so every existing 100-row invariant keeps its meaning.
`extensionCount`/`extensionCounts` describe the additions, and `data/fqbns.json` records
`libraryManifestExtensionCounts`, `libraryManifestTotalRows` and `totalExtensionRows`.
`packs/esp32-extensions.mjs --check` re-opens every extension pack, re-verifies size/sha256
and the embedded `meta`/plan before anything is claimed.


### Core libraries are built in

The policy is data, not UI code: `data/core-libraries.json` names the libraries treated as
part of the board's core installation — **EEPROM, SPI, Wire and SoftwareSerial** — plus the
`onInclude` rule, the `whenAnyLibrarySelected` auto-add list and
`defaultMode: "auto"`. `src/engine/libraries.js` is the single pure resolver used by the
browser, the Node adapter and the unit tests; `web/builtin-libraries.js` is only a thin
browser alias. On a board whose manifest marks the row `packed`, the UI shows it checked
and locked with a `built-in` badge; the user never has to select it. On boards where the
row is `installable-not-packed` or `not-applicable-to-family`, it stays a normal honest
status row and is not added.

The build only materialises a built-in pack when it is needed, so unused core code never
changes a firmware's size or hash:

- `<Name.h>` in any sketch tab adds that built-in;
- selecting any non-core library (or ZIP) also adds **Wire** and **SPI**, because drivers
  such as Adafruit BusIO include them from their own headers;
- a manual selection or an uploaded ZIP with the same name shadows the built-in, so a
  user-supplied copy is not linked twice;
- two explicit versions of one library name are refused with
  `E_DUPLICATE_LIBRARY_NAME` rather than silently linking both.

Everything not in that list stays manual: pick it from the per-FQBN 100-row manifest or
upload a ZIP. The runner receives the result as `cfg.libs` (manifest-backed packs) and
`cfg.zips` (uploaded sources); it has no hardcoded library list of its own.

### Generated catalog and engine API

`packs/build-library-index.mjs` turns the real per-FQBN manifests into
`libraries/index.json`: **5,342 packed entries across 70 FQBNs / 7,000 canonical rows +
570 extension rows** (`counts.packed`, `counts.extensionRows`). The
generator re-opens every pack file, recomputes its size
and sha256, and refuses to write an index if any packed row is missing or changed;
`node packs/build-library-index.mjs --check` fails when the committed file is stale. The
Pages workflow runs `--check` and publishes the catalog at `/libraries/index.json`, the
policy at `/data/core-libraries.json`, and the engine modules at `/src/engine/*.js`.
`tests/engine-libraries.test.mjs` verifies both the resolver semantics and that the catalog
covers every packed manifest row exactly once.

The UI passes this catalog to `createEngine()`. The ZIP manifest's catalog tier resolves
`Name@version` only from the current board's catalog rows (every packed canonical and
extension row on that board). It deliberately does **not** read the legacy
family-level `web/libraries.json`: that file is a version-pin document for the pack
builders and lags the per-FQBN manifests, so using it for resolution refuses real packed
libraries with `E_CATALOG_MISS`. A missing catalog is a named refusal, never a silent fallback.

The public entry point is `src/engine/index.js` (npm export `.`):

```js
import { createEngine } from 'arduino-compiler-wasm';

const engine = createEngine({
  registry,            // data/fqbns.json
  overlay,             // web/board-runtime.json
  catalog,             // libraries/index.json (optional for board-only use)
  policy,              // data/core-libraries.json
  host: browserHost,   // { compile(request, handlers) }
  urlFor: (pack) => packUrl(pack),
});

engine.boards();                       // normalised board descriptors
engine.libraries.list({ fqbn, query }); // catalog rows
const resolved = engine.resolve({ fqbn, tabs, selected, uploads });
const result = await engine.compile({ fqbn, tabs, selected, uploads, options });
```

`compile()` resolves the request and delegates it to the host. Without a host it throws
`E_NO_COMPILE_HOST`; a host that returns nothing throws `E_COMPILE_HOST_EMPTY`. The engine
never fabricates an artifact or silently drops an unresolved selection — `resolve()`
returns them in `missing[]`. `tests/engine-api.test.mjs` covers the board merge, catalog
queries, upload shadowing, duplicate versions, unknown selections and both compile-host
refusals (36/36 engine checks total with the real-data test).

The browser UI is a consumer of this API: `initFullUI()` builds the engine, renders
`engine.boards()`, resolves libraries through `engine.resolve()`, and dispatches builds with
`engine.compile()`. Its compile host posts the resolved request to the existing worker and
resolves when the worker result has been rendered; the UI no longer merges boards or decides
library policy itself.

## 3. Hash-pinned immutable packs

A pack is a deterministic USTAR tar compressed with brotli (`packs/pack-format.mjs`), with
fixed mtime/mode/uid/gid and sorted paths. Its layout (measured rp2040 example in
`docs/packaging.md`) is:

```
pack.tar.br
├── meta.json     provenance + sha256 of every other member
├── plan.json     the only CI → browser contract
├── include/      harvested -I trees (core, variant, SDK, pinned GCC sysroot)
├── obj/          core.a plus the exact GCC-built object list
└── link/         linker scripts, --wrap lists, boot objects, pinned GCC syslibs
```

The ABI identity is:

```
flagsHash = sha256(canonicalJSON({ flags: <ABI flags in harvested order>,
                                   defines: <-D flags, response files expanded, in order> }))
```

`canonicalJSON` sorts object keys at every level and preserves array order — order is part
of the ABI contract. The browser checks `meta.flagsHash === plan.flagsHash === flagsHash({
flags: plan.abiFlags, defines: plan.defines })` plus provenance before using any pack; a
mismatch is a named refusal, never a rebuild from guessed flags. `node packs/verify.mjs
dist/packs` re-verifies every pack under `dist/packs` (gate tail in `eval/m0/verify-results.json`).

## 4. `clang.wasm` / `lld` in the worker

`web/full-worker.js` runs the build steps under a WASI host (`web/wasi.js`). The
`src/compile/` files are the tested contract prototypes for this path (plan substitution,
flagsHash, pack integrity, link selection, cache keys, diagnostics). They explicitly state
that the prototype itself does not run a toolchain; the real execution is in the worker.
The compiler toolchain is `clang.wasm` and the linker is `lld`; for ESP32 the archived
Espressif fork of `lld` 22.1.4 is the only linker that handles Xtensa relocations
(`docs/esp32-toolchain.md`). ESP32-H2 and ESP32-P4 link in-browser and return an honest
**ELF-only** artifact (no harvested esptool merge path exists for those chips yet, so no
`.bin` is fabricated). ESP32-P4's `libriscv.a(vectors_clic.S.obj)` vector table needs
pack-local LLVM-lld accommodations (SHF_ALLOC on `.exception_vectors_table.text`, a
CALL_PLT+RELAX relocation pair for the CLIC entry-0 call to `_panic_handler`, and matching
ELF FP-ABI flags / RISC-V relocation cleanup); H2/P4 pruned packs are archive-expanded on
demand from the real full core pack (SPI/Wire/I2C closures) rather than falling back to the
40 MB full pack.

## 5. `plan.json` steps harvested from real `compile_commands.json`

Every pack's `plan.json` is the sole CI→browser contract. It carries `steps[]` whose
`argv` are harvested verbatim from a real `arduino-cli` build — for example:

```json
{ "id": "sketch",  "tool": "clang",         "argv": ["--target=thumbv6m-none-eabi","-c", ..., "{{INCLUDES}}","{{DEFINES}}","{{IN}}","-o","{{OUT}}"] },
{ "id": "link",    "tool": "ld.lld",        "argv": ["--gc-sections", ..., "--script={{LINKER_SCRIPT}}","-o","{{OUT}}","--start-group","{{OBJS}}","{{LIBS}}","--end-group"] },
{ "id": "objcopy", "tool": "llvm-objcopy",  "argv": ["-O","binary","{{IN}}","{{OUT}}"] }
```

Tokens (`{{IN}}`, `{{OUT}}`, `{{INCLUDES}}`, `{{DEFINES}}`, `{{OBJS}}`, `{{LIBS}}`,
`{{SKETCH_OBJ}}`, `{{LINKER_SCRIPT}}`) are expanded only from pack-relative paths; the plan
stores **no absolute host paths**. The step `argv` are authoritative: the worker does not
add, drop or rewrite flags. The target triple is only the clang cross-driver equivalent
of the harvested flags. Link roots such as `-u _printf_float` and every `-Wl,--undefined=`
runtime-init symbol are harvested into the link step (`docs/packaging.md`).

## 6. ABI defines harvested from pinned GCC

ABI flags and defines are never invented:

- `-D` defines and ABI flags (`-mcpu`, `-march`, `-mthumb`, `-mfpu`, `-mfloat-abi`,
  `-std=`, `-Os`, …) come verbatim from the board's `compile_commands.json` and platform
  response files, and are pinned by `flagsHash`.
- GCC predefined integer-type macros (e.g. `__INT32_TYPE__=long int`,
  `__UINT32_TYPE__=long unsigned int`) are harvested from the **pinned GCC** and replayed as
  `-D` for symbol-mangling parity (`docs/esp32-abi.md`, `docs/stm32-f411-pack.md`).
- Syslib paths come from that same pinned GCC's `-print-libgcc-file-name` (e.g. F1 →
  `thumb/v7-m/nofp` soft float; F411 → `thumb/v7e-m+fp/hard` hard float). F1 soft-float
  flags are never reused for F411, and no `-mfpu`/hard-float flags are invented for F1.

## 7. Library object/include mounting

The pack is deserialized and mounted into the WASI VFS at its archive paths
(`docs/stm32-browser-contract.md`):

| Pack members | WASI path | Used by |
|---|---|---|
| `include/<index>/**` | `/include/<index>/**` | `{{INCLUDES}}` |
| `obj/core.a`, `obj/direct/**` | `/obj/...` | `{{OBJS}}` |
| `lnk/*.ld` | `/lnk/...` | `{{LINKER_SCRIPT}}` |
| `lnk/libc_nano.a`, `lnk/libm_nano.a`, `lnk/libgcc.a`, `lnk/crt*.o`, … | `/lnk/...` | `{{LIBS}}` |

The user's preprocessed sketch translation unit is staged at `/build/sketch.cpp`; outputs
are `/build/sketch.o` and `/build/app.elf`. Selected library packs are mounted the same way,
so Wire/SPI/SSD1306 and other sketches link against the real GCC-built library objects and
headers rather than stubs.

### Uploaded ZIP libraries and the durable object cache

An uploaded ZIP is unmodified user source. The resolver enumerates every `.c`/`.cc`/
`.cpp`/`.cxx` file as a translation unit and mounts every archive member under
`/lib/<name>/...`; each directory that contains a header becomes an include dir. Header-only
ZIPs are valid and produce zero objects. To compile a ZIP TU, the worker mounts the selected
board's **verified core pack** and derives clang argv from that pack's `plan.json` sketch
step (`{{IN}}`, `{{OUT}}`, `{{DEFINES}}`, `{{INCLUDES}}` expanded from the plan). The
legacy hardcoded AVR argv shown in the UI is display-only and is never passed to clang.

Every compiled object is stored twice:

- browser Cache API, keyed by the compile identity (fast path);
- IndexedDB `zipObjects` (`web/zip-cache.js`), keyed by
  `sha256({schema, compiler, zipSha256, fqbn, flagsHash, coreSha256, tuSha256})` and
  carrying the exact argv, argv sha256, object bytes/sha256, steps, timestamps and use
  count.

A later run checks memory → Cache API → IndexedDB, re-hashes the object bytes, and reports
`memory-hit`, `cache-api-hit` or `indexeddb-hit` with **0 compile steps**. A record whose
bytes no longer match its sha256 is refused and recompiled, never linked. The acceptance
test clears the Cache API and reloads the page to prove the IndexedDB record alone reuses
the object (`web/test-zip-upload.mjs`, 17/17).

## 8. ELF → family packager

`web/elf-package.js` is a pure-JS post-link packager. It replaces the WASI `llvm-objcopy`
step (the reference WASI host reports "Function not implemented" for it) and writes the
family artifact — AVR `.hex`/`.elf`, RP2040 `.uf2`, STM32 `.elf`/`.bin`/`.hex`, Renesas
`.elf`/`.bin` — **only from a
successfully linked ELF**. It parses ELF sections and segments itself and refuses bad or
non-ELF input. A failed build produces no bytes.

## 9. ESP32: esptool-compatible image writer

For ESP32 boards the linked ELF goes through `web/esp32-image.js`, a browser port of
`packs/esp-image.mjs` + `packs/esp-merge.mjs` described as *"esptool 5.3.0 compatible"*.
It consumes only unmodified ELF bytes and hash-pinned pack blobs (bootloader, partition
table, `boot_app0`), and emits `sketch.ino.bin` plus the merged flash image
`sketch.ino.merged.bin` for the harvested chips (classic, c3, s3, c6). ESP32-H2 and P4 have
no harvested image/merge path yet: the build is still a real linked ELF and is returned
with the visible ELF-only note, never a fabricated image. The exact image/merge path is
recorded offline in `docs/s3-c6-image.md`; S3's SSD1306 link uses a documented, byte-exact
pack-local linker-script overlay (`docs/S3-SSD1306-LINK.md`).

## 10. Downloads

The UI exposes `#download-elf` and `#download-merged`; the browser matrix downloads those
buttons' artifacts and recomputes their size/SHA-256. Every downloaded artifact is traced
to a real successful build — there is no prebuilt fallback silently substituted for a
failed compile.

## 11. Bare-SDK Mode (`pico-sdk` / `ESP-IDF`), Nested Tabs & Caching

- **Bare-SDK mode (`framework: 'sdk'`):** When a project has only `.c`/`.cpp`/`.h`/`.S`/`.s` tabs (no `.ino` tab), `web/preprocess.js` skips `#include <Arduino.h>` injection and `web/full-worker.js` compiles directly against the vendor SDK and its own built-in libraries already packed inside the core pack:
  - **RP2040 / RP2350 (`pico-sdk`):** Accepts `int main(void)` and omits Arduino's `main.cpp.o`, giving direct access to `pico-sdk`'s own libraries (`pico/stdlib.h`, `hardware/gpio.h`, `hardware/i2c.h`, `hardware/spi.h`, `hardware/pwm.h`, `pico/cyw43_arch.h`, `lwip/*`, `btstack/*`).
  - **ESP32 (`ESP-IDF`):** Accepts `void app_main(void)` ahead of `/obj/core.a`, giving direct access to ESP-IDF's own component libraries (`freertos/*`, `driver/*`, `esp_wifi.h`, `esp_http_client.h`, `nvs_flash.h`, `esp_log.h`, `mbedtls/*`, `lwip/*`).
  - **STM32 (`CMSIS / HAL`):** Accepts `int main(void)` directly against ST CMSIS / STM32Cube HAL inside the STM32 core pack.
  - Packed `dist/pack100/` libraries and uploaded `.zip` libraries can still be linked in SDK mode.
- **Board option tokens:** `web/option-tokens.js` splits harvested `planInputs` into compile-safe flags and linker inputs. Only compile flags reach clang argv; `directObjects` and `artifacts.*` object/archive paths are not passed as source inputs (a `.c` tab uses `-x c`, so extra paths would be parsed as extra sources). Link inputs come from the immutable core-pack plan.
- **PlatformIO (`platformio.ini`) support:** `web/platformio.js` (`parsePlatformioIni`, `resolvePlatformioProject`) maps `[env]` / `[env:*]` settings (`extends`, `board`, `framework = arduino | espidf | picosdk | stm32cube`, `build_flags`, `build_unflags`, `lib_deps`, `lib_ignore`, `board_build.filesystem`, `board_build.partitions`, `board_build.f_cpu`, `board_build.flash_mode`, `board_build.f_flash`, `board_upload.flash_size`, `monitor_speed`, `upload_speed`), `data/` filesystem firmware files, and nested `src/` / `include/` files to our registered FQBNs, Arduino/SDK mode, board options, and packed library names. Custom Python `extra_scripts` are skipped with a warning, and non-packed frameworks (`zephyr`, `mbed`) are refused with `E_PIO_UNSUPPORTED_FRAMEWORK`.
- **`.ino` preprocessor parity & nested paths:** `web/preprocess.js` supports multi-line function signatures, default arguments, `#if`/`#ifdef`/`#endif`-guarded prototypes, `.S`/`.s` assembly tabs (with AVR operand pre-checks in `web/asm-check.js`), and relative subdirectory tab paths (e.g. `src/motor.cpp`, `src/motor.h`).
- **Per-file `.o` caching & clickable diagnostics:** `web/full-worker.js` persists compiled user `.o` objects across reloads in the browser Cache API (`openhw-user-obj-v1`) and attaches structured `diagnostics` (`web/diagnostics.js`) so the UI can jump directly to `file:line:col`.

## Honesty rules

These rules are enforced in code and gates, not just prose:

- **No fake build.** Steps only run real tools with harvested argv. Unsupported families,
  stubs and missing tiers produce named errors (`NO_PREBUILT`, `GCC_SOURCE_MISMATCH`,
  `E_NO_FS_WRITER`, `E_MISSING_ARDUINO_ENTRYPOINTS`), not a synthetic success.
- **No fake artifact.** A failed build **drops the old artifact and shows the exact stderr**
  (verbatim). The gate tail records: *"failed build shows exact stderr and drops the old
  artifact"*. No previous ELF is reused on failure.
- **No fake hash.** Every byte count and SHA-256 is recomputed from a real file; the FQBN
  registry states *"Every hash/byte count is recomputed from a real file; no pack is
  fabricated."* Artifacts are bound to provenance and to the pack's flagsHash.
- **No fake `ready`.** `ready` is false by omission in the gates (*"no ready:true anywhere"*).
  L1 alone never flips it; a board needs a serial/telemetry/needle report plus a matching
  reference run in the same engine for every board × sketch cell before L2 can be argued.
- **No level inflation.** The build gate runs no engine, so it grants no L1→L2 upgrade.
  L2 exists only where a real captured serial trace exists (currently 5 boards), and is a
  **simulator** result. There is **no L3** (no physical hardware run) anywhere in this repo.
