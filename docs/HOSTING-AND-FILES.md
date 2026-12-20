# File Locations, npm Packaging & Self-Hosting Guide

This repository keeps **one canonical copy** of every file (no duplicate build folders in Git). Use this map to find where each required runtime file lives, what ships in the npm package, and how to host the large binary assets on your own website or CDN.

---

## 1. Where every required file lives

| What it is | Location in repo | In npm package? | Notes |
|---|---|---|---|
| Browser UI, Worker, WASI host, preprocessor, diagnostics | `web/` | Yes | Excludes `web/node_modules/` |
| Engine API (`createEngine`, boards, catalog, policy) + `.d.ts` | `src/engine/` | Yes | Entry points defined in `package.json` `exports` |
| Board registry & core library policy | `data/fqbns.json`, `data/core-libraries.json` | Yes | 68 FQBNs |
| Per-board library manifests (100 canonical + extensions) | `data/fqbns/<slug>/libraries.json` | Yes | 6,800 canonical rows + 570 extension rows |
| Unified library catalog | `libraries/index.json` | Yes | 5,202 packed entries |
| WebAssembly compiler + Clang resource headers | `toolchain/clang-v3/clang.wasm`, `toolchain/clang-v3/include.tgz` | **No** (too large; fetched at runtime) | Served from GitHub Pages mirror or your CDN; licenses in `toolchain/` |
| Precompiled core packs | `dist/packs/` | **No** (fetched at runtime) | Brotli `.tar.br` (or `.tar.gz` on GitHub Pages) |
| Precompiled library & extension packs | `dist/packs/libs/` | **No** (fetched at runtime) | Hash-pinned `pack.tar.br` archives (`meta.json`, `plan.json`, `include/**`, `obj/**`) |
| GCC fallback archives | `dist/gcc-fallback/` | **No** (fetched at runtime) | For libraries requiring GCC-specific constructs |
| STM32 GCC sysroot headers | `web/stm32-sysroot.tar.br` | Yes | Pinned newlib/GCC headers for STM32 |

---

## 2. Hosting on your own website or CDN (with GitHub as backup)

GitHub remains the source of truth and GitHub Pages acts as a built-in fallback. To serve the heavy binary assets (published site ~958 MB, under the 1,000 MB Pages ceiling; the full repo also keeps unpublished full core packs) from your own backend/frontend or a CDN (e.g., Cloudflare R2):

### Option A: Assemble a single deploy folder on demand
Run:
```bash
npm run build:output
```
This creates a temporary `output/` folder (gitignored) containing only the required runtime files (`web/`, `src/engine/`, `data/`, `libraries/`, `toolchain/clang-v3/`, `dist/packs/`, `dist/gcc-fallback/`). Copy `output/` to your server and delete `output/` locally when done.

### Option B: Sync directly to Cloudflare R2 / S3
```bash
node scripts/sync-cdn.mjs --dry-run
R2_ENDPOINT="https://<ACCOUNT_ID>.r2.cloudflarestorage.com" \
  node scripts/sync-cdn.mjs --bucket arduino-compiler-wasm
```
This compresses `clang.wasm` with Brotli (`q=11`) and uploads all required static assets with immutable cache headers.

### Required HTTP response headers
- **`clang.wasm`:**
  - `Content-Type: application/wasm` *(required by `WebAssembly.compileStreaming`)*
  - `Content-Length: <bytes>` *(used by the download progress bar)*
  - `Content-Encoding: br` *(if serving Brotli-compressed `clang.wasm`)*
- **All packs & toolchain files:**
  - `Cache-Control: public, max-age=31536000, immutable`
  - `Access-Control-Allow-Origin: *` *(required only if the UI and assets are on different domains)*

---

## 3. Pointing the compiler or npm consumers at your host

- **All heavy assets (toolchain + packs):**
  Set `globalThis.__ASSET_BASE__ = 'https://your-site.com/wasm-assets/'` before loading `web/toolchain.js`, or pass `?assetBase=https://your-site.com/wasm-assets/` in the URL.
- **Toolchain only:**
  Set `globalThis.__TOOLCHAIN_BASE__ = 'https://your-site.com/toolchain/clang-v3/'` or `?toolchainBase=...`.
- **Fallback:**
  If `clang.wasm` fails to fetch from your custom URL, [web/toolchain.js](../web/toolchain.js) automatically falls back to the GitHub Pages / local mirror.
- **Engine API (`npm install arduino-compiler-wasm`):**
  Pass `urlFor(pack, board)` into `createEngine({ registry, catalog, urlFor })` to map `pack.repoPath` / `pack.path` to your hosted URL.

