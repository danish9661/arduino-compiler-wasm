#!/usr/bin/env node
// Conservative core-pack pruning for esp32 (classic LX6 + C3), following the
// accepted rp2040 pruner pattern. Nothing upstream is edited: every kept file
// is a copy from the pack or the pinned toolchain.
//
//   node packs/prune-esp32.mjs --fqbn esp32:esp32:esp32c3 \
//     --in dist/packs/.../pack.tar.br --out dist/packs/pruned/.../pack.tar.br
//
// Reductions:
//   (a) headers: clang -M reachability from the C3/canary include graph, plus
//       all core public API headers; pinned GCC sysroot headers that are
//       reachable are copied into inc/gcc/...
//   (b) archives: thin-split to the UNION of members in the GNU ld map and the
//       ld.lld map (lld keeps sections GNU ld GCs and vice versa).
// Output: brotli quality 11 / lgwin 24, SOURCE_DATE_EPOCH-fixed metadata.
// Every omitted file/member is recorded in meta.json with available guards.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  deserializePack, serializePack, verifyPackBuffer, fileHashes, planBytes,
} from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const EVAL = path.join(ROOT, 'eval/m0/esp32');
const HOME = process.env.HOME;
const CLANGXX = '/usr/bin/clang++';
const LLD = `${HOME}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const A15 = '/tmp/opencode/a15/packages/esp32';
const PROFILES = {
  'esp32:esp32:esp32c3': {
    build: 'build/c3', variant: 'esp32c3', arch: 'riscv32-esp-elf',
    triple: 'riscv32-unknown-elf', libsDir: 'esp32c3-libs',
    gcc: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    gccVersion: '14.2.0', coreVersion: '3.3.10',
    coreRoot: `${HOME}/.arduino15/packages/esp32/hardware/esp32/3.3.10`,
    idfRoot: `${HOME}/.arduino15/packages/esp32/tools/esp32c3-libs/3.3.10`,
    qioDir: 'qio_qspi', lldMap: 'link-lld/c3-proposed.map',
  },
  'esp32:esp32:esp32c5': {
    build: 'build/c5', variant: 'esp32c5', arch: 'riscv32-esp-elf',
    triple: 'riscv32-unknown-elf', libsDir: 'esp32c5-libs',
    gcc: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    gccVersion: '14.2.0', coreVersion: '3.3.10',
    coreRoot: `${HOME}/.arduino15/packages/esp32/hardware/esp32/3.3.10`,
    idfRoot: `${HOME}/.arduino15/packages/esp32/tools/esp32c5-libs/3.3.10`,
    qioDir: 'qio_qspi', lldMap: null,
  },
  'esp32:esp32:esp32s31': {
    build: 'build/s31', variant: 'esp32s31', arch: 'riscv32-esp-elf',
    triple: 'riscv32-unknown-elf', libsDir: 'esp32s31-libs',
    gcc: `${A15}/tools/esp-rv32/2512`,
    gccVersion: '15.2.0', coreVersion: '4.0.0',
    coreRoot: `${A15}/hardware/esp32/4.0.0`,
    idfRoot: `${A15}/tools/esp32s31-libs/4.0.0`,
    qioDir: 'qio_opi', lldMap: null,
  },
  'esp32:esp32:esp32c6': {
    build: 'build/c6', variant: 'esp32c6', arch: 'riscv32-esp-elf',
    triple: 'riscv32-unknown-elf', libsDir: 'esp32c6-libs',
    gcc: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    lldMap: null,
  },
  'esp32:esp32:esp32h2': {
    build: 'build/h2', variant: 'esp32h2', arch: 'riscv32-esp-elf',
    triple: 'riscv32-unknown-elf', libsDir: 'esp32h2-libs',
    gcc: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    lldMap: null,
  },
  'esp32:esp32:esp32p4': {
    build: 'build/p4', variant: 'esp32p4', arch: 'riscv32-esp-elf',
    triple: 'riscv32-unknown-elf', libsDir: 'esp32p4-libs',
    gcc: `${HOME}/.arduino15/packages/esp32/tools/esp-rv32/2601`,
    lldMap: null,
  },
  'esp32:esp32:esp32s3': {
    build: 'build/s3', variant: 'esp32s3', arch: 'xtensa-esp-elf',
    triple: 'xtensa-esp-elf', libsDir: 'esp32s3-libs',
    gcc: `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601`,
    lldMap: null,
  },
  'esp32:esp32:esp32': {
    build: 'build/reference', variant: 'esp32', arch: 'xtensa-esp-elf',
    triple: 'xtensa-esp-elf', libsDir: 'esp32-libs',
    gcc: `${HOME}/.arduino15/packages/esp32/tools/esp-x32/2601`,
    lldMap: 'link-lld/esp32-probe.map',
  },
};
for (const [fqbn, p] of Object.entries(PROFILES)) {
  if (!p.gccVersion) p.gccVersion = '14.2.0';
  if (!p.coreVersion) p.coreVersion = '3.3.10';
  if (!p.coreRoot) p.coreRoot = `${HOME}/.arduino15/packages/esp32/hardware/esp32/${p.coreVersion}`;
  if (!p.idfRoot) p.idfRoot = `${HOME}/.arduino15/packages/esp32/tools/${p.libsDir}/${p.coreVersion}`;
  if (!p.qioDir) p.qioDir = 'qio_qspi';
}

function run(argv, opts = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, ...opts });
  if (r.status !== 0) {
    const e = new Error(`${path.basename(argv[0])} failed (${r.status}): ${(r.stderr || r.stdout || '').slice(-2000)}`);
    e.stdout = r.stdout; e.stderr = r.stderr; e.exit = r.status;
    throw e;
  }
  return r.stdout || '';
}
function materialize(files, dir) {
  for (const [p, bytes] of Object.entries(files)) {
    const dest = path.join(dir, p);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
}
function payloadFiles(d) {
  const out = { ...d.files };
  delete out['meta.json']; delete out['plan.json'];
  return out;
}
function sysrootHeaderDirs(gcc, arch, gccVersion) {
  return [
    path.join(gcc, `${arch}/include`),
    path.join(gcc, `${arch}/include/c++/${gccVersion}`),
    path.join(gcc, `${arch}/include/c++/${gccVersion}/${arch}`),
    path.join(gcc, 'lib/gcc', arch, `${gccVersion}/include`),
    path.join(gcc, 'lib/gcc', arch, `${gccVersion}/include-fixed`),
  ].filter((d) => fs.existsSync(d));
}
function augmentSysroot(files, gcc, arch, gccVersion) {
  const out = { ...files };
  const added = [];
  for (const dir of sysrootHeaderDirs(gcc, arch, gccVersion)) {
    const visit = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) { visit(p); continue; }
        if (!e.isFile()) continue;
        const dest = path.join('inc/gcc', path.relative(gcc, p)).split(path.sep).join('/');
        if (!out[dest]) { out[dest] = fs.readFileSync(p); added.push(dest); }
      }
    };
    visit(dir);
  }
  return { files: out, added: added.sort() };
}
function pulledFromMaps(texts) {
  const out = {};
  for (const text of texts) {
    for (const m of text.matchAll(/([A-Za-z0-9_+.-]+\.a)\(([^)]+)\)/g)) {
      (out[m[1]] ||= new Set()).add(m[2]);
    }
  }
  return out;
}
function compileArgvForReach(plan, fqbn, source, depFile) {
  const profile = PROFILES[fqbn];
  const t = plan.targets[fqbn];
  const argv = ['-target', profile.triple, '-c'];
  for (const tok of t.compile.argv) {
    if (['-c', '{{IN}}', '{{OUT}}', '{{INCLUDES}}'].includes(tok)) continue;
    argv.push(tok);
  }
  const sys = `${profile.gcc}/${profile.arch}`;
  argv.push(`--sysroot=${sys}`,
    '-isystem', `${sys}/include/c++/${profile.gccVersion}`,
    '-isystem', `${sys}/include/c++/${profile.gccVersion}/${profile.arch}`,
    ...t.includes, '-M', '-MF', depFile, source);
  return argv;
}
function mapDepToPack(abs, gcc, profile, variant) {
  const core = profile.coreRoot;
  const idf = profile.idfRoot;
  const map = [
    [path.join(gcc) + path.sep, 'inc/gcc/'],
    [path.join(core, 'cores/esp32') + path.sep, 'inc/core/'],
    [path.join(core, 'variants', variant) + path.sep, 'inc/variant/'],
    [path.join(idf, 'include') + path.sep, 'inc/idf/'],
    [path.join(idf, profile.qioDir, 'include') + path.sep, 'inc/qio/'],
  ];
  for (const [prefix, dest] of map) {
    if (abs.startsWith(prefix)) return dest + path.relative(prefix, abs).split(path.sep).join('/');
  }
  return null;
}

export function pruneEsp32Pack({ fqbn = 'esp32:esp32:esp32c3', inPack, outPack, plan,
  sketch, gnuMap, lldMap, signature = 'm0-esp32-canary',
  headersOnly = false, reachableDeps = null, forceKeep = [] } = {}) {
  const profile = PROFILES[fqbn];
  if (!profile) throw new Error(`no prune profile for ${fqbn}`);
  const original = fs.readFileSync(inPack);
  const unpacked = deserializePack(original);
  const oldMeta = unpacked.meta;
  const files = payloadFiles(unpacked);
  const augmented = augmentSysroot(files, profile.gcc, profile.arch, profile.gccVersion);
  const work = { ...augmented.files };
  const tmp = fs.mkdtempSync('/tmp/opencode/esp32-prune-graph-');
  try {
    materialize(work, tmp);
    let reachable;
    if (Array.isArray(reachableDeps)) {
      // A real compiler dependency file (.d) from the board's own build is the
      // most accurate reachability source and needs no host target support.
      reachable = new Set(reachableDeps.map((a) => mapDepToPack(a, profile.gcc, profile, profile.variant)).filter(Boolean));
    } else {
      const depFile = path.join(tmp, 'canary.d');
      run([CLANGXX, ...compileArgvForReach(plan, fqbn, sketch, depFile)], { cwd: tmp });
      const deps = fs.readFileSync(depFile, 'utf8').replace(/\\\r?\n/g, ' ').split(/\s+/);
      reachable = new Set(deps.map((a) => mapDepToPack(a, profile.gcc, profile, profile.variant)).filter(Boolean));
    }
    const publicHeaders = Object.keys(work).filter((k) =>
      k.startsWith('inc/core/') || k.startsWith('inc/variant/') || k.startsWith('inc/qio/'));
    // forceKeep carries headers already shipped in the current pruned pack (or
    // a second reachability closure, e.g. the official BLE library) so a
    // rebuild can only ADD headers, never regress an existing sketch.
    const keepHeaders = new Set([...reachable, ...publicHeaders, ...forceKeep]);

    const pulled = headersOnly ? {} : pulledFromMaps([fs.readFileSync(gnuMap, 'utf8'), fs.readFileSync(lldMap, 'utf8')]);
    const AR = `${profile.gcc}/bin/${profile.arch}-ar`;
    const pruned = { ...work };
    const omittedHeaders = [];
    const omittedObjects = [];
    const omittedMembers = [];
    for (const k of Object.keys(pruned)) {
      if (k.startsWith('inc/gcc/')) continue;
      if (k.startsWith('inc/') && !keepHeaders.has(k)) { omittedHeaders.push(k); delete pruned[k]; }
    }
    // inc/gcc/** exists only to let the HOST compiler resolve the pinned GCC
    // sysroot while computing reachability. The browser mounts its own
    // /sysroot/<arch> aux pack, so these extra copies would be dead weight in
    // the core pack (the full pack does not contain them either).
    for (const k of Object.keys(pruned)) {
      if (k.startsWith('inc/gcc/')) delete pruned[k];
    }
    // obj/core.a stays whole: library builds pull core members the canary
    // link never referenced (e.g. spiAttachSS via esp32-hal-spi), so thinning
    // core.a by canary maps breaks packed-library builds in the browser.
    if (!headersOnly) for (const a of Object.keys(work).filter((k) => k.endsWith('.a') && k.startsWith('lnk/'))) {
      const wanted = pulled[path.basename(a)] || new Set();
      if (!wanted.size) { omittedObjects.push(a); delete pruned[a]; continue; }
      const here = path.join(tmp, a);
      const listed = run([AR, 't', here]).split(/\r?\n/).filter(Boolean);
      const slug = a.replace(/[^\w]/g, '_');
      // Archives contain duplicate member names (e.g. libhal.a has two
      // efuse_hal.c.obj); plain `ar x` keeps only the LAST one. Extract each
      // occurrence by instance number with `ar xN <n> <archive> <member>`.
      const instance = new Map();
      const keptFiles = [];
      for (const m of listed) {
        const n = (instance.get(m) || 0) + 1;
        instance.set(m, n);
        if (!wanted.has(m)) { omittedMembers.push({ archive: a, member: m }); continue; }
        const d = path.join(tmp, `member-${slug}-${n}`);
        fs.mkdirSync(d, { recursive: true });
        run([AR, 'xN', String(n), here, m], { cwd: d });
        keptFiles.push(path.join(d, m));
      }
      if (!keptFiles.length) { omittedObjects.push(a); delete pruned[a]; continue; }
      const trimmed = path.join(tmp, 'trimmed-' + slug);
      // GNU ar sometimes reports "unable to copy file …; reason: Success" on
      // a fresh output under tmpfs pressure; a clean retry is deterministic.
      try {
        run([AR, 'rcsD', trimmed, ...keptFiles]);
      } catch (e) {
        if (!/unable to copy file/.test(e.message)) throw e;
        if (fs.existsSync(trimmed)) fs.rmSync(trimmed, { force: true });
        run([AR, 'rcsD', trimmed, ...keptFiles]);
      }
      pruned[a] = fs.readFileSync(trimmed);
    }

    const meta = {
      ...oldMeta,
      compression: { algorithm: 'brotli', quality: 11, lgwin: 24 },
      sketchSignature: signature,
      prunedFromSha256: createHash('sha256').update(original).digest('hex'),
      prunedFqbn: fqbn,
      omitted: {
        policy: headersOnly
          ? 'header-only: clang -M reachability from the canary include graph + all inc/core/** and inc/variant/**; every archive stays byte-identical to the full pack'
          : 'clang -M reachability from the canary include graph + all inc/core/** and inc/variant/**; archives thin-split to the union of GNU ld and ld.lld maps',
        canary: path.basename(sketch),
        reachability: Array.isArray(reachableDeps) ? 'compiler .d dependency file from the board build' : 'host clang -M',
        referenceMaps: headersOnly ? [] : [path.basename(gnuMap), path.basename(lldMap)].filter(Boolean),
        headers: omittedHeaders.sort(), headerCount: omittedHeaders.length,
        objects: omittedObjects.sort(), objectCount: omittedObjects.length,
        archiveMembers: omittedMembers.sort((a, b) => (a.archive + ':' + a.member).localeCompare(b.archive + ':' + b.member)),
        archiveMemberCount: omittedMembers.length,
        warning: 'A sketch needing an omitted header/object must FAIL LOUDLY with its name (OmittedPackFileError in packs/pack-format.mjs); never build silently.',
      },
      counts: {
        ...(oldMeta.counts || {}),
        headers: Object.keys(pruned).filter((k) => k.startsWith('inc/')).length,
        archives: Object.keys(pruned).filter((k) => k.endsWith('.a')).length,
      },
    };
    meta.files = fileHashes({ ...pruned, 'plan.json': planBytes(plan) });
    const epoch = process.env.SOURCE_DATE_EPOCH ?? '0';
    meta.sourceDateEpoch = epoch;
    meta.builtAt = new Date(Number(epoch) * 1000).toISOString();
    const buf = serializePack({ meta, plan, files: pruned, quality: 11, lgwin: 24 });
    const check = verifyPackBuffer(buf, { expectedFlagsHash: plan.flagsHash });
    if (!check.ok) throw new Error('pruned pack failed verification: ' + check.errors.join('; '));
    return {
      buf, meta, plan,
      omitted: meta.omitted,
      stats: {
        originalBytes: original.length, prunedBytes: buf.length,
        savedBytes: original.length - buf.length,
        savedPct: +(((original.length - buf.length) / original.length) * 100).toFixed(2),
        reachableHeaders: reachable.size,
        keptHeaders: meta.counts.headers,
        keptArchives: Object.keys(pruned).filter((k) => k.endsWith('.a')).length,
      },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function proveEsp32Pack({ packBuf, workDir, fqbn = 'esp32:esp32:esp32c3', plan,
  sketch, scriptsDir }) {
  const profile = PROFILES[fqbn];
  if (!profile) throw new Error(`no prune profile for ${fqbn}`);
  const { files } = deserializePack(packBuf);
  const payload = payloadFiles({ files });
  fs.mkdirSync(workDir, { recursive: true });
  materialize(payload, workDir);
  const cpp = path.join(workDir, 'canary.cpp');
  fs.copyFileSync(sketch, cpp);
  const obj = path.join(workDir, 'canary.o');
  const t = plan.targets[fqbn];
  const compile = ['-target', profile.triple, '-c'];
  const sys = `${profile.gcc}/${profile.arch}`;
  compile.push(`--sysroot=${sys}`, '-isystem', `${sys}/include/c++/${profile.gccVersion}`,
    '-isystem', `${sys}/include/c++/${profile.gccVersion}/${profile.arch}`,
    ...t.compile.argv.filter((x) => !['-c', '{{IN}}', '{{OUT}}', '{{INCLUDES}}'].includes(x)),
    ...t.includes, cpp, '-o', obj);
  run([CLANGXX, ...compile], { cwd: workDir });

  const argv = [];
  for (let i = 0; i < t.link.argv.length; i++) {
    const tok = t.link.argv[i];
    if (tok === '{{OBJS}}') { argv.push(obj, path.join(workDir, 'obj/core.a')); continue; }
    if (tok === '{{LIBS}}') {
      argv.push(...Object.keys(payload).filter((k) => k.startsWith('lnk/') && k.endsWith('.a'))
        .sort().map((k) => path.join(workDir, k)));
      continue;
    }
    if (tok === '{{OUT}}') { argv.push('-o', path.join(workDir, 'app.elf')); continue; }
    if (tok === '-o') { argv.push('-o', path.join(workDir, 'app.elf')); i++; continue; }
    if (tok === '-T') { argv.push('-T', path.join(scriptsDir, t.link.argv[++i])); continue; }
    if (tok.startsWith('-L')) continue;
    argv.push(tok);
  }
  const r = spawnSync(LLD, argv, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const stderr = r.stderr || '';
  const undefinedSymbols = [...new Set(stderr.split('\n')
    .filter((l) => l.includes('undefined symbol:')).map((l) => l.trim()))];
  return {
    exit: r.status, undefinedSymbols, errors: stderr.split('\n').filter((l) => l.startsWith('ld.lld: error:')),
    object: obj, elf: path.join(workDir, 'app.elf'),
  };
}

function cli() {
  const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
  const flag = (n) => process.argv.includes(`--${n}`);
  const fqbn = arg('fqbn', 'esp32:esp32:esp32c3');
  const inPack = arg('in', null);
  const outPack = arg('out', null);
  if (!inPack || !outPack) throw new Error('need --in <pack.tar.br> --out <pruned.tar.br>');
  const profile = PROFILES[fqbn];
  if (!profile) throw new Error(`no prune profile for ${fqbn}`);
  // Boards harvested after the cb661e family freeze (h2/p4) carry their own
  // flagsHash in the pack plan; use the in-pack plan for those so the
  // verification hash matches the pack being pruned.
  const inUnpacked = deserializePack(fs.readFileSync(path.resolve(inPack)));
  const evalPlan = JSON.parse(fs.readFileSync(path.join(EVAL, 'plan.json'), 'utf8'));
  const plan = inUnpacked.plan.flagsHash === evalPlan.flagsHash ? evalPlan : inUnpacked.plan;
  const headersOnly = flag('headers-only');
  // A real compiler .d file (one dependency path per line, backslash-joined)
  // gives exact reachability for targets the host clang cannot compile, e.g.
  // xtensa-esp-elf S3.
  const depsFile = arg('deps', null);
  let reachableDeps = null;
  if (depsFile) {
    reachableDeps = fs.readFileSync(path.resolve(depsFile), 'utf8')
      .replace(/\\\r?\n/g, ' ').split(/\s+/).filter(Boolean);
  }
  const sketch = path.resolve(arg('sketch', path.join(EVAL, profile.build, 'sketch/sketch.ino.cpp')));
  const gnuMap = path.resolve(arg('gnu-map', path.join(EVAL, profile.build, 'sketch.ino.map')));
  const lldMap = headersOnly ? null : path.resolve(arg('lld-map', profile.lldMap ? path.join(EVAL, profile.lldMap) : null));
  const r = pruneEsp32Pack({
    fqbn, inPack: path.resolve(inPack), outPack: path.resolve(outPack), plan,
    sketch, gnuMap, lldMap, headersOnly, reachableDeps,
  });
  fs.mkdirSync(path.dirname(path.resolve(outPack)), { recursive: true });
  fs.writeFileSync(path.resolve(outPack), r.buf);
  console.log(`${fqbn}: ${r.stats.originalBytes} -> ${r.stats.prunedBytes} bytes (${r.stats.savedPct}% saved)`);
  console.log(`headers ${r.stats.keptHeaders} kept (reachable ${r.stats.reachableHeaders}), archives ${r.stats.keptArchives}`);
  console.log(`omitted: headers=${r.omitted.headerCount} objects=${r.omitted.objectCount} members=${r.omitted.archiveMemberCount}`);
  console.log(`sha256=${r.meta.prunedFromSha256}`);
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) cli();
