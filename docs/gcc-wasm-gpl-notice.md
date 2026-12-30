# GCC-WASM GPL-3.0 Compliance, Hosting & Roadmap Notes

## Live Corresponding Upstream Sources (`gcc-wasm-v1`)
Published by `.github/workflows/gcc-wasm-publish-sources.yml` (run `52767687689`) on [`gcc-wasm-v1`](https://github.com/danish9661/arduino-compiler-wasm/releases/tag/gcc-wasm-v1):
- `gcc-7.2.0-source.tar.xz`
- `gcc-14.2.0-source.tar.xz`
- `binutils-2.43-source.tar.xz`
- `SOURCES-SHA256SUMS.txt`
- AVR GCC 7.3.0: [`repath-sim/avr-toolchain-wasm` v1.1.0](https://github.com/repath-sim/avr-toolchain-wasm/releases/tag/v1.1.0)
- Full GPL-3.0 text: <https://www.gnu.org/licenses/gpl-3.0.txt>

## 1. GPL-3.0-or-later compliance checklist
GCC and GNU binutils are licensed under **GPL-3.0-or-later**. Before publishing any GCC-WASM release:
- Publish the matching corresponding source tarball (`*-source.tar`) alongside every binary tarball (`*.tar.gz`).
- Publish `SHA256SUMS` covering both binary and source tarballs.
- Include `LICENSE` (GPL-3.0) and `NOTICE.md` listing exact upstream versions (AVR uses `repath-sim/avr-toolchain-wasm@v1.1.0`, which already bundles `avr-toolchain-wasm-1.1.0-source.tar`).
- Do **not** publish releases until target board verification is complete.

## 2. Hosting & CORS requirements
Direct browser `fetch()` calls to `github.com/.../releases/download/...` can fail CORS checks.
Serve published `.tar.gz` / `.wasm` bundles from a CORS-enabled origin:
- GitHub Pages (project site or companion static repo)
- Cloudflare R2 / S3 + CDN with `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin`
- Serve `*-source.tar` from the same release URL and link to it from the UI/docs.

## 3. Remaining roadmap items
- **RP2040/RP2350 PIO assembler:** `.github/workflows/gcc-wasm-pioasm.yml` builds standalone `pioasm.wasm` (`.pio` → `.pio.h` in-browser for both `clang.wasm` and `GCC-WASM`).
- **RP2040 exact `.uf2` SHA (`picotool`):** `web/elf-package.js` builds valid UF2s; exact byte-for-byte UF2 SHA vs `arduino-cli` needs `picotool` in WASM (or exact block-layout parity in JS).
- **ESP32 merged flash images (`esp32h2`, `esp32p4`, `esp32c5`, `esp32s31`):** All 8/8 ESP32 boards build valid ELFs in `clang.wasm`; `esp32`, `s3`, `c3`, `c6` already build `*-merged.bin`, while `h2`, `p4`, `c5`, `s31` still need merged flash image / `gen_esp32part` configuration.
- **Extra locally installed `arduino-cli` cores (not yet in the 70-board matrix):**
  - `arduino:nrf52@1.0.2`
  - `ATTinyCore:avr@1.5.2`
- **Stale pins in `eval/host-reference/build-reference.mjs`:** Outdated `dist/packs/` SHA pins caused 5/6 failures in `eval/host-reference/reference.test.mjs` — refresh pins after pack updates without changing recorded browser evidence hashes.
