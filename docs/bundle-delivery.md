# Bundle ZIP Delivery, Verification & Offline Fallback

This document describes how `arduino-compiler-wasm` delivers large compiler
engines, board cores, built-in libraries, and packed libraries to browsers and
downstream emulator projects without bloating the frontend or npm package.

## 1. Distribution split

| Channel | What it serves | Why |
| :--- | :--- | :--- |
| **npm (`arduino-compiler-wasm`)** | Lightweight JS/TS SDK (`src/engine/`), metadata (`data/`, `libraries/`), browser UI & loader (`web/`), docs, and licenses | Keeps `npm install` fast and small (excludes `toolchain/clang-v3/`, `dist/packs/`, `.zip`, and `.tar.gz` binaries) |
| **GitHub Releases (`v0.1.2+`)** | Self-contained family `.zip` bundles (`clang-<family>.zip`, `gcc-<family>.zip`, `all.zip`) + `SHA256SUMS.txt` | Supports assets up to 2 GiB each with zero storage cost |
| **Cloudflare Worker CORS proxy** | Zero-buffer streaming proxy in front of GitHub Releases (`https://arduino-wasm-proxy.muhd-danish9661.workers.dev`) | Adds `Access-Control-Allow-Origin: *` and proper MIME types (100,000 req/day free tier) |

### Family ZIP slots

Boards map to one of six shared family bundles (so switching between boards in
the same family reuses the same cached download):

- `avr` (Uno, Nano, Mega, Leonardo)
- `renesas` (UNO R4 Minima, UNO R4 WiFi)
- `stm32` (51 STM32 boards)
- `rp2040` (RP2040 ARM + RP2350 RISC-V; `gcc-rp2040.zip` also bundles `pioasm-wasm` and `picotool-wasm`)
- `esp32-xtensa` (ESP32 classic, ESP32-S3)
- `esp32-rv32` (ESP32-C3, C5, C6, H2, P4, S31)

Each slot is keyed as `<backend>-<family>`, e.g. `gcc-stm32` or `clang-esp32-rv32`.

## 2. Cloudflare Worker routes

From [`cloudflare-worker/worker.js`](../cloudflare-worker/worker.js):

| Route | Proxies to |
| :--- | :--- |
| `/<tag>/<file>` | `danish9661/arduino-compiler-wasm` release `<tag>` |
| `/latest/<file>` | `danish9661/arduino-compiler-wasm` latest release |
| `/gh/<owner>/<repo>/<tag>/<file>` | Allowlisted repo (`danish9661/arduino-compiler-wasm`, `repath-sim/avr-toolchain-wasm`) |

Examples:
- `https://arduino-wasm-proxy.muhd-danish9661.workers.dev/latest/SHA256SUMS.txt`
- `https://arduino-wasm-proxy.muhd-danish9661.workers.dev/v0.1.2/arduino-compiler-wasm-v0.1.2-gcc-rp2040.zip`

## 3. Source priority & self-hosting (`window.__bundleConfig`)

[`web/bundle-manager.js`](../web/bundle-manager.js) resolves sources in this order:

1. **`localBaseUrl`** — developer-hosted ZIPs + `SHA256SUMS.txt` served right from your own frontend (0 Worker requests)
2. **`proxyBases`** — optional list of custom mirror URLs (R2, S3, CDN, or your own Cloudflare Worker)
3. **Default Cloudflare Worker** — `https://arduino-wasm-proxy.muhd-danish9661.workers.dev`

Configure before loading the app:

```js
window.__bundleConfig = {
  localBaseUrl: '/bundles/',
  proxyBases: [
    'https://your-mirror.example.com',
  ],
  expectedSha256: {
    // Optional hard-pinned SHA-256 overrides per ZIP filename (64 hex chars)
    'arduino-compiler-wasm-v0.1.2-gcc-stm32.zip': '<64-hex-sha256>',
  },
};
```

## 4. Strict SHA-256 verification (anti-tamper)

Every archive from **every** source — Cloudflare Worker, custom mirror,
frontend-hosted `localBaseUrl`, and user-selected local `.zip` files — is
hashed with WebCrypto `SHA-256` before caching:

- If `expectedSha256` is pinned in `window.__bundleConfig`, the manifest hash
  must match the pinned hash.
- The downloaded or imported bytes must match the expected 64-hex SHA-256.
- Any missing, malformed, or mismatched hash throws `BundleIntegrityError`
  (`code: 'SHA256_MISMATCH'`) and **refuses to write to Cache API**.

## 5. Opt-in update notifications

`checkBundleUpdate(backend, family)` checks `/latest/SHA256SUMS.txt` without
overwriting the cached bundle:

- If no newer version exists → pill shows `cached <slot> v<version>`.
- If a newer version/hash is published → the **Update available** banner appears
  with **Update now** and **Later**.
  - **Update now** streams the new ZIP with progress, verifies SHA-256, stores it
    in Cache API (`arduino-wasm-bundles-v1`), and deletes the old cached version
    *only after* verification succeeds.
  - **Later** dismisses the banner for the session and keeps compiling with the
    cached version.

## 6. Worker quota (`HTTP 429` / `503`) & offline fallback

- **Returning users (cached):** `checkBundleUpdate` keeps the cached bundle
  active (`offline · using v<version>` or `429 · using v<version>`).
- **New users (not cached):** the loader automatically tries the next mirror in
  `proxyBases`. If every source returns `429`/`503`, it throws `BundleQuotaError`
  (`code: 'WORKER_QUOTA_REACHED'`) and displays the quota alert banner with a
  **Load local ZIP** button.
- **Manual offline import (`importLocalBundleZip`):** users can pick a `.zip`
  from disk and verify it against `SHA256SUMS.txt` or a pasted 64-hex SHA-256.

## 7. Current status of the hosted web demo

- **Wired today:** `web/index.html` + `web/full-ui.js` include the bundle
  status pill, `SHA256SUMS.txt` update checker, **Update now / Later** banner,
  `429` quota alert banner, **Load local ZIP** picker, and `window.__bundleConfig`
  support via `web/bundle-manager.js`.
- **Not yet switched over:** the actual compile workers (`web/full-worker.js`
  for Clang and `web/gcc-worker.js` for AVR GCC-WASM) still read individual
  assets from GitHub Pages (`dist/packs/`, `toolchain/clang-v3/`) and
  `avr-toolchain-wasm-1.1.0.tar.gz` via the Worker proxy, respectively.
  Switching those workers to unzip and mount directly from the Cache API family
  `.zip` bundle is the next step once `v0.1.2` finishes publishing.
