# Architecture & Fix Guide Status

Tracks progress against `@Pranav`'s *fix guide* and *architecture and target
structure* documents (baseline commit `56c3b1a7c`).

| Item | Status | Notes |
| :--- | :--- | :--- |
| **Fix 1: Honest GCC switch** | **Done** | UI routes GCC to `web/gcc-worker.js`; `web/full-worker.js` rejects non-`clang` `compilerBackend` with `E_BACKEND_UNAVAILABLE` and includes `backend:` in `sigInput`. |
| **Fix 2: AVR GCC in browser** | **Done** | Verified 2/2 in Chrome Playwright (`52756950358`, `local` + `cf-worker`). `web/gcc-worker.js` now wires `resolveGccLibraries` (`web/gcc-resolver.js`) and `getCachedGccLib` (`web/gcc-lib-cache.js`). |
| **Fix 2 (non-AVR browser GCC)** | **Partial** | All 7 non-AVR toolchains verified 7/7 in Chrome Playwright (`52758011354`) for `cc1plus` + `as` in MEMFS; full `.bin` linking still needs per-board sysroot/core archives & recorded argv JSON. |
| **Shared backend contract** | **Done** | Added `web/backends/interface.js` (`validateBackend`, `normalizeBackendResult`) used by `web/gcc-worker.js`. |
| **Fix 3: ESP32 & Pico verdicts** | **Open (CI/evidence)** | 7/7 `esp32:esp32@3.3.10` boards have 0 code/data diffs (only metadata/SHA micro-diffs); `esp32-s31` (`4.0.0`) `ld.wasm` fails with flex scanner error. Record `exact` vs `code-identical` distinctly. |
| **Fix 4: Evidence & hardware test** | **Open (hardware)** | Refresh `eval/host-reference/build-reference.mjs` pins and record 1 real L3 hardware flash test (Uno or ESP32-C3). |
| **Fix 5: Shrink repo & Pages limit** | **Pages done / git open** | GitHub Pages is now UI-only (`< 50 MB`, `fdecee8e6`), and all 13 `v0.1.2` family ZIPs + `SHA256SUMS.txt` are live via CF Worker. Added `packs/paths.mjs` + `scripts/check-repo-hygiene.mjs`. Moving `dist/packs*` out of git requires a separate backup/migration PR. |
| **Fix 6: Counts & GPL notices** | **In progress** | Updated `THIRD_PARTY_NOTICES.md` with GPL-3.0 official link, browser GCC status, and `repath-sim/avr-toolchain-wasm` v1.1.0 credit. Verified canonical counts: `70` boards, `200` distinct library names, `5,582` packed rows. |
| **Fix 7: Smaller/faster Clang** | **Deferred** | Optional future optimization (AVR LLVM bitcode `-flto`, `clang.wasm` size build) after non-AVR browser GCC linking. |

## Verification

Run:

```bash
node scripts/check-repo-hygiene.mjs
npm run test:engine
```
