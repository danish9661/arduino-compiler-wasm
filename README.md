<p align="center">
  <img src="https://raw.githubusercontent.com/danish9661/arduino-compiler-wasm/main/web/logo.jpg" alt="arduino-compiler-wasm logo" width="160" style="border-radius: 16px;" />
</p>

<h1 align="center">arduino-compiler-wasm</h1>

<p align="center">
  <strong>In-browser Arduino &amp; bare-metal firmware compiler (Clang &amp; GCC in WebAssembly)</strong><br>
  AVR · ESP32 · STM32 · RP2040 / Pico · RP2350 · Renesas UNO R4 · 200 distinct libraries (5,582 board-specific builds) · Zero server, zero install
</p>

<p align="center">
  <a href="https://github.com/danish9661/arduino-compiler-wasm/releases/tag/v0.1.5"><img src="https://img.shields.io/github/v/release/danish9661/arduino-compiler-wasm?color=59e2a6" alt="Release v0.1.5"></a>
  <a href="https://arduino-compiler-wasm.danish9661.me/"><img src="https://img.shields.io/badge/demo-live%20web%20IDE-59e2a6" alt="Live Demo"></a>
  <a href="https://arduino-compiler-wasm.danish9661.me/docs.html"><img src="https://img.shields.io/badge/docs-multi--page-00979d" alt="Docs"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT%20%2F%20GPL--3.0%20GCC-blue" alt="License"></a>
</p>

`arduino-compiler-wasm` is the **evidence and compiler-pipeline work for compiling real Arduino
sketches to firmware in a browser**. It contains the immutable core/library packs, the
harvested build plans, the browser worker/toolchain contracts, the website used to run
builds, and the gates and reports that record what was actually measured.

It is **not** a claim that every board is production-ready. Read the boundary below first.

## Honest claim boundary

The evidence in this repo supports exactly two kinds of statements:

- **Build evidence (L1):** a sketch is compiled with `clang.wasm` and linked with `lld`
  against real, hash-pinned GCC-built core/library packs; a real ELF/image is produced with
  a recomputed SHA-256. The full gate currently reports **58/58 suites passed**. All
  **12/12 per-commit family workflows** (`ci-clang-*` and `ci-gcc-*` across `avr`,
  `renesas`, `stm32`, `rp2040`, `esp32-xtensa`, `esp32-rv32`) are **green** on `main`
  (real Playwright browser compiles for canary, multi-file tabs, uploaded ZIP libraries,
  and family built-ins/catalog libraries).
- **L2 simulator evidence:**
  - **`l2-parity-avr.yml` (`52973480322`, PASS):** compiles **4 fresh firmwares**
    (`01-blink`, `02-multifile`, `03-zip-lib`, `04-wire-spi-eeprom`) across **all 3 compilers**
    (`arduino-cli`, `gcc-wasm`, `clang-wasm` = 12 freshly compiled binaries) on `arduino:avr:uno`
    and boots all 12 in Wokwi `avr8js` (with `cpu.tick()`).
  - **`l2-6families-4fw.yml` (`53012271087`, 6/6 jobs PASS):** runs **6 parallel family jobs**
    covering all 70 boards × 4 fresh firmwares: **280/280 passed** (`avr` 16/16 incl. 8/8 `uno`/`nano`
    `EMU_PASS`, `renesas` 8/8, `rp2040` 20/20, `esp32-xtensa` 8/8, `stm32` 204/204 incl. fresh F103
    `EMU_BOOT_OK` in `stm32-emu`, `esp32-rv32` 24/24 incl. `esp32:esp32:esp32s31` on isolated
    `esp32:esp32@4.0.0` config, with strict exit code enforced).
  - **`l2-all70-parallel.yml` (`52995951846` 69/70 + `53012295042` 8/8 ESP32 incl. `s31` = 70/70 PASS):**
    parallel per-board export & `verify-gcc-wasm.mjs` matrix covering all 70 boards; swapping
    `binutils 2.43.1` `riscv32-esp-elf-ld.wasm` resolved the `esp-2.45.0` flex scanner error on
    `esp32:esp32:esp32s31` (`plan.json` 81 KB + `sysroot.tar.gz` 129 MB, artifact `18350115675`).
  - The legacy L2 matrix also passes for **6 boards** (`uno`, `pico`, `pico2`, `c3`, `c6`, `bluepill`).
- **GCC-WASM (Chrome verified!):**
  - **AVR (4/4 boards):** full in-browser `.hex` linking with **exact `arduino-cli` SHA-256** (`gcc-wasm-avr-browser.yml`, run `52756950358`, 2/2 PASS via Cloudflare Worker proxy), plus multi-file and ZIP library inlining in `web/gcc-worker.js`.
  - **Non-AVR browser UI wired (`web/gcc-plans.js`):** auto-resolves exported `plan.json` + `sysroot.tar.gz` (handling post-gzip filenames & pre-gzip SHA-256) into `web/gcc-worker.js` for all 10 exported boards (`renesas`, `stm32`, `rp2040`, `rp2350-riscv`, `esp32`, `esp32s3`, `esp32c3`, `esp32c6`, `esp32h2`, `esp32p4`), with `-g0` retry for RISC-V `.uleb128` assembler errors in debug info.
  - **Non-AVR exact `.bin` SHA-256 in Chrome:** **4/4 PASS** in headless Chromium MEMFS (`gcc-wasm-browser-hash.yml`, run `52773832034`): `renesas-minima`, `stm32-bluepill-f103c8`, `rp2040-rpipico`, and `rp2350-rpipico2-riscv`.
  - **ESP32 (7/7 `3.3.10` + `esp32-s31` `4.0.0`):** 7/7 `3.3.10` boards are `code-identical` (0 code/data diffs, exact `.bin` length; `.debug_line`/`.eh_frame` metadata diff cascades into embedded `app_elf_sha256`). `esp32-s31` (`4.0.0`) links cleanly with the `binutils 2.43.1` `ld.wasm` swap (`313,968 B` vs `313,984 B` ref; `objSecDiffs` only in `.debug_line`, `.eh_frame`, `.riscv.attributes`, `.debug_frame`).
  - **Node/CI exact SHA-256:** 62 of 70 boards in [`data/gcc-wasm-verified.json`](data/gcc-wasm-verified.json).
  - **GPL-3.0 sources:** upstream source tarballs (`gcc-7.2.0`, `gcc-14.2.0`, `binutils-2.43`, `SOURCES-SHA256SUMS.txt`) are published on [`gcc-wasm-v1`](https://github.com/danish9661/arduino-compiler-wasm/releases/tag/gcc-wasm-v1).
- **Bundle Delivery (`v0.1.5`, UI-only Pages):**
  - GitHub Pages ([`arduino-compiler-wasm.danish9661.me`](https://arduino-compiler-wasm.danish9661.me/)) deploys a lean **UI-only** app (`< 50 MB`) + [10-page SEO documentation site](https://arduino-compiler-wasm.danish9661.me/docs.html).
  - All **13 self-contained family `.zip` bundles** (incl. split `esp32-xtensa` / `esp32-rv32`, `eval/pack100/packs` fixes, bundled GCC `.tar.gz`, and `pioasm`/`picotool` inside `gcc-rp2040.zip`) live on [GitHub Releases (`v0.1.5`)](https://github.com/danish9661/arduino-compiler-wasm/releases/tag/v0.1.5), streamed with CORS via Cloudflare Worker, strictly **SHA-256 verified** (zero-copy + preallocated stream buffer), cached in **Cache API** / OPFS, with **opt-in Update now / Later** notifications, `HTTP 429` quota banner, and **Load local ZIP** fallback. See [`docs/bundle-delivery.md`](docs/bundle-delivery.md).
- **Performance & Memory:**
  - 3-tier GCC library acceleration ([`web/gcc-lib-precache.js`](web/gcc-lib-precache.js)): Tier 1 precompiled `.tar.gz` packs inside family ZIPs → Tier 2 IndexedDB cache → Tier 3 adaptive parallel compile queue (`navigator.deviceMemory`).
  - Preallocated response buffering, zero-copy `sha256Hex`, immediate sysroot buffer drops after MEMFS mounting, OPFS streaming helpers for large ZIPs (`esp32-rv32`), zero-copy `Transferable` buffers, and 60 s idle GCC worker auto-termination.
  - Independent open-source tool; **not affiliated with or endorsed by Arduino SA**.

What is **not** claimed:

- **No L3.** No run on physical hardware. Wokwi is a simulator, and so are `picoemu`,
  `esp-emu`, and `stm32f1-emu`; a serial trace from any of them is L2 evidence, not hardware evidence.
- **No `ready`.** L1 alone never flips a board to `ready`. The build gate runs no engine and
  implies no L1→L2 upgrade. L2 is not claimed for STM32 F411, ESP32 classic/S3,
  Pico 2 RISC-V, or any board without a captured serial trace. No fabricated pass, artifact,
  hash, or `ready:true` is written anywhere.
- Every browser-matrix cell is labelled: *"compile artifact only — no engine run, no L2,
  no ready claim."*

## Run the website

The dev server is plain Node (no build step). From the repository root:

```bash
node web/dev-server.mjs
# open http://127.0.0.1:8791/
```

It listens on `127.0.0.1:8791` by default (`PORT` overrides it). Pick an FQBN, edit the
sketch tabs, optionally select packed libraries, then **Build firmware** and download the
ELF or (for ESP32) the merged flash image.

## Run the gates

Full main-lane gate (58 suites, build/evidence verification only — no engine run):

```bash
node eval/m0/verify-all.mjs
# currently 58/58; writes eval/m0/VERIFY.md and eval/m0/verify-results.json
```

Cross-board **browser firmware matrix** — real UI, real packs, real `clang.wasm`/`lld`,
8 boards × 5 sketch types:

```bash
node web/dev-server.mjs          # terminal 1: server must be running
node eval/m0/browser-matrix.mjs  # terminal 2
# currently 39/40 builds ok (ESP32 classic ssd1306: known 4-byte linker overflow)
# writes eval/m0/browser-matrix.json
```

`browser-matrix.json` records per-cell ELF bytes and SHA-256, the exact first stderr line,
console errors, and the honesty note above. A failed build keeps its exact stderr.

**L2 matrix** — compiles each canary both with `arduino-cli` (reference) and the real
browser UI (candidate), downloads the app's artifact, and runs `eval/run.mjs` on both:

```bash
node web/dev-server.mjs          # terminal 1
python3 eval/m0/l2-matrix.py     # terminal 2; needs Playwright + Google Chrome
# currently 6 boards pass: uno, pico, pico2, c3, c6, bluepill
# writes eval/m0/l2-matrix.json and eval/report/<family>/<board>.json
```

## Where evidence lives

| Path | What it holds |
|---|---|
| `data/fqbns.json` | 70-FQBN evaluation registry: core-pack paths, bytes, SHA-256, flagsHash, per-FQBN library manifests. No L2/ready claim. |
| `data/top-100-libraries*.json` | Canonical 100-row library lists (one per family) — names, not downloads. |
| `data/fqbns/<slug>/libraries.json` | Per-FQBN 100-row manifests: packed / installable-not-packed / not-applicable. 7,000 canonical rows, plus 570 extension rows (all compilable core-bundled libraries across ESP32, RP2040, STM32 and Renesas Uno R4, plus NimBLE-Arduino and ESP32 HID Keyboard) for 5,582 packed catalog entries total (200 distinct library names). |
| `dist/packs/` | Immutable, deterministic `pack.tar.br` core and library packs with `meta.json` + `plan.json`. |
| `eval/m0/verify-results.json`, `eval/m0/VERIFY.md` | 58/58 gate result with every suite, exit code and command. |
| `eval/m0/browser-matrix.json` | 39/40 cross-board browser build matrix; the ESP32 classic `ssd1306` cell keeps its exact linker stderr. |
| `eval/m0/l2-matrix.json`, `eval/report/**` | 6-board L2 verdicts and the underlying serial/telemetry/needle reports. |
| `eval/wokwi/L2-REPORT.md`, `eval/l2-esp-emu/` | Simulator execution evidence (L2 only), with explicit no-L3 notes. |
| `eval/m0/stm32/qemu/blocker.json` | Exact-FQBN STM32 firmware vs installed QEMU: blocker evidence, no L2/L3/ready. |
| `docs/` | Design and measurement notes; start at [docs/INDEX.md](docs/INDEX.md). |

## Documentation map

- [docs/HOW-IT-WORKS.md](docs/HOW-IT-WORKS.md) — end-to-end pipeline and honesty rules.
- [docs/engine-api.md](docs/engine-api.md) — `createEngine()`, catalog/resolution API and the compile-host boundary.
- [docs/DEVICE-MATRIX.md](docs/DEVICE-MATRIX.md) — FQBNs, build/L2 coverage tables, blockers.
- [docs/FQBN-LIBRARY-MATRIX.md](docs/FQBN-LIBRARY-MATRIX.md) — all 70 FQBNs: built-in libraries, packed/failed library support, extensions, and bare-metal capability.
- [docs/HOSTING-AND-FILES.md](docs/HOSTING-AND-FILES.md) — where every file lives, npm vs CDN/self-hosting, and required HTTP headers.
- [docs/INDEX.md](docs/INDEX.md) — index of all existing design/evidence documents.
- `.github/workflows/publish.yml` — npm + GitHub Packages release workflow (runs the test gate and `prepublishOnly` index check); `package.json` ships only the runtime modules (tarball ~11.7 MB).

All evidence was read from real files; no number in these docs was invented or rounded up.

## Supported stack & topics

- **Compilers in WebAssembly:** Clang (`clang.wasm` + `lld`) and GCC (`cc1plus.wasm` + `as.wasm` + `ld.wasm`)
- **Board families (70 FQBNs):** Arduino AVR (Uno, Nano, Mega, Leonardo), ESP32 (Classic, S3, C3, C5, C6, H2, P4), STM32 (F1/F4/L4/H7/etc., 51 boards), Raspberry Pi Pico / RP2040 & RP2350 (ARM & RISC-V), Renesas UNO R4 (Minima, WiFi)
- **Ecosystem & workflows:** Arduino sketches, Arduino built-in & third-party libraries (5,582 packed catalog entries), bare-metal firmware builds, WebUSB/ST-LINK/J-Link flashing & SWD debugging, reproducible SHA-256 hash-verified packs, PlatformIO-adjacent embedded workflows
- **Topics:** `arduino` `clang` `gcc` `wasm` `webassembly` `compiler` `cross-compiler` `browser` `esp32` `stm32` `rp2040` `rp2350` `pico` `avr` `renesas` `bare-metal` `embedded` `firmware` `arduino-libraries` `platformio` `reproducible-builds`

## License

Original glue code, engine modules, tests, tooling and documentation are **MIT** — see
[LICENSE](LICENSE). Third-party toolchain artifacts, Arduino cores, libraries and prebuilt
packs keep their upstream licenses and are not relicensed by this project; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and
[toolchain/ATTRIBUTION-clang-wasm.md](toolchain/ATTRIBUTION-clang-wasm.md).
