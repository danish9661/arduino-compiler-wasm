// Asset URLs must work both on the dev server (/) and on a GitHub Pages
// project site (/arduino-compiler-wasm/). Derive the prefix from THIS file's
// location — it is imported by both the main thread and module workers.
//
// `assetUrl('/fqbns.json')` returns '/fqbns.json' locally and
// '/arduino-compiler-wasm/fqbns.json' on Pages. No absolute host is baked in,
// so the same bytes can be hosted anywhere.

const self = new URL(import.meta.url);
// In Node-based tests this module is loaded from file://; keep root-relative
// URLs unchanged there so host-side code can still reason about them.
const basePath = self.protocol === 'file:' ? '/' : new URL('.', self).pathname;

function resolveCdnBase() {
  const raw = globalThis.__ASSET_BASE__
    ?? (typeof location === 'object' ? new URLSearchParams(location.search).get('assetBase') : null);
  if (raw && /^https?:\/\//i.test(String(raw))) {
    return String(raw).replace(/\/+$/, '') + '/';
  }
  return null;
}

const HEAVY_ASSET_PREFIX = /^(?:packs|pack100|toolchain|gcc-fallback|stm32-sysroot)/;

export function localAssetUrl(p) {
  return basePath + String(p).replace(/^\/+/, '');
}

export function assetUrl(p) {
  const rel = String(p).replace(/^\/+/, '');
  const cdn = resolveCdnBase();
  if (cdn && HEAVY_ASSET_PREFIX.test(rel)) return cdn + rel;
  return basePath + rel;
}
