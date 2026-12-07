#!/usr/bin/env node
// Conservative pruning for the ESP32 classic (Xtensa LX6) core pack.
//
// This is deliberately a SEPARATE profile from packs/prune-esp32.mjs (the
// RISC-V C3 pruner). The classic board cannot reuse that flow: host clang has
// no Xtensa target, so header reachability and the pulled-archive set are
// harvested from the SAME hash-pinned clang.wasm + ld.lld run that produces the
// reference firmware. Nothing upstream is edited: every kept file is a byte
// copy from the original pack.
//
//   node packs/esp32-prune.mjs \
//     --in  dist/packs/cores/esp32/.../pack.tar.br \
//     --out dist/packs/pruned/esp32/.../pack.tar.br \
//     --map <ld.lld -Map output> --deps <clang -M output>
//
// Reductions:
//   (a) headers: all inc/core/** and inc/variant/** (the Arduino public API),
//       plus every inc/idf/** and inc/qio/** header reachable from the reference
//       sketch. Non-reachable IDF headers are omitted by name.
//   (b) archives: lnk/*.a and obj/core.a are thin-split to the members the real
//       lld map pulled. Archives with no pulled member are omitted entirely.
//       Every occurrence of a pulled member name is kept: classic archives
//       contain duplicate basenames, and the map cannot distinguish instances.
// Output: brotli quality 11 / lgwin 24, SOURCE_DATE_EPOCH-fixed metadata.
// Every omitted file/member is recorded in meta.json with available guards.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  deserializePack, serializePack, verifyPackBuffer, fileHashes, planBytes,
} from './pack-format.mjs';

export const ESP32_CLASSIC_FQBN = 'esp32:esp32:esp32';
const DEFAULT_AR = '/usr/bin/ar';

function run(argv, opts = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts,
  });
  if (r.status !== 0) {
    const e = new Error(`${path.basename(argv[0])} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(-2000)}`);
    e.stdout = r.stdout; e.stderr = r.stderr; e.exit = r.status;
    throw e;
  }
  return r.stdout || '';
}

function payloadFiles(unpacked) {
  const out = { ...unpacked.files };
  delete out['meta.json'];
  delete out['plan.json'];
  return out;
}

/** Decode text that may be a path, a Buffer/Uint8Array, or the text itself. */
function toText(value, label) {
  if (typeof value === 'string') {
    // Map/deps text is multi-line. A single-line string must be a real file:
    // treating a mistyped path as text would parse zero members and silently
    // emit an empty, wrong pack.
    if (value.includes('\n')) return value;
    if (value.length < 4096 && fs.existsSync(value)) return fs.readFileSync(value, 'utf8');
    throw new Error(`${label}: not multi-line text and not an existing file: ${value}`);
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8');
  }
  throw new Error(`${label} must be a path, Buffer/Uint8Array or text`);
}

/** Archive basename -> set of member names the linker map pulled. */
export function parseMapMembers(mapText) {
  const out = new Map();
  for (const m of toText(mapText, 'map').matchAll(/([A-Za-z0-9_+.-]+\.a)\(([^)]+)\)/g)) {
    const archive = m[1];
    const member = m[2].trim();
    if (!member) continue;
    if (!out.has(archive)) out.set(archive, new Set());
    out.get(archive).add(member);
  }
  return out;
}

/** Pack-relative inc/** paths reachable from a clang -M dependency file. */
export function parseDepHeaders(depText) {
  const out = new Set();
  const text = toText(depText, 'deps').replace(/\\\r?\n/g, ' ');
  for (const token of text.split(/\s+/)) {
    if (!token.startsWith('/inc/')) continue;
    // `clang -M` records includes exactly as spelled: a header reached through
    // `#include "../../../controller/esp32/x.h"` appears with `..` segments.
    // Normalize so it matches the pack's canonical relative path, otherwise the
    // reachable header is treated as unreachable and dropped.
    out.add(path.posix.normalize(token).replace(/^\/+/, ''));
  }
  return out;
}

/** Symbol names a linker script declares with PROVIDE / PROVIDE_HIDDEN. */
export function parseProvideSymbols(files) {
  const out = new Set();
  for (const [rel, bytes] of Object.entries(files)) {
    if (!rel.startsWith('lnk/') || !rel.endsWith('.ld')) continue;
    const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
    for (const m of text.matchAll(/PROVIDE(?:_HIDDEN)?\s*\(\s*([A-Za-z_][\w.$]*)\s*=/g)) out.add(m[1]);
  }
  return out;
}

/**
 * Minimal GNU ar reader. Returns member names in archive order plus the symbol
 * index (symbol -> defining member). Used to keep members that define a
 * linker-script PROVIDE symbol: the index entry is what makes lld materialise
 * the absolute PROVIDE symbol even when the member itself is never extracted.
 */
export function parseGnuAr(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.toString('latin1', 0, 8) !== '!<arch>\n') throw new Error('not a GNU ar archive');
  const raw = [];
  let longNames = '';
  let off = 8;
  while (off + 60 <= buf.length) {
    const h = buf.subarray(off, off + 60);
    if (h.toString('latin1', 58, 60) !== '`\n') break;
    const nameRaw = h.toString('latin1', 0, 16).replace(/\s+$/, '');
    const size = parseInt(h.toString('latin1', 48, 58).replace(/\s/g, ''), 10);
    if (!Number.isFinite(size) || off + 60 + size > buf.length) break;
    const data = buf.subarray(off + 60, off + 60 + size);
    if (nameRaw === '//') longNames = data.toString('latin1');
    raw.push({ nameRaw, headerOffset: off, data });
    off += 60 + size + (size % 2);
  }
  const nameOf = (r) => {
    if (r.nameRaw === '/' || r.nameRaw === '//') return r.nameRaw;
    if (/^\/\d+$/.test(r.nameRaw)) {
      const at = Number(r.nameRaw.slice(1));
      const end = longNames.indexOf('\n', at);
      return longNames.slice(at, end < 0 ? undefined : end).replace(/\/$/, '');
    }
    return r.nameRaw.replace(/\/$/, '');
  };
  const members = raw.map((r) => ({ name: nameOf(r), headerOffset: r.headerOffset, data: r.data }));
  const byOffset = new Map(members.map((m) => [m.headerOffset, m.name]));
  const symbols = new Map();
  const symMember = members.find((m) => m.name === '/');
  if (symMember) {
    const d = symMember.data;
    const count = d.readUInt32BE(0);
    const namesAt = 4 + count * 4;
    let p = namesAt;
    for (let i = 0; i < count && p < d.length; i++) {
      const end = d.indexOf(0, p);
      const sym = d.toString('latin1', p, end < 0 ? d.length : end);
      p = end < 0 ? d.length : end + 1;
      const memberName = byOffset.get(d.readUInt32BE(4 + i * 4));
      if (memberName) {
        if (!symbols.has(sym)) symbols.set(sym, new Set());
        symbols.get(sym).add(memberName);
      }
    }
  }
  return { members: members.filter((m) => m.name !== '/' && m.name !== '//'), symbols };
}

/** Add every member that defines a PROVIDE symbol to the wanted set. */
function augmentProvideMembers(archiveBytes, wanted, provides) {
  if (!provides.size) return wanted;
  const { symbols } = parseGnuAr(archiveBytes);
  for (const sym of provides) {
    for (const member of symbols.get(sym) || []) wanted.add(member);
  }
  return wanted;
}

function headerPolicy(rel, reachable) {
  if (rel.startsWith('inc/core/') || rel.startsWith('inc/variant/')) return true;
  if (rel.startsWith('inc/idf/') || rel.startsWith('inc/qio/')) return reachable.has(rel);
  if (rel.startsWith('inc/')) return reachable.has(rel);
  return true;
}

/** Rebuild one archive with only the members whose name is in `wanted`. */
function thinArchive({ archivePath, wanted, tmp, slug, ar }) {
  const listed = run([ar, 't', archivePath]).split(/\r?\n/).filter(Boolean);
  const instance = new Map();
  const keptFiles = [];
  const kept = [];
  const omitted = [];
  for (const member of listed) {
    const n = (instance.get(member) || 0) + 1;
    instance.set(member, n);
    if (!wanted.has(member)) { omitted.push(member); continue; }
    const dir = path.join(tmp, `member-${slug}-${n}`);
    fs.mkdirSync(dir, { recursive: true });
    // `ar xN <n>` extracts the nth occurrence; duplicate basenames otherwise
    // collapse onto one file and the wrong object would be archived.
    run([ar, 'xN', String(n), archivePath, member], { cwd: dir });
    keptFiles.push(path.join(dir, member));
    kept.push(member);
  }
  if (!keptFiles.length) return { bytes: null, kept, omitted };
  const trimmed = path.join(tmp, `trimmed-${slug}.a`);
  run([ar, 'rcsD', trimmed, ...keptFiles]);
  return { bytes: fs.readFileSync(trimmed), kept, omitted };
}

/**
 * Prune the ESP32 classic core pack.
 *
 * @param {object} opts
 * @param {Buffer|string} opts.inPack   full pack.tar.br (path or bytes)
 * @param {string} opts.map             ld.lld -Map text (path or text)
 * @param {string} opts.deps            clang -M dependency text (path or text)
 * @param {string} [opts.ar]            host ar binary (format-agnostic)
 * @param {string} [opts.fqbn]          default esp32:esp32:esp32
 */
export function pruneEsp32ClassicPack({ inPack, map, deps, ar = DEFAULT_AR,
  fqbn = ESP32_CLASSIC_FQBN, canary = 'sketch.ino', signature = 'm0-esp32-classic-ssd1306',
  extraMap = [], extraDeps = [], forceKeep = [], forceKeepMembers = [] } = {}) {
  if (!inPack) throw new Error('pruneEsp32ClassicPack: inPack is required');
  if (!map) throw new Error('pruneEsp32ClassicPack: map is required');
  if (!deps) throw new Error('pruneEsp32ClassicPack: deps is required');
  const original = Buffer.isBuffer(inPack) ? inPack : fs.readFileSync(inPack);
  const mapText = toText(map, 'map');
  const depText = toText(deps, 'deps');

  const unpacked = deserializePack(original);
  const oldMeta = unpacked.meta;
  const plan = unpacked.plan;
  if (!plan?.targets?.[fqbn]) throw new Error(`pack plan has no targets[${fqbn}]`);

  const pulled = parseMapMembers(mapText);
  // A second genuine build (e.g. the official BLE library) contributes its own
  // pulled archive members. Union the sets; nothing is invented.
  for (const extra of extraMap) {
    for (const [archive, members] of parseMapMembers(toText(extra, 'extraMap'))) {
      if (!pulled.has(archive)) pulled.set(archive, new Set());
      for (const member of members) pulled.get(archive).add(member);
    }
  }
  const reachable = parseDepHeaders(depText);
  for (const extra of extraDeps) for (const header of parseDepHeaders(toText(extra, 'extraDeps'))) reachable.add(header);
  for (const header of forceKeep) reachable.add(header);
  const forcedMembers = new Map();
  for (const e of forceKeepMembers) {
    if (!forcedMembers.has(e.archive)) forcedMembers.set(e.archive, new Set());
    forcedMembers.get(e.archive).add(e.member);
  }
  const work = payloadFiles(unpacked);
  const provides = parseProvideSymbols(work);
  const pruned = { ...work };

  const omittedHeaders = [];
  for (const rel of Object.keys(pruned)) {
    if (!rel.startsWith('inc/')) continue;
    if (!headerPolicy(rel, reachable)) { omittedHeaders.push(rel); delete pruned[rel]; }
  }

  const tmp = fs.mkdtempSync('/tmp/opencode/esp32-classic-prune-');
  const omittedObjects = [];
  const omittedMembers = [];
  const keptArchiveStats = [];
  try {
    const archives = Object.keys(work)
      .filter((k) => k.endsWith('.a') && (k.startsWith('lnk/') || k === 'obj/core.a'))
      .sort();
    for (const rel of archives) {
      const wanted = new Set(pulled.get(path.basename(rel)) || []);
      for (const member of forcedMembers.get(rel) || []) wanted.add(member);
      // A PROVIDE symbol defined by an archive member must keep that member's
      // index entry: lld materialises the absolute PROVIDE symbol only while
      // the symbol still looks archive-defined. Dropping the member silently
      // removes absolute symbols from the output ELF. More subtly, the
      // archive symbol index order feeds lld's output .symtab order, so
      // regenerating the index for one of these archives changes the ELF hash
      // even though the extracted member set is identical. Keep such archives
      // whole (byte-identical) instead of risking a different artifact.
      const before = wanted.size;
      augmentProvideMembers(work[rel], wanted, provides);
      const orderSensitive = wanted.size > before;
      if (!wanted.size) { omittedObjects.push(rel); delete pruned[rel]; continue; }
      if (orderSensitive) {
        pruned[rel] = work[rel];
        keptArchiveStats.push({ archive: rel, kept: wanted.size, omitted: 0, whole: true });
        continue;
      }
      const archivePath = path.join(tmp, 'in-' + rel.replace(/[^\w]/g, '_') + '.a');
      fs.writeFileSync(archivePath, work[rel]);
      const slug = rel.replace(/[^\w]/g, '_');
      const r = thinArchive({ archivePath, wanted, tmp, slug, ar });
      for (const member of r.omitted) omittedMembers.push({ archive: rel, member });
      if (!r.bytes) { omittedObjects.push(rel); delete pruned[rel]; continue; }
      pruned[rel] = r.bytes;
      keptArchiveStats.push({ archive: rel, kept: r.kept.length, omitted: r.omitted.length });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  const headerCount = Object.keys(pruned).filter((k) => k.startsWith('inc/')).length;
  const meta = {
    ...oldMeta,
    // ESP32 plans carry targets[] rather than plan.fqbn; publish the fqbn so
    // web/build-manifests.mjs can attach the pruned pack to the right board.
    fqbn,
    compression: { algorithm: 'brotli', quality: 11, lgwin: 24 },
    sketchSignature: signature,
    prunedFromSha256: createHash('sha256').update(original).digest('hex'),
    prunedFqbn: fqbn,
    omitted: {
      policy: 'headers: all inc/core/** + inc/variant/**, plus inc/idf/** and inc/qio/** reachable from the reference sketch'
        + (extraMap.length || extraDeps.length ? ' and from the official BLE library build' : '')
        + '; archives: thin-split to the union of the members the real ld.lld map(s) pulled, keeping every occurrence of a pulled member name',
      canary,
      referenceMap: 'ld.lld -Map',
      headers: omittedHeaders.sort(),
      headerCount: omittedHeaders.length,
      objects: omittedObjects.sort(),
      objectCount: omittedObjects.length,
      archiveMembers: omittedMembers.sort((a, b) => (a.archive + ':' + a.member).localeCompare(b.archive + ':' + b.member)),
      archiveMemberCount: omittedMembers.length,
      warning: 'A sketch needing an omitted header/object must FAIL LOUDLY with its name (OmittedPackFileError in packs/pack-format.mjs); the worker falls back to the full pack and never builds silently.',
    },
    counts: { ...(oldMeta.counts || {}), headers: headerCount },
  };
  meta.files = fileHashes({ ...pruned, 'plan.json': planBytes(plan) });
  const epoch = process.env.SOURCE_DATE_EPOCH ?? '0';
  meta.sourceDateEpoch = epoch;
  meta.builtAt = new Date(Number(epoch) * 1000).toISOString();

  const buf = serializePack({ meta, plan, files: pruned, quality: 11, lgwin: 24 });
  const check = verifyPackBuffer(buf, { expectedFlagsHash: plan.flagsHash });
  if (!check.ok) throw new Error('pruned pack failed verification: ' + check.errors.join('; '));

  const keptMemberCount = keptArchiveStats.reduce((n, a) => n + a.kept, 0);
  return {
    buf, meta, plan,
    omitted: meta.omitted,
    stats: {
      originalBytes: original.length,
      prunedBytes: buf.length,
      savedBytes: original.length - buf.length,
      savedPct: +(((original.length - buf.length) / original.length) * 100).toFixed(2),
      reachableHeaders: reachable.size,
      keptHeaders: headerCount,
      keptArchives: keptArchiveStats.length,
      keptMembers: keptMemberCount,
      keptArchiveStats,
    },
  };
}

/** Files in a pack, for proof helpers. */
export function packPayload(buf) {
  return payloadFiles(deserializePack(buf));
}

function cli() {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  const inPack = arg('in', null);
  const outPack = arg('out', null);
  const map = arg('map', null);
  const deps = arg('deps', null);
  if (!inPack || !outPack || !map || !deps) {
    throw new Error('need --in <full pack.tar.br> --out <pruned pack.tar.br> --map <ld.lld map> --deps <clang -M>');
  }
  const r = pruneEsp32ClassicPack({
    inPack: path.resolve(inPack),
    map: path.resolve(map),
    deps: path.resolve(deps),
    ar: arg('ar', DEFAULT_AR),
    fqbn: arg('fqbn', ESP32_CLASSIC_FQBN),
    canary: arg('canary', 'sketch.ino'),
  });
  fs.mkdirSync(path.dirname(path.resolve(outPack)), { recursive: true });
  fs.writeFileSync(path.resolve(outPack), r.buf);
  console.log(`${ESP32_CLASSIC_FQBN}: ${r.stats.originalBytes} -> ${r.stats.prunedBytes} bytes (${r.stats.savedPct}% saved)`);
  console.log(`headers ${r.stats.keptHeaders} kept (reachable ${r.stats.reachableHeaders}), archives ${r.stats.keptArchives}, members ${r.stats.keptMembers}`);
  console.log(`omitted: headers=${r.omitted.headerCount} objects=${r.omitted.objectCount} members=${r.omitted.archiveMemberCount}`);
  console.log(`sha256=${r.meta.prunedFromSha256}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) cli();
