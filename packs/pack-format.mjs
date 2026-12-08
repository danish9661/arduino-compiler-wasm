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
import { fileURLToPath } from 'node:url';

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

  // Layered board packs (family-header dedup): meta.schema 2 + meta.layers[],
  // plan stays schema 1. Layer packs themselves are ordinary schema-1 packs
  // with kind "family"/"subfamily" and a non-executable empty plan.
  if (!(meta.schema === PACK_SCHEMA || (meta.schema === 2 && Array.isArray(meta.layers)))) {
    errors.push(`meta.schema ${meta.schema} != ${PACK_SCHEMA}`);
  }
  if (plan.schema !== PACK_SCHEMA) errors.push(`plan.schema ${plan.schema} != ${PACK_SCHEMA}`);
  if (!['core', 'lib', 'family', 'subfamily'].includes(meta.kind)) errors.push(`meta.kind invalid: ${meta.kind}`);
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

/**
 * Verify a layered board pack set (family-header dedup): the delta and every
 * layer must verify standalone, layer path sets must be pairwise disjoint
 * (meta.json excluded), and — when `sourceFiles` (the pre-dedup pack's files
 * map) is given — the mounted union must be member-for-member identical:
 * same path set, same sha256 per path. This is the migration proof.
 */
export function verifyLayeredPack(deltaBuf, layerBufs = [], { sourceFiles } = {}) {
  const errors = [];
  const dv = verifyPackBuffer(deltaBuf);
  if (!dv.ok) errors.push(...dv.errors.map((e) => `delta: ${e}`));
  const seen = new Map(); // path -> {label, bytes}
  const claim = (buf, label) => {
    let files;
    try { files = deserializePack(buf).files; }
    catch (e) { errors.push(`${label}: unpack: ${e.message}`); return; }
    for (const [p, bytes] of Object.entries(files)) {
      if (p === 'meta.json') continue;
      // Every physical pack carries its own plan.json: the delta's is the
      // mounted view's plan, layer plans are empty placeholders. Exempt
      // layer plan.json from disjointness (the delta claim comes first).
      if (p === 'plan.json' && label !== 'delta') continue;
      if (seen.has(p)) errors.push(`layer overlap: ${p} in ${seen.get(p).label} and ${label}`);
      else seen.set(p, { label, bytes });
    }
  };
  claim(deltaBuf, 'delta');
  layerBufs.forEach((b, i) => {
    const lv = verifyPackBuffer(b);
    if (!lv.ok) errors.push(...lv.errors.map((e) => `layer[${i}]: ${e}`));
    claim(b, `layer[${i}]`);
  });
  if (sourceFiles) {
    const want = Object.keys(sourceFiles).filter((p) => p !== 'meta.json').sort();
    const got = [...seen.keys()].sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) {
      errors.push(`mounted union path set differs from source pack (missing=${want.filter((p) => !seen.has(p)).slice(0, 3).join(',')} extra=${got.filter((p) => !(p in sourceFiles)).slice(0, 3).join(',')})`);
    } else {
      for (const p of want) {
        if (sha256(seen.get(p).bytes) !== sha256(sourceFiles[p])) errors.push(`mounted union bytes differ: ${p}`);
      }
    }
  }
  return { ok: errors.length === 0, errors, files: seen.size };
}

/**
 * Mount a layered pack set from already-deserialized parts: layer files in
 * `meta.layers` order, then the delta's (delta wins for plan.json; every
 * other path must be disjoint — an overlap is a hard error, not a shadow).
 * `resolveLayerBuf(repoPath)` returns the layer pack's bytes.
 */
export function mountLayeredFiles(deserialized, resolveLayerBuf) {
  const { meta, files } = deserialized;
  if (!Array.isArray(meta?.layers) || !meta.layers.length) return files;
  const merged = {};
  const claim = (partial, label) => {
    for (const [p, bytes] of Object.entries(partial)) {
      if (p === 'meta.json') continue;
      if (p === 'plan.json' && label !== 'delta') continue;
      if (Object.hasOwn(merged, p)) throw new Error(`layered mount: ${p} in both ${label} and an earlier layer`);
      merged[p] = bytes;
    }
  };
  for (const layer of meta.layers) {
    const buf = resolveLayerBuf(layer.repoPath);
    if (!buf) throw new Error(`layered mount: cannot resolve layer ${layer.repoPath}`);
    claim(deserializePack(buf).files, layer.key ?? layer.repoPath);
  }
  claim(files, 'delta');
  return merged;
}

/** Load a pack file and, for layered (meta.schema 2) packs, its mounted view. */
export function loadLayeredPackFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const unpacked = deserializePack(buf);
  if (!Array.isArray(unpacked.meta?.layers) || !unpacked.meta.layers.length) return { ...unpacked, buf, layerBytes: 0 };
  // Resolve layer repoPaths against THIS module's repo root (packs/..), so
  // layered packs staged anywhere (/tmp outputs, relative paths) still mount.
  const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const distIdx = filePath.indexOf(`${path.sep}dist${path.sep}`);
  const candidates = [moduleRoot];
  if (distIdx >= 0) candidates.push(filePath.slice(0, distIdx));
  candidates.push(process.cwd());
  let layerBytes = 0;
  const files = mountLayeredFiles(unpacked, (repoPath) => {
    for (const root of candidates) {
      const p = path.join(root, repoPath);
      if (fs.existsSync(p)) {
        const b = fs.readFileSync(p);
        layerBytes += b.length;
        return b;
      }
    }
    return null;
  });
  return { meta: unpacked.meta, plan: unpacked.plan, files, buf, layerBytes };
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
