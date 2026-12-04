# WASM Compiler — plan.md

Status: **draft v1 — 2026-11-02, amended 2026-11-27 (M0 prep; online cross-check)**
Owner lane: `md`
Related: `../AGENTS.md` (workspace rules), `../HANDOVER.md` (stack state),
`../OpenHW-studio-frontend/matrix.md` (board × protocol evidence),
`./agent.md` (working contract for this folder).

---

## 0. One paragraph

Replace the server-side `arduino-cli` compile (`openhw-studio-backend/src/controllers/compileController.js`)
with **clang + lld compiled to WebAssembly, running in a Web Worker in the page**.
Arduino **cores and the pinned library catalog stay built by their real GCC** at release
time and are downloaded as immutable, content-hashed packs; the browser compiles only the
user's sketch (plus any library outside the catalog), links with `ld.lld`, packages the
artifact the runner already expects (`.hex` / `.uf2` / `.elf` / merged `.bin`), and hands it
to the existing engine. **No compile service exists at runtime.** Static file hosting
(toolchain, packs, catalog index) is the only network dependency for compiling.

---

## 1. Decision record (settled — do not re-litigate)

| # | Decision | Why | Rejected alternative |
|---|---|---|---|
| D1 | Keep **real Arduino cores**; do **not** write our own core | Fidelity + the 22 pinned libraries + NimBLE/IDF-class stacks all depend on the real core's headers, pin map, timer ownership and ABI | A from-scratch own runtime: caps the product at "what we reimplemented", kills library compatibility, invalidates every green cell in `matrix.md` |
| D2 | User code compiles in the browser; cores/libraries are **prebuilt by native GCC** in CI | Core archives are deterministic for `(core version, FQBN, flags)`; compiling them in-page costs minutes and buys nothing | Compiling the full core in wasm every session; a compile server |
| D3 | Compiler = **LLVM/clang + lld + objcopy → WASM**, all four backends (`AVR;ARM;RISCV;Xtensa`) | One artifact, one WASI host, one command list; proven feasible (see §5.1) | arduino-cli in wasm (needs `fork/exec`, impossible); Linux-in-wasm (10–40× slower, 300 MB–1 GB RAM) |
| D4 | AVR core and AVR libraries are rebuilt **`-fno-lto`** | `arduino:avr` 1.8.8 ships `-flto -fno-fat-lto-objects`; `core.a` is 347,872 B of **GCC LTO IR** (`abi.cpp.o` has 13 `.gnu.lto_*` sections, empty `.text`) → `ld.lld` cannot read it | Mixing LTO IR with clang objects (impossible) |
| D5 | Libraries: **catalog (prebuilt) → GitHub-SHA (in-page) → zip upload (in-page)** | 95 % of use is the catalog; the long tail must still work offline and without a server | Requiring a compile service for unknown libraries |
| D6 | A family is exposed only when its **`ready` gate** passes (§9) | "A build button that silently ran yesterday's binary would be the worst thing in this product" | Shipping a family because it compiles, not because it runs |
| D7 | The backend compile route is **deleted** from the runtime path and kept only as the **CI reference builder** for §9 | Reference firmware must still be produced by the real toolchains | Deleting the reference path (then parity is unmeasurable) |

---

## 2. Scope

### 2.1 In scope (families the runners execute today)

| Family key | FQBNs (see `simulatorConstants.js`) | Core (pinned) | Toolchain target | Artifact the runner wants |
|---|---|---|---|---|
| `avr` | `arduino:avr:uno`, `nano` (`cpu=atmega328old`), `mega` (`cpu=atmega2560`), `leonardo`; **`attiny85` is NOT in `arduino:avr@1.8.8`** (measured: `Invalid FQBN: board arduino:avr:attiny85 not found`; ATTinyCore is a separate package) — named stub until that core is installed/pinned | `arduino:avr@1.8.8` | `avr -mmcu=atmega328p/2560/32u4/attiny85` | `.hex` (+ `.elf`) |
| `rp2040` | `rpipico`, `rpipicow`, `rpipico2` — **all three L1 pass** (pico text −0.34 %/RAM −1.75 %; pico W −0.04 %/−0.24 %; pico 2 −0.19 %/−0.04 %, 0 undefined, identical on lld 19 and 23). Pico 2 needed a pack-local script rewrite `EXCLUDE_FILE(*libgcc.a: …)` → `*libgcc.a*` so lld routes the 37 softfp helpers to `.data` like GNU ld. `rpipico2w`/Wiznet/RV32 remain named stubs | `rp2040:rp2040@6.0.0` | `thumbv6m/thumbv8m-none-eabi`, `riscv32-unknown-elf` | `.uf2` (+ `.elf`) |
| `stm32` | `STMicroelectronics:stm32:GenF1:*` (F1 Blue Pill: real pack + L1 pass), `Nucleo_64` (F411: L1 pass), `GenF4:*` | `STMicroelectronics:stm32@2.12.0` | `thumbv7m/thumbv7em-none-eabi` | `.elf` (runner also reads `.hex`) |
| `esp32` | `esp32:esp32:esp32`, `esp32s3`, `esp32c3`, `esp32c6` (all four now have real verified core packs; **none** has an in-browser L1/L2 pass — fallback applies) | `esp32:esp32@3.3.10` | `xtensa-esp-elf` / `riscv32-unknown-elf` | merged `.bin` (+ `.elf`) |

### 2.2 Out of scope

| Item | Why | Where it stays |
|---|---|---|
| micro:bit v2 | `boards-registry.ts` registers it as **`fixed-bin`** — no sketch compile path exists today | unchanged; revisit only if a compile path is added |
| retro / 8086 | artifact type is **`asm`**, not ELF; own assembler | unchanged (could be ported later, trivial compared to this) |
| MicroPython images | prebuilt `.uf2`/`.bin` from `public/firmware/` | unchanged |
| Engines themselves | read-only, owned elsewhere (`AGENTS.md` §Engine sourcing) | unchanged |

---

## 3. Invariants (violating any of these is a bug, not a trade-off)

1. **No compile server at runtime.** Every user-initiated build must complete with the network
   disconnected, provided the toolchain + the packs the project uses are cached.
2. **Never claim a build that did not happen.** If the toolchain, a pack, or a step fails, the
   Run button reports it and the previous ELF is discarded — never reused silently.
3. **Packs are immutable and content-addressed.** A pack is identified by
   `sha256(content)`; the same hash must produce the same bytes forever.
4. **No ABI surprises.** The sketch object is compiled with the *same* ABI-affecting flags as
   the core pack (`-fno-exceptions -fno-rtti -fno-threadsafe-statics -ffunction-sections
   -fdata-sections`, same `-std`, same struct packing). These are copied from the pack's
   `plan.json`, never hand-written.
5. **Flag parity is checked, not assumed.** Any GCC flag the pack was built with must appear
   in `plan.json`; the clang translation table (§7) is the only place a flag may be dropped or
   renamed, and every drop is logged in the build panel.
6. **Engine bytes are read-only.** This folder never edits `src/engines/*`, `public/vendor/board-engines/*`,
   or the owner's engine folders.
7. **One version per library name per project**; the resolved version (or commit SHA) is written
   back into the project manifest so builds are reproducible.
8. **`public/version.json` noise is reverted after builds**; `npm run build` stays green.
9. **Cores and libraries are consumed unmodified.** Never rewrite a library `#include`, rename a
   header, patch a library source, or fork a core to make a browser build pass. A library that
   clang cannot compile (e.g. GCC inline asm) is built by **native GCC into a pack** from its
   unmodified upstream source (§5.3), or fails with a named error — it is never edited.
   `library.properties`, `architectures=`, `depends=`, modern `src/**` and legacy `utility/`
   layouts are read exactly as `arduino-cli` reads them (§6.4).

---

## 4. Architecture

```
                       ┌──────────────────────────── CI (release time) ───────────────────────────┐
                       │  arduino-cli (pinned cores)  →  canary build per (FQBN, lib)             │
                       │        ↓ harvest                                                         │
                       │  core.a  includes/  link.ld  plan.json  boot2.bin  bootloader.bin …      │
                       │  library objects + headers + LICENSE + flags hash                        │
                       │        ↓                                                                 │
                       │  packs.tar.br + catalog.json  →  static origin (immutable, hashed)       │
                       └──────────────────────────────────────────────────────────────────────────┘
                                                    │  GET (Cache API, offline after first use)
┌──────────────────────────── Browser page ────────▼───────────────────────────────────────────┐
│  Editor ──▶ compileClient.ts ──▶ Worker                                                     │
│                                  ├─ toolchain.ts   clang.wasm + ld.lld + objcopy (1 module)  │
│                                  ├─ wasi.ts        preview-1 host + in-memory FS             │
│                                  ├─ plan.ts        pack plan.json + project files → argv[]   │
│                                  ├─ prototypes.ts  .ino → .cpp (Arduino prototype pass)     │
│                                  ├─ library.ts     manifest → resolved library set           │
│                                  ├─ link.ts        lld                                        │
│                                  ├─ package.ts     elf→hex | uf2+boot2 | esp image+merge     │
│                                  └─ cache.ts       toolchain / pack / object / ELF keys      │
│                                  ↓                                                            │
│                        artifacts {hex|uf2|elf|bin} ──▶ existing runner ──▶ engine              │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Where code lives**

| Path | Contents |
|---|---|
| `wasm-compiler/` (this folder) | specs, toolchain build script, pack builders, eval harness, golden artifacts, CI workflows |
| `OpenHW-studio-frontend/src/compile/` | runtime modules (worker, wasi, toolchain, plan, prototypes, library, link, package, cache, diagnostics) |
| `OpenHW-studio-frontend/public/` | **never** holds packs at build time; packs are fetched from the origin and cached by the browser |

---

## 5. Build once, in CI

### 5.1 Toolchain (`clang.wasm`)

- Source: **`espressif/llvm-project`**, tag `esp-22.1.4_20260825` (LLVM 22.1.4, Apache-2.0 with
  LLVM exception) — the only tree with an Xtensa **lld** (`lld/ELF/Arch/Xtensa.cpp`).
- Configure: `-DLLVM_TARGETS_TO_BUILD="RISCV;AVR;ARM"` + `-DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD="Xtensa"`
  (Xtensa is experimental in the fork), `-DLLVM_ENABLE_PROJECTS="clang;lld"`, tools only
  (`clang`, `ld.lld`, `llvm-objcopy`).
- Patches (mandatory, in this order):
  1. `patches/llvm-wasi-portability.patch` — the YoWASP portability commit (WASI filesystem,
     no `fork/exec`) — applies to the fork at a 1-line offset.
  2. `patches/llvm-wasi-close-errno.patch` — WASI `close()` stale-errno fix; without it clean
     writes fail with `IO failure on output stream`. **Both patches are now present and
     hash-pinned (2026-11-27)**: #1 sha256 `7e8382ae…0c0bb`, #2 sha256 `a32be013…b256`
     (491 B). #2 zeroes `errno` before `::close()` in `llvm/lib/Support/Unix/Process.inc`,
     derived locally from #1's WASI branch (the upstream diff was unretrievable) and verified by
     `git apply --check`/`git apply` of both patches in order against the exact fork tag —
     authoritative `Process.inc` sha256 `e02af6f2…7684c9`. `build-wasm-clang.sh` refuses to
     build if either patch is missing or mismatched. If the upstream diff surfaces, diff and
     re-pin before publishing.
- **Version trap — resolved 2026-11-27**: AVR needs **lld ≥ 22** (lld 19 fails
  `R_AVR_7_PCREL out of range` and unknown `R_AVR_DIFF16/32`; fixed upstream in lld commit
  `5ae8567`). Measured pass on **lld 22.1.2, 22.1.8 and 23.1.1**, so the planned Espressif
  LLVM **22.1.4** fork is a likely single-artifact solution for AVR + ARM + RISCV + Xtensa.
  Still verify in the M1 acceptance job; never silently use lld 19 for AVR. Pack objects must
  be `-g0`/stripped (debug `R_AVR_DIFF16/32` relocations are not supported).
- **CI-only build (measured constraint 2026-11-27)**: this workspace has 4.1 GB free on
  `/home` and 5.1 GB on `/tmp`; an LLVM+WASI source build needs tens of GB, so the toolchain
  job must run in CI (`.github/workflows/toolchain.yml`), never locally. Locally we verify
  patch hashes/dry-runs, the WASI host tests and `--check`'s honest failures only.
- **WASI host validated against a real production module (2026-11-28)**: a hash-pinned
  reference `clang.wasm` (80,735,841 B, sha `7546c54c…6d8866e5`, clang-v3 from the upstream
  reference, kept in the permanent **out-of-repo** cache
  `/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3/` (fetched by
  `toolchain/fetch-reference.mjs` with `toolchain/reference-cache.json`, symlinked at
  `/tmp/opencode/reference-toolchain`; never vendored into the repo) was run through **our** TypeScript host. All 30 preview1 imports
  are bound (15 were added: `fd_fdstat_set_flags`, `fd_filestat_*`, `fd_pread`, `fd_readdir`,
  `path_*`, `poll_oneoff`), `clang -cc1 -version`, `ld.lld --version` and `llvm-objcopy --version`
  print LLVM/lld 22.1.4 through our imports. **The clang driver still exits 71 with empty
  output**: instrumented trace shows `fd_prestat_get(7)` → EBADF then `proc_exit(71)` before any
  `fd_write`/`path_open`; `argv[0]` and `-resource-dir` variants did not change it. No
  four-target compile was run — `real-clang.json` marks it `attempted:false`. This validates
  the **host**, not our own `clang.wasm`; CI 9/9 acceptance for `clang-v1` remains pending.
- Output: one `clang.wasm` (~75–85 MB) + `bundle.json` (`/usr/include` resource headers,
  **pruned** to the headers a freestanding build opens) + `include.tgz` for the C++ headers
  the cores use.
- Serve: `/toolchain/<version>/clang.wasm` with `Content-Type: application/wasm`,
  `Content-Encoding: br`, `Content-Length` (the progress bar reads it), immutable
  `Cache-Control`.
- Versioning: `clang-v1`, `clang-v2`, … A family pins a version; rolling back is one string.

**Acceptance for the toolchain job**

- [ ] `clang.wasm --version` runs under the WASI host and prints the version.
- [ ] It compiles a 3-line C file for each of `avr`, `thumbv6m`, `riscv32`, `xtensa` and
      `llvm-objcopy -O binary` produces a non-empty output.
- [ ] `ld.lld` links the produced objects.
- [ ] The published sha256 matches the CI artifact.

### 5.2 Core packs

One pack per `(family, core version, FQBN, flags hash)`.

**Harvest recipe (per FQBN)**

```bash
arduino-cli core install arduino:avr@1.8.8          # pinned, same as today's backend
arduino-cli compile -b arduino:avr:uno eval/canary/uno \
  --build-path out/uno \
  --only-compilation-database          # → compile_commands.json  (exact argv per file)
arduino-cli compile -b arduino:avr:uno eval/canary/uno \
  --build-path out/uno \
  --build-property "compiler.c.flags=<c.flags minus -flto>" \
  --build-property "compiler.cpp.flags=<cpp.flags minus -flto>" \
  --build-property "compiler.S.flags=<S.flags minus -flto>"   # AVR only
```

**Harvest list**

| Artifact | Source | Notes |
|---|---|---|
| `core.a` | `<build>/core/core.a` | plain objects (no LTO) |
| **Exact link object list + crt objects** | verbose link line from `arduino-cli compile --verbose` | **Measured (M0/STM32)**: `core.a` alone is *not* enough — the reference link has 187 individual objects (SrcWrapper + 7 per-variant core objects) plus `crt0/crti/crtbegin/crtend/crtn`. Omitting them gives `undefined symbol: PinMap_TIM`, `SystemClock_Config`, `_init`, … Record the list in `plan.json`, do not reconstruct it from memory. |
| ESP-IDF component archives (`*.a`) | `esp32:esp32@3.3.10` build dir + `tools/esp32*/libs/` | **Measured**: 141 archives (~113 MB), **57 contributing archives (~82.9 MB)** found by a reusable member filter, and **16** linker scripts (earlier estimate "9" was wrong). Do not ship all 141 blindly; keep the pack under the §10 cold budget. |
| `libgcc.a`, `libc.a`, `libm.a` | the **pinned GCC toolchain's** sysroot (`<package>/tools/...`) | **mandatory**: `ld.lld` is called directly, so there is no GCC driver to add these implicitly. Harvest them into `link/` and name them explicitly in the `plan.json` link step (order: sketch/lib objects → `core.a` → `libm` → `libc` → `libgcc`). A pack without them fails at M0 with `unresolved symbol` on `__muldi3`, `memcpy`, etc. — see §7. |
| `includes/` | core dir + variant dir + libc headers | keep the directory shape |
| `link.ld` / linker script | core's `linker_scripts/` / platform | per FQBN. **AVR fixed 2026-11-27**: stock `avr5.xn` uses `KEEP(SORT(*)(.ctors))`, which lld 19/23 rejects (`) expected, but got (`). `packs/avr-linker-script.mjs` makes an idempotent, copy-only transform (`064840f4…` → `e01cb19c…`); the transformed script links the real wide canary with **both lld 22.1.2 and 23.1.1** (15/15 tests). Ship the NEW copy inside the pack (`link/avr5-lld.xn`); upstream sha unchanged. |
| `plan.json` | `build.options.json` + `compile_commands.json` | recipe, per-file argv, flags hash |
| `boot2.bin` / `boot2.o` | rp2040 core (`boot2_w25q080.padded.bin`) + build dir | Pico only; L1 proof linked `boot2.o` directly |
| RP2040 platform archives | build dir: `ota.o`, `libpico.a`, `liblwip.a`, `libbearssl.a` | **Measured (M0/Pico)**: the real core link pulls all four in addition to `core.a`; omitting them fails. |
| `bootloader.bin`, `partitions.bin`, `boot_app0.bin` | esp32 core build dir | ESP32 merge |
| `metadata.json` | generated | versions, sha256s, sizes, flags hash |

`plan.json` schema (Appendix B) is the **only** contract between CI and the browser. It must
contain, per compile step: `argv[]` with `{{IN}}`, `{{OUT}}`, `{{INCLUDES}}` placeholders,
so the runtime never reimplements `platform.txt` expansion.

### 5.3 Library packs

Three delivery tiers (§6.4): catalog, GitHub-SHA, zip upload.

**Catalog pack** = headers + objects for one `(library version, family, flags hash)` +
`LICENSE` + `library.properties` + canary result. Built the same way as cores:

```bash
arduino-cli compile -b <fqbn> eval/canary/<lib> --build-path out/lib \
  --library <lib-src> --only-compilation-database
# harvest
#   <build>/libraries/<Lib>/**/*.o
#   <lib-src>/src/**            (headers + sources, for #include and diagnostics)
#   <lib-src>/LICENSE*
```

**Sizing rules (measured, §Appendix A)**

| Class | Example | TUs | Native no-LTO | Stripped objects | Decision |
|---|---|---|---|---|---|
| small | Adafruit SSD1306 / GFX / BusIO | 3–10 | 2–8 s | 0.1–0.6 MB | in-page compile is acceptable; pack optional |
| medium | ArduinoJson, PubSubClient | 5–15 | 5–15 s | 0.3–1 MB | pack |
| large | FastLED | **30** | **35 s** | **7.5 MB** | pack **mandatory** |

Rule: a library is packed when `TUs > 10` **or** native build `> 5 s`, per family. The catalog
marks `verified: {avr:true, rp2040:true, stm32:false, esp32:false}` per version.

`catalog.json` (shipped, ~200 KB for 200 libs):

```json
{ "schema": 1,
  "libraries": [{
    "name": "Adafruit SSD1306", "version": "2.5.13",
    "arch": ["avr","rp2040","stm32","esp32"], "depends": ["Adafruit GFX Library","Adafruit BusIO"],
    "packs": { "avr": {"url":"/libs/adafruit-ssd1306/2.5.13/avr/ab12cd.tar.br","bytes":214016,"sha256":"…"} },
    "verified": {"avr": true, "rp2040": true, "stm32": true, "esp32": false},
    "license": "BSD-3-Clause"
  }]
}
```

### 5.4 Pack format & hashing

```
pack.tar.br
  meta.json        {schema, kind:"core"|"lib", name, version, family, fqbn,
                    coreVersion, flagsHash, arduinoCliVersion, builtAt, cliArgs}
  plan.json        steps (see B)
  include/...      headers, original layout
  obj/...          .o files (debug stripped with <target>-strip -g, or built -g0)
  link/...         linker script, boot2, bootloader/partitions (core packs)
  LICENSE, NOTICE  (lib packs)
```

- **Real AVR pack proven (2026-11-27)**: `packs/build-cores-avr.mjs` produced
  `dist/packs/cores/avr/1.8.8/arduino-avr-uno/c258fcb9…bab03/pack.tar.br`, **950,255 B**
  (420 files), sha256 `a4972739…0364b486`, flagsHash `c258fcb9…bab03`. `packs/verify.mjs`
  PASS 1/1; wrong flagsHash and flipped byte both refused. It embeds BOTH pack-local fixes
  (transformed `pgmspace.h` + LLD-compatible `avr5.xn`) and stripped objects. Two consecutive
  builds are byte-identical after switching `ar rcs` → `ar rcsD` (mtime nondeterminism).
  Size: **6.17 % of the RP2040 pack (~16.2× smaller)** — AVR is not the cold-path problem.
  **Board coverage + flag enumeration (2026-11-27)**: real packs for Uno (`c258fcb9…`),
  Nano, Mega and Leonardo all verify (4/4); `attiny85` is a named stub because the board does
  not exist in `arduino:avr@1.8.8` (plan §2 corrected). **All four boards now have L1 native
  seams measured** (Uno + nano/mega/leonardo: 0 strong undefined, text deltas +1.12 % /
  −2.28 % / +0.6 %, RAM parity), but L2 and browser pack consumption stay UNVERIFIED and every
  board remains `ready:false` (`docs/avr-family.md`). Two real pack bugs were found and fixed
  during those seams: missing `{{DEFINES}}` in the sketch step (`F_CPU` undefined) and Nano's
  `eightanaloginputs/pins_arduino.h` forwarding to `../standard/`; final packs: Uno
  `950,205 B / c4c2bd78…`, Nano `951,384 B / 384ec62a…`, Mega `960,675 B / f09e455f…`,
  Leonardo `968,415 B / 68c53f0b…` (flagsHashes unchanged). The 5 bundled AVR libraries (EEPROM, HID, SoftwareSerial, SPI,
  Wire; 10 TUs) were compiled with `-w` removed: **0 files affected by dropping `-fpermissive`,
  0 errors**; 58 `unknown attribute '__progmem__'` warnings drop to 4 `externally_visible`
  warnings with the pack-local transform. Only the 5 bundled libraries were measured, not the
  22-library catalog; all L2 gates stay UNVERIFIED. **Library packs built 2026-11-27**: EEPROM (3,374 B), HID (4,668 B), SoftwareSerial (9,614 B), SPI (7,174 B), Wire (16,651 B), all with the Uno flagsHash `c258fcb9…` and from unmodified upstream sources; each canary links with 0 strong undefined, text deltas +0.37…+1.65 % and RAM delta 0, `verified.avr=false` until L2. Aggregate AVR suite: 7/7 suites, 58/58 checks, 9 packs verified. Catalog generated 2026-11-27: `dist/packs/catalog.json` schema 1 with 5 pinned rows, `verified.avr=false` on every row, pack path/bytes/sha256, Uno flagsHash; `packs/test-catalog.mjs` 41/41, `--all` skips missing libraries by name without writing a pack.
  **50-library store (AVR lane, 2026-11-28)**: `data/top-50-libraries.json` has exactly 50 pinned
  names; the local immutable store holds **41 real verified packs** (5 bundled + 36 built from
  arduino-cli-installed unmodified libraries, 12,483,551 B), 8 rows honestly marked
  `installable-not-packed` with named reasons and 1 `not-applicable-to-family`. `test-top50-store`
  18/18; `library-store verify` 41 packs + 50 rows OK; prewarm idempotent. A multi-library sketch
  (Wire+SPI+EEPROM+SoftwareSerial) passed L1: text +0.80 %, RAM 0 %, 0 strong undefined. Native
  benchmark medians: cold CLI 1,545 ms, warm 1,300 ms, clang+pack 127 ms, verify 542 ms —
  **NATIVE ONLY, not browser**, no §10 claim.
  **Determinism audit (2026-11-27)**: two builds initially differed (950,255 B `a4972739…`
  vs 950,283 B `eacdb3d7…`) because `meta.cliArgs` carried an absolute canary path; root cause
  was NOT a clock. Fixed: `builtAt = SOURCE_DATE_EPOCH` (default 0) with `sourceDateEpoch`
  recorded, logical relative paths in `cliArgs`, one canonical serializer shared by the CLI and
  the family hook, 420 path-sorted tar members mode 0644/mtime 0. Final pack **950,204 B**,
  sha256 `bccf5395…40f136`; four rebuilds byte-identical (14/14 determinism tests), same
  flagsHash `c258fcb9…bab03`.
- **Real ESP32 packs proven (2026-11-27)**: `packs/build-cores-esp32.mjs` produced
  `esp32:esp32:esp32c3` **27,450,157 B** (`f044533d…69a38b5`, 3,869 files, 47 contributing
  archives, 25 scripts) and `esp32:esp32:esp32` **25,271,881 B** (`5cadfca1…aaa576`, 3,853
  files, 57 archives, 16 scripts); both `flagsHash=cb661e7b…aa1aa2`, deterministic with
  `SOURCE_DATE_EPOCH`, and verified by `packs/verify.mjs`. The C3 writer needed chip-ID 5 at
  0x0C and RV32 DROM/IROM ranges; classic bytes unchanged. **Cold-budget miss**: toolchain
  6.24 s + pack 10.11/10.98 s = **16.35/17.22 s** at 20 Mbit/s, above §10's ≤12 s — prune
  these packs next (as RP2040 did: 14.68 MB → 1.86 MB). **Mitigated 2026-11-27**:
  `packs/prune-esp32.mjs` reduced the C3 pack **27,450,154 → 6,247,242 B (−77.24 %)**
  (3,869 → 483 files; 4,617 headers + 1,733 archive members omitted, each named on a loud
  `OmittedPackFileError`), with 0 unresolved globals in the C3 canary; arithmetic cold path
  toolchain + pruned pack **8.74 s** at 20 Mbit/s (inside the ≤12 s budget). Classic ESP32
  pruning is NOT proven (no local Xtensa backend). Pruning does not prove the toolchain works.
- **Real pack proven (RP2040 lane, 2026-11-27)**: `packs/build-cores.mjs` produced
  `dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br`, **14,679,678 B**,
  sha256 `952fd37a…b6262c11`, 2,158 tar members (1,953 headers, 188 `core.a` objects + a
  deterministic `core.a`, 14 `link/` items). `packs/verify.mjs dist/packs` → 1/1 OK; wrong
  flagsHash → exit 1; two consecutive builds are byte-identical. This is the canonical
  serialization every family must follow. Budget note: a cold visit now fetches ~15.6 MB
  brotli toolchain **plus** a ~14.7 MB pack — measure with `eval/bench-first-run.mjs` before
  claiming §10 numbers.
- `flagsHash = sha256(canonical JSON of the ABI-affecting flags + defines)`.
- The runtime refuses to link a pack whose `flagsHash` differs from the project's plan.
- **Every pack carries its own provenance**: `arduinoCliVersion`, core version, the exact
  `cliArgs`, and sha256 of each input. Reproducibility is a release gate, not a nice-to-have.

### 5.5 Static origin layout

```
/catalog.json
/toolchain/<tc-version>/clang.wasm | bundle.json | include.tgz
/cores/<family>/<core-version>/<fqbn-slug>/<flags-hash>/{pack.tar.br,meta.json}
/libs/<lib-slug>/<version>/<family>/<flags-hash>/{pack.tar.br,meta.json}
/eval/<family>/<board>/<sketch>/…      (golden artifacts, §9)
```

`Cache-Control: public, max-age=31536000, immutable` on everything except `catalog.json`
(`max-age=300`). No request-time compute.

---

## 6. Run in the browser

### 6.1 Worker and WASI host

- **One** `WebAssembly.Module` per toolchain version, compiled with
  `WebAssembly.compileStreaming`; a **fresh `Instance` per tool run** (a trap must not poison
  the next run). Memory: in-memory FS on a `Uint8Array` arena; no host filesystem.
- `wasi_snapshot_preview1` imports implemented: `fd_read/write/seek/close`, `path_open`,
  `fd_fdstat_get`, `clock_time_get`, `random_get`, `proc_exit`, `environ_*`, `args_*`.
  **No `proc_spawn`** — the command list is split into individual runs (§6.2).
- FS layout the tools see:

| path | content |
|---|---|
| `/usr/include` | toolchain resource headers |
| `/core` | core pack include tree |
| `/variant` | variant `pins_arduino.h` |
| `/lib/<name>` | library headers/sources |
| `/project` | user files under their own names (flat) |
| `/build` | objects, wrapped sketch, ELF |

### 6.2 Plan → steps

`plan.json` steps are executed in order: preprocess (`-E`) where a `.S`/`.ino` needs it,
compile (`-c`), assemble, link (`ld.lld` directly — **never** through the driver, so `-Wl,`
prefixes must be stripped by the pack builder), objcopy, package. Every step records
`{id, tool, argv, inputs, outputs}` and its duration for the build panel.

**Board menu options are build inputs (added 2026-11-29):** Arduino IDE's Tools-menu options
(Processor, Clock/F_CPU, Flash Size, CPU Speed, Optimisation, USB Stack, Float ABI, U(S)ART,
Flash Mode/Frequency, Partition Scheme, PSRAM, Core Debug Level) change defines, target flags,
linker scripts and boot/partition blobs. They MUST be harvested from the installed core's
`boards.txt` + `build.options.json` + `compile_commands.json`, shown in the UI with board
defaults, included in the cache key and the Arduino-CLI-style report, and applied only through
the harvested plan — never hand-written flags. Unsupported combinations must produce a named
error, not a defaulted build. Upload Speed is a flash-time option, not a compile flag; show it
as information only. Artifact type (`.hex`/`.uf2`/`.elf`/merged `.bin`) is derived from the FQBN.

Two WASI-forced transforms (already solved by the reference implementation, copy them):

1. `clang -c foo.S` wants two jobs (preprocess + assemble); clang disables its integrated
   `cc1` when it would need a second process → **split into two explicit runs**.
2. Linking never goes through the clang driver (it would try to spawn `ld`) → call `ld.lld`
   with the flags the driver would pass. **Carry every link root**: `-u _printf_float`,
   `-u _scanf_float`, all `--undefined=` runtime-init roots and all `--wrap=` entries from
   `platform_wrap.txt` / `core_wrap.txt` (measured 2026-11-27, M0/Pico). Dropping the two
   float roots removes ~23 KB of float printf/scanf and fails the L1 size band (−44.5 % `.text`).
   Strip `-Wl,` prefixes for the direct `ld.lld` call.

### 6.3 `.ino` preprocessing

Port Arduino's rule set (not the reference implementation's regex, ours must match the IDE):
- join tabs: main tab first, others alphabetically, each behind `#line 1 "<tab>.ino"`;
- `#include "arduino.h"` once;
- prototype block for every function the tabs define, inserted ahead of the first function,
  each behind a `#line` pointing at its definition;
- skip: templates, class members, namespaced functions, functions the sketch declares itself,
  signatures naming later-declared types, `#if`-guarded functions (prototype goes inside a copy
  of the same conditions);
- default arguments move to the prototype and are blanked, column-for-column, in the definition.

**Acceptance:** for the eval corpus (§9), the preprocessed output must compile identically to
`arduino-cli`'s, i.e. the generated `.cpp` in the build dir is semantically equivalent and
diagnostics still point at `sketch.ino:line:col`.

**First multi-file evidence (AVR lane, 2026-11-28)**: `packs/preprocess-avr.mjs` merged a 4-file
fixture (`multifile.ino`, `helpers.ino`, `util.h`, `util.cpp`) in Arduino order and generated the
needed `void reportFromHelper();` prototype from `helpers.ino:2`. Against arduino-cli's wrapped
sketch, clang symbol sets matched **3/3** (0 missing/extra); normalized `#line` overlap was
**12/17** — honest, not byte-equal, diff recorded. Candidate vs no-LTO GCC: `.text` 2,304 →
2,338 B (+1.48 %), RAM 188 = 188, 0 strong undefined. A **167-line big firmware** (64 dispatched
functions, PROGMEM table, `sprintf_P`, `String`, `float`, `Serial`) also passed L1: `.text`
9,446 → 10,040 B (+6.29 %), RAM 234 = 234, flash 10,068/32,256 B. No L2 claim; other families
still need their own multi-file pass. **Extra-library store** added
(`packs/library-store.mjs`, `dist/library-store/`): key `name@version@family@flagsHash`, immutable
copies with sha256, `prewarm/list/verify/get`, catalog-first → local-store-second → named error,
14/14 tests, no runtime server. Shared resolver contract lives in `docs/avr-library-store.md`.
  **STM32 lane added a second, more general preprocessor** (`packs/preprocess-ino.mjs`) with a
  5-file fixture (main + `alpha.ino` + `zeta.ino` + `helper.cpp/.h`): symbols match arduino-cli's
  oracle exactly (defined + undefined, including `helper.cpp`), though output is not byte-equal
  (oracle uses absolute `#line` paths and later prototype insertion). A 1,195-line / 120-function
  big firmware (256-entry uint32 + 64-entry float tables, `String`, float/Serial) passed L1:
  `.text` 15,172 → 15,388 (+1.42 %), `.data`/`.bss`/`.rodata` 0 % delta, 0 unresolved. Gaps:
  default args, `#if`-guarded functions, multi-line/template signatures, and globals defined in
  later tabs (need explicit `extern`) — all M1 work. No WASM wiring or L2.
  **RP2040 lane added a 3-tab + `.cpp/.h` fixture** (`packs/preprocess-rp2040.mjs`): symbols
  `loop/setup/tabA/tabB` match arduino-cli, byte-equal=false (honest), L1 text −0.34 %/RAM
  −1.75 %, 0 unresolved. A 373-line big firmware (Wire + SPI + String + float, 256-byte table)
  passed L1: text +0.36 %, RAM +2.80 %, flash +0.21 %, 0 undefined. A real unmodified Wire
  library pack (43,355 B, sha `f2d46b6b…`) plus `packs/rp2040-library-store.mjs` gives
  catalog → local store → `LibraryNotFound`, 7/7 tests; frontend `src/compile/library.ts` must
  still implement the resolver. No L2, no `ready`.

### 6.4 Libraries (client side)

`library.ts` responsibilities — full spec in §5.3 / `docs/library-spec.md`:

1. Partition/order: sketch dir → core → variant → libraries (arch-matching first, then
   alphabetical) — **must match arduino-cli** or header shadowing flips.
2. Modern layout `src/**` recursive; legacy `utility/` handling.
3. `library.properties` → name/version/arch/depends; missing file → legacy heuristic.
4. `architectures=` filter against the family's arch string; `*` passes.
5. `depends=` BFS against `catalog.json`; unresolved → named error.
6. Manifest (`library.txt` in the project, backward compatible):
   `Name@version`, `github:owner/repo@<sha>`, `zip:sha256:<hash>`.
   A GitHub URL is resolved once and rewritten to the commit SHA.
7. Fetch: catalog pack → GitHub (CDN/raw, else "download the zip and drop it") → upload.
8. Compile only what the pack does not cover; each object cached by `(source, argv)`.

### 6.5 Caching (keys are the contract)

| What | Where | Key | Invalidated by |
|---|---|---|---|
| `clang.wasm` bytes | Cache API | `/toolchain/<version>/clang.wasm` | version unused / storage eviction |
| core pack | Cache API | `(family, fqbn, coreVersion, flagsHash)` | core bump, flag change |
| library pack | Cache API | `(lib, version, family, flagsHash)` | version/flag change |
| per-source object | Cache API | `sha256(text) + argv` | text or flags change |
| built ELF | memory (session) | `(board, fileSignature)` | any file byte, any lib SHA |
| compile result | memory | `hash(code, files, fqbn, libs)` | any input |

`fileSignature` = hash of every file name + every byte + resolved library SHAs + toolchain
version + pack hashes. An undo returns to `reuse`; a keystroke produces `build`.

### 6.6 Packaging per family

| Family | Steps | Notes |
|---|---|---|
| `avr` | `llvm-objcopy -O ihex` | runner consumes `.hex`; `.elf` for debugging |
| `rp2040` (ARM) | prepend `boot2.bin` at 0x10000000, then wrap in UF2 (256-byte blocks, family ID 0xe48bff56) | `.uf2` + `.elf` |
| `rp2040` (RV32) | same, Hazard3 boot2 | verify FLASH offset on the RV32 image |
| `stm32` | ELF as-is (`ELFBASE64:`) | runner also accepts hex. **Measured**: `llvm-objcopy -O binary` on the STM32 ELF yields **402,655,896 B** (gap to the RAM `PT_LOAD` at `0x20000000`); use section-scoped `-j` copies (14,208 B) if a binary is needed. L1 consumes the ELF, so M0 is unaffected. |
| `esp32` | `llvm-objcopy -O binary` → ESP app image (header: magic 0xE9, segment count, flash mode/size/freq, entry; segment headers; checksum; optional SHA256 at 0xb0) → merge `[bootloader @0x1000][partitions @0x8000][boot_app0 @0xe000][app @0x10000]` | **Measured 2026-11-27**: for `esp32:esp32:esp32` the bootloader is at **0x1000** (0x0 only for C3); flash args `dio/80m/4MB`; a plain `llvm-objcopy -O binary` writes **281,018,880 B** because LOAD LMAs are 0x3f4…/0x500…, so a real segment writer is mandatory. **Byte-exact writer verified 2026-11-27** (`packs/esp-image.mjs` + `esp-merge.mjs`, ESP32 lane): app.bin `6c9e199e…08968acce8` and merged.bin `f41c475e…4f1e95` reproduce esptool byte-for-byte. Exact gotchas: `max_rev_full` at 0x11, padding segments inherit the split RAM segment address, checksum alignment `(16-1)-(pos%16)`. Offsets come from `plan.json`; **must** match the backend's `merged.bin`. |
| `retro` | out of scope | unchanged |

**Acceptance:** the artifact is accepted by the existing runner without changes, and the
engine reaches the same state as with the reference artifact.

### 6.7 Diagnostics

- Parse clang/lld stderr into `{file, line, col, severity, message, snippet}`.
- Map `/project/...` back to editor tabs; `/lib/<name>/...` opens the library file read-only.
- A **trap** (`WebAssembly.RuntimeError`) with prior stderr output is a normal failed step
  (`trapped: true`, `code != 0`); only a trap with empty stderr becomes "the compiler crashed".
- Every dropped/renamed GCC flag appears once in the build log (§7), not as a silent success.

---

## 7. Flag translation matrix (GCC → clang)

The **only** sanctioned place a flag may change. Anything not listed must pass through
verbatim or the build fails loudly.

| GCC flag | clang | Reason / risk |
|---|---|---|
| `-fpermissive` | **drop + log** | AVR recipe ships it; code that relied on leniency is one AVR compatibility risk |
| `-fgnuc-version=<gcc version>` | **add from the pack's `plan.json`** (measured: `-fgnuc-version=14.2.1` for STM32 2.12.0) | Compiler-identity only, not codegen: core headers check `GNUC >= 6.3` and declare `utoa`; without it clang fails with `"GCC version 6.3 or higher is required"` / `conflicting types for 'utoa'`. |
| **AVR `PROGMEM` / `F()`** | **SANCTIONED PACK-LOCAL TRANSFORM (fix verified 2026-11-27)** | clang 21 ignores `__attribute__((progmem))`; `F()` literals landed in `.data` at 0x00800100 instead of flash 0x0000006e. Fix: in the **harvested copy** of `include/avr/pgmspace.h` shipped inside the pack, map `__ATTR_PROGMEM__` → `__attribute__((address_space(1)))` (clang's `__flash`) and make `PSTR` return a generic pointer via an explicit integer round-trip so Arduino's unmodified `F()` cast compiles. Upstream header untouched (sha `5e8af74a…`; transformed copy `d3308d89…`). **No `-D` flags.** Verified: `.data` 42→22 B, RAM 212→192 B (exact no-LTO GCC parity), literals at 0x0068/0x0076 (flash). L2 still needs the `F()` needle; the transform must be idempotent and hash-recorded in `meta.json`. |
| `-flto`, `-fno-fat-lto-objects`, `-fuse-linker-plugin` | drop | We never LTO across the GCC/clang seam |
| `-mlongcalls`, `-mtext-section-literals` | drop | Xtensa: clang reports "unused argument" → `-Werror` failure; literal placement is handled by the linker script |
| `-mdisable-hardware-atomics`, `-mfix-esp32-psram-cache-issue`, `-mfix-esp32-psram-cache-strategy=memw`, `-fstrict-volatile-bitfields`, `-fno-tree-switch-conversion` | **drop + log** (measured 2026-11-27, M0/ESP32) | More GCC-only flags actually shipped by `esp32:esp32@3.3.10`; clang rejects them verbatim. `-fstrict-volatile-bitfields` and `-fno-tree-switch-conversion` also bit the RV32 C3 control. |
| `-mrelax`, `-mcall-prologues` | drop | AVR, unsupported |
| `-fintegrated-as` | **keep** on Xtensa | Espressif's driver otherwise hands `.s`/`.S` to `xtensa-esp32-elf-clang-as`, which WASI cannot spawn. The reference implementation found this the hard way; it is a target flag, not a sketch flag. |
| `-Wno-error=narrowing` | `-Wno-narrowing` | Spelling mismatch is a hard error under `-Werror` |
| `-Wl,--gc-sections`, `-Wl,-Map=…` | pass to `ld.lld` (strip `-Wl,`) | supported |
| `-std=gnu++11/gnu++17`, `-fno-exceptions`, `-fno-rtti`, `-fno-threadsafe-statics`, `-ffunction-sections`, `-fdata-sections`, `-Os`, `-g` | keep | ABI-affecting — must equal the pack's |
| `-mmcu=…`, `-mcpu=…`, `-mthumb`, `-mfloat-abi=soft`, `-mfpu=none` | keep | target selection |
| `-D…`, `-I…`, `-U…` | keep, order preserved | include order is part of the contract |
| `-fshort-enums`, `-fpack-struct=…`, `-malign-…` | **match GCC exactly** (copy from the pack's `plan.json`; add the flag to clang if the core was built with it) | These change struct layout. A GCC-core/clang-sketch mismatch **links fine and corrupts at runtime** — §9 L2 is the only gate that catches it. Verify per family against `compile_commands.json`, do not assume. |
| `__INT32_TYPE__` / `__UINT32_TYPE__` predefined macros | **harvest from the pinned GCC's `-dM -E` output and carry in `plan.json`** (candidate `-D__INT32_TYPE__='long int'`) | Measured 2026-11-27 (M0/ESP32-C3 with *system* clang 21, no Xtensa backend): clang defines `uint32_t` as `unsigned int` (`j` mangling), Espressif GCC as `unsigned long int` (`m`) → `HardwareSerial::begin(…j…)` vs `…m…` unresolved. This is R8, not a linker bug. **Experiment verified 2026-11-27**: overriding both macros from the pinned GCC (`long int` / `long unsigned int`) changed the sketch symbol to `…Emmaabmh`, matching the core; the unresolved symbol disappeared (8→7 unique link errors). No L1 claimed. The translation must be harvested into `plan.json` and `flagsHash` recomputed before shipping; prefer the Espressif fork's own definitions if they already match. Never hand-type it outside `plan.json`. **`packs/esp32-plan.mjs` now implements this**: it runs the pinned GCC's `-dM -E`, emits both macros, harvests compile/link argv with placeholders, computes canonical `flagsHash = cb661e7b…aa1aa2`, refuses hand-added flags, and its plan reproduces the GCC-matching symbol (tests all pass). |
| `--param=…`, `-fno-fat-lto-objects` | drop + log | GCC-only tuning |

**Float ABI must match the real core, never a blanket rule** (corrected 2026-11-27):
- Read `-mfloat-abi` / `-mfpu` from the pack's `plan.json` (harvested from the real
  `compile_commands.json`) and pass the *same* values to clang. **STM32 F4 is hard-float**:
  `arduino:stm32@2.12.0` `Nucleo_64:pnum=NUCLEO_F411RE` sets
  `-mfpu=fpv4-sp-d16 -mfloat-abi=hard` (boards.txt). Compiling that sketch with soft float
  would pass floats in different registers than the GCC-built core expects — a silent L2
  failure, not a link error. F1/G0 stay soft-float; check per board, not per family.
- Where the engine does **not** model the FPU, force soft float for the *whole* pack (core
  rebuilt with GCC using soft float) or block that board's `ready` gate — never mix.
- Xtensa has no `-mfloat-abi` in the Espressif driver: use
  `-Xclang -target-feature -Xclang -fp` to disable the FPU (the reference implementation found
  an FPU instruction halts boards whose model has no FPU). ESP32-S3 is the one exception where hardware FP may
  be modelled — verify against the engine before allowing it.

**Two more seam checks (added 2026-11-27, from the GCC→LLVM migration evidence):**

1. **Global constructors**: GCC and clang emit different `_GLOBAL__sub_I_*` symbol/section name patterns. The pack's linker script must `KEEP()` both shapes, or C++ static constructors in libraries silently land in RAM / disappear. Check the canary's `.init_array` against the reference ELF.
2. **LLD is stricter than GNU `ld`** about linker scripts: `KEEP(*libgcc.a:...)`, section names containing spaces, overlapping LMAs, and `i` attributes on memory regions are accepted by GNU ld but rejected or reinterpreted by `ld.lld`. Every harvested `link.ld` is a M0/M1 test input, not a file to copy blindly. Espressif's Xtensa lld has known LD-script differences from GNU ld — that is part of risk R1, not a footnote.
   **Measured transforms (M0/STM32)**: move `MEMORY {}` above symbol assignments (`_estack = ORIGIN(RAM)…`), strip `(READONLY)` attributes (`symbol not found: READONLY`), merge the variant + system scripts while keeping `INSERT AFTER .bss` (lld has no `--default-script`), and ship a NEW lld-compatible AVR script for `KEEP(SORT(*)(.ctors))`. **Measured (M0/ESP32, 41 scripts probed)**: the only true syntax rejection was C3 `memory.ld:84` using `ORIGIN(rtc_data_seg)` three lines before `REGION_ALIAS("rtc_data_seg", …)`; `KEEP(SORT(...))`, `SORT_BY_INIT_PRIORITY`, `EXCLUDE_FILE`, `ASSERT`, `ABSOLUTE(.)`, `ALIGNOF(.)`, `>region`, `AT>`, `FILL/ALIGN` all parse unchanged. `packs/transform-esp32-ld.mjs` writes pack-local copies with the three RTC aliases moved above first use; upstream shas unchanged. Transformed scripts live in the pack — upstream core files stay untouched.

---

## 8. Family rollout and gates

Order is by risk, not by popularity. **Do not start the next family until the previous one
passes its gate.**

| # | Family | Why here | Gate (all must pass) | Fallback if gate fails |
|---|---|---|---|---|
| 1 | `stm32` (F4 first, then F1) | plain objects, no LTO, small core, runner takes ELF | §9 L1+L2 for 8 sketches | block family, keep reference path |
| 2 | `rp2040` (ARM) | no LTO, needs boot2 + UF2 | L1+L2, UF2 accepted by runner | block ARM Pico |
| 3 | `avr` | core + libs must be `-fno-lto`; clang AVR vs core inline asm | L1+L2, `-fpermissive` failures enumerated | block AVR only |
| 4 | `rp2040` RV32 | same pipeline, different backend + Hazard3 boot2 | L1+L2 | block RV32 variant |
| 5 | `esp32` (S3, C3, classic LX6) | Xtensa lld, literal-pool reach, GCC blobs, image merge | L1+L2 + merged `.bin` accepted | **ship prebuilt ELF fallback** and say so in the UI |

The ESP32 risk is real and must be measured, not argued: `-mlongcalls` is dropped, and
`call8` has a 256 KB reach while the Arduino-ESP32 app is far larger than the reference's
1.5 KB runtime. If `ld.lld` cannot insert thunks for out-of-range `R_XTENSA_SLOT0_OP`, ESP32 stays on
the prebuilt-ELF path. This is an accepted outcome, not a failure of the project.

---

## 9. Evaluation against **real firmware**

The reference is the artifact `arduino-cli` + the official GCC toolchains produce today —
exactly what the backend compiles now. Every browser build is compared against it, per board,
per sketch.

### 9.1 Reference production (CI only)

```
eval/golden/<family>/<board>/<sketch>/{artifact.hex|uf2|bin|elf, sizes.json, serial.txt, telemetry.json, sha256}
```

Produced by `scripts/eval-reference.mjs` on the same pinned cores. Regenerated on every core
bump. Committed as **hashes + traces**, not as binaries (binaries live on the static origin;
the repo keeps `sha256` + the trace).

### 9.2 Corpus (per board, ~8–12 sketches)

| # | Sketch | Proves | Evidence |
|---|---|---|---|
| 1 | Blink | GPIO out, timing | LED telemetry toggles at the requested period |
| 2 | Serial echo | UART TX/RX | byte-for-byte transcript |
| 3 | `Wire` scan + SSD1306 | I2C, pack linkage | `vramFillPercent` from the host device model |
| 4 | MAX7219 over SPI | SPI | host MAX7219 model shows the digits |
| 5 | Pot → ADC | ADC | guest value equals host-injected voltage (±1 LSB) |
| 6 | PWM LED | timer/PWM | host LED brightness |
| 7 | DHT22 | bit-banged timing | `DHT_READ` with exact `24.00/50.00` |
| 8 | WS2812 (NeoPixel/FastLED) | cycle-exact output | host NeoPixel telemetry (R,G,B) |
| 9 | Floating point | soft float | printed values equal the reference |
| 10 | `String` + heap | libc/allocator | transcript + no crash |
| 11 | Assembly tab (AVR/ARM only) | `.S` path | transcript |
| 12 | WiFi connect (ESP32 / Pico W) | networking + core | gateway DORA + `192.168.4.2` |

Reuse the needle each column already asserts in `matrix.md` (e.g. `PICOSWEEP_TICK`,
`F4SWEEP_TICK`, `F1ADC_VAL:`, `DHT_READ`, `PICO_PIO_TICK`) — do not invent new evidence
vocabulary.

### 9.3 Levels

| Level | What is compared | Pass criterion |
|---|---|---|
| **L1 — build** | link success, unresolved symbols, section sizes, ELF validity | 0 unresolved; `.text` within **+25 % / −10 %** of reference; RAM within **±10 %**; artifact parses in the runner. Compare **summed section bytes**, not file size: `ld.lld` writes NOBITS `.stack_dummy` at a different file offset than GNU ld (measured: +186,656 B stripped ELF on Pico with equal section bytes). |
| **L2 — execution** | serial transcript + peripheral telemetry + engine state | transcript matches after timestamp normalization; every needle from §9.2 exact; timing within **±5 %** for `delay`-based tests, **±20 %** for cycle-tight ones (DHT/WS2812) with decoded values exact |
| **L3 — hardware** | real board (optional, release gate) | same transcript on a physical Uno / Pico / Blue Pill / ESP32; manual, recorded in `eval/hil/<date>.md` |

### 9.4 Harness

`eval/run.mjs`:

1. build the sketch three ways — `reference` (arduino-cli), `browser` (wasm; headless Chromium
   against the dev server), and optionally `pack-linked` (browser + prebuilt core/lib packs);
2. load each artifact into the **same** engine/runner via the existing headless harness;
3. capture `serial.txt`, `telemetry.json`, and the matrix needles;
4. diff and write `eval/report/<family>/<board>.json`.

The harness must exercise the same code path the app uses (`src/compile/client.ts`), not a
test-only reimplementation — otherwise it proves nothing.

### 9.5 Report format

```json
{ "board":"openhw-pico", "sketch":"i2c-ssd1306", "toolchain":"clang-v1",
  "reference":{"sha256":"…","text":10432,"ram":2104,"serial":"…"},
  "candidate":{"sha256":"…","text":11201,"ram":2136,"serial":"…"},
  "deltas":{"textPct":7.4,"ramPct":1.5,"serialMatch":true,"needles":{"PICO_OLED_READY":true}},
  "verdict":"pass", "level":"L2", "notes":["-fpermissive dropped: 0 affected files"] }
```

### 9.6 CI gates

- `eval` runs on every PR touching `src/compile/**` or `wasm-compiler/**`.
- A family is `ready` only when **all** its corpus cells are `pass` at L1+L2 and the report is
  committed. The app reads `ready` from `families.json`; not-ready families keep the
  reference/prebuilt path and say why in the build panel.

### 9.7 Board coverage table (fill as gates pass)

| Family | Boards to cover | Corpus | L1 | L2 | HIL | ready |
|---|---|---|---|---|---|---|
| stm32 | F401, F411, F429, 6× F1 | 12 | F401 + F411 + F429 + F1 Blue Pill L1 PASS (native seam) | Wokwi blocked (API 1006) | ☐ | ☐ |
| rp2040 | pico, pico W, pico ETH, pico2, pico2 W | 12 | pico / pico W / pico2 ARM L1 PASS | Wokwi PASS pico + pico2 ARM | ☐ | ☐ |
| avr | uno, nano, mega, leonardo, attiny85 | 12 | all five L1 PASS (attiny85 via pinned ATTinyCore:avr@1.5.2, FQBN `chip=85,clock=8internal,LTO=disable`) | Wokwi PASS uno | ☐ | ☐ |
| rp2040-rv32 | pico2 rv32 | 8 | firmware + real core pack, L1 PASS native (pack-local SHF_ALLOC fix; text +0.29 %, RAM −0.13 %, 0 unresolved) | Wokwi simulator has no Hazard3 RISC-V | ☐ | ☐ |
| esp32 | esp32, s3, c3, c6 (+ P4) | 12 | classic archive-backed + browser build; no §9 L1 family claim | Wokwi PASS classic/C3/S3/C6/P4 | ☐ | ☐ |

**Evidence status (2026-11-29, external simulator, not `ready`):** native clang↔GCC seam L1 passed
on 8 boards, browser pack-driven compile passed for AVR/RP2040/STM32/ESP32(classic+C3), and Wokwi
serial-needle L2 passed on AVR Uno, RP2040 Pico, Pico 2 ARM, ESP32 classic/C3/S3/C6/P4 with
firmware sha256 unchanged before/after each upload. STM32 Wokwi L2 is blocked by a transport
1006 API error (both our ELF/hex and GCC reference); Pico 2 RISC-V firmware compiles but Wokwi's
RP2350 model runs ARM only. Attiny85 remains a named stub (board absent in core 1.8.8). L3 physical
hardware testing has not been done. **No `ready` flag was flipped** — the app engine's §9.4
harness is still absent. Library coverage is now `data/fqbns.json` with **14 FQBNs × exactly 100
rows** (1,400 rows; 64 genuinely packed, rest honest statuses), verified 9,289/9,289 checks.

---

## 10. Performance budgets

| Scenario | Budget | Reference point (external reference, **measured 2026-10-26**, `/fast`) |
|---|---|---|
| first build ever (cold, 80 MB toolchain + packs) | ≤ 12 s on desktop Chrome | 3.6–4.2 s unthrottled (**14.8–16.1 s** at 4× CPU + 20 Mbit/s, ~15.6 MB brotli on wire) |
| return visit (toolchain cached) | ≤ 3 s | 2.6–3.3 s unthrottled (4.7–6.5 s throttled) |
| edit + Run (same session) | ≤ 500 ms **stretch** — not the reference baseline | **0.9 s** unthrottled (1.0–1.5 s throttled); the older 210 ms figure is stale |
| Run without edits | 0 compile | 0 |
| memory ceiling | ≤ 1.5 GB wasm heap; degrade gracefully below | — |

If a family exceeds the cold budget by >2×, its packs are too big — split the pack or move a
library back to in-page compilation.

**Measured cold-path blocker → mitigated (2026-11-27, RP2040 lane):** the accepted rpipico
pack was 14,679,678 B brotli (77,631,488 B raw tar, ~1,953 headers); toolchain ~15.6 MB +
pack ≈ **30,279,678 B → 12.11 s download-only at 20 Mbit/s**, projecting **20.7–22.0 s**
first run vs the reference's 14.8–16.1 s. `packs/prune-pack.mjs` fixed it: reachable headers
(241 from the canary + public core API; 888 kept) and object archives thin-split to the union
of GNU ld **and** ld.lld link maps (46 `core.a` members), brotli q11 → **1,864,253 B
(−87.30 %)**, sha256 `ae94f106…fafe152`, same flagsHash. Canary still compiles/links with
**0 unresolved globals** (7/7 tests); a missing header/object throws `OmittedPackFileError`
naming the file — never a silent build. Projected first run **15.55–16.85 s**
(−5.13 s), whose upper end is still 0.75 s above the reference envelope. All seconds are
**arithmetic**, not browser measurements: `eval/bench-first-run.mjs` remains a release gate.
The pruned pack is canary-scoped; other sketches need a re-prune or a supplemental pack.
**Long-tail scheme implemented 2026-11-27**: `prune-pack.mjs --for-sketch <file.ino> --mode
delta|full` keys by `sha256(sketch text + every resolved #include)` at
`/supplement/<family>/<flagsHash>/<signature[:12]>/<mode>/pack.tar.br`; measured for
`eval/fixtures/i2c-wire.ino` (signature `7ce963048446…`): **delta 109,393 B** (20 members, no
whole second archive) or full 1,928,054 B. Both link the second sketch with 0 undefined
globals; the base canary still links against the base pack; omitted files name themselves in
`OmittedPackFileError`. No silent fallback to the 14.68 MB pack. The frontend must implement
`plan.extraObjs` merging (not present here). `eval/bench-first-run.mjs --dry-run` validates the
9-step protocol and emits **no timing or verdict** here; browser benchmark remains pending.

**Measurement is a gate (added 2026-11-27):** commit a `eval/bench-first-run.mjs` equivalent that
drives a real Chromium against the app (fresh profile → new tab → third edit, median of 3, plus
a throttled profile: 4× CPU / 20 Mbit-s / 40 ms). The table above is a *target*, not evidence;
no performance claim in `docs/` or the UI ships without a report from this script. Cold time is
dominated by the toolchain download: serve `clang.wasm` with `Content-Encoding: br`, an accurate
`Content-Length`, and immutable caching, and **prune `bundle.json`** (the reference's unpruned
16 MB bundle is mostly headers a freestanding build never opens).

**Native benchmark evidence (2026-11-28, NOT browser §10 data)**: AVR median cold CLI
1,545 ms / warm 1,300 ms / clang+pack 127 ms / 46-pack verify 542 ms. RP2040 median cold CLI
8,197 ms / warm 1,217 ms / clang+pack 1,917 ms / prune+verify 25,186 ms; on-wire bytes
17,802,494 → 7.12 s at 20 Mbit/s (reference toolchain 6.24 s, +0.88 s). Both reports carry
"NATIVE ONLY — not browser; no §10 claim" and are in `eval/bench-avr.json` /
`eval/bench-rp2040.json`. STM32 median: cold CLI 8,086 ms, warm 1,199 ms, clang compile 292 ms,
lld link 30 ms, pack verify 12.7 ms (`eval/bench-stm32.json`, same NATIVE-ONLY banner).
Main-lane store verification: AVR 18/18 (41 real packs from the 50 list), STM32 7/7 (18 real
packs, 516,543 B, flagsHash `7cea0993…7dd7`), RP2040 3 real packs (Wire/SPI/NeoPixel) with 35
installable-not-packed and 12 not-applicable. Every non-packed row has a named reason; no
fabricated hashes. **Browser benchmark now exists but is narrow** (`web/test-browser.mjs`, 19/19
Playwright/Chrome assertions, 2026-11-28): cold AVR Run 954 ms wall / 907 ms worker
(exactly one `clang.wasm` request), thumbv6m 58 ms, unchanged-source Run **0 compile steps / 0
requests**, edit + Run 48 ms with a new ELF sha, all four targets produce real object/ELF bytes,
failed builds show exact stderr and drop the artifact. This uses the **reference clang-v3** and a
**minimal C file** — no Arduino core/library packs, no `.ino` prototype pass, no engine/L2, and
not our own `clang.wasm`; it is not yet a §10 verdict for a real sketch. **Big-firmware browser
test** (`web/test-bigfirmware.mjs`, 20/20): AVR Uno with **8 real library packs** produced a
26,332 B ELF (sha `73dc8eb0…`) — cold 1,882 ms worker / 1,965 ms wall (one clang.wasm fetch + 9
verified pack fetches), unchanged 0 ms compile / 81 ms wall, edit+Run 163 ms / 218 ms. RP2040
pico used the real full + pruned core packs but **no library packs**: cold 1,751 / 1,868 ms,
unchanged 2 / 145 ms, edit 712 / 839 ms. STM32 and ESP32 were not driven in-browser; exact
blockers are recorded (`web/BIGFIRMWARE.md`). **STM32 F1** was added after its pack was fixed
(`plan.json` steps + pack-relative includes): real pack, plan argv used verbatim, **ELF 159,084 B**
(sha `12b8742f…366616e`), cold 2,068 ms / warm 78 ms / edit 818 ms wall; `test-stm32-browser`
13/13. All timings use the reference clang.wasm, not our build; no engine/L2/ready.

**Build-determinism audit (2026-11-28, `eval/verify-cli-all.mjs`, two clean builds per board,
`SOURCE_DATE_EPOCH=0`)**: initially only **5/12** boards were byte-reproducible (4 AVR + STM32
F411); all three RP2040 boards and all four ESP32 boards drifted. RP2040 root cause was entirely
in DWARF: absolute `--build-path`/CWD in `.debug_str` plus GCC's hash-order `.debug_str` pool.
`packs/rp2040-deterministic.mjs` adds `-ffile-prefix-map` + `-frandom-seed` (debug-only, no
codegen change) and now yields byte-identical ELF+BIN+UF2 for pico, pico W and pico 2 across two
clean builds (8/8 tests). STM32 F1 ELF/.bin/.hex are reproducible but `core.a` differs in two
`ar` index-mtime bytes — honestly **PARTIALLY deterministic**. ESP32 root cause was also DWARF:
numbered build path in `.debug_str` plus GCC's per-run debug-string ordering; the only volatile
bytes in app/merged images were the ELF SHA at `0xB0`–`0xCF` and the trailing 32-byte digest
(64 bytes each). Fix: strip `-gdwarf-4 -ggdb` via `--build-property`, keeping flash segments
identical; the worktree run then reported **12/12 boards byte-reproducible** and
`test-esp32-deterministic` 27/27. Caveat: `-g0` changes codegen slightly (classic `.flash.text`
+28 B), so the old debug-based golden hashes are superseded and must be regenerated from the
deterministic path — **done and verified in the main lane**: all four golden files regenerated,
`test-esp32-golden-deterministic` 54/54, `test-esp32-deterministic` 27/27, and
`eval/verify-esp32-cli.mjs` reports 4/4 boards deterministic with matching golden hashes. No
`ready`/L2 claim follows from any of this.

---

## 11. Fallbacks and decommissioning

| Stage | Runtime behaviour |
|---|---|
| family not `ready` | built-in examples run their prebuilt ELF; edits show "compile not available in browser for this board yet" — never a stale binary |
| pack fetch fails, offline | if the pack is cached → build; else the error names the missing pack and offers retry |
| toolchain fetch fails | same, with the version and size |
| browser lacks `SharedArrayBuffer`/Cache API | compile still works (no threads, no cache); only speed degrades |

**Decommissioning**

1. `simulatorService.compileCode()` stops being called; the client uses `src/compile/client.ts`.
2. `openhw-studio-backend/src/controllers/compileController.js` + `routes/compile.js` are
   retained **only** for the CI reference builder (`scripts/eval-reference.mjs`) and local dev;
   the HTTP route is removed.
3. `data/libraries/cache` stays as the source for pack building.
4. `offlineCache` (IndexedDB) is superseded by the ELF key but kept for imported projects.

---

## 12. Risks

| # | Risk | Probability | Impact | Mitigation | Early signal |
|---|---|---|---|---|---|
| R1 | ESP32 `call8` out of range without `-mlongcalls`; plus **no Xtensa backend locally** (clang 21 `-print-targets` has no xtensa; lld 19 `e_machine 94` unsupported) and GNU-ld-only linker scripts (`REGION_ALIAS` used before declaration in C3 `memory.ld:84`). With the INT32 fix + 6 deferred layout ASSERTs, lld 19 links with **0 errors**, but section offsets differ from GNU ld (`.rodata` +0x10000/+0x1888 B, `.eh_frame` +0x11888/+0x330c B, `_heap_start` −0x2410); script diagnostics are **not shippable** and exact parity cannot be reached by script edits alone because object sizes differ. | medium→**confirmed locally** | high | build espressif fork `esp-22.1.4_20260825` + 2 WASI patches (§5.1); pack 57 contributing IDF archives (~82.9 MB); test lld thunks in M1; judge L1 by the §9.3 *size band*, not byte equality; fallback to prebuilt ELF | **Real fork probed 2026-11-27**: asset `clang-esp-22.1.4_20260825-x86_64-linux-gnu.tar.xz` (430,529,640 B, sha `4700ed4e…b0a1`) hash-verified; native clang lists xtensa, real lld links e_machine 94 — **but CALL8 thunks FAIL**: `R_XTENSA_SLOT0_OP out of range: 262143 is not in [-131072, 131071]`. Classic canary compiles with 0 unresolved; lld rejects GNU-ld-only script layout (`.rtc.dummy` location counter backward, IRAM0 overflow). Disk quota stopped late `esp32s3` runtime extraction. R1 confirmed with the correct fork. **Decision 2026-11-27**: 20 flag/link combinations were probed with the real fork (including `-mlongcalls` accepted-but-unused, `-mtext-section-literals`, `+call8`, `--pic-veneer`); none emitted a thunk; lld has no Xtensa thunk path. **No flag fix exists in this version.** ESP32 stays `ready:false` and uses the §11 prebuilt-ELF fallback (`packs/esp32-fallback.mjs`, 13/13 tests, honest UI message, never relabels a failed build as a pass). Revisit only with a newer fork that emits `R_XTENSA_SLOT0_OP` veneers. Exact errors + offsets in `eval/m0/esp32/REPORT.md` |
| R2 | AVR core does not build under clang (`-fpermissive`, inline asm) | medium | high | rebuild core `-fno-lto` with **GCC** (sketch only is clang). `progmem`/`F()` now has a **verified pack-local header transform** (§7), not a flag hack; upstream header stays untouched. `-fpermissive` failures must still be enumerated. | error count in M2 |
| R3 | Library GCC-isms (FastLED AVR asm) | medium | medium | packs first; in-page compile only for small libs | canary failures in `pack-libs` |
| R4 | Pack size (7.5 MB FastLED × families) | medium | medium | on-demand fetch, brotli, debug strip | catalog size report in CI |
| R5 | `ld.lld` rejects avr-libc/newlib relocations | low for ARM (**measured OK for Pico 2026-11-27**; lld accepted `memmap_default.ld` + GCC `libm/libc/libstdc++/libgcc`, 0 strong undefined); untested AVR/Xtensa | high | prove each family in M1/M2 before UI work | unresolved/unknown relocation |
| R6 | Safari/iOS memory ceiling | medium | medium | feature detect; desktop-first message | heap growth in eval |
| R7 | Diagnostics quality (library paths, traps) | high | low | §6.7 + snapshot tests | bug reports "no error shown" |
| R8 | **Mixed-toolchain ABI drift**: GCC-built `core.a` + clang-built sketch (struct layout enums/packing, alignment, `_GLOBAL__sub_I_*`, LLD linker-script syntax) | medium | high | M0 seam proof with native clang (§14); copy ABI flags from `plan.json`; compare `.init_array` and L2 traces; never rely on "it linked" | L2 needle mismatch with a clean link |
| R9 | Licensing of distributed prebuilt core/library packs (AVR core LGPL-2.1, GCC objects under the Runtime Library Exception) | medium | medium | ship source + build recipe alongside packs; get a decision before first publish (§15) | release review |

---

## 13. Repo layout (this folder)

```
wasm-compiler/
  plan.md                     this file
  agent.md                    working contract
  docs/
    library-spec.md           resolution + manifest + pack format
    packaging.md              hex/uf2/esp-merge details
    flags.md                  generated flag table per family
  patches/
    llvm-wasi-portability.patch
    llvm-wasi-close-errno.patch
  toolchain/
    build-wasm-clang.sh
    Dockerfile                pin the build environment
  packs/
    build-cores.mjs
    build-libs.mjs
    pack-format.mjs           shared hashing/serialization
  eval/
    canary/                   per-board canary sketches
    corpus/                   the §9.2 sketches
    golden/                   committed hashes + traces
    run.mjs                   three-way harness
    report/                   generated per-board reports
  .github/workflows/
    toolchain.yml
    packs.yml
    eval.yml
```

Runtime modules (frontend repo):

```
OpenHW-studio-frontend/src/compile/
  worker.ts client.ts protocol.ts wasi.ts toolchain.ts plan.ts prototypes.ts
  library.ts resolve.ts link.ts package.ts cache.ts diagnostics.ts ash.ts
```

---

## 14. Milestones

| # | Milestone | Exit criteria | Est. |
|---|---|---|---|
| M0 | Seam proof, **native clang** | clang-built sketch + real `core.a` → ELF → runs in the engine for **stm32 F411** and **pico**; L2 on Blink + I2C + ADC | 3–5 days |
| **M0 status 2026-11-27** | **L1 PASS for stm32 F411 + rp2040 pico** (0 unresolved, `.text` +0.29 % / −0.35 %, RAM ±1.75 %); AVR L1 builds but **blocked by `progmem`/`F()`**; ESP32 **blocked** (no local Xtensa backend). **L2 not run** — no engine in this workspace. See `eval/m0/SUMMARY.md`. | **Go for M1** per §14 (the two M0 families passed L1). L2 stays a gate before any `ready` flag. | — |
| M1 | `clang.wasm` + WASI host | toolchain job green; Blink for all four targets produced in-page | 2 weeks |
| M2 | Core packs + `plan.json` | stm32 + pico families L1+L2 green, packs published | 2 weeks |
| M3 | AVR family | `-fno-lto` core + libs; AVR corpus L2; `-fpermissive` report | 2 weeks |
| M4 | Libraries (catalog + GitHub + zip) | 40-lib catalog published; FastLED/SSD1306 run from packs; unknown lib compiles in-page | 2–3 weeks |
| M5 | ESP32 | merged `.bin` accepted; corpus L2, or documented prebuilt fallback | 2–3 weeks |
| M6 | Decommission | compile route removed; `eval` gate in CI; `ready` flags wired | 1 week |

Total: **10–14 weeks, 1–2 engineers.** M0 is the go/no-go: if the seam fails on STM32 and
Pico, stop and revisit D2/D3 before spending the remaining 12 weeks.

---

## 15. Open questions

1. Do we publish packs on the same origin as the app, or a separate CDN host? (affects CORS preflight and `Cache-Control` policy)
2. Is the Python/serial monitor expecting `-g` DWARF symbols anywhere (disassembly tab)? If yes, add a "debug" pack variant with `-g1` — size ×3.
3. Does any runner depend on `build.options.json` fields we do not carry in `plan.json`?
4. Library submissions: publish publicly (with review) or keep user uploads local-only? (default: local-only). Tier 2 implemented 2026-11-28 (`src/compile/library-github.ts`): `github:owner/repo@<40-hex-sha>` resolves via `raw.githubusercontent.com` (CORS `*`), verifying published per-file sha256 and canonical tree sha256; API tarball/codeload are unusable in-page (CORS restricted to `render.githubusercontent.com`). Real SSD1306→GFX→BusIO chain: 97 files / 2,327,384 B, 39/39 Node + 10/10 Chrome + 9/9 contract tests; one-version-per-name caught a real store-vs-pin version conflict. No in-page compile or L2 claim. **Tier 3 implemented 2026-11-28** (`src/compile/library-zip.ts`,
`web/zip-upload.js`): `zip:sha256:<hash>` uses WebCrypto hash verification, `fflate` unzip with
path-traversal/symlink/ZIP64 refusal, unmodified source, object cache by `sha256(source)+argv`.
Real SoftwareSerial ZIP: 4,868,612 B, sha `33d60e20…790afe8`; unmodified TU compiled by the
reference clang.wasm into a 5,828 B object (sha `39eb40fd…f00d7d`), exit 0, 0 fake bytes. Wrong
hash, `..`, absolute path, symlink and duplicate-name cases all produce named errors. Node 12/12,
Chrome 16/16. Reference artifact only, no firmware link, no L2/ready. **GCC-only library fix
(2026-11-29)**: FastLED's unmodified AVR asm (`scale8_avr.h` register-pair constraints) makes
clang fail with 260 errors (stderr sha `751e02c2…`); a real unmodified GCC pack was built
(9,233,067 B, sha `f6e75dea…e3b7f3`, source sha `d064b645…1872b`, flagsHash `c258fcb9…`) and
`packs/gcc-fallback.mjs` uses it only when an uploaded ZIP's canonical source sha matches, with
an explicit log line; mismatches throw `GCCSourceMismatchError` carrying the exact stderr. No
GCC-in-browser and no source patching; tests 5/5.
5. `catalog.json` size ceiling — is 200 libraries acceptable in the initial bundle, or trim to 60?
6. (2026-11-27) What licence text/build recipe must accompany a published GCC-built core pack (R9)? arduino:avr core is LGPL-2.1; the reference implementation avoids this by writing its own runtime, which D1 forbids for us.

---

## 16. Tooling survey (2026-11-27) — what we use, what we don't

**No Rust, and no Wasmtime/Wasmer in the page.** Browsers execute WebAssembly in their own JS
engine (V8 / SpiderMonkey / JavaScriptCore); the WASM "engine" is already there. Wasmtime and
Wasmer are standalone Rust runtimes for servers/CI — they cannot be embedded in a web page
(Wasmer's JS SDK just delegates to the browser engine). Rust is not part of this stack. The WASI
host is **TypeScript**, implementing `wasi_snapshot_preview1` imports over an in-memory FS.

| Tool | What it is | Verdict |
|---|---|---|
| `@bjorn3/browser_wasi_shim` | Pure-JS WASI preview-1 shim (`PreopenDirectory`, `File`, fd 0/1/2, clocks) | Optional **reference/starting point** for `wasi.ts`; it implements only a subset, so our custom host is still needed for `fd_fdstat_get`, stale `errno`, etc. |
| `@yowasp/clang` (npm) | Prebuilt clang/lld for WASM + sysroot, ~23 MB compressed, with `-###` glue | **Reference only**, not a substitute: it is built to *target* wasm32; we need AVR/ARM/RISCV/Xtensa backends in the same module (§5.1). Useful for testing the WASI shim. |
| `wasm-opt` (Binaryen), Brotli | Shrink/compress `clang.wasm`; 94 MB → ~15.6 MB on the wire in the reference | **Use** (§10). Strip DWARF/custom sections first; keep `Content-Type: application/wasm`, exact `Content-Length`, immutable cache. |
| `WebAssembly.compileStreaming` + Cache API | Stream compile while downloading; reuse V8 code cache on return | **Use** (§6.1, §6.5). |
| Precompiled headers (`-include-pch`) | A Devtoolry build cut C++ compiles from 5–9 s to 1–3 s by shipping a PCH of common headers | **Candidate for M4/late**: prebuild a PCH of `Arduino.h` + core headers per family, with a strict toolchain-version/flags key and retry-without-PCH on any PCH error. Measure before adopting; never let a stale PCH break a build. |
| `emception`, `avr-gcc-wasm`, `Shubin123/arduino-web`, PCBKit toolchain | Full toolchains in WASM with TS/JS VFS, precompiled real Arduino cores | **Study only** — provenance for pack harvesting and VFS design; we keep clang+lld+real cores (D1/D3). |
| `ccache` / ThinLTO / WASM threads | Incremental cache and parallel compilation | **Not applicable in-page**: no persistent host filesystem, no shared memory by default, one module per version. Caching is our `sha256(text)+argv` object cache (§6.5). |

---

## Appendix A — facts measured for this plan (machine: this workspace)

| Fact | Value | How measured |
|---|---|---|
| AVR core | 24 `.c/.cpp`, 45 files, 336 KB source | `arduino:avr@1.8.8` |
| AVR `core.a` | **347,872 B of LTO IR** (13 `.gnu.lto_*`, empty `.text`) | `ar x` + `readelf -S` |
| AVR Blink+Serial | app 2,134 B flash / 188 B RAM; `.hex` 6,023 B | `arduino-cli compile -b arduino:avr:uno` |
| AVR link line | `avr-gcc … -flto -fuse-linker-plugin -Wl,--gc-sections -mmcu=atmega328p` | `--verbose` |
| FastLED | 30 TUs; 9 s with LTO, **35 s without**; **7.5 MB** stripped objects; 31 MB as LTO IR | `-b arduino:avr:uno`, then `avr-strip -g` |
| Installed cores | avr 1.8.8, rp2040 6.0.0, STM32 2.12.0, esp32 3.3.10 | `~/.arduino15` |
| Reference implementation | `clang.wasm` 80,735,841 B; cold 6.1–7.8 s; warm 1.5–1.8 s; edit 0.21 s | external (reference documentation) |

## Appendix B — `plan.json` schema (v1)

```json
{
  "schema": 1,
  "kind": "core",
  "family": "stm32", "fqbn": "STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8",
  "coreVersion": "2.12.0", "arduinoCli": "1.5.1",
  "target": "thumbv7m-none-eabi", "flagsHash": "ab12…",
  "defines": ["-DARDUINO=10819", "-DARDUINO_ARCH_STM32"],
  "includes": ["/core", "/variant", "/core/api", "/core/system"],
  "steps": [
    { "id": "sketch", "tool": "clang", "argv": ["-c","{{IN}}","-o","{{OUT}}",
      "-std=gnu++17","-Os","-ffunction-sections","-fdata-sections",
      "-fno-exceptions","-fno-rtti","-fno-threadsafe-statics","-mthumb",
      "-mcpu=cortex-m3","-mfloat-abi=soft","{{INCLUDES}}","{{DEFINES}}"] },
    { "id": "link", "tool": "ld.lld", "argv": ["-T","/core/link.ld","--gc-sections",
      "-Map","/build/map.txt","{{OBJS}}","{{LIBS}}","-o","/build/app.elf"] },
    { "id": "objcopy", "tool": "llvm-objcopy", "argv": ["-O","binary","/build/app.elf","/build/app.bin"] }
  ],
  "artifacts": { "elf": "/build/app.elf", "bin": "/build/app.bin" },
  "pack": { "core": "cores/stm32/2.12.0/genf1-bluepill/ab12.tar.br" },
  "notes": ["-fpermissive dropped (0 files affected)"]
}
```

## Appendix C — glossary

| Term | Meaning |
|---|---|
| **core pack** | prebuilt core objects + headers + linker script + boot artifacts for one `(family, FQBN, core version, flags hash)` |
| **library pack** | prebuilt library objects + headers + licence for one `(library, version, family, flags hash)` |
| **flags hash** | sha256 over the ABI-affecting flags/defines; guards every pack link |
| **plan.json** | the command list and file layout a run executes; the only CI→browser contract |
| **reference firmware** | the artifact `arduino-cli` + official GCC produces today; the parity target (§9) |
| **`ready`** | a family whose §9 gate passed; only these expose in-browser compile |

## Appendix D — final SSD1306 browser evidence (2026-11-28/29)

The exact user sketch (`Wire` + `Adafruit_GFX` + `Adafruit_SSD1306`, 128x64,
`display_1(128,64,&Wire,-1)`, `begin(SSD1306_SWITCHCAPVCC,0x3C)`) was built in
headless Chrome at `http://127.0.0.1:8791/` with the five real library packs
selected in the UI (SPI, Wire, Adafruit GFX, Adafruit SSD1306, Adafruit BusIO):

| FQBN | Browser result | ELF bytes | Console errors |
|---|---|---:|---:|
| `rp2040:rp2040:rpipico` | **ok** | 2,637,596 | 0 |
| `rp2040:rp2040:rpipico2` | **ok** | 2,634,816 | 0 |
| `STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE` | **ok** | 170,092 | 0 |
| `STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8` | **ok** | 169,236 | 0 |

No failure was masked: every earlier failed build dropped its artifact and showed
the exact clang/ld.lld stderr. Fixes were all pack-/plan-side and harvested from
real pinned sources, never hand-written flags or upstream edits:

- RP2040 core packs gained the real `ArduinoCore-API/api/**` and GCC 16.1.0 C++
  stdlib headers at the plan-declared paths (`docs/rp2040-core-overlay.md`);
  `meta.json` self-hash removed (browser rejects a stale self-hash that native
  verify had masked). The harvested GCC `__INT32_TYPE__`/`__UINT32_TYPE__`
  defines were added to the sketch step for GCC↔clang `uint32_t` mangling
  parity (`packs/fix-rp2040-abi-defines.mjs`).
- STM32 library packs now list their real unmodified objects in
  `plan.artifacts.objects`, and F1 gained the same harvested ABI defines as
  F411 (`packs/fix-f1-abi-defines.mjs`); the worker's `stmBuild` consumes those
  objects.
- STM32F411 gained a real immutable core pack and the overlay now selects
  `mode=stm32` instead of `firmware-only`.
- The dev-server pack registry was rebuilt so `X-Pack-SHA256` always matches
  the current manifests (fixes `pack hash header mismatch: Wire`), and the
  pruned full-core mount order reversed so the superset `libpico.a` (with the
  real i2c objects) is not shadowed.
- `libIncludeDirs` skips packs that declare `plan.includeDirs`, preventing
  FastLED's `fl/stl/stddef.h` shim from shadowing AVR system headers.

**Full suite:** `node eval/m0/verify-all.mjs` → **58/58 suites passed**
(`eval/m0/VERIFY.md`). `packs/test-rp2040-core-overlay.mjs` 28/28,
`packs/test-fqbn-libraries.mjs` 16134/16134, `packs/test-pack100-stm.mjs` 33/33,
`web/test-gcc-fallback-ui.mjs` 8/8, `web/test-zip-upload.mjs` 16/16.

**Remaining honest blockers (no artifact, no L2/ready claim):** ESP32 SSD1306
links on C3 only; classic/S3/C6 fail with real IDF linker-script/section errors
under the browser's ld.lld (no Xtensa-capable lld locally, GNU driver only in
native verification). L2 app engine remains a stub; Wokwi evidence is external
simulation, not an in-app serial trace; L3 physical hardware not performed.

## Appendix E — ESP32 SSD1306 browser link fixes (2026-11-29)

Three parallel agents diagnosed three distinct GNU-ld-vs-lld divergences. All
three link errors are gone in the browser; every fix is labelled and derived
from real arduino-cli/IDF evidence, with no upstream edit and no `ready` claim.

| FQBN | Before (exact ld.lld error) | After (browser) |
|---|---|---|
| `esp32:esp32:esp32` | `.init_array` overflow in `rtc_slow_reserved_seg` by 4 B | **ok · 13,004,468 B** + 4 MB merged image |
| `esp32:esp32:esp32c3` | (already worked) | **ok · 11,647,988 B** + 4 MB merged image |
| `esp32:esp32:esp32s3` | `sections.ld:182` backward location counter for `.iram0.vectors` | **ok · 8,908,600 B** ELF only |
| `esp32:esp32:esp32c6` | `.fini_array` overflow in `lp_reserved_seg` by 16 B | **ok · 11,882,568 B** ELF only |

**Classic / C6 GC-root shims** (`web/full-worker.js`, gated per board): the real
GNU ld maps show zero `.init_array` inputs and `.fini_array` discarded by
`--gc-sections`; clang.wasm emits both as GC roots, which lld drops into tiny
IDF reserved segments. Classic now **keeps** `.init_array` inside the real
`__init_array_start/end` bracket (one-line script KEEP; the old `/DISCARD/`
deleted the constructor). C6 keeps its documented
`SECTIONS { /DISCARD/ : { ... } }` fragment for the unmatched `.fini_array`,
which has no startup consumer. Fragment hashes
`49fdf625…` (classic negative control) and `a53c9ec5…` (C6); proofs
`packs/test-esp32-classic-lld.mjs` (8/8) and `packs/test-pack100-esp-fini.mjs`.
C6 additionally needs `--no-check-sections` because vanilla lld rejects an
IDF NOLOAD VMA overlap that GNU ld and Espressif's fork tolerate.

**S3 overlay** (`web/assets/esp32/s3-overlay.tar.br`, sha
`1074922d62657e81a73fa2641660472ac892fd1920d8a7be3d883eb8a477121b`): a
documented 16-change pack-local transform of the REAL IDF `sections.ld`
(`82fe0db9…`), mounted via `cfg.auxPacks` so it overrides `/lnk/sections.ld`.
Provenance and all source/target strings are in `web/assets/esp32/s3-overlay.json`
and `docs/S3-SSD1306-LINK.md`; offline proof `eval/esp32/s3-link-proof.mjs`
(exit 0, 0 lld errors, valid Xtensa ELF, 0 strong undefined).

**ELF-only honesty:** for S3/C6 no image/merge path has been harvested, so the
build now returns the real ELF with a visible `targetNote` ("no harvested
image/merge path … firmware ELF only (no flash image fabricated)") instead of
faking a flash image or reporting a misleading failure. Classic/C3 use the real
pack blobs and the existing esptool-compatible writer to produce a 4 MB merged
image.

**Gate:** `node eval/m0/verify-all.mjs` → **58/58 suites passed**
(`eval/m0/VERIFY.md`), including `web-esp32-browser` 21/21. No engine run,
no L2, no `ready` claim.

## Appendix F — cross-board code-type matrix (2026-11-29)

`node eval/m0/browser-matrix.mjs` drives the real UI at `http://127.0.0.1:8791/`
through **8 boards × 5 distinct sketch types = 40 builds**:

| Case | Code exercised |
|---|---|
| `blink` | `pinMode`/`digitalWrite`/`delay`, no libraries |
| `serial-math` | `Serial`, `<math.h>` floats, `String`-style output |
| `wire-only` | `Wire.h` + `Wire.begin`/I2C transaction (one real library pack) |
| `multifile` | two tabs (`sketch.ino` + `helper.h`) with an inline function |
| `ssd1306` | Wire + SPI + GFX + SSD1306 + BusIO, full OLED sketch |

Result: **40/40 builds ok**, 0 console errors. Full per-build ELF bytes/sha256,
status, notes and any stderr are in `eval/m0/browser-matrix.json`. This is
build/compile evidence only — no engine run, no L2, no `ready` claim.

## Appendix G — merged images and constructor correctness (2026-11-29, final)

**S3/C6 images.** Harvested from pinned esptool 5.3.0 target classes and the
real `flash_args`: S3 chipId 9, drom `[0x3c000000,0x3e000000)`, irom
`[0x42000000,0x44000000)`; C6 chipId 13, drom `[0x42800000,0x43000000)`, irom
`[0x42000000,0x42800000)`; both bootloader offset 0x0, no classic workaround,
ELF SHA-256 offset 0xb0. C6 needs its real flash-freq bits (`80m=0x0,40m=0x0,
20m=0x2`). Added as two `CHIPS` rows in `web/esp32-image.js` and widened the
image guard in `web/full-worker.js`. `eval/esp32/s3-c6-image.mjs` 34/34 checks:
the app images and 4 MB merged images are byte-identical to the real arduino-cli
artifacts. Browser: all four ESP32 boards now produce a 4,194,304 B merged.bin
(0xE9 app header) — no ELF-only note remains.

**Constructors.** Classic's real IDF `sections.ld` brackets only `.ctors`
between `__init_array_start`/`__init_array_end`; clang.wasm emits `.init_array`.
The old `/DISCARD/` shim avoided the overflow but deleted the constructor. The
collected `classic-overlay` now contains the real script plus ONE proven line
`KEEP (*(EXCLUDE_FILE (*crtend.* *crtbegin.*) .init_array))` inside that
bracket (deployed script sha `73d402f1…`, aux pack sha `f5095cf6…`). C6's real
script already brackets `.init_array`, so its constructor was never lost; only
the unmatched `.fini_array` (no script placement, no startup consumer) is
discarded. `packs/test-esp32-global-ctors.mjs` 27/27 proves static bracketing
(`_GLOBAL__sub_I_sketch.cpp` between start/end; 11/11 classic and 14/14 C6
bracket pointers resolve to real ELF symbols) and that the real
`libesp_system.a:startup.c.obj` consumes those symbols. S3's proof is in
`docs/S3-SSD1306-LINK.md`. No Wokwi run: no token available in this session.

**Final gates:** `node eval/m0/verify-all.mjs` → **58/58 suites passed**;
`node eval/m0/browser-matrix.mjs` → **40/40 builds ok** (8 boards × 5 sketch
types, 0 console errors). No engine run, no L2, no `ready` claim.

## Appendix H — real L2 execution evidence (2026-11-29)

No frontend repo is required: the emulator binaries are the runner. The real
adapter is `eval/adapters/engine.mjs` (`ADAPTER_PRESENT=true`), and `eval/run.mjs`
now executes the **candidate** artifact (`OPENHW_CANDIDATE_ARTIFACT`), never the
reference, and can generate reference evidence from a real run
(`OPENHW_REFERENCE_ARTIFACT`). Needles are seeded only from tokens genuinely
captured from browser-built firmware.

| Family/board | Runner | Real browser-built artifact | Needle |
|---|---|---|---|
| avr/uno | avr8js 0.21.0 (offline module) | `uno.elf` sha `793059d9…` | `AVR-M0-CANARY` |
| rp2040/pico | native picoemu (`-arch m0+`) | ELF sha `f2489eb1…` | `PICOSWEEP_TICK` (201 lines) |
| rp2040/pico2 | native picoemu (`-arch m33`) | ELF sha `c3c7cf04…` | `PICOSWEEP_TICK` (224 lines) |
| esp32/c3 | esp-emu (`--chip esp32c3`) | merged.bin sha `69c97308…` | `M0_ESP32_CANARY` |
| esp32/c6 | esp-emu (`--chip esp32c6`) | merged.bin sha `eed0ec3a…` | `M0_ESP32_CANARY` |
| stm32/bluepill | local `stm32f1-emu` JS/WASM core | candidate ELF sha `6a4d46a4…`, ADC inject 1650 mV on A0 | `F1ADC_VAL:` |

All runs verified firmware SHA-256 unchanged before/after and wrote real
`serial.txt`, `telemetry.json`, `needles.json`. Tests: esp-emu 9/9, picoemu
7/7, avr8js 50 checks. **Blocked:** classic ESP32 and S3 (esp-emu rejects
Xtensa; no Wokwi CLI/token); STM32 F1/F411 exact FQBN under QEMU 10.1.5
(RCC ready bits unimplemented) — a QEMU-adapted F411 canary does emit
`F4SWEEP_TICK` but is explicitly NOT an L2 pass for NUCLEO_F411RE. No L3,
no `ready` claim.

## Appendix I — harness-wired L2 (2026-11-29; F1 added 2026-11-30)

`eval/adapters/engine.mjs` is now a REAL adapter (`ADAPTER_PRESENT=true`) that
drives emulator binaries directly — no frontend repo is required. `eval/run.mjs`
executes the **candidate** artifact (`OPENHW_CANDIDATE_ARTIFACT`) and can create
reference evidence from a real run (`OPENHW_REFERENCE_ARTIFACT`); it never
substitutes the reference for the candidate. Needles are seeded only from
tokens genuinely captured from browser-built firmware.

`python3 eval/m0/l2-matrix.py` builds ONE bounded-output canary with both
arduino-cli (reference) and the real browser UI (candidate), downloads the app's
own artifact, and runs the harness:

| Board | Runner | Verdict |
|---|---|---|
| uno | avr8js 0.21.0 | **L2 pass** (needle + serial match) |
| pico | native picoemu `-arch m0+` | **L2 pass** |
| pico2 | native picoemu `-arch m33` | **L2 pass** |
| c3 | esp-emu `--chip esp32c3` | **L2 pass** |
| c6 | esp-emu `--chip esp32c6` | **L2 pass** |
| bluepill | local `stm32f1-emu` JS/WASM core, 1650 mV ADC inject on A0 | **L2 pass** (`F1ADC_VAL:`, serial match) |

Evidence: `eval/m0/l2-matrix.json`, `eval/report/{avr/uno,rp2040/pico,rp2040/pico2,esp32/c3,esp32/c6,stm32/bluepill}/*.json`.
Firmware SHA-256 unchanged before/after every run; raw serial, telemetry and
needles are stored. No needle was invented. The evidence gate re-derives every
needle from serial and refuses empty transcripts, unaudited telemetry and
artifact/SHA mismatches; `node eval/run.mjs --self-test` covers these refusals.
The F1 canary is
`eval/corpus/adc/adc.ino` (plan §9.2 sketch 5), compiled by both arduino-cli
and the browser from the same bytes; the host injects the same analogue value
into both runs through the real core model.

**Remaining honest blockers (not fixable here):** STM32 F411 exact-FQBN
under QEMU 10.1.5 (RCC ready bits unimplemented; a QEMU-adapted F411 canary is
explicitly NOT an L2 pass; F1 now has a real `stm32f1-emu` L2 pass instead);
ESP32 classic/S3 (esp-emu rejects Xtensa, no Wokwi
CLI/token); L3 physical hardware (none available, as stated by the user);
417 of 1400 library rows remain honestly non-packed (inherent: no Library
Manager entry, GCC-only, missing user config, board-inapplicable, RV32 history).
No Xtensa-capable `ld.lld` exists locally; the browser link works via documented,
proven shims. **No `ready` flag.**

**Final gates:** `node eval/m0/verify-all.mjs` 58/58;
`node eval/m0/browser-matrix.mjs` 40/40 (8 boards × 5 sketch types);
`python3 eval/m0/l2-matrix.py` 5/5 L2 passes. Repo reform/docs: `README.md`,
`docs/HOW-IT-WORKS.md`, `docs/DEVICE-MATRIX.md`, `docs/INDEX.md`.
