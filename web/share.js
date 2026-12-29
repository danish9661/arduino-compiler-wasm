/**
 * Zero-backend URL-hash project sharing.
 * Encodes the board FQBN, selected options, checked libraries, and sketch tabs
 * as deflated JSON in the URL fragment (`#s=<base64url>`). Browsers never send
 * the fragment to any server.
 */

const HASH_PREFIX = 's=';
const RAW_PREFIX = 'sr=';
const SCHEMA_VERSION = 1;

function bytesToBase64Url(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u) {
  const padded = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deflateBytes(input) {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(input);
  writer.close();
  const ab = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(ab);
}

async function inflateBytes(input) {
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(input);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

export function normalizeShareState(state = {}) {
  const tabs = Array.isArray(state.tabs)
    ? state.tabs
        .filter((t) => t && typeof t.name === 'string' && typeof t.source === 'string')
        .map((t) => ({ name: t.name, source: t.source }))
    : [];
  return {
    v: SCHEMA_VERSION,
    fqbn: typeof state.fqbn === 'string' ? state.fqbn : '',
    options: state.options && typeof state.options === 'object' ? { ...state.options } : {},
    libs: Array.isArray(state.libs) ? state.libs.filter((x) => typeof x === 'string') : [],
    tabs,
    activeTab: typeof state.activeTab === 'string' ? state.activeTab : (tabs[0]?.name ?? 'main.ino'),
    breakpoints: Array.isArray(state.breakpoints)
      ? state.breakpoints.map((b) => Number(b) >>> 0).filter((n) => n > 0)
      : [],
  };
}

export async function encodeShareState(state) {
  const payload = normalizeShareState(state);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream === 'function') {
    const compressed = await deflateBytes(jsonBytes);
    return `#${HASH_PREFIX}${bytesToBase64Url(compressed)}`;
  }
  return `#${RAW_PREFIX}${bytesToBase64Url(jsonBytes)}`;
}

export async function decodeShareState(hashOrUrl) {
  if (!hashOrUrl) return null;
  let hash = String(hashOrUrl);
  const hashIdx = hash.indexOf('#');
  if (hashIdx !== -1) hash = hash.slice(hashIdx + 1);
  else if (hash.startsWith('#')) hash = hash.slice(1);
  if (!hash) return null;

  let jsonBytes;
  if (hash.startsWith(HASH_PREFIX)) {
    const raw = base64UrlToBytes(hash.slice(HASH_PREFIX.length));
    if (typeof DecompressionStream !== 'function') {
      throw new Error('DecompressionStream is not available in this browser');
    }
    jsonBytes = await inflateBytes(raw);
  } else if (hash.startsWith(RAW_PREFIX)) {
    jsonBytes = base64UrlToBytes(hash.slice(RAW_PREFIX.length));
  } else {
    return null;
  }

  const parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
  if (!parsed || typeof parsed !== 'object') return null;
  return normalizeShareState(parsed);
}

export async function buildShareUrl(state, baseUrl = globalThis.location?.href ?? '') {
  const fragment = await encodeShareState(state);
  const clean = String(baseUrl).split('#')[0];
  return `${clean}${fragment}`;
}

export async function readShareStateFromLocation() {
  if (typeof location === 'undefined' || !location.hash) return null;
  try {
    return await decodeShareState(location.hash);
  } catch (e) {
    console.warn('[share] failed to decode URL hash:', e);
    return null;
  }
}
