#!/usr/bin/env node
// Shared, dependency-free pack format for the WASM compiler (plan §5.4).
//
// A pack is a brotli-compressed USTAR archive `pack.tar.br` containing:
//   meta.json     provenance + sha256 of every other file
//   plan.json     the CI -> browser contract (steps with {{PLACEHOLDERS}})
//   include/**    headers, original layout
//   obj/**        plain (non-LTO) objects
//   link/**       linker scripts, boot2/ota, pinned toolchain archives
//   LICENSE, NOTICE (optional, library packs)
//
// Invariants enforced here:
//   * flagsHash = sha256(canonical JSON of ABI-affecting flags + defines)
//   * no pack is mutable: every file's sha256 is recomputed on verify
//   * a pack whose plan.json flagsHash differs from meta.flagsHash is refused
//   * verification is fully offline (no network, no child processes)

import { createHash } from 'node:crypto';
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

export const PACK_SCHEMA = 1;
export const PACK_FILE = 'pack.tar.br';

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

// Canonical JSON: object keys sorted at every level, arrays preserved in order
// (include/flag order is part of the ABI contract — plan §3.4 / §7).
export function canonicalJSON(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJSON).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJSON(value[k])).join(',') + '}';
}

/** sha256 over exactly {defines, flags} — the ABI-affecting part of a plan. */
export function flagsHash({ flags = [], defines = [] } = {}) {
  return sha256(canonicalJSON({ defines: [...defines], flags: [...flags] }));
}

/** Extract only ABI-affecting flags from a harvested argv (plan §7). */
// -mabi is ABI-affecting for RISC-V (ilp32/lp64). No previously published pack has -mabi in
// abiFlags, so adding it here does not change existing flagsHash values (verified by scanning
// dist/packs). Pico 2 RISC-V packs can now carry it without a local regex extension.
const ABI_FLAG_RE = /^(-(?:march|mabi|mcpu|mtune|mfpu|mfloat-abi|std|f(?:function-sections|data-sections|no-exceptions|no-rtti|no-threadsafe-statics|short-enums|no-lto)|O[0-3sg]|Os|mthumb)\b|--target=)/;
export function abiFlagsFrom(argv = []) {
  return argv.filter(a => ABI_FLAG_RE.test(a));
}

// ---- minimal, deterministic USTAR writer/reader -----------------------------
function octal(n, width) {
  return String(n.toString(8)).padStart(width - 1, '0') + '\0';
}
function splitPath(p) {
  const name = p.replace(/^\.\//, '');
  if (Buffer.byteLength(name) <= 100) return { prefix: '', name };
  // USTAR: prefix <= 155, name <= 100; split on a path separator.
  for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) {
    const prefix = name.slice(0, i), base = name.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(base) <= 100) return { prefix, name: base };
  }
  throw new Error(`pack path too long for USTAR: ${p}`);
}
function tarHeader(entry, size) {
  const h = Buffer.alloc(512, 0);
  const { prefix, name } = splitPath(entry);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100, 8, 'utf8');
  h.write('0000000\0', 108, 8, 'utf8');
  h.write('0000000\0', 116, 8, 'utf8');
  h.write(octal(size, 12), 124, 12, 'utf8');
  h.write('00000000000\0', 136, 12, 'utf8'); // fixed mtime -> deterministic bytes
  h.fill(0x20, 148, 156);                    // checksum field treated as spaces
  h.write('0', 156, 1, 'utf8');
  h.write('ustar\0', 257, 6, 'utf8');
  h.write('00', 263, 2, 'utf8');
  h.write(prefix, 345, 155, 'utf8');
  const sum = h.reduce((a, b) => a + b, 0);
  h.write(octal(sum, 8), 148, 8, 'utf8');
  return h;
}
function pad512(n) { return (512 - (n % 512)) % 512; }

export function planBytes(plan) { return Buffer.from(canonicalJSON(plan) + '\n', 'utf8'); }
export function metaBytes(meta) { return Buffer.from(canonicalJSON(meta) + '\n', 'utf8'); }

/** Serialize a pack deterministically. `files` maps relative path -> Buffer|string. */
export function serializePack({ meta, plan, files = {}, quality = 5, lgwin = 20 }) {
  const all = { ...files };
  all['meta.json'] = metaBytes(meta);
  all['plan.json'] = planBytes(plan);
  const chunks = [];
  for (const p of Object.keys(all).sort()) {
    const data = Buffer.isBuffer(all[p]) ? all[p] : Buffer.from(String(all[p]), 'utf8');
    chunks.push(tarHeader(p, data.length), data, Buffer.alloc(pad512(data.length), 0));
  }
  chunks.push(Buffer.alloc(1024, 0)); // two zero blocks terminate the archive
  const tar = Buffer.concat(chunks);
  return brotliCompressSync(tar, {
    params: {
      [zlibConstants.BROTLI_PARAM_QUALITY]: quality,
      [zlibConstants.BROTLI_PARAM_LGWIN]: lgwin,
    },
  });
}

/** Deserialize a pack.tar.br. Throws on bad tar structure/checksum. */
export function deserializePack(buf) {
  const tar = brotliDecompressSync(buf);
  const files = {};
  let off = 0;
  let ended = false;
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every(b => b === 0)) { ended = true; break; }
    const stored = parseInt(h.toString('utf8', 148, 156).replace(/\0/g, '').trim(), 8);
    const actual = h.reduce((a, b, i) => a + (i >= 148 && i < 156 ? 0x20 : b), 0);
    if (!Number.isFinite(stored) || stored !== actual) throw new Error('pack: corrupt tar header checksum');
    let name = h.toString('utf8', 0, 100).replace(/\0.*$/, '');
    const prefix = h.toString('utf8', 345, 500).replace(/\0.*$/, '');
    if (prefix) name = prefix + '/' + name;
    const size = parseInt(h.toString('utf8', 124, 136).replace(/\0/g, '').trim(), 8);
    if (!Number.isFinite(size) || size < 0) throw new Error('pack: corrupt tar size');
    off += 512;
    if (off + size > tar.length) throw new Error('pack: truncated tar member');
    if (Object.hasOwn(files, name)) throw new Error(`pack: duplicate tar member: ${name}`);
    files[name] = Buffer.from(tar.subarray(off, off + size));
    off += size + pad512(size);
  }
  if (!ended) throw new Error('pack: missing tar end marker');
  if (!files['meta.json'] || !files['plan.json']) throw new Error('pack: meta.json/plan.json missing');
  let meta, plan;
  try { meta = JSON.parse(files['meta.json'].toString('utf8')); } catch (e) { throw new Error('pack: meta.json invalid: ' + e.message); }
  try { plan = JSON.parse(files['plan.json'].toString('utf8')); } catch (e) { throw new Error('pack: plan.json invalid: ' + e.message); }
  return { meta, plan, files };
}

/**
 * Opt-in honesty check: every real `obj/*.o` member is declared by plan.json
 * (either `objects` or `artifacts.objects`), and every declared object really
 * exists. Published legacy packs predate this rule, so it is NOT part of
 * verifyPackBuffer() (which would invalidate immutable artifacts); builders of
 * NEW/versioned packs must call it and refuse an undeclared object.
 */
export function verifyPackObjectsDeclared(plan, files = {}) {
  const members = Object.keys(files).filter((p) => p.startsWith('obj/') && p.endsWith('.o'));
  const declared = new Set([
    ...(Array.isArray(plan?.objects) ? plan.objects : []),
    ...(Array.isArray(plan?.artifacts?.objects) ? plan.artifacts.objects : []),
  ].filter((p) => typeof p === 'string'));
  const undeclared = members.filter((p) => !declared.has(p)).sort();
  const phantom = [...declared].filter((p) => !(p in files)).sort();
  return { ok: undeclared.length === 0 && phantom.length === 0, undeclared, phantom,
    members: members.length, declared: declared.size };
}

/** Build the metadata file map (sha256 of every file except meta.json itself). */
export function fileHashes(files = {}) {
  const out = {};
  for (const p of Object.keys(files).sort()) out[p] = sha256(files[p]);
  return out;
}

/**
 * Fully offline verification. Returns {ok, errors, meta, plan, stats}.
 * Never throws for a content problem: all problems are returned in `errors`.
 */
export function verifyPackBuffer(buf, { expectedFlagsHash } = {}) {
  const errors = [];
  let unpacked;
  try { unpacked = deserializePack(buf); }
  catch (e) { return { ok: false, errors: ['unpack: ' + e.message] }; }
  const { meta, plan, files } = unpacked;

  if (meta.schema !== PACK_SCHEMA) errors.push(`meta.schema ${meta.schema} != ${PACK_SCHEMA}`);
  if (plan.schema !== PACK_SCHEMA) errors.push(`plan.schema ${plan.schema} != ${PACK_SCHEMA}`);
  if (meta.kind !== 'core' && meta.kind !== 'lib') errors.push(`meta.kind invalid: ${meta.kind}`);
  if (!meta.files || typeof meta.files !== 'object') errors.push('meta.files missing');

  // 1. Recompute every sha256. meta.json is self-referential, so its hash is
  //    derived from the canonical meta bytes; plan.json is covered by meta.files.
  const expected = { ...(meta.files || {}) };
  expected['meta.json'] = sha256(metaBytes(meta));
  if (!meta.files || !meta.files['plan.json']) errors.push('meta.files missing plan.json');
  for (const p of Object.keys(expected).sort()) {
    if (!files[p]) { errors.push(`missing file: ${p}`); continue; }
    if (sha256(files[p]) !== expected[p]) errors.push(`sha256 mismatch: ${p}`);
  }
  // Reject unreferenced files (mutation cannot hide by adding a file).
  for (const p of Object.keys(files).sort()) {
    if (p === 'meta.json' || p === 'plan.json') continue;
    if (!meta.files || !(p in meta.files)) errors.push(`unreferenced file: ${p}`);
  }

  // 2. Refuse flagsHash mismatch / collision (plan §5.4 stop-the-line rule).
  const recomputed = flagsHash({ flags: plan.abiFlags || [], defines: plan.defines || [] });
  if (meta.flagsHash !== recomputed) {
    errors.push(`flagsHash mismatch: meta=${meta.flagsHash} recomputed=${recomputed}`);
  }
  if (plan.flagsHash !== meta.flagsHash) {
    errors.push(`plan.flagsHash ${plan.flagsHash} != meta.flagsHash ${meta.flagsHash}`);
  }
  if (expectedFlagsHash && meta.flagsHash !== expectedFlagsHash) {
    errors.push(`flagsHash collision with caller: ${meta.flagsHash} != ${expectedFlagsHash}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    meta,
    plan,
    stats: { files: Object.keys(files).length, bytes: buf.length, flagsHash: meta.flagsHash },
  };
}

export function verifyPackFile(packPath, opts = {}) {
  return verifyPackBuffer(fs.readFileSync(packPath), opts);
}

/** Conservative pruning guard: an omitted file must fail loudly with its name. */
export class OmittedPackFileError extends Error {
  constructor(name, kind, hint) {
    super(`${kind} '${name}' was pruned from this pack${hint ? ` (${hint})` : ''}`);
    this.name = 'OmittedPackFileError';
    this.fileName = name;
    this.kind = kind;
  }
}
export function assertAvailableHeader(meta, packPath) {
  if (meta?.omitted?.headers?.includes(packPath)) throw new OmittedPackFileError(packPath, 'header');
  return true;
}
export function assertAvailableObject(meta, packPath) {
  if (meta?.omitted?.objects?.includes(packPath)) throw new OmittedPackFileError(packPath, 'object');
  return true;
}
export function assertAvailableArchiveMember(meta, archive, member) {
  const list = meta?.omitted?.archiveMembers || [];
  if (list.some(e => e.archive === archive && e.member === member)) {
    throw new OmittedPackFileError(`${archive}(${member})`, 'archive member');
  }
  return true;
}

/** Find packs under a directory (recursive), no network. */
export function findPacks(dir) {
  if (!fs.existsSync(dir)) throw new Error(`no such directory: ${dir}`);
  const stat = fs.statSync(dir);
  if (stat.isFile()) return [dir];
  const out = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === PACK_FILE) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}
