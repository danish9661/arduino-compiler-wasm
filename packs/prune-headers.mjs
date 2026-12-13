#!/usr/bin/env node
// Generic header-only core-pack pruner.
//
// Headers never change link output: for a fixed plan (argv, defines, objects,
// archives) a build either compiles to the same object bytes or fails. So a
// pruned pack that keeps every archive/object byte-identical and only drops
// headers reachable from no supported sketch is byte-exact whenever it builds,
// and fails loudly (named header) otherwise, which the runtime turns into a
// full-pack retry. This is the same policy the ESP32 classic pack uses, minus
// archive thinning (which is NOT byte-safe in general).
//
//   node packs/prune-headers.mjs --in <core pack.tar.br> --out <pruned pack.tar.br> \
//     --demo <web/demos.js key> [--sketch <file>] [--sysroot <tar.br>] \
//     [--lib-pack <pack.tar.br> ...] [--keep-public <prefix> ...]
//
// The dependency graph is computed with host clang using the pack's own plan
// argv (same defines, same include order). Nothing upstream is edited: every
// kept file is a byte copy of the input pack.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  deserializePack, serializePack, verifyPackBuffer, fileHashes, planBytes,
} from './pack-format.mjs';
import { preprocess } from '../web/preprocess.js';
import { DEMOS } from '../web/demos.js';

const HEADER_RE = /\.(h|hh|hpp|hxx|inc|inl|def|ipp|tpp)$/i;

function run(argv, opts = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.status !== 0) {
    const e = new Error(`${path.basename(argv[0])} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(-4000)}`);
    e.stdout = r.stdout; e.stderr = r.stderr; e.exit = r.status;
    throw e;
  }
  return r.stdout || '';
}

export function payloadFiles(deserialized) {
  const out = { ...deserialized.files };
  delete out['meta.json'];
  delete out['plan.json'];
  return out;
}

function materialize(files, dir) {
  for (const [p, bytes] of Object.entries(files)) {
    const dest = path.join(dir, p);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
}

/** Parse a brotli-compressed USTAR pack into {path: bytes}. */
export function readPackTar(file) {
  const bytes = zlib.brotliDecompressSync(fs.readFileSync(file));
  const files = {};
  let off = 0;
  while (off + 512 <= bytes.length) {
    const h = bytes.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a, b) => h.subarray(a, b).toString('latin1').replace(/\0.*$/, '');
    const name = str(0, 100);
    const prefix = str(345, 500);
    const size = parseInt(str(124, 136).replace(/\s/g, ''), 8) || 0;
    if (String.fromCharCode(h[156]) === '0') {
      files[prefix ? `${prefix}/${name}` : name] = bytes.subarray(off + 512, off + 512 + size);
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** Split a plan include list into real directories (pack-relative). */
export function includeDirsOf(plan) {
  const raw = plan.includes ?? plan.includeDirs ?? [];
  const dirs = [];
  for (let i = 0; i < raw.length; i++) {
    const t = String(raw[i]);
    if (t === '-isystem' || t === '-I') { dirs.push(String(raw[++i] ?? '')); continue; }
    if (t.startsWith('-I')) { dirs.push(t.slice(2)); continue; }
    if (t.startsWith('-')) continue;
    dirs.push(t);
  }
  return dirs.map((d) => d.replace(/^\/+/, '')).filter(Boolean);
}

/** Rebuild the plan's sketch compile argv with real paths, no placeholders. */
function sketchArgv(plan, root, source, depFile, extraIncludes, sysrootDirs) {
  const step = (plan.steps ?? []).find((s) => s.id === 'sketch') ?? (plan.steps ?? [])[0];
  if (!step?.argv) throw new Error('plan has no sketch step argv');
  const argv = [];
  for (let i = 0; i < step.argv.length; i++) {
    const tok = step.argv[i];
    if (tok === '-o') { i++; continue; }
    if (['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'].includes(tok)) continue;
    argv.push(tok);
  }
  const includes = [];
  for (const d of includeDirsOf(plan)) includes.push('-I' + path.join(root, d));
  for (const d of extraIncludes) includes.push('-I' + d);
  for (const d of sysrootDirs) includes.push('-isystem', d);
  return [...argv, ...(plan.defines ?? []), ...includes, '-M', '-MF', depFile, source];
}

/** Parse clang -M output into absolute dependency paths. */
function parseDeps(text) {
  const out = [];
  for (const m of text.replace(/\\\r?\n/g, ' ').matchAll(/(?:^|\s)(\/[^\s:]+)/g)) out.push(m[1]);
  return out;
}

function loadDemos() {
  return DEMOS;
}

/**
 * Prune a core pack by header reachability.
 *
 * options:
 *   inPack        input core pack (required)
 *   outPack       output path (optional; when omitted, only the buffer returns)
 *   demo          key in web/demos.js (or `sketch` a path)
 *   sketch        explicit sketch source path
 *   sysroot       path to a brotli sysroot tar (mounted as usr/include/**)
 *   libPacks      extra library pack paths (headers for library includes)
 *   extraIncludes extra host include dirs (absolute)
 *   keepPublic    pack-relative prefixes kept regardless of reachability
 *   signature     canary signature recorded in meta
 */
export function pruneHeaders({
  inPack, outPack, demo, sketch, sysroot, libPacks = [], extraIncludes = [],
  keepPublic = [], signature = 'header-reachability', aliases = {},
  sourceDateEpoch = process.env.SOURCE_DATE_EPOCH ?? '0',
} = {}) {
  if (!inPack) throw new Error('pruneHeaders: inPack is required');
  const original = fs.readFileSync(inPack);
  const unpacked = deserializePack(original);
  const plan = unpacked.plan;
  const oldMeta = unpacked.meta;
  const files = payloadFiles(unpacked);

  let source;
  if (sketch) {
    source = fs.readFileSync(sketch, 'utf8');
  } else if (demo) {
    const demos = loadDemos();
    if (!demos[demo]) throw new Error(`pruneHeaders: no demo '${demo}' in web/demos.js`);
    source = demos[demo].source;
  } else {
    throw new Error('pruneHeaders: pass demo or sketch');
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prune-headers-'));
  try {
    materialize(files, tmp);
    const libFiles = [];
    for (const lib of libPacks) {
      const tar = readPackTar(lib);
      materialize(tar, tmp);
      libFiles.push(tar);
    }
    // Same mount aliases the browser adds after mounting library packs (e.g.
    // Servo's flat pack header also mounted at its upstream avr/ path).
    for (const [dest, src] of Object.entries(aliases)) {
      const from = path.join(tmp, src);
      if (!fs.existsSync(from)) throw new Error(`pruneHeaders: alias source missing: ${src}`);
      const to = path.join(tmp, dest);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
    const sysrootDirs = [];
    if (sysroot) {
      const root = path.join(tmp, '__sysroot');
      materialize(readPackTar(sysroot), root);
      const inc = path.join(root, 'usr/include');
      if (!fs.existsSync(inc)) throw new Error(`pruneHeaders: sysroot ${sysroot} has no usr/include`);
      sysrootDirs.push(inc);
      for (const sub of ['c++/14.2.1', 'c++/14.2.0']) {
        const d = path.join(inc, sub);
        if (fs.existsSync(d)) sysrootDirs.push(d);
      }
      const armInc = path.join(inc, 'arm-none-eabi');
      if (fs.existsSync(armInc)) sysrootDirs.push(armInc);
    }
    const libIncludes = [];
    for (const tar of libFiles) {
      const libPlan = JSON.parse(Buffer.from(tar['plan.json']).toString());
      for (const d of includeDirsOf(libPlan)) libIncludes.push(path.join(tmp, d));
    }

    const src = path.join(tmp, '__canary.cpp');
    const pre = preprocess([{ name: 'main.ino', source }]);
    fs.writeFileSync(src, pre.source);
    const depFile = path.join(tmp, '__canary.d');
    const argv = sketchArgv(plan, tmp, src, depFile, [...libIncludes, ...extraIncludes], sysrootDirs);
    run(['/usr/bin/clang++', ...argv], { cwd: tmp });

    const deps = parseDeps(fs.readFileSync(depFile, 'utf8'));
    const reachable = new Set();
    for (const dep of deps) {
      const rel = path.relative(tmp, dep);
      if (rel.startsWith('..')) continue;
      reachable.add(rel.split(path.sep).join('/'));
    }

    const headerRoots = includeDirsOf(plan);
    const isHeaderInRoot = (k) => HEADER_RE.test(k)
      && headerRoots.some((d) => k === d || k.startsWith(d + '/'));
    const keepPublicSet = new Set();
    for (const prefix of keepPublic) {
      const p = prefix.replace(/\/+$/, '');
      for (const k of Object.keys(files)) if (k === p || k.startsWith(p + '/')) keepPublicSet.add(k);
    }

    const kept = {};
    const omittedHeaders = [];
    for (const [k, v] of Object.entries(files)) {
      if (!isHeaderInRoot(k)) { kept[k] = v; continue; }
      if (reachable.has(k) || keepPublicSet.has(k)) { kept[k] = v; continue; }
      omittedHeaders.push(k);
    }

    const keptHeaders = Object.keys(kept).filter((k) => HEADER_RE.test(k)).length;
    const totalHeaders = Object.keys(files).filter((k) => HEADER_RE.test(k)).length;
    const meta = {
      ...oldMeta,
      kind: oldMeta.kind ?? 'core',
      compression: { algorithm: 'brotli', quality: 11, lgwin: 24 },
      sketchSignature: signature,
      prunedFromSha256: createHash('sha256').update(original).digest('hex'),
      prunedFqbn: plan.fqbn ?? oldMeta.fqbn,
      fqbn: plan.fqbn ?? oldMeta.fqbn,
      omitted: {
        policy: 'header-only: clang -M reachability from the shipped demo using the pack plan argv; archives and objects kept byte-identical',
        canary: sketch ? path.basename(sketch) : demo,
        headers: omittedHeaders.sort(),
        headerCount: omittedHeaders.length,
        objects: [],
        objectCount: 0,
        archiveMembers: [],
        archiveMemberCount: 0,
        warning: 'A sketch needing an omitted header must FAIL LOUDLY with its name (OmittedPackFileError in packs/pack-format.mjs); never build silently.',
      },
      counts: {
        ...(oldMeta.counts || {}),
        headers: keptHeaders,
        headersTotal: totalHeaders,
        headersReachable: reachable.size,
      },
    };
    meta.files = fileHashes({ ...kept, 'plan.json': planBytes(plan) });
    meta.sourceDateEpoch = String(sourceDateEpoch);
    meta.builtAt = new Date(Number(sourceDateEpoch) * 1000).toISOString();
    const buf = serializePack({ meta, plan, files: kept, quality: 11, lgwin: 24 });
    const check = verifyPackBuffer(buf, { expectedFlagsHash: plan.flagsHash });
    if (!check.ok) throw new Error('pruned pack failed verification: ' + check.errors.join('; '));
    if (outPack) {
      fs.mkdirSync(path.dirname(outPack), { recursive: true });
      fs.writeFileSync(outPack, buf);
    }
    return {
      buf, meta, plan,
      stats: {
        originalBytes: original.length,
        prunedBytes: buf.length,
        savedBytes: original.length - buf.length,
        savedPct: +(((original.length - buf.length) / original.length) * 100).toFixed(2),
        totalHeaders, keptHeaders, omittedHeaders: omittedHeaders.length,
        reachablePaths: reachable.size,
      },
      omitted: meta.omitted,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- CLI -------------------------------------------------------------------
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const multi = (name) => { const out = []; for (let i = 0; i < args.length; i++) if (args[i] === name) out.push(args[i + 1]); return out; };
  const inPack = opt('--in');
  const outPack = opt('--out');
  if (!inPack || !outPack) {
    console.error('usage: node packs/prune-headers.mjs --in <core> --out <pruned> (--demo <key> | --sketch <file>) [--sysroot <tar.br>] [--lib-pack <pack>]... [--keep-public <prefix>]...');
    process.exit(2);
  }
  const r = pruneHeaders({
    inPack, outPack,
    demo: opt('--demo'),
    sketch: opt('--sketch'),
    sysroot: opt('--sysroot'),
    libPacks: multi('--lib-pack'),
    keepPublic: multi('--keep-public'),
    signature: opt('--signature'),
    aliases: Object.fromEntries(multi('--alias').map((a) => a.split('='))),
  });
  console.log(JSON.stringify({ out: outPack, ...r.stats, prunedFromSha256: r.meta.prunedFromSha256 }, null, 2));
}
