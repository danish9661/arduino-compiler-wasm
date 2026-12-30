# Integrating `arduino-compiler-wasm` into Separate Emulator Projects

Every emulator repo (UNO R4, STM32 F4, RP2040/Pico, ESP32) can reuse the exact
same self-contained `v0.1.3` family `.zip` bundles — **1 Cloudflare Worker
request per new visitor per release**, strictly SHA-256 verified and cached in
the browser's Cache API (survives hard refreshes).

## 1. Install the tiny SDK

```bash
npm install arduino-compiler-wasm
```

## 2. Configure the source chain (optional self-hosting)

```html
<script>
  window.__bundleConfig = {
    // Optional: serve the family .zip + SHA256SUMS.txt from your own frontend first (0 Worker reqs)
    // localBaseUrl: '/bundles/',
    // Optional: custom mirror(s) (R2 / S3 / own CF Worker) before the default proxy
    proxyBases: [
      'https://arduino-wasm-proxy.muhd-danish9661.workers.dev',
    ],
  };
</script>
```

## 3. Download, verify SHA-256, and cache one family bundle

```js
import {
  fetchLatestManifest,
  pickBundleEntry,
  downloadAndCacheBundle,
  openCachedBundleZip,
} from 'arduino-compiler-wasm/web/bundle-manager.js';

const manifest = await fetchLatestManifest();
const entry = pickBundleEntry(manifest, 'gcc', 'stm32'); // or 'renesas', 'rp2040', 'esp32-xtensa', 'esp32-rv32', 'avr'

await downloadAndCacheBundle({
  entry,
  onProgress: ({ phase, pct }) => console.log(phase, pct + '%'),
});

const bundle = await openCachedBundleZip('gcc', 'stm32');
```

## 4. Which bundle ZIP each emulator uses

| Emulator project | Recommended GCC bundle | Recommended Clang bundle |
| :--- | :--- | :--- |
| **AVR (Uno/Nano/Mega/Leonardo)** | `gcc-avr.zip` (38.6 MB) | `clang-avr.zip` (50.9 MB) |
| **UNO R4 (Minima / WiFi)** | `gcc-renesas.zip` (90.1 MB) | `clang-renesas.zip` (105.5 MB) |
| **STM32 F1/F4/Nucleo/Discovery** | `gcc-stm32.zip` (317.7 MB) | `clang-stm32.zip` (327.6 MB) |
| **RP2040 / RP2350 (Pico / Pico 2)** | `gcc-rp2040.zip` (415.5 MB, incl. `pioasm` + `picotool`) | `clang-rp2040.zip` (399.4 MB) |
| **ESP32 classic / S3** | `gcc-esp32-xtensa.zip` (268.3 MB) | `clang-esp32-xtensa.zip` (265.2 MB) |
| **ESP32 C3/C5/C6/H2/P4/S31** | `gcc-esp32-rv32.zip` (673.7 MB) | `clang-esp32-rv32.zip` (658.8 MB) |

## 5. Cache updates & `HTTP 429` fallback
- `checkBundleUpdate(backend, family)` checks `/latest/SHA256SUMS.txt` without overwriting your cached ZIP — show an **Update now / Later** prompt when `status === 'update-available'`.
- If the Cloudflare Worker ever returns `HTTP 429`, returning users keep compiling offline from Cache API and new users can import a manually downloaded `.zip` via `importLocalBundleZip()`.
