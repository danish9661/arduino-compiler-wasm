#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Conservative core-pack pruning (speed blocker fix, plan §10).
//
//   node packs/prune-pack.mjs [--in <pack.tar.br>] [--out <pack.tar.br>]
//
// Two reductions, both derived from the REAL reference build:
//   (a) headers: only those reachable from the canary/corpus include graph
//       (clang -M over the pack's own copied headers) + all core public API
//       headers under include/cores/rp2040/ and include/variants/.
//   (b) object files: for every archive, only the members the reference link
//       map actually pulled into the image; the archive is rebuilt as a
//       deterministic (`ar rcsD`) thin split containing just those members.
//
// Nothing upstream is edited: the pack holds copies only. Every omitted file
// is recorded in meta.json (with counts) and the runtime guards in
// pack-format.mjs throw OmittedPackFileError naming the missing file.
// Output is brotli quality 11 / window 24.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  deserializePack, loadLayeredPackFile, serializePack, verifyPackBuffer, fileHashes, planBytes, canonicalJSON,
  sha256 as sha256Hex,
} from './pack-format.mjs';

const GCC = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866`;
const AR = path.join(GCC, 'bin/arm-none-eabi-ar');
const CLANGXX = '/usr/bin/clang++';
const LLD = `${HOME_DIR}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const READELF = path.join(GCC, 'bin/arm-none-eabi-readelf');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_IN = path.join(ROOT, 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br');
const DEFAULT_OUT = path.join(ROOT, 'dist/packs/pruned/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br');
const DEFAULT_SKETCH = path.join(ROOT, 'eval/m0/rp2040/build/candidate/sketch.ino.cpp');
const CANDIDATE_ARGV = path.join(ROOT, 'eval/m0/rp2040/build/candidate/clang.argv.json');
const DEFAULT_MAP = path.join(ROOT, 'eval/m0/rp2040/build/reference/sketch.ino.map');
const DEFAULT_LLD_MAP = path.join(ROOT, 'eval/m0/rp2040/build/candidate/app.map');
const PKG_ROOT = path.dirname(GCC); // .../pqt-gcc  (matches include/gcc/<version>/... in the pack)
const CORE_DIR = `${HOME_DIR}/.arduino15/packages/rp2040/hardware/rp2040/6.0.0`;
const SYSROOT_DIRS = [
  path.join(GCC, 'arm-none-eabi/include/c++/16.1.0'),
  path.join(GCC, 'arm-none-eabi/include/c++/16.1.0/arm-none-eabi/thumb'),
  path.join(GCC, 'arm-none-eabi/include/c++/16.1.0/backward'),
  path.join(GCC, 'lib/gcc/arm-none-eabi/16.1.0/include'),
  path.join(GCC, 'lib/gcc/arm-none-eabi/16.1.0/include-fixed'),
  path.join(GCC, 'arm-none-eabi/include'),
];

/**
 * The accepted pack copied only extension-bearing headers, so it is missing
 * C++ standard headers such as `cstdlib` (no extension). Add every file from
 * the pinned GCC sysroot as a pack copy before computing reachability; only
 * the files the canary actually opens survive the prune.
 */
export function augmentSysroot(files, headerSourcePack = DEFAULT_IN) {
  const out = { ...files };
  const added = [];
  // Explicit source of omitted bytes: the accepted full pack. This is READ-ONLY
  // header/archive sourcing for one signature; only reachability-kept files
  // are shipped. No silent fallback to shipping the full pack itself.
  if (headerSourcePack && fs.existsSync(headerSourcePack)) {
    const src = payloadFiles(loadLayeredPackFile(headerSourcePack));
    for (const [k, v] of Object.entries(src)) {
      if (k.startsWith('include/') && !out[k]) { out[k] = v; added.push(k); }
      else if (k.endsWith('.a')) out[k] = v; // full archive -> trimmed by reachability below
    }
  }
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.isFile()) continue;
      const dest = path.join('include/gcc', path.relative(PKG_ROOT, p)).split(path.sep).join('/');
      if (!out[dest]) { out[dest] = fs.readFileSync(p); added.push(dest); }
    }
  };
  for (const d of SYSROOT_DIRS) if (fs.existsSync(d)) walk(d);
  // Core/variant headers use relative includes that escape the directories
  // harvested by build-cores, e.g.
  //   cores/rp2040/api/../../../ArduinoCore-API/api/ArduinoAPI.h
  //   variants/rpipico/pins_arduino.h -> ../generic/common.h
  // Copy those trees verbatim into the pack (copies only; upstream untouched).
  for (const tree of ['ArduinoCore-API', 'cores', 'variants']) {
    const root = path.join(CORE_DIR, tree);
    if (!fs.existsSync(root)) continue;
    const visit = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { visit(p); continue; }
        if (!e.isFile()) continue;
        const dest = path.join('include', tree, path.relative(root, p)).split(path.sep).join('/');
        if (!out[dest]) { out[dest] = fs.readFileSync(p); added.push(dest); }
      }
    };
    visit(root);
  }
  return { files: out, added: added.sort() };
}

function run(argv, opts = {}) {
  const r = spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, ...opts,
  });
  if (r.status !== 0) {
    const e = new Error(`${path.basename(argv[0])} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(-3000)}`);
    e.exit = r.status; e.stdout = r.stdout; e.stderr = r.stderr;
    throw e;
  }
  return r.stdout || '';
}
export function payloadFiles(deserialized) {
  // deserializePack returns meta.json/plan.json too; they are generated by
  // serializePack and must never be copied into the next pack's file map.
  const out = { ...deserialized.files };
  delete out['meta.json'];
  delete out['plan.json'];
  return out;
}
export function materialize(files, dir) {
  for (const [p, bytes] of Object.entries(files)) {
    const dest = path.join(dir, p);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
}
function mapPackToken(token, dir) {
  if (token.startsWith('/include/')) return path.join(dir, token.slice(1));
  if (token.startsWith('-I/include/')) return '-I' + path.join(dir, token.slice(3));
  if (token.startsWith('-isystem')) return token;
  return token;
}
export function compileArgv(plan, dir, source, output, depsFile) {
  const base = [];
  const argv = plan.steps[0].argv;
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '-o') { i++; continue; } // output is supplied by the caller
    if (['{{INCLUDES}}', '{{DEFINES}}', '{{IN}}', '{{OUT}}'].includes(t)) continue;
    base.push(t);
  }
  const includes = plan.includes.flatMap(t => {
    if (t === '-isystem') return ['-isystem'];
    return [mapPackToken(t, dir)];
  });
  const out = [...base, ...includes, ...plan.defines];
  if (depsFile) return [...out, '-M', '-MF', depsFile, source];
  return [...out, source, '-o', output];
}
function parseDeps(text, dir) {
  const joined = text.replace(/\\\r?\n/g, ' ');
  const prefix = path.join(dir, 'include') + path.sep;
  return [...new Set(joined.split(/\s+/).filter(t => t.startsWith(prefix)))];
}
function pulledFromMap(mapText) {
  const out = {};
  for (const m of mapText.matchAll(/([A-Za-z0-9_+.-]+\.a)\(([^)]+)\)/g)) {
    (out[m[1]] ||= new Set()).add(m[2]);
  }
  return out;
}
/** Union of GNU ld and ld.lld maps: lld keeps sections GNU ld GCs (and vice versa). */
function pulledFromMaps(texts) {
  const out = {};
  for (const t of texts) {
    const p = pulledFromMap(t);
    for (const [a, members] of Object.entries(p)) {
      (out[a] ||= new Set());
      for (const m of members) out[a].add(m);
    }
  }
  return out;
}
const DEFAULT_FORCE_INCLUDE = {
  'link/gcc/libgcc.a': ['_arm_cmpdf2.o', '_arm_cmpsf2.o'],
  'link/libpico.a': ['double_aeabi_rp2040.S.o', 'float_aeabi_rp2040.S.o'],
};
function archivePaths(files) {
  return Object.keys(files).filter(k => k.endsWith('.a') &&
    (k.startsWith('obj/') || k.startsWith('link/')));
}

/**
 * Prune a pack. Returns {buf, meta, plan, omitted, stats}.
 * Does not write any upstream/core source; all files are copies from the pack.
 */
export function prunePack({ inPack = DEFAULT_IN, sketch = DEFAULT_SKETCH, map = DEFAULT_MAP,
  lldMap = DEFAULT_LLD_MAP, planOverride, signature, basePackSha256, supplementMode,
  carryOmitted = true, extraFiles = {}, headerSourcePack = DEFAULT_IN, extraMaps = [],
  forceExclude = [], forceInclude = {} } = {}) {
  const original = fs.readFileSync(inPack);
  const unpacked = loadLayeredPackFile(inPack);
  const { meta: oldMeta } = unpacked;
  const plan = planOverride || unpacked.plan;
  const files = payloadFiles(unpacked);
  const augmented = augmentSysroot(files, headerSourcePack);
  const workFiles = { ...augmented.files, ...extraFiles };
  const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'prune-graph-'));
  try {
    materialize(workFiles, tmp);
    if (!fs.existsSync(sketch)) throw new Error(`canary source missing: ${sketch}`);
    const depFile = path.join(tmp, 'canary.d');
    run([CLANGXX, ...compileArgv(plan, tmp, sketch, null, depFile)], { cwd: tmp });
    const reachable = new Set(parseDeps(fs.readFileSync(depFile, 'utf8'), tmp)
      .map(p => 'include/' + path.relative(path.join(tmp, 'include'), p).split(path.sep).join('/')));

    // Core public API headers are always kept, even if the canary did not open
    // them, so ordinary sketches keep compiling against the documented API.
    const publicHeaders = Object.keys(workFiles).filter(k =>
      k.startsWith('include/cores/rp2040/') || k.startsWith('include/variants/'));
    const keepHeaders = new Set([...reachable, ...publicHeaders]);
    // Carry forward earlier omission records so pruning an already-pruned pack
    // is idempotent (byte-identical output, same meta.omitted lists).
    const prev = carryOmitted ? (oldMeta?.omitted || {}) : {};
    const omittedHeaders = [...new Set([
      ...(prev.headers || []),
      ...Object.keys(files).filter(k => k.startsWith('include/') && !keepHeaders.has(k)),
    ])].sort();
    const addedHeaders = [...new Set([
      ...(prev.addedHeaders || []),
      ...augmented.added.filter(k => keepHeaders.has(k)),
    ])].sort();

    const pulled = pulledFromMaps([
      fs.readFileSync(map, 'utf8'), fs.readFileSync(lldMap, 'utf8'),
      ...extraMaps.map(m => fs.readFileSync(m, 'utf8')),
    ]);
    const omittedObjects = [];
    const omittedArchiveMembers = [];
    const pruned = { ...workFiles };
    for (const p of Object.keys(pruned)) {
      if (p.startsWith('include/') && !keepHeaders.has(p)) delete pruned[p];
    }
    // Thin-split every harvested archive to the members the reference linked.
    const extractDir = path.join(tmp, 'members');
    fs.mkdirSync(extractDir, { recursive: true });
    for (const a of archivePaths(workFiles)) {
      const base = path.basename(a);
      const wanted = pulled[base] || new Set();
      const here = path.join(tmp, a);
      const listed = run([AR, 't', here]).split(/\r?\n/).filter(Boolean);
      const dir = path.join(extractDir, a.replace(/[^\w]/g, '_'));
      fs.mkdirSync(dir, { recursive: true });
      run([AR, 'x', here], { cwd: dir });
      const excluded = new Set(forceExclude.filter(x => x.startsWith(a + ':')).map(x => x.slice(a.length + 1)));
      for (const m of excluded) wanted.delete(m);
      // The double/float AEABI wrappers are reachable through --wrap roots
      // even when a link map does not list them; keep them unconditionally so
      // a later sketch cannot hit an unresolved __aeabi_cdrcmple /
      // __wrap___aeabi_dcmplt from the pruned archive.
      const forced = new Set([
        ...(DEFAULT_FORCE_INCLUDE[a] || []), ...(forceInclude[a] || []),
      ]);
      for (const m of forced) wanted.add(m);
      const kept = listed.filter(m => wanted.has(m));
      for (const m of listed) {
        if (!wanted.has(m)) omittedArchiveMembers.push({ archive: a, member: m });
      }
      const trimmed = path.join(tmp, 'trimmed-' + a.replace(/[^\w]/g, '_'));
      run([AR, 'rcsD', trimmed, ...kept.map(m => path.join(dir, m))]);
      pruned[a] = fs.readFileSync(trimmed);
    }
    // Extracted objects mirror obj/core.a's member list. Objects that were
    // DIRECT link-line inputs in the reference are always retained: their
    // sections are GC roots even when no archive symbol references them.
    const coreWanted = pulled['core.a'] || new Set();
    const directKeep = new Set((plan.directObjects || [])
      .filter(p => p.startsWith('/obj/')).map(p => path.basename(p)));
    for (const p of Object.keys(pruned)) {
      if (p.startsWith('obj/') && p !== 'obj/core.a' && !p.slice(4).includes('/') &&
          !coreWanted.has(path.basename(p)) && !directKeep.has(path.basename(p))) {
        omittedObjects.push(p);
        delete pruned[p];
      }
    }
    const seenObj = new Set([...(prev.objects || []), ...omittedObjects]);
    omittedObjects.length = 0;
    omittedObjects.push(...[...seenObj].sort());
    const seenMem = new Map();
    for (const e of [...(prev.archiveMembers || []), ...omittedArchiveMembers]) {
      seenMem.set(`${e.archive}:${e.member}`, e);
    }
    omittedArchiveMembers.length = 0;
    omittedArchiveMembers.push(...[...seenMem.values()].sort((a, b) =>
      (a.archive + ':' + a.member).localeCompare(b.archive + ':' + b.member)));

    // The emitted pack is a standalone whole pack: never carry a layered
    // input's schema/layers into it (that would make it unmountable alone
    // and break prune idempotency on the second pass).
    const { layers: _dropLayers, schema: _dropSchema, ...standaloneMeta } = oldMeta;
    const meta = {
      ...standaloneMeta,
      schema: 1,
      compression: { algorithm: 'brotli', quality: 11, lgwin: 24 },
      ...(signature ? { sketchSignature: signature } : {}),
      ...(basePackSha256 ? { basePackSha256 } : {}),
      ...(supplementMode ? { supplementMode } : {}),
      omitted: {
        policy: 'clang -M reachability from the sketch include graph, plus all include/cores/rp2040/** and include/variants/**; archives thin-split to the union of the GNU ld and ld.lld link maps',
        canary: path.basename(sketch),
        sketch: path.basename(sketch),
        referenceMaps: [path.basename(map), path.basename(lldMap)],
        headers: omittedHeaders,
        headerCount: omittedHeaders.length,
        addedHeaders,
        addedHeaderCount: addedHeaders.length,
        objects: omittedObjects,
        objectCount: omittedObjects.length,
        archiveMembers: omittedArchiveMembers,
        archiveMemberCount: omittedArchiveMembers.length,
        warning: 'A sketch needing an omitted header/object must FAIL LOUDLY with its name (OmittedPackFileError in packs/pack-format.mjs); never build silently.',
      },
      counts: {
        ...oldMeta.counts,
        headers: Object.keys(pruned).filter(k => k.startsWith('include/')).length,
        coreObjects: coreWanted.size,
        extractedObjects: Object.keys(pruned).filter(k => k.startsWith('obj/') && k !== 'obj/core.a').length,
      },
    };
    meta.files = fileHashes({ ...pruned, 'plan.json': planBytes(plan) });
    const buf = serializePack({ meta, plan, files: pruned, quality: 11, lgwin: 24 });
    const check = verifyPackBuffer(buf);
    if (!check.ok) throw new Error('pruned pack failed verification: ' + check.errors.join('; '));
    return {
      buf, meta, plan,
      omitted: meta.omitted,
      stats: {
        // Layered inputs: the mounted original is delta + layer containers.
        originalBytes: original.length + (unpacked.layerBytes ?? 0),
        prunedBytes: buf.length,
        savedBytes: (original.length + (unpacked.layerBytes ?? 0)) - buf.length,
        savedPct: +(((original.length + (unpacked.layerBytes ?? 0) - buf.length) / (original.length + (unpacked.layerBytes ?? 0))) * 100).toFixed(2),
        rawOriginal: unpacked.files,
        reachableHeaders: reachable.size,
        keptHeaders: meta.counts.headers,
        pulledCoreMembers: coreWanted.size,
      },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Compile+link the canary against a (pruned) pack. Returns proof data. */
export function provePack({ packBuf, filesOverride, planOverride, workDir, sketch = DEFAULT_SKETCH,
  family = 'rp2040', mapOut, allowMultiple = false, libraries, lld = LLD } = {}) {
  const unpacked = deserializePack(packBuf);
  const meta = unpacked.meta;
  const plan = planOverride || unpacked.plan;
  const files = filesOverride || payloadFiles(unpacked);
  fs.mkdirSync(workDir, { recursive: true });
  materialize(files, workDir);
  // Tar carries no empty directories; recreate every -I/-isystem root from
  // the plan so the in-memory VFS matches the browser layout.
  for (const inc of [...(plan.includes ?? []), ...(plan.includeDirs ?? [])]) {
    const rel = inc.startsWith('-I/') ? inc.slice(3) : inc.startsWith('/') ? inc : null;
    if (rel) fs.mkdirSync(path.join(workDir, rel), { recursive: true });
  }
  const cpp = path.join(workDir, 'canary.cpp');
  fs.copyFileSync(sketch, cpp);
  const obj = path.join(workDir, 'canary.o');
  run([CLANGXX, ...compileArgv(plan, workDir, cpp, obj, null)], { cwd: workDir });

  const link = plan.steps[1].argv;
  // Use the reference's DIRECT object list, not just archive members: GNU ld
  // keeps roots from direct objects that archive-only linking never pulls.
  const direct = (plan.directObjects || ['/link/boot2.o', '/link/ota.o'])
    .filter(p => p !== '{{SKETCH_OBJ}}')
    .map(p => path.join(workDir, p.replace(/^\//, '')));
  const objs = [obj, ...direct,
    ...(plan.extraObjs || []).map(p => path.join(workDir, p.replace(/^\//, '')))];
  const libs = (libraries || plan.libraries || archivePaths(files)).map(a => path.join(workDir, a.replace(/^\//, '')));
  const argv = [];
  for (let i = 0; i < link.length; i++) {
    const t = link[i];
    if (t === '{{OBJS}}') { argv.push(...objs); continue; }
    if (t === '{{LIBS}}') { argv.push(...libs); continue; }
    if (t === '-o') { argv.push('-o', path.join(workDir, 'app.elf')); i++; continue; }
    if (t.startsWith('--script=')) { argv.push('--script=' + path.join(workDir, 'link/memmap_default.ld')); continue; }
    if (t.startsWith('-Map')) continue;
    argv.push(t);
  }
  // -Map may have been split into two tokens by the harvester; drop its operand.
  const mapIdx = argv.indexOf('-Map');
  if (mapIdx >= 0) argv.splice(mapIdx, 2);
  // Map-generation proofs link against the FULL archives; the core and
  // libpico both define the malloc wrappers, so allow duplicates there only.
  // The shipped pack excludes the duplicate member explicitly (forceExclude).
  if (mapOut && allowMultiple) argv.push('--allow-multiple-definition');
  if (mapOut) argv.push('-Map', mapOut);
  const elf = path.join(workDir, 'app.elf');
  run([lld, ...argv], { cwd: workDir });

  const hdr = run([READELF, '-h', elf]);
  const syms = run([READELF, '--wide', '--syms', elf]);
  const strongUnd = syms.split(/\r?\n/).filter(l => {
    const f = l.trim().split(/\s+/);
    return f.length >= 8 && /^\d+:$/.test(f[0]) && f[0] !== '0:' && f[6] === 'UND' && f[4] === 'GLOBAL';
  });
  return {
    elf, family,
    arm: /Machine:\s+ARM/.test(hdr),
    softFloat: /0x5000200/.test(hdr),
    undefinedGlobal: strongUnd.length,
    packFlagsHash: meta.flagsHash,
    bytes: fs.statSync(elf).size,
  };
}

// ---- sketch-scoped supplements (long tail) ----------------------------------
/** Stable sha256 over the sketch text plus every resolved #include's bytes. */
export function sketchSignature(inoPath, resolved = []) {
  return sha256Hex(canonicalJSON({
    source: fs.readFileSync(inoPath).toString('utf8'),
    includes: resolved.map(r => [r.name, r.sha256]).sort((a, b) => a[0].localeCompare(b[0])),
  }));
}
/** Harvested absolute -I/-iwithprefixbefore roots from the M0 clang argv. */
function includeRoots() {
  if (!fs.existsSync(CANDIDATE_ARGV)) return [];
  const argv = JSON.parse(fs.readFileSync(CANDIDATE_ARGV, 'utf8'));
  const roots = [];
  let prefix = '';
  const collect = list => {
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.startsWith('@')) { collect(fs.readFileSync(t.slice(1), 'utf8').split(/\r?\n/).filter(Boolean)); continue; }
      if (t.startsWith('-iprefix')) prefix = t.slice(8);
      else if (t.startsWith('-iwithprefixbefore')) roots.push(prefix + t.slice(18));
      else if (t === '-I') roots.push(list[++i]);
      else if (t.startsWith('-I')) roots.push(t.slice(2));
    }
  };
  collect(argv);
  return roots.filter(r => r && fs.existsSync(r));
}
/** Resolve a sketch's #includes against core libraries + harvested include roots. */
export function resolveSketchIncludes(inoPath, coreDir = CORE_DIR) {
  const text = fs.readFileSync(inoPath, 'utf8');
  const names = [...new Set([...text.matchAll(/^\s*#\s*include\s*[<"]([^>"]+)[>"]/gm)].map(m => m[1]))];
  const libs = fs.existsSync(path.join(coreDir, 'libraries'))
    ? fs.readdirSync(path.join(coreDir, 'libraries')).sort() : [];
  const resolved = [], unresolved = [];
  for (const name of names) {
    let found = null;
    for (const lib of libs) {
      for (const sub of ['src', '']) {
        const root = path.join(coreDir, 'libraries', lib, sub);
        const abs = path.join(root, name);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          found = { name, lib, root, abs };
          break;
        }
      }
      if (found) break;
    }
    if (!found) {
      for (const root of includeRoots()) {
        const abs = path.join(root, name);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          found = { name, root, abs, lib: null };
          break;
        }
      }
    }
    if (!found) { unresolved.push(name); continue; }
    const bytes = fs.readFileSync(found.abs);
    // Non-library hits come from harvested -I roots inside an extracted pack
    // layout (…/include/<subtree>/…): the pack path is the suffix from the
    // LAST '/include/' segment. Relativizing against the installed core dir
    // produced garbage '../..' paths whenever the root lived elsewhere.
    const includeSuffix = (abs) => {
      const i = abs.lastIndexOf('/include/');
      return i >= 0 ? abs.slice(i + 1) : null;
    };
    const packPath = found.lib
      ? path.join('include/lib', found.lib, path.relative(found.root, found.abs)).split(path.sep).join('/')
      : (includeSuffix(found.abs) ?? path.join('include', path.relative(coreDir, found.abs)).split(path.sep).join('/'));
    const includeDir = found.lib
      ? path.join('include/lib', found.lib).split(path.sep).join('/')
      : (includeSuffix(found.root) ?? path.join('include', path.relative(coreDir, found.root)).split(path.sep).join('/'));
    resolved.push({ name, lib: found.lib, abs: found.abs, packPath, includeDir, bytes, sha256: sha256Hex(bytes) });
  }
  return { resolved, unresolved, names };
}
/** Arduino-style wrapper: <Arduino.h> first, then the sketch verbatim. */
export function wrapSketch(inoPath, dest) {
  fs.writeFileSync(dest, '#include <Arduino.h>\n' + fs.readFileSync(inoPath, 'utf8'));
  return dest;
}
/** Merge base + delta file maps (delta wins) for a build view. */
export function mergePackFiles(baseBuf, deltaBuf) {
  const base = payloadFiles(deserializePack(baseBuf));
  const delta = payloadFiles(deserializePack(deltaBuf));
  return { ...base, ...delta };
}
/** Mounted-view merge for a (possibly layered) base pack FILE + delta buffer. */
export function mergeMountedPackFiles(basePath, deltaBuf) {
  const base = payloadFiles(loadLayeredPackFile(basePath));
  const delta = payloadFiles(deserializePack(deltaBuf));
  return { ...base, ...delta };
}
/** Compile sibling library .cpp files (unmodified source) into pack objects. */
function compileLibraryObjects(resolved, tmp) {
  const extraFiles = {}, extraObjs = [];
  if (!fs.existsSync(CANDIDATE_ARGV)) {
    throw new Error(`cannot build library objects for this signature: harvested argv missing (${CANDIDATE_ARGV}). Use the collected supplement packs, or supply the harvested argv explicitly — never fall back silently.`);
  }
  const base = JSON.parse(fs.readFileSync(CANDIDATE_ARGV, 'utf8')).slice(1);
  const seen = new Set();
  for (const r of resolved) {
    if (!r.lib || seen.has(r.lib)) continue;
    seen.add(r.lib);
    const dir = path.dirname(r.abs);
    for (const src of fs.readdirSync(dir).filter(f => /\.(cpp|c)$/.test(f)).sort()) {
      const abs = path.join(dir, src);
      const out = path.join(tmp, `lib-${r.lib}-${src}.o`);
      const a = [...base];
      const inIdx = a.findIndex(t => t.endsWith('.ino.cpp'));
      if (inIdx >= 0) a[inIdx] = abs; else a.push(abs);
      const oi = a.indexOf('-o');
      if (oi >= 0) a[oi + 1] = out;
      a.push('-I' + dir);
      run([CLANGXX, ...a], { cwd: tmp });
      const packPath = `obj/lib/${r.lib}/${src.replace(/\.(cpp|c)$/, '')}.o`;
      extraFiles[packPath] = fs.readFileSync(out);
      if (!extraObjs.includes('/' + packPath)) extraObjs.push('/' + packPath);
    }
  }
  return { extraFiles, extraObjs };
}

/**
 * Build a sketch-scoped pack. mode 'full' = per-signature pruned pack;
 * mode 'delta' = only the files the base pruned pack lacks.
 */
export function pruneForSketch({ sketchFile, basePack = DEFAULT_OUT, mode = 'delta',
  map = DEFAULT_MAP, lldMap = DEFAULT_LLD_MAP, outDir }) {
  const ino = path.resolve(sketchFile);
  const found = resolveSketchIncludes(ino);
  const signature = sketchSignature(ino, found.resolved);
  const extraFiles = {};
  const extraIncludes = [];
  for (const r of found.resolved) {
    extraFiles[r.packPath] = r.bytes;
    const flag = '-I/' + r.includeDir;
    if (!extraIncludes.includes(flag)) extraIncludes.push(flag);
  }
  const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'sketch-supp-'));
  try {
    // Keep the wrapped TU outside the temp graph dir so the CLI can prove it.
    const cpp = wrapSketch(ino, path.join('/tmp/opencode', `supplement-${signature.slice(0, 12)}.cpp`));
    const libObjs = compileLibraryObjects(found.resolved, tmp);
    Object.assign(extraFiles, libObjs.extraFiles);
    const baseBuf = fs.readFileSync(basePack);
    const baseUnpacked = loadLayeredPackFile(basePack);
    const plan = {
      ...baseUnpacked.plan,
      includes: [...baseUnpacked.plan.includes, ...extraIncludes],
      extraObjs: libObjs.extraObjs,
    };
    const baseSha = sha256Hex(baseBuf);
    // Build ONE sketch-specific link map against the accepted full pack so the
    // archive split knows which extra members this sketch needs. This is a
    // build input only: the full pack is never shipped as the supplement.
    const fullUnpacked = loadLayeredPackFile(DEFAULT_IN);
    const fullProofPlan = {
      ...fullUnpacked.plan,
      includes: [...fullUnpacked.plan.includes, ...extraIncludes],
      extraObjs: libObjs.extraObjs,
    };
    const sketchMap = path.join(tmp, 'sketch.map');
    provePack({
      packBuf: fs.readFileSync(DEFAULT_IN),
      filesOverride: { ...augmentSysroot(payloadFiles(fullUnpacked), DEFAULT_IN).files, ...extraFiles },
      planOverride: fullProofPlan,
      workDir: path.join(tmp, 'full-proof'), sketch: cpp, mapOut: sketchMap, allowMultiple: true,
    });
    const full = prunePack({
      inPack: basePack, sketch: cpp, map, lldMap, planOverride: plan,
      signature, basePackSha256: baseSha, supplementMode: 'full', carryOmitted: false,
      extraFiles, extraMaps: [sketchMap],
      // core.a already provides __wrap_malloc/calloc/realloc/free.
      forceExclude: ['link/libpico.a:malloc.c.o'],
    });
    if (mode === 'full') return { ...full, signature, mode, resolved: found.resolved, unresolved: found.unresolved, basePackSha256: baseSha, cpp };

    // delta: headers absent from base + INDIVIDUAL extra archive members
    // (never a whole second archive). The runtime adds extraObjs to the link.
    const baseFiles = payloadFiles(baseUnpacked);
    const fullFiles = payloadFiles(deserializePack(full.buf));
    const deltaFiles = {};
    for (const [p, bytes] of Object.entries(fullFiles)) {
      if (!p.endsWith('.a') && (!baseFiles[p] || !baseFiles[p].equals(bytes))) deltaFiles[p] = bytes;
    }
    const deltaPlan = { ...full.plan, extraObjs: [...(full.plan.extraObjs || [])] };
    const ExtractDir = path.join(tmp, 'delta-archives');
    fs.mkdirSync(ExtractDir, { recursive: true });
    for (const a of archivePaths(fullFiles)) {
      const fullPath = path.join(ExtractDir, 'full-' + a.replace(/[^\w]/g, '_') + '.a');
      fs.writeFileSync(fullPath, fullFiles[a]);
      const fullMembers = run([AR, 't', fullPath]).split(/\r?\n/).filter(Boolean);
      let baseMembers = [];
      if (baseFiles[a]) {
        const basePath = path.join(ExtractDir, 'base-' + a.replace(/[^\w]/g, '_') + '.a');
        fs.writeFileSync(basePath, baseFiles[a]);
        baseMembers = run([AR, 't', basePath]).split(/\r?\n/).filter(Boolean);
      }
      const extra = fullMembers.filter(m => !baseMembers.includes(m));
      if (!extra.length) continue;
      const dir = path.join(ExtractDir, 'm-' + a.replace(/[^\w]/g, '_'));
      fs.mkdirSync(dir, { recursive: true });
      run([AR, 'x', fullPath], { cwd: dir });
      for (const m of extra) {
        const packPath = `obj/extra/${path.basename(a)}/${m}`;
        deltaFiles[packPath] = fs.readFileSync(path.join(dir, m));
        const flag = '/' + packPath;
        if (!deltaPlan.extraObjs.includes(flag)) deltaPlan.extraObjs.push(flag);
      }
    }
    const baseOmitted = baseUnpacked.meta.omitted || {};
    const providedObject = member =>
      Object.keys(deltaFiles).some(p => p.startsWith('obj/extra/') && p.endsWith('/' + member));
    const meta = {
      ...full.meta,
      supplementMode: 'delta',
      files: fileHashes({ ...deltaFiles, 'plan.json': planBytes(deltaPlan) }),
      omitted: {
        ...baseOmitted,
        headers: (baseOmitted.headers || []).filter(h => !deltaFiles[h]),
        objects: (baseOmitted.objects || []).filter(o => !deltaFiles[o]),
        archiveMembers: (baseOmitted.archiveMembers || []).filter(e => !providedObject(e.member)),
        headerCount: (baseOmitted.headers || []).filter(h => !deltaFiles[h]).length,
        objectCount: (baseOmitted.objects || []).filter(o => !deltaFiles[o]).length,
        archiveMemberCount: (baseOmitted.archiveMembers || []).filter(e => !providedObject(e.member)).length,
        warning: 'A file missing from BOTH the base and this delta must FAIL LOUDLY with its name.',
      },
    };
    const buf = serializePack({ meta, plan: deltaPlan, files: deltaFiles, quality: 11, lgwin: 24 });
    const check = verifyPackBuffer(buf);
    if (!check.ok) throw new Error('supplement delta failed verification: ' + check.errors.join('; '));
    return {
      buf, meta, plan: deltaPlan, signature, mode,
      resolved: found.resolved, unresolved: found.unresolved,
      basePackSha256: baseSha, cpp,
      stats: { bytes: buf.length, files: Object.keys(deltaFiles).length, baseBytes: baseBuf.length },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- CLI ---------------------------------------------------------------------
function usage(msg) {
  if (msg) console.error(`prune-pack: ${msg}`);
  console.error('usage: node packs/prune-pack.mjs [--in <pack>] [--out <pack>] [--sketch <cpp>] [--map <map>] [--lld-map <map>]');
  console.error('       node packs/prune-pack.mjs --in <pack> [--header-source <pack>] [--sketch <cpp>] [--map <map>] [--lld-map <map>] [--out <pack>]');
  console.error('       node packs/prune-pack.mjs --for-sketch <file.ino> [--mode delta|full] [--base <pruned pack>] [--out <pack>]');
  process.exit(2);
}
if (process.argv[1] && path.basename(process.argv[1]) === 'prune-pack.mjs') {
  const opts = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--force-exclude') {
      (opts.forceExclude ||= []).push(process.argv[++i]);
    }
    else if (['--in', '--out', '--sketch', '--map', '--lld-map', '--for-sketch', '--mode', '--base', '--header-source'].includes(a)) {
      const key = a === '--lld-map' ? 'lldMap' : a === '--for-sketch' ? 'forSketch'
        : a === '--header-source' ? 'headerSource' : a.slice(2);
      opts[key] = process.argv[++i];
      if (!['--mode'].includes(a)) opts[key] = path.resolve(opts[key]);
    }
    else usage(`unknown argument ${a}`);
  }
  let r, out, proofSketch, filesOverride;
  if (opts.forSketch) {
    const mode = opts.mode || 'delta';
    if (!['delta', 'full'].includes(mode)) usage(`unknown --mode ${mode}`);
    r = pruneForSketch({
      sketchFile: opts.forSketch,
      basePack: opts.base || DEFAULT_OUT,
      mode,
      map: opts.map || DEFAULT_MAP,
      lldMap: opts.lldMap || DEFAULT_LLD_MAP,
    });
    // Static-origin key: /supplement/<family>/<flagsHash>/<signature[:12]>/<mode>/pack.tar.br
    out = opts.out || path.join(path.dirname(DEFAULT_OUT), 'supplement', 'rp2040',
      r.plan.flagsHash, r.signature.slice(0, 12), mode, 'pack.tar.br');
    out = path.resolve(out);
    proofSketch = r.cpp;
    if (mode === 'delta') {
      // Mounted view: the base may be a layered delta — merge its full
      // mounted files with the supplement delta's payload.
      const baseView = payloadFiles(loadLayeredPackFile(opts.base || DEFAULT_OUT));
      filesOverride = { ...baseView, ...payloadFiles(deserializePack(r.buf)) };
    }
    console.log(`sketchSignature ${r.signature}`);
    console.log(`supplement key  /supplement/rp2040/${r.plan.flagsHash}/${r.signature.slice(0, 12)}/${mode}/pack.tar.br`);
    console.log(`resolved includes: ${r.resolved.map(x => x.name).join(', ') || '(none)'}`);
    console.log(`unresolved includes: ${r.unresolved.join(', ') || '(none)'}`);
    console.log(`base pack ${fs.statSync(opts.base || DEFAULT_OUT).size} B -> supplement ${r.buf.length} B`);
  } else {
    r = prunePack({
      inPack: opts.in || DEFAULT_IN,
      sketch: opts.sketch || DEFAULT_SKETCH,
      map: opts.map || DEFAULT_MAP,
      lldMap: opts.lldMap || DEFAULT_LLD_MAP,
      headerSourcePack: opts.headerSource || opts.in || DEFAULT_IN,
      forceExclude: opts.forceExclude || [],
    });
    out = opts.out || DEFAULT_OUT;
    proofSketch = opts.sketch || DEFAULT_SKETCH;
    console.log(`in  ${r.stats.originalBytes.toLocaleString()} B  out ${r.stats.prunedBytes.toLocaleString()} B  saved ${r.stats.savedBytes.toLocaleString()} B (${r.stats.savedPct} %)`);
    console.log(`headers kept ${r.stats.keptHeaders} (reachable ${r.stats.reachableHeaders}), omitted ${r.meta.omitted.headerCount}`);
    console.log(`objects omitted ${r.meta.omitted.objectCount}, archive members omitted ${r.meta.omitted.archiveMemberCount}, core members kept ${r.stats.pulledCoreMembers}`);
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, r.buf);
  fs.writeFileSync(path.join(path.dirname(out), 'meta.json'), JSON.stringify(r.meta, null, 2) + '\n');
  fs.writeFileSync(path.join(path.dirname(out), 'plan.json'), JSON.stringify(r.plan, null, 2) + '\n');
  const work = path.join(path.dirname(out), 'proof');
  fs.rmSync(work, { recursive: true, force: true });
  const proof = provePack({ packBuf: r.buf, filesOverride, workDir: work, sketch: proofSketch });
  console.log(`proof: ELF ${proof.bytes} B, ARM=${proof.arm}, softFloat=${proof.softFloat}, unresolvedGlobal=${proof.undefinedGlobal}`);
  if (!proof.arm || !proof.softFloat || proof.undefinedGlobal !== 0) process.exit(1);
}
