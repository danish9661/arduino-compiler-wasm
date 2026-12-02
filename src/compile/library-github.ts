// @ts-check
/**
 * Browser-only GitHub-SHA library resolver — plan §6.4 / decision D5, tier 2.
 *
 * Manifest form:  github:owner/repo@<40-char commit SHA>[#sha256=<tree hash>]
 *
 * This file is TypeScript (JSDoc-typed) and ALSO valid ESM JavaScript: the
 * browser test server serves it with Content-Type: application/javascript and
 * Node imports it directly. No build step, no runtime server, no auth token.
 *
 * Facts measured in docs/github-tier.md (do not "improve" by guessing):
 *   - api.github.com            CORS `*`   (ref -> SHA, tree listing, authoring)
 *   - api.github.com/.../tarball/<sha>  302 -> codeload.github.com
 *   - codeload.github.com       CORS `https://render.githubusercontent.com` ONLY
 *                               => BLOCKED for any app origin, including the
 *                               redirect from the API tarball endpoint.
 *   - raw.githubusercontent.com CORS `*`   => the ONLY runtime source endpoint.
 *
 * Therefore the runtime never downloads/untars an archive. It fetches the
 * published, pinned file list from raw.githubusercontent.com, verifies every
 * file sha256 and the canonical tree sha256, and only then returns a file map.
 * A missing pin, CORS error, HTTP error or hash mismatch is a NAMED error that
 * carries owner/repo/sha and the exact reason. Nothing falls back silently.
 */

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const RAW_BASE = 'https://raw.githubusercontent.com';
const API_BASE = 'https://api.github.com';
/** Compile-relevant Arduino library sources (modern src/**, legacy utility/**). */
const SOURCE_EXT = /\.(?:c|cc|cpp|cxx|h|hpp|hh|hxx|S|ino)$/i;

/** @typedef {{owner:string,repo:string,sha:string,name:string,version:string,arch:string[],depends:string[],treeSha256:string,files:Record<string,string>}} GithubPin */
/** @typedef {{owner:string,repo:string,sha:string,sha256:string|null}} GithubEntry */
/** @typedef {{name:string,version:string,arch:string[],depends:string[],files:Map<string,Uint8Array>,includeDirs:string[],root:string,treeSha256:string,kind:string}} GithubLibrary */

/** Named failure for every GitHub-tier problem. Never silently skipped. */
export class LibraryGithubError extends Error {
  /**
   * @param {string} code stable machine-readable code
   * @param {string} message human message, always includes github:owner/repo@sha
   * @param {Record<string, unknown>} [details] url/status/expected/actual/reason
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'LibraryGithubError';
    this.code = code;
    this.details = details;
  }
}

function id(owner, repo, sha) {
  return `github:${owner}/${repo}@${sha}`;
}

function context(owner, repo, sha) {
  return { owner, repo, sha };
}

function checkIdentifier(part, what, owner, repo, sha) {
  if (!/^[A-Za-z0-9_.-]+$/.test(part)) {
    throw new LibraryGithubError('GITHUB_ENTRY_INVALID',
      `${id(owner, repo, sha)}: invalid ${what} "${part}"`, context(owner, repo, sha));
  }
}

/**
 * Parse one `github:owner/repo@<sha>` manifest line.
 * A branch/tag/short SHA is rejected: builds must reference an immutable SHA.
 * @param {string} line
 * @returns {GithubEntry}
 */
export function parseGithubEntry(line) {
  const raw = String(line ?? '').trim();
  const m = /^github:([^/@\s#]+)\/([^/@\s#]+)@([^\s#]+)(?:#sha256=([0-9a-fA-F]{64}))?$/.exec(raw);
  if (!m) {
    throw new LibraryGithubError('GITHUB_ENTRY_INVALID',
      `invalid github manifest entry "${raw}": expected github:owner/repo@<40-char SHA>[...]`,
      { raw });
  }
  const [, owner, repo, ref, inline] = m;
  checkIdentifier(owner, 'owner', owner, repo, ref);
  checkIdentifier(repo, 'repo', owner, repo, ref);
  const sha = ref.toLowerCase();
  if (!HEX40.test(sha)) {
    throw new LibraryGithubError('GITHUB_REF_NOT_PINNED',
      `${id(owner, repo, ref)}: floating ref is forbidden at build time; the manifest MUST be rewritten to a 40-char commit SHA`,
      { ...context(owner, repo, ref), ref });
  }
  return { owner, repo, sha, sha256: inline ? inline.toLowerCase() : null };
}

/**
 * Look up the published integrity pin for a pinned entry.
 * `pins` may be an array of GithubPin or an object keyed by `owner/repo@sha`.
 * @param {GithubPin[]|Record<string,GithubPin>} pins
 * @param {GithubEntry} entry
 * @returns {GithubPin}
 */
export function getPin(pins, entry) {
  const { owner, repo, sha } = entry;
  const key = `${owner}/${repo}@${sha}`;
  const pin = Array.isArray(pins)
    ? pins.find((p) => p && p.owner === owner && p.repo === repo && p.sha === sha)
    : (pins && (pins[key] || pins[`${owner}/${repo}`]));
  if (!pin) {
    throw new LibraryGithubError('GITHUB_PIN_MISSING',
      `${id(owner, repo, sha)}: no published sha256 pin for this commit; publish one before use (no silent fallback)`,
      context(owner, repo, sha));
  }
  if (pin.sha !== sha || pin.owner !== owner || pin.repo !== repo) {
    throw new LibraryGithubError('GITHUB_PIN_SHA_MISMATCH',
      `${id(owner, repo, sha)}: published pin is for ${id(pin.owner, pin.repo, pin.sha)}`,
      { ...context(owner, repo, sha), pin: id(pin.owner, pin.repo, pin.sha) });
  }
  if (!HEX64.test(String(pin.treeSha256 || '').toLowerCase())) {
    throw new LibraryGithubError('GITHUB_PIN_INVALID',
      `${id(owner, repo, sha)}: published pin has no valid treeSha256`, context(owner, repo, sha));
  }
  if (!pin.files || !Object.keys(pin.files).length) {
    throw new LibraryGithubError('GITHUB_PIN_INVALID',
      `${id(owner, repo, sha)}: published pin has no file sha256 map`, context(owner, repo, sha));
  }
  for (const p of Object.keys(pin.files)) {
    if (p.startsWith('/') || p.includes('\\') || p.split('/').includes('..') || !HEX64.test(String(pin.files[p]).toLowerCase())) {
      throw new LibraryGithubError('GITHUB_PIN_INVALID',
        `${id(owner, repo, sha)}: published pin has unsafe path or bad sha256 for "${p}"`, context(owner, repo, sha));
    }
  }
  if (entry.sha256 && entry.sha256 !== pin.treeSha256.toLowerCase()) {
    throw new LibraryGithubError('GITHUB_PIN_SHA_MISMATCH',
      `${id(owner, repo, sha)}: manifest sha256 ${entry.sha256} != published tree sha256 ${pin.treeSha256}`,
      { ...context(owner, repo, sha), expected: pin.treeSha256, actual: entry.sha256 });
  }
  return pin;
}

/** SHA-256 of bytes, lowercase hex (WebCrypto; works in Chrome and Node 22). */
export async function sha256Hex(bytes) {
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Canonical tree hash: sha256 over sorted `path + "\n" + fileSha256 + "\n"`.
 * The same algorithm is used by the authoring script that publishes the pin.
 * @param {Map<string,Uint8Array|string>|Record<string,Uint8Array|string>} files
 */
export async function computeTreeSha256(files) {
  const entries = files instanceof Map ? [...files.entries()] : Object.entries(files);
  const enc = new TextEncoder();
  const parts = [];
  for (const [path, value] of entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const hex = typeof value === 'string' ? value : await sha256Hex(value);
    parts.push(enc.encode(`${path}\n${hex.toLowerCase()}\n`));
  }
  const size = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return sha256Hex(all);
}

/** GET bytes with explicit CORS mode; every failure is named, never silent. */
async function getBytes(url, fetchImpl, owner, repo, sha) {
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'error', cache: 'no-store',
    });
  } catch (err) {
    throw new LibraryGithubError('GITHUB_CORS_OR_NETWORK',
      `${id(owner, repo, sha)}: CORS/network failure fetching ${url}: ${err && err.message ? err.message : String(err)} (no response; check Access-Control-Allow-Origin)`,
      { ...context(owner, repo, sha), url, reason: err && err.message ? err.message : String(err) });
  }
  if (!res.ok) {
    throw new LibraryGithubError('GITHUB_HTTP',
      `${id(owner, repo, sha)}: HTTP ${res.status} ${res.statusText} fetching ${url}`,
      { ...context(owner, repo, sha), url, status: res.status, statusText: res.statusText });
  }
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Fetch every pinned file from raw.githubusercontent.com and verify BOTH the
 * per-file sha256 and the canonical tree sha256 before returning any bytes.
 * @param {{owner:string,repo:string,sha:string,pin:GithubPin,fetchImpl?:Function,rawBase?:string}} args
 * @returns {Promise<Map<string,Uint8Array>>}
 */
export async function fetchPinnedFiles({ owner, repo, sha, pin, fetchImpl = globalThis.fetch, rawBase = RAW_BASE }) {
  const files = new Map();
  const paths = Object.keys(pin.files).sort();
  for (const path of paths) {
    const url = `${rawBase}/${owner}/${repo}/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
    const bytes = await getBytes(url, fetchImpl, owner, repo, sha);
    const got = await sha256Hex(bytes);
    const want = String(pin.files[path]).toLowerCase();
    if (got !== want) {
      throw new LibraryGithubError('GITHUB_SHA256_MISMATCH',
        `${id(owner, repo, sha)}: sha256 mismatch for ${path}: got ${got}, expected ${want}`,
        { ...context(owner, repo, sha), url, path, expected: want, actual: got });
    }
    files.set(path, bytes);
  }
  const tree = await computeTreeSha256(files);
  const wantTree = String(pin.treeSha256).toLowerCase();
  if (tree !== wantTree) {
    throw new LibraryGithubError('GITHUB_TREE_SHA256_MISMATCH',
      `${id(owner, repo, sha)}: tree sha256 mismatch: got ${tree}, expected ${wantTree}`,
      { ...context(owner, repo, sha), expected: wantTree, actual: tree });
  }
  return files;
}

/**
 * Parse Arduino library.properties (name/version/architectures/depends).
 * Missing file or name is a named error; no legacy guessing in this tier.
 * @param {string} text
 */
export function parseLibraryProperties(text) {
  const out = { name: '', version: '', arch: [], depends: [] };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const val = line.slice(eq + 1).trim();
    if (key === 'name') out.name = val;
    else if (key === 'version') out.version = val;
    else if (key === 'architectures') out.arch = val.split(',').map((s) => s.trim()).filter(Boolean);
    else if (key === 'depends') out.depends = val.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (!out.name) throw new LibraryGithubError('GITHUB_LIBRARY_PROPERTIES_INVALID',
    'library.properties has no name= (no legacy heuristic in the GitHub tier)');
  if (!out.arch.length) out.arch = ['*'];
  return out;
}

function decode(files, path, owner, repo, sha) {
  const bytes = files.get(path);
  if (!bytes) {
    throw new LibraryGithubError('GITHUB_LIBRARY_PROPERTIES_MISSING',
      `${id(owner, repo, sha)}: pinned source has no ${path}`, context(owner, repo, sha));
  }
  return new TextDecoder().decode(bytes);
}

/** Include dirs relative to the library root, in arduino-cli order. */
function includeDirsFor(files) {
  const paths = [...files.keys()];
  const dirs = [];
  if (paths.some((p) => p.startsWith('src/'))) dirs.push('src');
  dirs.push('.'); // root: library.properties and legacy headers
  if (paths.some((p) => p.startsWith('utility/'))) dirs.push('utility');
  return dirs;
}

/**
 * Resolve one pinned GitHub entry to a verified file map for the in-page
 * compiler. No archive, no untar, no auth, no fallback.
 * @returns {Promise<GithubLibrary>}
 */
export async function resolveGithubLibrary({ entry, pins, arch = 'avr', fetchImpl = globalThis.fetch, rawBase = RAW_BASE }) {
  const parsed = typeof entry === 'string' ? parseGithubEntry(entry) : entry;
  const { owner, repo, sha } = parsed;
  const pin = getPin(pins, parsed);
  const files = await fetchPinnedFiles({ owner, repo, sha, pin, fetchImpl, rawBase });
  let props;
  try {
    props = parseLibraryProperties(decode(files, 'library.properties', owner, repo, sha));
  } catch (err) {
    // Even a malformed properties file must identify the pinned entry.
    if (err instanceof LibraryGithubError && !err.details.owner) {
      throw new LibraryGithubError(err.code, `${id(owner, repo, sha)}: ${err.message}`,
        { ...context(owner, repo, sha), reason: err.message });
    }
    throw err;
  }
  if (props.name !== pin.name || props.version !== pin.version) {
    throw new LibraryGithubError('GITHUB_PIN_CONTENT_MISMATCH',
      `${id(owner, repo, sha)}: library.properties says ${props.name}@${props.version}, pin says ${pin.name}@${pin.version}`,
      { ...context(owner, repo, sha), expected: `${pin.name}@${pin.version}`, actual: `${props.name}@${props.version}` });
  }
  const archs = props.arch;
  if (!archs.includes(arch) && !archs.includes('*')) {
    throw new LibraryGithubError('GITHUB_ARCH_MISMATCH',
      `${id(owner, repo, sha)}: architecture mismatch: ${archs.join(',')} does not include ${arch}`,
      { ...context(owner, repo, sha), arch, archs });
  }
  const sourcePaths = [...files.keys()].filter((p) => SOURCE_EXT.test(p));
  if (!sourcePaths.length) {
    throw new LibraryGithubError('GITHUB_NO_SOURCE',
      `${id(owner, repo, sha)}: pin contains no compile-relevant source files`, context(owner, repo, sha));
  }
  // Return the whole verified pin (including LICENSE/library.properties) so
  // the caller can recompute the same tree sha256 over the returned map.
  return {
    kind: 'github', owner, repo, sha,
    name: props.name, version: props.version, arch: archs, depends: props.depends,
    files, sourcePaths,
    includeDirs: includeDirsFor(files),
    root: id(owner, repo, sha),
    treeSha256: String(pin.treeSha256).toLowerCase(),
    manifestRewrite: `${id(owner, repo, sha)}#sha256=${String(pin.treeSha256).toLowerCase()}`,
  };
}

/**
 * Plan §6.4 #1: libraries sorted arch-exact first, then alphabetically.
 * Ties keep BFS discovery order via a stable name comparator.
 */
export function orderLibraries(libraries, arch) {
  const rank = (lib) => {
    const a = Array.isArray(lib.arch) ? lib.arch : [lib.arch];
    if (a.includes(arch) && !a.includes('*')) return 0;
    if (a.includes('*')) return 1;
    return 2;
  };
  return [...libraries].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r) return r;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

/**
 * Sketch dir → core → variant → libraries (arch-matching first, alphabetical).
 * @param {{sketchDir?:string,coreDir?:string,variantDir?:string,libraries:Array<{name:string,arch:string[],includeDirs?:string[],root?:string}>,arch?:string}} args
 */
export function buildIncludeOrder({ sketchDir = 'sketch', coreDir = 'core', variantDir = 'variant', libraries = [], arch = 'avr' }) {
  const ordered = orderLibraries(libraries, arch);
  const dirs = [sketchDir, coreDir, variantDir];
  for (const lib of ordered) {
    const root = lib.root || lib.name;
    for (const d of lib.includeDirs || ['.']) {
      const full = d === '.' ? root : `${root}/${d}`;
      if (!dirs.includes(full)) dirs.push(full);
    }
  }
  return dirs;
}

/**
 * Full graph resolution across tiers: catalog/local-store → GitHub-SHA → ZIP.
 *
 * `catalogResolver(name, version, arch)` is the per-row adapter over the
 * existing catalog/local-store resolver; it returns null when neither tier has
 * the row, and a `{name,version,arch,depends,includeDirs?}` object otherwise.
 * `version === null` means an unpinned dependency: the catalog/local store
 * chooses its pinned row, and that resolved version is recorded for the
 * one-version-per-name check.
 * `zipResolver` is supplied by the other lane; without one, a zip entry is a
 * named error (never silently skipped).
 *
 * One version per name, depends BFS with cycle detection (plan §3.7 / §6.4).
 */
export async function resolveLibraryGraph({
  manifest, arch = 'avr', pins = [], catalogResolver = null,
  zipResolver = null, githubResolver = resolveGithubLibrary, fetchImpl = globalThis.fetch,
}) {
  const lines = Array.isArray(manifest) ? manifest : String(manifest ?? '').split('\n');
  const roots = [];
  for (const raw of lines) {
    const line = String(raw).trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('github:')) {
      roots.push({ tier: 'github', entry: parseGithubEntry(line) });
    } else if (line.startsWith('zip:')) {
      if (!zipResolver) {
        throw new LibraryGithubError('LIBRARY_ZIP_RESOLVER_MISSING',
          `${line}: zip tier resolver is not available in this resolver (catalog → local-store → github → zip)`);
      }
      roots.push({ tier: 'zip', entry: await zipResolver(line) });
    } else {
      const at = line.lastIndexOf('@');
      if (at <= 0 || at === line.length - 1) {
        throw new LibraryGithubError('LIBRARY_MANIFEST_INVALID',
          `invalid library manifest entry "${line}": expected Name@version`);
      }
      roots.push({ tier: 'catalog', name: line.slice(0, at), version: line.slice(at + 1) });
    }
  }
  if (!roots.length) throw new LibraryGithubError('LIBRARY_MANIFEST_EMPTY', 'empty library manifest: nothing to resolve');

  // Pin index allows a dependency name to be resolved by the GitHub tier.
  const pinList = Array.isArray(pins) ? pins : Object.values(pins || {});
  const pinByName = new Map(pinList.map((p) => [p.name, p]));
  const requested = new Map();
  const queue = [];
  for (const r of roots) {
    const name = r.tier === 'github' ? (pinByName.get(pinList.find((p) => p.owner === r.entry.owner && p.repo === r.entry.repo && p.sha === r.entry.sha)?.name)?.name || `${r.entry.owner}/${r.entry.repo}`) : r.name;
    const version = r.tier === 'github'
      ? (pinList.find((p) => p.owner === r.entry.owner && p.repo === r.entry.repo && p.sha === r.entry.sha)?.version || r.entry.sha)
      : r.version;
    if (requested.has(name) && requested.get(name) !== version) {
      throw new LibraryGithubError('LIBRARY_DUPLICATE_VERSION',
        `two versions requested for ${name}: ${requested.get(name)} and ${version}`);
    }
    requested.set(name, version);
    queue.push({ ...r, expectedName: name, expectedVersion: version, path: [] });
  }

  const resolved = new Map();
  const order = [];
  const rewrites = [];
  while (queue.length) {
    const req = queue.shift();
    if (req.path.includes(req.expectedName)) {
      throw new LibraryGithubError('LIBRARY_DEPENDENCY_CYCLE',
        `dependency cycle: ${[...req.path, req.expectedName].join(' -> ')}`);
    }
    if (resolved.has(req.expectedName)) {
      const have = resolved.get(req.expectedName);
      if (req.tier === 'github' && have.kind === 'github' && have.sha !== req.entry.sha) {
        throw new LibraryGithubError('LIBRARY_DUPLICATE_VERSION',
          `two GitHub SHAs requested for ${req.expectedName}: ${have.sha} and ${req.entry.sha}`);
      }
      continue;
    }
    let lib;
    if (req.tier === 'github') {
      lib = await githubResolver({ entry: req.entry, pins, arch, fetchImpl });
    } else if (req.tier === 'zip') {
      lib = req.entry;
    } else {
      let row = null;
      if (catalogResolver) row = await catalogResolver(req.name, req.version, arch);
      if (!row) {
        throw new LibraryGithubError('LIBRARY_NOT_FOUND_IN_ANY_TIER',
          `${req.name}@${req.version}: not found in catalog, local store, GitHub pin or zip (no silent skip)`,
          { name: req.name, version: req.version, arch, tiers: ['catalog', 'local-store', 'github', 'zip'] });
      }
      lib = {
        kind: 'catalog', name: row.name, version: row.version,
        arch: Array.isArray(row.arch) ? row.arch : [row.arch],
        depends: row.depends || [], files: null,
        includeDirs: row.includeDirs || ['.'], root: row.name,
      };
    }
    if (lib.name !== req.expectedName || (req.expectedVersion && lib.version !== req.expectedVersion)) {
      throw new LibraryGithubError('LIBRARY_VERSION_MISMATCH',
        `${req.expectedName}@${req.expectedVersion}: resolved ${lib.name}@${lib.version}`,
        { expected: `${req.expectedName}@${req.expectedVersion}`, actual: `${lib.name}@${lib.version}` });
    }
    resolved.set(lib.name, lib);
    order.push(lib.name);
    // An unpinned dependency takes the version the tier actually resolved;
    // later pins/explicit requests are then checked against it.
    if (requested.get(lib.name) == null) requested.set(lib.name, lib.version);
    if (lib.manifestRewrite) rewrites.push(lib.manifestRewrite);
    for (const dep of lib.depends || []) {
      const pin = pinByName.get(dep);
      const pinVersion = pin ? pin.version : null;
      if (requested.has(dep) && pinVersion && requested.get(dep) !== pinVersion) {
        throw new LibraryGithubError('LIBRARY_DUPLICATE_VERSION',
          `two versions requested for ${dep}: ${requested.get(dep)} and ${pinVersion}`);
      }
      if (!requested.has(dep)) requested.set(dep, pinVersion); // null = catalog pins the version
      const wantVersion = requested.get(dep);
      if (pin) {
        queue.push({ tier: 'github', entry: { owner: pin.owner, repo: pin.repo, sha: pin.sha, sha256: null },
          expectedName: dep, expectedVersion: wantVersion, path: [...req.path, lib.name] });
      } else {
        queue.push({ tier: 'catalog', name: dep, version: wantVersion,
          expectedName: dep, expectedVersion: wantVersion, path: [...req.path, lib.name] });
      }
    }
  }

  const libraries = order.map((n) => resolved.get(n));
  return {
    schema: 1, arch, order, libraries,
    includeDirs: buildIncludeOrder({ libraries, arch }),
    manifestRewrites: rewrites,
  };
}

/**
 * AUTHORING-TIME ONLY. Resolve a ref to an immutable SHA via api.github.com
 * (CORS `*`). The result must be written back into the manifest; the build
 * path above never calls this and never accepts a floating tag.
 */
export async function resolveRefToSha({ owner, repo, ref, fetchImpl = globalThis.fetch, apiBase = API_BASE }) {
  const url = `${apiBase}/repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`;
  let res;
  try {
    res = await fetchImpl(url, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store' });
  } catch (err) {
    throw new LibraryGithubError('GITHUB_REF_RESOLUTION_CORS',
      `github:${owner}/${repo}@${ref}: CORS/network failure resolving ref at ${url}: ${err && err.message ? err.message : String(err)}`,
      { owner, repo, sha: ref, url, reason: err && err.message ? err.message : String(err) });
  }
  if (!res.ok) {
    throw new LibraryGithubError('GITHUB_REF_RESOLUTION_HTTP',
      `github:${owner}/${repo}@${ref}: HTTP ${res.status} ${res.statusText} resolving ref at ${url}`,
      { owner, repo, sha: ref, url, status: res.status });
  }
  const json = await res.json();
  const sha = String(json.sha || '').toLowerCase();
  if (!HEX40.test(sha)) {
    throw new LibraryGithubError('GITHUB_REF_RESOLUTION_INVALID',
      `github:${owner}/${repo}@${ref}: API returned no 40-char commit SHA`, { owner, repo, sha: ref });
  }
  return sha;
}

/** AUTHORING-TIME ONLY. Enumerate blob paths at a pinned commit via the API. */
export async function listTreePaths({ owner, repo, sha, fetchImpl = globalThis.fetch, apiBase = API_BASE }) {
  const url = `${apiBase}/repos/${owner}/${repo}/git/trees/${sha}?recursive=1`;
  let res;
  try {
    res = await fetchImpl(url, { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store' });
  } catch (err) {
    throw new LibraryGithubError('GITHUB_TREE_CORS',
      `${id(owner, repo, sha)}: CORS/network failure listing tree at ${url}: ${err && err.message ? err.message : String(err)}`,
      { ...context(owner, repo, sha), url, reason: err && err.message ? err.message : String(err) });
  }
  if (!res.ok) {
    throw new LibraryGithubError('GITHUB_TREE_HTTP',
      `${id(owner, repo, sha)}: HTTP ${res.status} ${res.statusText} listing tree at ${url}`,
      { ...context(owner, repo, sha), url, status: res.status });
  }
  const json = await res.json();
  if (json.truncated) {
    throw new LibraryGithubError('GITHUB_TREE_TRUNCATED',
      `${id(owner, repo, sha)}: API tree listing truncated; refusing to publish an incomplete pin`,
      context(owner, repo, sha));
  }
  return json.tree.filter((n) => n.type === 'blob').map((n) => n.path);
}
