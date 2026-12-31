# Architecture & Fix Guide Status

Tracks progress against `@Pranav`'s *fix guide* and *architecture and target
structure* documents (baseline commit `56c3b1a7c`).

| Item | Status | Notes |
| :--- | :--- | :--- |
| **Fix 1: Honest GCC switch** | **Done** | UI routes GCC to `web/gcc-worker.js`; `web/full-worker.js` rejects non-`clang` `compilerBackend` with `E_BACKEND_UNAVAILABLE` and includes `backend:` in `sigInput`. |
| **Fix 2: AVR GCC in browser** | **Done** | Verified 2/2 in Chrome Playwright (`52756950358`, `local` + `cf-worker`). `web/gcc-worker.js` now wires `resolveGccLibraries` (`web/gcc-resolver.js`) and `getCachedGccLib` (`web/gcc-lib-cache.js`). |
| **Fix 2 (non-AVR browser GCC)** | **Done (12/12 CI green)** | `web/gcc-plans.js` wires all 10 exported `browser-plan-*` artifacts (`52777047776`) directly into `web/full-ui.js` → `web/gcc-worker.js`, handling post-gzip `sysroot.tar.gz` + pre-gzip SHA-256 and `-g0` retry for RISC-V `.uleb128`. All **12/12 per-commit workflows** (`ci-clang-*` + `ci-gcc-*`) pass on `main`. |
| **L2 verification suites** | **Active & green (70/70)** | `l2-parity-avr.yml` (`52973480322`, PASS: 4 fresh firmwares × 3 compilers in `avr8js` with `cpu.tick()`). `l2-6families-4fw.yml` (`53012271087`, 6/6 jobs PASS: **280/280** fresh builds across all 70 boards, incl. `esp32s31` on isolated `esp32:esp32@4.0.0`). `l2-all70-parallel.yml` (`52995951846` 69/70 + `53012295042` 8/8 ESP32 incl. `s31` = **70/70** exported plans). |
| **3-tier GCC lib cache & RAM/CPU** | **Done** | Added `web/gcc-lib-precache.js`, `gcc-wasm-build-lib-packs.yml` (`52779091466`), OPFS helpers + preallocated stream buffer + zero-copy `sha256Hex` + `disableCache` CI mode in `web/bundle-manager.js`, sysroot RAM drops, 60 s idle GCC worker shutdown, and `scripts/profile-browser-builds.mjs`. |
| **Shared backend contract** | **Done** | Added `web/backends/interface.js` (`validateBackend`, `normalizeBackendResult`) used by `web/gcc-worker.js`. |
| **Fix 3: ESP32 & Pico verdicts** | **Updated (8/8 link)** | 7/7 `esp32:esp32@3.3.10` boards marked `code-identical` in `data/gcc-wasm-matrix.json`; `esp32-s31` (`4.0.0`) links cleanly with `binutils 2.43.1` `ld.wasm` swap (`53012295042`, `313,968 B` vs `313,984 B` ref; metadata-only section diffs). |
| **Fix 5: Shrink repo & Pages limit** | **Pages done / 0 code `/home/` paths** | GitHub Pages is UI-only (`< 50 MB`, `fdecee8e6`), all 13 `v0.1.5` ZIPs + `SHA256SUMS.txt` live via CF Worker (`eval/pack100/packs` bundled), 88 scripts migrated to `packs/paths.mjs` (0 code `/home/danish1075` paths remain). |
| **Fix 6: Counts, docs & GPL notices** | **Done** | Updated `README.md`, `THIRD_PARTY_NOTICES.md`, `docs/ARCHITECTURE-STATUS.md`, `docs/gcc-wasm-gpl-notice.md`, `docs/bundle-delivery.md`, and 10-page SEO docs site (`web/docs.html` + `web/docs/*`, 11 URLs in `web/sitemap.xml`). GPL-3.0 upstream sources live on `gcc-wasm-v1` (`52767687689`). |
| **Fix 7: Smaller/faster Clang** | **Deferred** | Optional future optimization (AVR LLVM bitcode `-flto`, `clang.wasm` size build). |

## Verification

Run:

```bash
node scripts/check-repo-hygiene.mjs
npm run test:engine
```
