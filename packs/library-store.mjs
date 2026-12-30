#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Local on-disk library store for frequently used extra libraries — EXTENDED for the
// 50-most-used library store (M0 AVR r3). Based on the main-lane copy in
// /home/danish1075/Pictures/wasm-compiler/packs/library-store.mjs (read-only); this is
// the worktree copy and is the authority for prewarm/list/verify + the top-50 ledger.
// Key: name@version@family@flagsHash. Immutable packs + sha256/bytes manifest.
// No runtime server; this is a developer/CI tool in the AVR worktree only.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { verifyPackFile, sha256 } from './pack-format.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const MAIN_ROOT = `${HOME_DIR}/Pictures/wasm-compiler`;
export const STORE_DIR = path.join(ROOT, 'dist/library-store');
export const MANIFEST = path.join(STORE_DIR, 'store.json');
export const TOP50_NAMES = path.join(ROOT, 'data/top-50-libraries.json');
export const TOP50_CLASSES = path.join(ROOT, 'data/top50-classification.json');
export const TOP50_REPORT = path.join(STORE_DIR, 'top50.json');
export const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];
export const keyOf = ({ name, version, family = 'avr', flagsHash }) =>
  `${name}@${version}@${family}@${flagsHash}`;

export function loadStore(storeDir = STORE_DIR) {
  const p = path.join(storeDir, 'store.json');
  if (!fs.existsSync(p)) return { schema: 1, keyFormat: 'name@version@family@flagsHash', entries: {} };
  const m = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (m.schema !== 1 || !m.entries) throw new Error('library store manifest schema error');
  return m;
}
function saveStore(storeDir, m) {
  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify(m, null, 2) + '\n');
}
function resolveStoredPath(storeDir, p) {
  return path.isAbsolute(p) ? p : path.join(storeDir, path.relative('dist/library-store', p));
}

/** Copy a verified pack into the store under its immutable key. */
export function putPack({ packPath, name, version, family = 'avr', flagsHash, storeDir = STORE_DIR }) {
  const abs = path.isAbsolute(packPath) ? packPath : path.join(ROOT, packPath);
  if (!fs.existsSync(abs)) throw new Error(`store source pack missing: ${abs}`);
  const v = verifyPackFile(abs, { expectedFlagsHash: flagsHash });
  if (!v.ok) throw new Error(`store refuses unverified pack: ${v.errors.join('; ')}`);
  const buf = fs.readFileSync(abs);
  if (v.meta.name !== name || v.meta.version !== version)
    throw new Error(`store pack identity mismatch: ${v.meta.name}@${v.meta.version} != ${name}@${version}`);
  const key = keyOf({ name, version, family, flagsHash });
  const m = loadStore(storeDir);
  const entry = {
    name, version, family, flagsHash,
    path: `dist/library-store/${key}/pack.tar.br`,
    bytes: buf.length, sha256: sha256(buf),
  };
  if (m.entries[key]) {
    if (m.entries[key].sha256 !== entry.sha256)
      throw new Error(`immutable store refused to overwrite ${key}: sha256 differs`);
    return { key, entry, created: false };
  }
  const dst = path.join(storeDir, key, 'pack.tar.br');
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(abs, dst);
  m.entries[key] = entry;
  saveStore(storeDir, m);
  return { key, entry, created: true };
}

export function findInStore({ name, version, family = 'avr', flagsHash, storeDir = STORE_DIR }) {
  const key = keyOf({ name, version, family, flagsHash });
  const entry = loadStore(storeDir).entries[key];
  if (!entry) return null;
  const p = resolveStoredPath(storeDir, entry.path);
  if (!fs.existsSync(p)) throw new Error(`store manifest points to missing pack: ${entry.path}`);
  const buf = fs.readFileSync(p);
  const v = verifyPackFile(p, { expectedFlagsHash: flagsHash });
  if (!v.ok || buf.length !== entry.bytes || sha256(buf) !== entry.sha256)
    throw new Error(`store pack integrity failed for ${key}`);
  return { key, entry, packPath: p };
}

export function verifyStore(storeDir = STORE_DIR) {
  const m = loadStore(storeDir);
  const errors = [];
  for (const [key, e] of Object.entries(m.entries)) {
    const p = resolveStoredPath(storeDir, e.path);
    if (!fs.existsSync(p)) { errors.push(`${key}: missing ${e.path}`); continue; }
    const buf = fs.readFileSync(p);
    if (buf.length !== e.bytes) errors.push(`${key}: bytes ${buf.length} != ${e.bytes}`);
    if (sha256(buf) !== e.sha256) errors.push(`${key}: sha256 mismatch`);
    const v = verifyPackFile(p, { expectedFlagsHash: e.flagsHash });
    if (!v.ok) errors.push(`${key}: ${v.errors.join('; ')}`);
    if (key !== keyOf(e)) errors.push(`${key}: key does not match entry fields`);
  }
  return { ok: errors.length === 0, errors, count: Object.keys(m.entries).length };
}

export function prewarmFromCatalog({ catalogPath = path.join(MAIN_ROOT, 'dist/packs/catalog.json'), storeDir = STORE_DIR } = {}) {
  if (!fs.existsSync(catalogPath)) throw new Error(`catalog missing: ${catalogPath}`);
  const cat = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  // Catalog paths are relative to the repository that owns the catalog (main lane here).
  const catRoot = path.resolve(path.dirname(catalogPath), '../..');
  const out = [];
  for (const lib of cat.libraries) {
    const pk = lib.packs?.avr;
    if (!pk) throw new Error(`catalog row ${lib.name} has no avr pack`);
    out.push(putPack({ packPath: path.resolve(catRoot, pk.path), name: lib.name, version: lib.version,
      flagsHash: cat.coreFlagsHash, storeDir }));
  }
  return out;
}

export function loadTop50Names(file = TOP50_NAMES) {
  const names = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(names) || names.length !== 50 || new Set(names).size !== 50)
    throw new Error('top-50 list must contain exactly 50 unique names');
  return names;
}

/**
 * Record all 50 rows. Packed rows are derived from REAL store entries whose file is
 * re-read and re-verified here (never a fabricated hash). Non-packed rows come from the
 * honest classification produced by build-top50-packs.mjs (named reasons only).
 */
export function recordTop50({ storeDir = STORE_DIR, namesPath = TOP50_NAMES,
  classesPath = TOP50_CLASSES, reportPath = TOP50_REPORT } = {}) {
  const names = loadTop50Names(namesPath);
  const classes = fs.existsSync(classesPath) ? JSON.parse(fs.readFileSync(classesPath, 'utf8')) : {};
  const entries = Object.values(loadStore(storeDir).entries);
  const rows = names.map((name) => {
    const candidates = entries.filter((e) => e.name === name && e.family === 'avr')
      .sort((a, b) => String(b.version).localeCompare(String(a.version)));
    if (candidates.length) {
      const e = candidates[0];
      const p = resolveStoredPath(storeDir, e.path);
      if (!fs.existsSync(p)) throw new Error(`top50 packed row has missing pack: ${name} -> ${e.path}`);
      const buf = fs.readFileSync(p);
      if (buf.length !== e.bytes || sha256(buf) !== e.sha256)
        throw new Error(`top50 packed row integrity failed: ${name}`);
      const v = verifyPackFile(p, { expectedFlagsHash: e.flagsHash });
      if (!v.ok) throw new Error(`top50 packed row pack verification failed: ${name}: ${v.errors.join('; ')}`);
      return {
        name, status: 'packed', version: e.version, family: e.family, flagsHash: e.flagsHash,
        path: e.path, bytes: e.bytes, sha256: e.sha256,
        reason: 'real verified pack built from unmodified upstream library source',
      };
    }
    const c = classes[name];
    const status = c?.status;
    if (!STATUSES.includes(status) || status === 'packed')
      throw new Error(`top50 row ${name} needs an honest non-packed classification with a named reason`);
    if (!c.reason || typeof c.reason !== 'string')
      throw new Error(`top50 row ${name} has no named reason`);
    return { name, status, reason: c.reason,
      version: c.version ?? null, architectures: c.architectures ?? null };
  });
  const counts = Object.fromEntries(STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  const report = { schema: 1, family: 'avr', keyFormat: 'name@version@family@flagsHash',
    note: 'Local developer/CI store only. L1 build evidence at most; L2 and ready flags unchanged.',
    counts, rows };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  return report;
}

export function verifyTop50(reportPath = TOP50_REPORT, storeDir = STORE_DIR) {
  const errors = [];
  if (!fs.existsSync(reportPath)) return { ok: false, errors: [`missing ${reportPath}`], count: 0 };
  const r = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const names = loadTop50Names();
  if (!Array.isArray(r.rows) || r.rows.length !== 50) errors.push(`expected 50 rows, got ${r.rows?.length}`);
  else if (r.rows.map((x) => x.name).join('\n') !== names.join('\n')) errors.push('row order/names differ from top-50 list');
  for (const row of r.rows || []) {
    if (!STATUSES.includes(row.status)) { errors.push(`${row.name}: invalid status ${row.status}`); continue; }
    if (!row.reason || !row.reason.trim()) errors.push(`${row.name}: empty reason`);
    if (row.status === 'packed') {
      if (!/^[0-9a-f]{64}$/.test(row.sha256 || '')) { errors.push(`${row.name}: missing sha256`); continue; }
      const p = resolveStoredPath(storeDir, row.path || '');
      if (!fs.existsSync(p)) { errors.push(`${row.name}: packed file missing`); continue; }
      const buf = fs.readFileSync(p);
      if (sha256(buf) !== row.sha256 || buf.length !== row.bytes) errors.push(`${row.name}: sha256/bytes mismatch`);
      const v = verifyPackFile(p, { expectedFlagsHash: row.flagsHash });
      if (!v.ok) errors.push(`${row.name}: ${v.errors.join('; ')}`);
    } else if (row.status === 'installable-not-packed' && !/manager|install|version|source/i.test(row.reason)) {
      errors.push(`${row.name}: reason does not name the install path`);
    } else if (row.status === 'not-applicable-to-family' && !/architect|avr|family/i.test(row.reason)) {
      errors.push(`${row.name}: reason does not name the family mismatch`);
    }
  }
  if (r.counts && STATUSES.some((s) => r.counts[s] !== r.rows.filter((x) => x.status === s).length))
    errors.push('counts do not match rows');
  return { ok: errors.length === 0, errors, count: r.rows?.length ?? 0, counts: r.counts };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2);
  let code = 0;
  if (cmd === 'prewarm') {
    const r = prewarmFromCatalog();
    console.log(`prewarmed ${r.length} catalog packs (${r.filter((x) => x.created).length} new)`);
    const t = recordTop50();
    console.log(`top50 ledger: ${t.rows.length} rows, ${JSON.stringify(t.counts)}`);
  } else if (cmd === 'record-top50') {
    const t = recordTop50();
    console.log(`top50 ledger: ${t.rows.length} rows, ${JSON.stringify(t.counts)}`);
  } else if (cmd === 'list') {
    const m = loadStore();
    for (const k of Object.keys(m.entries).sort()) console.log(`${k} ${m.entries[k].bytes} ${m.entries[k].sha256.slice(0, 16)}…`);
    if (fs.existsSync(TOP50_REPORT)) {
      const t = JSON.parse(fs.readFileSync(TOP50_REPORT, 'utf8'));
      console.log(`top50: ${JSON.stringify(t.counts)} (${t.rows.length} rows)`);
    }
  } else if (cmd === 'verify') {
    const s = verifyStore();
    console.log(`store verify: ${s.ok ? 'OK' : 'FAIL'} (${s.count} packs)`);
    for (const e of s.errors) console.error('  - ' + e);
    const t = verifyTop50();
    console.log(`top50 verify: ${t.ok ? 'OK' : 'FAIL'} (${t.count} rows) ${JSON.stringify(t.counts || {})}`);
    for (const e of t.errors) console.error('  - ' + e);
    code = s.ok && t.ok ? 0 : 1;
  } else if (cmd === 'get') {
    const key = rest[0];
    const e = loadStore().entries[key];
    if (!e) { console.error(`not in store: ${key}`); code = 1; }
    else console.log(resolveStoredPath(STORE_DIR, e.path));
  } else {
    console.error('usage: library-store.mjs <prewarm|record-top50|list|verify|get <key>>');
    code = 2;
  }
  process.exit(code);
}
