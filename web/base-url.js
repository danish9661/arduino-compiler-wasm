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

export function assetUrl(p) {
  return basePath + String(p).replace(/^\/+/, '');
}
