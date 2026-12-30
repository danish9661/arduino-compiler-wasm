#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Immutable, offline library store (plan D5 / §6.4): catalog -> local store
// -> named error. No runtime server. All copies are byte-identical and pinned
// by sha256 + flagsHash.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserializePack, verifyPackFile, sha256, flagsHash, PACK_FILE, findPacks } from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_STORE = path.join(ROOT, 'dist/library-store');

export class LibraryNotFound extends Error {
  constructor(key, detail) {
    super(`library not found: ${key} (${detail})`);
    this.name = 'LibraryNotFound';
    this.key = key;
  }
}
export class LibraryStoreError extends Error {
  constructor(msg) { super(msg); this.name = 'LibraryStoreError'; }
}
export function storeKey({ name, version, family, flagsHash }) {
  return `${name}@${version}@${family}@${flagsHash}`;
}
function manifestPath(root) { return path.join(root, 'manifest.json'); }
function packRel({ family, name, version, flagsHash }) {
  return path.join(family, name, version, flagsHash.slice(0, 8), PACK_FILE);
}
function readManifest(root) {
  const p = manifestPath(root);
  if (!fs.existsSync(p)) return { schema: 1, entries: [] };
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (m.schema !== 1 || !Array.isArray(m.entries)) throw new LibraryStoreError(`bad manifest: ${p}`);
  return m;
}
function writeManifest(root, m) {
  fs.mkdirSync(root, { recursive: true });
  const p = manifestPath(root);
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

/** Copy a verified pack into the store. Never overwrite a different pack. */
export function prewarm({ root = DEFAULT_STORE, packPath }) {
  const p = path.resolve(packPath);
  if (!fs.existsSync(p)) throw new LibraryStoreError(`pack missing: ${p}`);
  const check = verifyPackFile(p);
  if (!check.ok) throw new LibraryStoreError(`pack does not verify: ${check.errors.join('; ')}`);
  const m = deserializePack(fs.readFileSync(p)).meta;
  if (m.kind !== 'lib') throw new LibraryStoreError(`not a library pack: ${p}`);
  const key = storeKey(m);
  const bytes = fs.readFileSync(p);
  const digest = sha256(bytes);
  const manifest = readManifest(root);
  const existing = manifest.entries.find(e => e.key === key);
  if (existing && existing.sha256 !== digest) {
    throw new LibraryStoreError(`immutable pack collision for ${key}: ${existing.sha256} != ${digest}`);
  }
  const rel = packRel(m);
  const dest = path.join(root, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(dest)) fs.copyFileSync(p, dest);
  if (!existing) {
    manifest.entries.push({
      key, name: m.name, version: m.version, family: m.family, flagsHash: m.flagsHash,
      path: rel, sha256: digest, bytes: bytes.length,
      headers: m.counts?.headers ?? null, objects: m.counts?.objects ?? null,
      verified: true,
    });
    manifest.entries.sort((a, b) => a.key.localeCompare(b.key));
    writeManifest(root, manifest);
  }
  return manifest.entries.find(e => e.key === key);
}
export function list({ root = DEFAULT_STORE } = {}) {
  return readManifest(root).entries.map(e => ({ ...e }));
}
export function verify({ root = DEFAULT_STORE } = {}) {
  const errors = [];
  const entries = list({ root });
  if (!entries.length) errors.push('store has no entries (prewarm required)');
  for (const e of entries) {
    const p = path.join(root, e.path);
    if (!fs.existsSync(p)) { errors.push(`${e.key}: missing ${p}`); continue; }
    const bytes = fs.readFileSync(p);
    if (sha256(bytes) !== e.sha256) { errors.push(`${e.key}: sha256 mismatch`); continue; }
    const r = verifyPackFile(p, { expectedFlagsHash: e.flagsHash });
    if (!r.ok) errors.push(`${e.key}: ${r.errors.join('; ')}`);
  }
  return { ok: errors.length === 0, errors, count: entries.length };
}
/** catalog -> local store -> named error. Synchronous and offline. */
export function resolve({ root = DEFAULT_STORE, catalog, name, version, family, flagsHash }) {
  const key = storeKey({ name, version, family, flagsHash });
  const libs = catalog?.libraries || [];
  const hit = libs.find(l => l.name === name && l.version === version &&
    ((l.arch || []).includes(family) || l.family === family) && l.flagsHash === flagsHash);
  if (hit) return { source: 'catalog', key, ...hit };
  const entry = list({ root }).find(e => e.key === key);
  if (entry) {
    const p = path.join(root, entry.path);
    if (!fs.existsSync(p)) throw new LibraryStoreError(`${key}: store entry points to missing pack ${p}`);
    if (sha256(fs.readFileSync(p)) !== entry.sha256) {
      throw new LibraryStoreError(`${key}: stored pack sha256 mismatch`);
    }
    const r = verifyPackFile(p, { expectedFlagsHash: flagsHash });
    if (!r.ok) throw new LibraryStoreError(`${key}: stored pack failed verification: ${r.errors.join('; ')}`);
    return { source: 'store', key, packPath: p, sha256: entry.sha256, bytes: entry.bytes };
  }
  throw new LibraryNotFound(key, `catalog had no matching entry and local store ${root} had no copy`);
}

// ---------------------------------------------------------------------------
// Top-50 store (this lane's extension). Statuses are DERIVED from measured
// evidence, never hand-written: packed = a verified rp2040 pack with the core
// flagsHash; installable-not-packed = exact-name Library Manager index or
// installed library with rp2040-compatible architectures; otherwise
// not-applicable-to-family. No pack or hash is fabricated.
// ---------------------------------------------------------------------------
// RP2040 owns its own ranking; the shared data/top-50-libraries.json is AVR's
// (a plain string array) and must never be read as this lane's object schema.
export const TOP50_PATH = path.join(ROOT, 'data/top-50-libraries.rp2040.json');
export const TOP50_ENV_VARS = ['RP2040_TOP50', 'TOP50_PATH'];

/** Explicit --top50 wins, then env vars, then this lane's own default file. */
export function resolveTop50Path(explicit) {
  const fromEnv = TOP50_ENV_VARS.map(k => process.env[k]).find(Boolean);
  return path.resolve(explicit || fromEnv || TOP50_PATH);
}
const INDEX_PATH = `${HOME_DIR}/.arduino15/library_index.json`;
const CORE_LIBS = `${HOME_DIR}/.arduino15/packages/rp2040/hardware/rp2040/6.0.0/libraries`;
const USER_LIBS = `${HOME_DIR}/Arduino/libraries`;
const MAIN_WIRE_PACK = `${HOME_DIR}/Pictures/wasm-compiler/dist/libs/wire/1.0/rp2040/608479fd/pack.tar.br`;
const MAIN_CORE_PACK = `${HOME_DIR}/Pictures/wasm-compiler/dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br`;
export const STATUS = ['packed', 'installable-not-packed', 'not-applicable-to-family'];

export function loadTop50(file) {
  const resolved = resolveTop50Path(file);
  const data = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  if (data.count !== 50 || !Array.isArray(data.libraries) || data.libraries.length !== 50) {
    throw new LibraryStoreError(`top-50 file must contain exactly 50 libraries: ${resolved}`);
  }
  data.libraries.forEach((r, i) => {
    if (r.rank !== i + 1 || typeof r.name !== 'string' || !r.name.trim()) {
      throw new LibraryStoreError(`bad top-50 row at index ${i}`);
    }
  });
  if (new Set(data.libraries.map(r => r.name.toLowerCase())).size !== 50) {
    throw new LibraryStoreError('top-50 names must be unique');
  }
  return Object.assign(data, { path: resolved });
}

function props(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w.]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}
function archCompatible(archs = []) {
  return !archs.length || archs.includes('*') || archs.some(a => String(a).toLowerCase() === 'rp2040');
}
function installedLibraries() {
  const out = new Map();
  for (const base of [CORE_LIBS, USER_LIBS]) {
    if (!fs.existsSync(base)) continue;
    for (const dir of fs.readdirSync(base, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const full = path.join(base, dir.name);
      const pf = path.join(full, 'library.properties');
      if (!fs.existsSync(pf)) continue;
      const p = props(pf);
      const archs = (p.architectures || '').split(',').map(s => s.trim()).filter(Boolean);
      const entry = { path: full, declaredName: p.name || dir.name, folder: dir.name, architectures: archs, version: p.version || null };
      for (const key of [entry.declaredName, entry.folder]) {
        const k = key.toLowerCase();
        if (!out.has(k)) out.set(k, entry);
      }
    }
  }
  return out;
}
function managerIndex() {
  if (!fs.existsSync(INDEX_PATH)) return { byName: new Map(), total: 0, path: INDEX_PATH };
  const libs = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')).libraries;
  const byName = new Map();
  for (const lib of libs) {
    const k = String(lib.name).toLowerCase();
    if (!byName.has(k)) byName.set(k, lib);
  }
  return { byName, total: libs.length, path: INDEX_PATH };
}
export function coreFlagsHash(corePack = MAIN_CORE_PACK) {
  const p = deserializePack(fs.readFileSync(corePack)).plan;
  return flagsHash({ flags: p.abiFlags || [], defines: p.defines || [] });
}
function discoverPacks() {
  const found = new Set([MAIN_WIRE_PACK]);
  for (const dir of [path.join(ROOT, 'dist/libs'), path.join(MAIN_WIRE_PACK.split('/dist/')[0], 'dist/libs')]) {
    if (fs.existsSync(dir)) for (const p of findPacks(dir)) found.add(p);
  }
  return [...found].sort();
}
function verifiedPacks(flagsHash, root) {
  const byName = new Map();
  const rejected = [];
  const prewarmErrors = [];
  for (const p of discoverPacks()) {
    const r = verifyPackFile(p, { expectedFlagsHash: flagsHash });
    if (!r.ok || r.meta.kind !== 'lib') { rejected.push({ pack: p, errors: r.errors }); continue; }
    const name = r.meta.name;
    try { prewarm({ root, packPath: p }); } catch (e) { prewarmErrors.push({ pack: p, error: e.message }); continue; }
    byName.set(name.toLowerCase(), {
      name, version: r.meta.version, pack: p, sha256: sha256(fs.readFileSync(p)),
      bytes: fs.statSync(p).size, flagsHash: r.meta.flagsHash, verified: true,
    });
  }
  return { byName, rejected, prewarmErrors };
}

/** Derive all 50 statuses from real packs, the local store and the live index. */
export function top50Rows({ root = DEFAULT_STORE, out, flagsHash, top50 } = {}) {
  const data = loadTop50(top50);
  const fh = flagsHash || coreFlagsHash();
  const packs = verifiedPacks(fh, root);
  const index = managerIndex();
  const local = installedLibraries();
  const store = verify({ root });
  const rows = data.libraries.map(({ rank, name }) => {
    const key = name.toLowerCase();
    const hit = packs.byName.get(key);
    if (hit) return { rank, name, status: 'packed', evidence: hit };
    const idx = index.byName.get(key);
    const loc = local.get(key);
    if (idx && archCompatible(idx.architectures)) {
      return { rank, name, status: 'installable-not-packed', evidence: {
        source: 'library-manager-index', indexName: idx.name, architectures: idx.architectures || [],
        version: idx.version, index: index.path,
      } };
    }
    if (loc && archCompatible(loc.architectures)) {
      return { rank, name, status: 'installable-not-packed', evidence: {
        source: loc.path.startsWith(CORE_LIBS) ? 'installed-core' : 'installed-user',
        localPath: loc.path, declaredName: loc.declaredName, architectures: loc.architectures,
      } };
    }
    const near = [...index.byName.values()]
      .filter(l => { const n = String(l.name).toLowerCase(); return n.includes(key) || key.includes(n); })
      .slice(0, 5).map(l => l.name);
    return { rank, name, status: 'not-applicable-to-family', evidence: {
      reason: 'no exact-name rp2040-compatible pack, installed library or Library Manager index entry',
      indexArchitectures: idx ? idx.architectures || [] : [], nearMatches: near,
    } };
  });
  const counts = Object.fromEntries(STATUS.map(s => [s, rows.filter(r => r.status === s).length]));
  const report = {
    schema: 1,
    banner: 'NATIVE ONLY — not browser',
    generatedAt: new Date().toISOString(),
    family: 'rp2040', flagsHash: fh, storeRoot: root,
    source: resolveTop50Path(top50), count: rows.length, counts,
    statuses: STATUS, rows,
    store: { verified: store.ok, errors: store.errors, entries: store.count },
    packDiscovery: { rejected: packs.rejected, prewarmErrors: packs.prewarmErrors, packs: [...packs.byName.values()] },
    sources: { libraryManagerIndex: index.path, indexEntries: index.total, coreLibraries: CORE_LIBS, userLibraries: USER_LIBS },
  };
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  }
  return report;
}

if (process.argv[1] && path.basename(process.argv[1]) === 'rp2040-library-store.mjs') {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--top50');
  let top50;
  if (at >= 0) {
    if (at + 1 >= argv.length) throw new LibraryStoreError('--top50 requires a path');
    top50 = argv[at + 1];
    argv.splice(at, 2);
  }
  const [cmd, a, b] = argv;
  if (cmd === 'prewarm') console.log(JSON.stringify(prewarm({ packPath: a, root: b || DEFAULT_STORE }), null, 2));
  else if (cmd === 'list') console.log(JSON.stringify(list({ root: a || DEFAULT_STORE }), null, 2));
  else if (cmd === 'verify') {
    const r = verify({ root: a || DEFAULT_STORE });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'top50') {
    const r = top50Rows({ root: b || DEFAULT_STORE, out: a, top50 });
    console.log(JSON.stringify(r.counts, null, 2));
    process.exit(r.store.verified ? 0 : 1);
  } else if (cmd === 'top50-list') {
    console.log(JSON.stringify(top50Rows({ root: a || DEFAULT_STORE, top50 }).rows.map(
      ({ rank, name, status }) => ({ rank, name, status })), null, 2));
  } else if (cmd === 'top50-verify') {
    const r = verify({ root: a || DEFAULT_STORE });
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  } else {
    console.error('usage: node packs/rp2040-library-store.mjs prewarm|list|verify [path] [store]');
    console.error('       node packs/rp2040-library-store.mjs top50 [out.json] [store] [--top50 <path>]');
    console.error('       node packs/rp2040-library-store.mjs top50-list|top50-verify [store] [--top50 <path>]');
    process.exit(2);
  }
}
