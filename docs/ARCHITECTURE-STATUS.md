# Architecture & Fix Guide Status

Tracks progress against `@Pranav`'s *fix guide* and *architecture and target
structure* documents (baseline commit `56c3b1a7c`).

| Item | Status | Notes |
| :--- | :--- | :--- |
| **Fix 1: Honest GCC switch** | **Done** | UI routes GCC to `web/gcc-worker.js`; `web/full-worker.js` rejects non-`clang` `compilerBackend` with `E_BACKEND_UNAVAILABLE` and includes `backend:` in `sigInput`. |
| **Fix 2: AVR GCC in browser** | **Done** | Verified 2/2 in Chrome Playwright (`52756950358`, `local` + `cf-worker`). `web/gcc-worker.js` now wires `resolveGccLibraries` (`web/gcc-resolver.js`) and `getCachedGccLib` (`web/gcc-lib-cache.js`). |
| **Fix 2 (non-AVR browser GCC)** | **Done (4/4 exact SHA)** | `gcc-wasm-browser-hash.yml` (`52773832034`) passed **4/4 exact `.bin` SHA-256** inside Chrome (`renesas-minima`, `stm32-bluepill-f103c8`, `rp2040-rpipico`, `rp2350-rpipico2-riscv`). `gcc-wasm-export-plans.yml` (`52777047776`) exported all **10/10** `plan.json` + `sysroot.tar.gz` artifacts (incl. 6 ESP32 boards). |
| **3-tier GCC lib cache & RAM/CPU** | **Done** | Added `web/gcc-lib-precache.js` (Tier 1 ZIP packs, Tier 2 IndexedDB, Tier 3 adaptive concurrency), `gcc-wasm-build-lib-packs.yml` (`52779091466`), OPFS helpers in `web/bundle-manager.js`, sysroot RAM drops in `web/gcc-toolchain.js`/`web/gcc-worker.js`, 60 s idle worker shutdown in `web/full-ui.js`, and `scripts/profile-browser-builds.mjs`. Verified via `gcc-wasm-parity-browser.yml` (`52778481771`, PASS). |
| **Shared backend contract** | **Done** | Added `web/backends/interface.js` (`validateBackend`, `normalizeBackendResult`) used by `web/gcc-worker.js`. |
| **Fix 3: ESP32 & Pico verdicts** | **Updated** | 7/7 `esp32:esp32@3.3.10` boards marked `code-identical` in `data/gcc-wasm-matrix.json` (`.debug_str` diff eliminated on RV32 in `b17e703c6`); `esp32-s31` marked `blocked-ld-flex`. |
| **Fix 5: Shrink repo & Pages limit** | **Pages done / 0 code `/home/` paths** | GitHub Pages is UI-only (`< 50 MB`, `fdecee8e6`), all 13 `v0.1.2` ZIPs + `SHA256SUMS.txt` live via CF Worker, 88 scripts migrated to `packs/paths.mjs` (0 code `/home/danish1075` paths remain). |
| **Fix 6: Counts, docs & GPL notices** | **Done** | Updated `README.md`, `THIRD_PARTY_NOTICES.md`, `docs/gcc-wasm-gpl-notice.md`, `docs/bundle-delivery.md`, and launched 10-page SEO docs site (`web/docs.html` + `web/docs/*`, 11 URLs in `web/sitemap.xml`). GPL-3.0 upstream sources live on `gcc-wasm-v1` (`52767687689`). |
| **Fix 7: Smaller/faster Clang** | **Deferred** | Optional future optimization (AVR LLVM bitcode `-flto`, `clang.wasm` size build) after non-AVR browser GCC linking. |

## Verification

Run:

```bash
node scripts/check-repo-hygiene.mjs
npm run test:engine
```
