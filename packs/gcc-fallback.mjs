#!/usr/bin/env node
// Source-IDENTITY fallback for libraries whose in-page clang compile fails on
// GCC-only constructs (FastLED AVR inline asm). See docs/gcc-only-libraries.md.
//
// RULE: an uploaded ZIP may select a PREBUILT CI GCC pack ONLY when its canonical
// source-tree sha256 is byte-for-byte identical to the source sha256 recorded in
// the catalog for the same name@version@family@flagsHash. Otherwise this module
// throws a NAMED error carrying the exact clang stderr — no silent substitution,
// no hand-written flags, no fabricated object bytes.
//
// pack-format.mjs is imported READ-ONLY from main (canonical serializer/verifier).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { verifyPackFile, deserializePack, sha256 } from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

export const SCHEMA = 1;
export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const MAIN_ROOT = '/home/danish1075/Pictures/wasm-compiler';
export const AVR_UNO_FLAGS_HASH = 'c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03';
export const DEFAULT_CATALOG = path.join(ROOT, 'dist/gcc-fallback/catalog.json');

export const keyOf = ({ name, version, family = 'avr', flagsHash }) =>
  `${name}@${version}@${family}@${flagsHash}`;

/** Canonical JSON with sorted keys at every level (same recipe as src/compile/hash.ts). */
export function canonicalJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  const obj = value;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJSON(obj[k])).join(',') + '}';
}

/**
 * Canonical source-tree sha256: sha256(canonicalJSON({ relativePath: sha256(bytes) }))
 * over ALL files under the library root (not just src/), '/' separators, sorted keys.
 * A single common top-level directory (typical of GitHub ZIPs) is stripped; no
 * file content is transformed or normalized in any other way.
 */
export function sourceTreeSha256(files, { stripCommonRoot = true } = {}) {
  const entries = Object.entries(files).map(([p, v]) => [String(p).replace(/^\.?\//, '').split(path.sep).join('/'), v]);
  if (!entries.length) throw new Error('source tree is empty — refusing to hash');
  if (entries.some(([p]) => !p || p.endsWith('/'))) throw new Error('source tree has a directory or empty path entry');
  if (stripCommonRoot) {
    const roots = new Set(entries.map(([p]) => p.split('/')[0]));
    if (roots.size === 1 && !entries.some(([p]) => p.split('/').length === 1)) {
      const root = [...roots][0];
      for (let i = 0; i < entries.length; i++) entries[i][0] = entries[i][0].slice(root.length + 1);
    }
  }
  const map = {};
  for (const [p, v] of entries) {
    if (map[p] !== undefined) throw new Error(`duplicate canonical source path: ${p}`);
    const bytes = typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v);
    map[p] = sha256(bytes);
  }
  return sha256(Buffer.from(canonicalJSON(map), 'utf8'));
}

export function sourceTreeSha256FromDir(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`no such source directory: ${dir}`);
  const files = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) files[path.relative(dir, p).split(path.sep).join('/')] = fs.readFileSync(p);
    }
  };
  walk(dir);
  return { files, sha256: sourceTreeSha256(files, { stripCommonRoot: false }) };
}

/** Minimal, dependency-free ZIP reader (stored + deflate; no ZIP64). */
export function readZip(zipBuffer) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new Error('zip: missing end-of-central-directory record');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip: corrupt central directory');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`zip: bad local header for ${name}`);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataOff = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataOff, dataOff + compSize);
    let data;
    if (method === 0) data = Buffer.from(raw);
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`zip: unsupported compression method ${method} for ${name}`);
    files[name] = data;
  }
  return files;
}

export function sourceTreeSha256FromZip(zipBuffer) {
  return sourceTreeSha256(readZip(zipBuffer));
}

// ---- named errors ----------------------------------------------------------

export class GCCSourceMismatchError extends Error {
  constructor({ name, version, family, flagsHash, expectedSha256, actualSha256, clangStderr }) {
    const key = keyOf({ name, version, family, flagsHash });
    super(
      `source sha256 mismatch for ${key}: uploaded ZIP = ${actualSha256}, catalog = ${expectedSha256}.\n` +
      `requires a CI-built pack for this source; in-page clang cannot compile it.\n` +
      `exact clang stderr follows:\n${clangStderr ?? '(no clang stderr recorded)'}`
    );
    this.name = 'GCCSourceMismatchError';
    Object.assign(this, { name: 'GCCSourceMismatchError', libraryName: name, version, family, flagsHash,
      expectedSha256, actualSha256, clangStderr });
  }
}

export class GCCPackNotFoundError extends Error {
  constructor({ key, actualSha256, clangStderr }) {
    super(`no verified CI GCC pack in catalog for ${key} (uploaded source sha256 ${actualSha256}).\n` +
      `requires a CI-built pack for this source; in-page clang cannot compile it.\n` +
      `exact clang stderr follows:\n${clangStderr ?? '(no clang stderr recorded)'}`);
    this.name = 'GCCPackNotFoundError';
    Object.assign(this, { libraryKey: key, actualSha256, clangStderr });
  }
}

export class GCCPackIntegrityError extends Error {
  constructor(key, errors) {
    super(`CI GCC pack integrity failed for ${key}: ${errors.join('; ')}`);
    this.name = 'GCCPackIntegrityError';
    this.libraryKey = key; this.errors = errors;
  }
}

/** Load and minimally validate the GCC fallback catalog. */
export function loadGCCCatalog(catalogPath = DEFAULT_CATALOG) {
  if (!fs.existsSync(catalogPath)) throw new Error(`GCC fallback catalog missing: ${catalogPath}`);
  const c = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
  if (c.schema !== SCHEMA || !c.entries) throw new Error(`GCC fallback catalog schema error: ${catalogPath}`);
  return c;
}

export function logLineFor(name, version, { clangNote = 'clang cannot compile this source' } = {}) {
  return `source verified identical to catalog ${name}@${version} — using CI GCC pack (${clangNote})`;
}

/**
 * Resolve an uploaded library ZIP to a prebuilt CI GCC pack by source identity.
 * Options: { zipBuffer | sourceSha256, name, version, family, flagsHash, catalogPath, log }.
 * Never compiles, never mutates source, never returns unverified bytes.
 */
export function resolveGCCFallback({
  zipBuffer = null, sourceSha256 = null, name, version, family = 'avr',
  flagsHash = AVR_UNO_FLAGS_HASH, catalogPath = DEFAULT_CATALOG, log = console.log,
} = {}) {
  if (!name || !version) throw new Error('resolveGCCFallback: name and version are required');
  if (!/^[0-9a-f]{64}$/.test(flagsHash)) throw new Error(`resolveGCCFallback: malformed flagsHash ${flagsHash}`);
  const actual = sourceSha256 || sourceTreeSha256FromZip(zipBuffer);
  const catalog = loadGCCCatalog(catalogPath);
  const key = keyOf({ name, version, family, flagsHash });
  const entry = catalog.entries[key];
  const clangStderr = catalog.clangStderr ?? entry?.clangStderr ?? null;
  if (!entry) throw new GCCPackNotFoundError({ key, actualSha256: actual, clangStderr });
  if (entry.sourceSha256 !== actual) {
    throw new GCCSourceMismatchError({ name, version, family, flagsHash,
      expectedSha256: entry.sourceSha256, actualSha256: actual, clangStderr });
  }
  if (entry.name !== name || entry.version !== version || entry.family !== family || entry.flagsHash !== flagsHash)
    throw new GCCPackIntegrityError(key, ['catalog entry key does not match its fields']);
  const packPath = path.isAbsolute(entry.packPath) ? entry.packPath : path.join(ROOT, entry.packPath);
  if (!fs.existsSync(packPath)) throw new GCCPackIntegrityError(key, [`missing pack ${entry.packPath}`]);
  const packBytes = fs.readFileSync(packPath);
  if (packBytes.length !== entry.bytes || sha256(packBytes) !== entry.sha256)
    throw new GCCPackIntegrityError(key, ['pack bytes/sha256 do not match catalog']);
  const v = verifyPackFile(packPath, { expectedFlagsHash: flagsHash });
  if (!v.ok) throw new GCCPackIntegrityError(key, v.errors);
  const unpacked = deserializePack(packBytes);
  if (unpacked.meta.name !== name || unpacked.meta.version !== version || unpacked.meta.family !== family ||
      unpacked.meta.flagsHash !== flagsHash || unpacked.plan.flagsHash !== flagsHash)
    throw new GCCPackIntegrityError(key, ['pack identity/flagsHash mismatch']);

  const logLine = logLineFor(name, version);
  log(logLine);
  return {
    schema: SCHEMA, name, version, family, flagsHash,
    sourceSha256: actual, packPath: entry.packPath, packBytes,
    bytes: packBytes.length, sha256: entry.sha256,
    meta: { kind: unpacked.meta.kind, flagsHash: unpacked.meta.flagsHash },
    verified: true, logLine,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'hash-dir') console.log(sourceTreeSha256FromDir(rest[0]).sha256);
  else if (cmd === 'hash-zip') console.log(sourceTreeSha256FromZip(fs.readFileSync(rest[0])));
  else { console.error('usage: gcc-fallback.mjs <hash-dir|hash-zip> <path>'); process.exit(2); }
}
