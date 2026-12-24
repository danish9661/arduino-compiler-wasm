#!/usr/bin/env node
// pack100-renesas: build REAL library packs for the two Uno R4 FQBNs (clone of pack100-rp).
//
// Rules (no exceptions):
//   * read-only main for canonical data + core packs + canonical serializer;
//   * every library source is installed by arduino-cli into THIS worktree's
//     scratch (or is a verbatim core-bundled library), never patched;
//   * every pack is serialized with main packs/pack-format.mjs, verified
//     offline, and carries the flagsHash of that FQBN's real core pack;
//   * arch=riscv: a real core pack now exists (data/fqbns.json, 4eb5501e…),
//     so its rows are packed with that pack's flagsHash like the ARM boards;
//     a library whose canary does not compile is left installable-not-packed
//     with the exact first error line (no source-only packs);
//   * no upstream/plan/agent/main edits, no L2/ready claim.
//
// Usage:
//   node packs/build-pack100-rp.mjs            # all three core-packed FQBNs
//   node packs/build-pack100-rp.mjs --only SimpleTimer,EEPROM
//   node packs/build-pack100-rp.mjs --slug rp2040-rp2040-rpipico --only Servo

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const WT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CLI = '/home/danish1075/bin/arduino-cli';
const OBJCOPY = '/home/danish1075/.arduino15/packages/arduino/tools/arm-none-eabi-gcc/7-2017q4/bin/arm-none-eabi-objcopy';
const READELF = '/home/danish1075/.arduino15/packages/arduino/tools/arm-none-eabi-gcc/7-2017q4/bin/arm-none-eabi-readelf';
const CONFIG_DIR = path.join(WT, 'scratch/cli');
// Main-repo adaptation: the old worktree scratch/cli data dir is empty here
// (no rp2040 platform), so use a config file that points at the real data
// dir (~/.arduino15, where the platform is installed) while keeping library
// installs in this worktree's scratch/user (matching USER_LIBS below).
const CONFIG_FILE = path.join(WT, 'scratch/arduino-cli-rp.yaml');
fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
if (!fs.existsSync(CONFIG_FILE)) {
  fs.writeFileSync(CONFIG_FILE, [
    `directories:`,
    `  data: /home/danish1075/.arduino15`,
    `  user: ${path.join(WT, 'scratch/user')}`,
    ``,
  ].join('\n'));
}
const USER_LIBS = path.join(WT, 'scratch/user/libraries');
const BUILDS = path.join(WT, 'scratch/builds');
const SKETCHES = path.join(WT, 'scratch/sketches');
const STORE = path.join(WT, 'dist/pack100');
const LEDGER = path.join(STORE, 'build-ledger.json');
const SOURCES_FILE = path.join(STORE, 'sources.json');
const EVALDIR = path.join(WT, 'eval/pack100');
const CANARY_WORK = path.join(WT, 'scratch/obj');

const { sha256, canonicalJSON, flagsHash, serializePack, fileHashes, planBytes,
  verifyPackBuffer, verifyPackFile, deserializePack, PACK_SCHEMA } =
  await import(`${MAIN}/packs/pack-format.mjs`);
const { sourceTreeSha256FromDir } = await import(`${MAIN}/packs/gcc-fallback.mjs`);

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const slugOf = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
const EPOCH = '1970-01-01T00:00:00.000Z';

const FQBNS = [
  { slug: 'arduino-renesas-uno-minima', fqbn: 'arduino:renesas_uno:minima', short: '34390aa7293e', variant: 'minima' },
  { slug: 'arduino-renesas-uno-unor4wifi', fqbn: 'arduino:renesas_uno:unor4wifi', short: 'beebe5bdb921', variant: 'unor4wifi' },
];
const RISCV_BLOCKER = 'No core pack for rp2040:rp2040:rpipico2:arch=riscv (data/fqbns.json: noCorePackReason). arduino-cli builds real RISC-V firmware, but no core pack exists to supply flagsHash; refusing to invent ABI flags. Firmware-supported, simulator-limited; no L2 or ready claim.';

function parseArgs(argv) {
  const o = { only: null, slug: null, concurrency: 4, reset: false, batch: 0, force: false, repairObjects: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--only') o.only = new Set(argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    else if (argv[i] === '--slug') o.slug = argv[++i];
    else if (argv[i] === '--concurrency') o.concurrency = Math.max(1, Number(argv[++i]) || 4);
    else if (argv[i] === '--batch') o.batch = Math.max(0, Number(argv[++i]) || 0);
    else if (argv[i] === '--force') o.force = true;
    else if (argv[i] === '--repair-objects') o.repairObjects = true;
    else if (argv[i] === '--reset') o.reset = true;
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return o;
}
const args = parseArgs(process.argv.slice(2));

function run(argv, { timeout = 900000 } = {}) {
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    const p = spawn(argv[0], argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (status) => { if (done) return; done = true; clearTimeout(timer); resolve({ status, stdout: out, stderr: err }); };
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch {} finish(-99); }, timeout);
    p.stdout.on('data', d => { out += d.toString('utf8'); });
    p.stderr.on('data', d => { err += d.toString('utf8'); });
    p.on('error', e => finish(-1));
    p.on('close', c => finish(c));
  });
}
const tail = (s, n = 8) => String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(-n).join(' | ');
function props(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w.\-]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}
function walk(dir, pattern, skipDirs = new Set()) {
  const out = [];
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!skipDirs.has(e.name)) out.push(...walk(path.join(dir, e.name), pattern, skipDirs)); }
    else if (e.isFile() && pattern.test(e.name)) out.push(path.join(dir, e.name));
  }
  return out.sort();
}
function loadLedger() {
  if (!fs.existsSync(LEDGER)) return { schema: 1, note: 'pack100-renesas build ledger; no L2/ready claim.', entries: {} };
  return readJson(LEDGER);
}
function saveLedger(ledger) {
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
  fs.writeFileSync(LEDGER, JSON.stringify(ledger, null, 2) + '\n');
}

// ---------- source resolution (arduino-cli install, into worktree scratch) ----------
const canonical = readJson(path.join(MAIN, 'data/top-100-libraries.json'));
if (canonical.libraries.length !== 100) throw new Error('canonical manifest must have 100 rows');
const pinned = new Map(canonical.libraries.map(r => [r.name, r.indexVersion || null]));
const registry = readJson(path.join(MAIN, 'data/fqbns.json'));

function resolveFromCache(row) {
  const name = row.name;
  const pinnedVersion = pinned.get(name);
  // Core-bundled sources may declare a different library name than the row
  // (e.g. row "Servo" vs core props name "Servo(rp2040)"); the row evidence
  // localPath is authoritative when present.
  const localPath = row.evidence?.localPath;
  if (localPath && fs.existsSync(localPath)) {
    for (const [key, v] of sourceCache) {
      if (v.dir === localPath) return { key, ...v };
    }
    const p = props(localPath);
    const key = `core:${localPath}`;
    sourceCache.set(key, { dir: localPath, version: p.version || pinnedVersion || 'core', props: p, kind: 'installed-core', name: p.name || name });
    saveSources();
    return { key, ...sourceCache.get(key) };
  }
  for (const [key, v] of sourceCache) {
    if (v.name !== name || !fs.existsSync(v.dir)) continue;
    const keyVer = key.split('@')[1];
    if (!pinnedVersion || keyVer === pinnedVersion || key.startsWith('cli:')) return { key, ...v };
  }
  return null;
}


const cliVersion = (await run([CLI, '--config-file', CONFIG_FILE, 'version'])).stdout.trim().split('\n')[0];
function installedIndex() {
  const r = { status: 1, stdout: '' };
  // CLI sometimes emits progress on stderr; --json list is clean on stdout.
  return r;
}
async function cliList() {
  const r = await run([CLI, '--config-file', CONFIG_FILE, 'lib', 'list', '--format', 'json'], { timeout: 120000 });
  if (r.status !== 0) throw new Error(`arduino-cli lib list failed: ${tail(r.stderr)}`);
  const d = JSON.parse(r.stdout);
  return new Map((d.installed_libraries || []).map(x => [x.library.name, x.library]));
}

const sourceCache = new Map(); // name@version -> {dir, version, props, kind}
if (fs.existsSync(SOURCES_FILE)) {
  for (const [k, v] of Object.entries(readJson(SOURCES_FILE).sources || {})) {
    // Only reuse cache entries the compile config can actually see: installs
    // in this lane's scratch/user, or verbatim rp2040 core-bundled libraries.
    // (Entries pointing at ~/Arduino/libraries came from the old worktree
    // config-dir setup and are invisible to the config-file setup above.)
    const usable = v?.dir && fs.existsSync(v.dir) && (
      v.dir.startsWith(path.join(WT, 'scratch/user') + path.sep) ||
      v.dir.startsWith('/home/danish1075/.arduino15/packages/arduino/hardware/renesas_uno/1.6.0/libraries/'));
    if (usable) sourceCache.set(k, v);
  }
}
function saveSources() {
  fs.mkdirSync(STORE, { recursive: true });
  fs.writeFileSync(SOURCES_FILE, JSON.stringify({ schema: 1, sources: Object.fromEntries(sourceCache) }, null, 2) + '\n');
}
// Exact-name Library Manager release fallback for API drift. Source stays
// byte-for-byte unmodified; only the pinned release changes (Blynk 1.4.0
// requires private template defines, while the official 0.6.1 release builds
// with the generic Arduino Client API).
const FALLBACK_VERSIONS = { Blynk: ['0.6.1'] };
function candidateVersions(name, primary) {
  const out = [];
  for (const v of [primary, ...(FALLBACK_VERSIONS[name] || [])]) {
    if (v && !out.includes(String(v))) out.push(String(v));
  }
  return out;
}

async function resolveSource(row, requested = null) {
  const name = row.name;
  const ev = row.evidence || {};
  if (!requested && ev.source === 'installed-core' && ev.localPath && fs.existsSync(ev.localPath)) {
    const p = props(path.join(ev.localPath, 'library.properties'));
    const version = p.version || 'core';
    const key = `core:${ev.localPath}`;
    if (!sourceCache.has(key)) { sourceCache.set(key, { dir: ev.localPath, version, props: p, kind: 'installed-core', name: p.name || name }); saveSources(); }
    return { key, ...sourceCache.get(key) };
  }
  const version = requested || pinned.get(name) || ev.version || null;
  // Core-bundled libraries (EEPROM, HID, SoftwareSerial, SPI, Wire, ...) have
  // no standalone Library Manager release pin. Use the verbatim copy shipped
  // with the installed renesas_uno core; no source is invented or patched.
  const renesasCoreDir = `/home/danish1075/.arduino15/packages/arduino/hardware/renesas_uno/1.6.0/libraries/${name}`;
  if (!version && fs.existsSync(renesasCoreDir) && fs.statSync(renesasCoreDir).isDirectory()) {
    // Core-bundled legacy-format libraries (HID, SPI, Wire) ship without
    // library.properties; their source is still the unmodified core copy.
    const p = props(path.join(renesasCoreDir, 'library.properties'));
    if (p.version || fs.readdirSync(renesasCoreDir).some(f => /\.(h|hpp|c|cpp)$/i.test(f))) {
      const key = `core:${renesasCoreDir}`;
      if (!sourceCache.has(key)) {
        sourceCache.set(key, { dir: renesasCoreDir, version: p.version || 'core-1.6.0', props: p, kind: 'installed-core', name: p.name || name });
        saveSources();
      }
      return { key, ...sourceCache.get(key) };
    }
  }
  if (!version) throw new Error(`no pinned version in canonical manifest or row evidence for ${name}`);
  // A previous batch may have installed this source before the run was interrupted.
  const pre = await cliList();
  const preHit = pre.get(name);
  if (preHit && fs.existsSync(preHit.install_dir)) {
    const p = props(path.join(preHit.install_dir, 'library.properties'));
    const hitVersion = String(p.version || preHit.version || version);
    if (hitVersion === String(version)) {
      const key = `cli:${name}@${hitVersion}`;
      if (!sourceCache.has(key)) { sourceCache.set(key, { dir: preHit.install_dir, version: hitVersion, props: p, kind: 'arduino-cli-lib-install', name: p.name || name }); saveSources(); }
      return { key, ...sourceCache.get(key) };
    }
  }
  const key = `${name}@${version}`;
  const cached = sourceCache.get(key);
  if (cached) {
    if (cached.dir && fs.existsSync(cached.dir)) {
      // The same scratch path can be overwritten by another exact-name version.
      // Never label stale bytes as the requested release.
      const actual = props(path.join(cached.dir, 'library.properties')).version || cached.version;
      if (String(actual) === String(version)) return { key, ...cached };
    }
    sourceCache.delete(key);
  }
  const before = await cliList();
  const hit = before.get(name);
  let installFailed = null;
  if (!hit || String(hit.version) !== String(version)) {
    // Let arduino-cli install the library's declared dependencies too; source
    // bytes for every library stay unmodified. arduino-cli resolves them from
    // the configured user directory during compilation.
    const ins = await run([CLI, '--config-file', CONFIG_FILE, 'lib', 'install', `${name}@${version}`], { timeout: 600000 });
    if (ins.status !== 0) installFailed = `arduino-cli lib install ${name}@${version} failed: ${tail(ins.stderr || ins.stdout)}`;
  }
  // Core-bundled libraries (SPI, Wire, EEPROM, Servo, …) may not exist as a
  // Library Manager release at that exact version. Use the verbatim installed
  // rp2040 core copy instead — no invented source, version read from its props.
  const coreDir = `/home/danish1075/.arduino15/packages/arduino/hardware/renesas_uno/1.6.0/libraries/${name}`;
  if (installFailed && fs.existsSync(path.join(coreDir, 'library.properties'))) {
    const p = props(path.join(coreDir, 'library.properties'));
    const key = `core:${coreDir}`;
    if (!sourceCache.has(key)) { sourceCache.set(key, { dir: coreDir, version: p.version || version, props: p, kind: 'installed-core', name: p.name || name }); saveSources(); }
    return { key, ...sourceCache.get(key) };
  }
  if (installFailed) throw new Error(installFailed);
  const after = await cliList();
  const lib = after.get(name);
  if (!lib || !fs.existsSync(lib.install_dir)) throw new Error(`installed ${name}@${version} but arduino-cli lib list has no install_dir`);
  const p = props(path.join(lib.install_dir, 'library.properties'));
  sourceCache.set(key, { dir: lib.install_dir, version: p.version || lib.version || version, props: p, kind: 'arduino-cli-lib-install', name: p.name || name });
  saveSources();
  return { key, ...sourceCache.get(key) };
}

// ---------- canary compile + pack ----------
function headerCandidates(src) {
  const out = [];
  const declared = String(src.props.includes || '').split(',').map(s => s.trim()).filter(s => /\.h(pp|xx)?$/i.test(s));
  out.push(...declared);
  // arduino-cli adds <library>/src (or the library root) to the include path,
  // so candidate includes must be relative to that root, not the library root.
  const incRoot = fs.existsSync(path.join(src.dir, 'src')) ? path.join(src.dir, 'src') : src.dir;
  const headers = walk(incRoot, /\.(h|hpp|hh|hxx)$/i, new Set(['examples', 'docs', 'tests', 'test', '.git']))
    .map(p => path.relative(incRoot, p).split(path.sep).join('/'));
  const base = slugOf(src.name);
  out.push(...headers.filter(h => slugOf(path.basename(h)).toLowerCase().includes(base.toLowerCase())));
  out.push(...headers.filter(h => !/^src\//i.test(h)).slice(0, 4));
  out.push(...headers.filter(h => /^src\//i.test(h)).slice(0, 4));
  return [...new Set(out)].slice(0, 10);
}
async function canaryCompile(spec, src) {
  const sketchDir = path.join(SKETCHES, spec.variant, slugOf(src.name));
  fs.mkdirSync(sketchDir, { recursive: true });
  for (const f of fs.readdirSync(sketchDir)) if (f.endsWith('.ino')) fs.rmSync(path.join(sketchDir, f));
  // arduino-cli resolves installed dependency libraries from the configured
  // user directory on demand. Adding every installed library as a global -I
  // root caused unrelated header collisions (e.g. two GSM/Modem headers), so
  // no broad extra include roots are injected here.
  const depIncludes = [];
  let lastError = '', firstError = '', fallback = null;
  const candidates = headerCandidates(src);
  for (let i = 0; i < candidates.length; i++) {
    const header = candidates[i];
    const sketch = path.join(sketchDir, `${slugOf(src.name)}.ino`);
    fs.writeFileSync(sketch, `#include <${header}>\nvoid setup() {}\nvoid loop() {}\n`);
    const buildDir = path.join(BUILDS, spec.variant, slugOf(src.name), `try${i}`);
    fs.rmSync(buildDir, { recursive: true, force: true });
    fs.mkdirSync(buildDir, { recursive: true });
    const r = await run([CLI, '--config-file', CONFIG_FILE, 'compile', '-b', spec.cliFqbn ?? spec.fqbn, sketchDir,
      '--build-path', buildDir, '--warnings', 'none',
      '--build-property', `compiler.cpp.extra_flags=${depIncludes.map(d => `-I${d}`).join(' ')}`,
      '--build-property', `compiler.c.extra_flags=${depIncludes.map(d => `-I${d}`).join(' ')}`], { timeout: 900000 });
    if (r.status === 0) {
      // A header name can collide with a core-bundled library (e.g. WiFi.h is
      // provided by both core WiFi and WiFiNINA): arduino-cli may compile the
      // WRONG library, yielding a green canary with none of this library's
      // objects. When the library has compilable sources but the build
      // produced none of its objects, keep the first success as a fallback
      // and try the remaining (more specific) headers.
      const srcRoot = fs.existsSync(path.join(src.dir, 'src')) ? path.join(src.dir, 'src') : src.dir;
      const hasSources = walk(srcRoot, /\.(cpp|cxx|cc|c|S|s)$/i).length > 0;
      const objs = collectObjects(buildDir, src).objects.length;
      if (hasSources && objs === 0) {
        fallback ??= { ok: true, buildDir, header, sketch, collisionFallback: true,
          log: tail(r.stderr || r.stdout, 12), depIncludeCount: depIncludes.length };
        continue;
      }
      return { ok: true, buildDir, header, sketch,
        log: tail(r.stderr || r.stdout, 12), depIncludeCount: depIncludes.length };
    }
    lastError = tail(r.stderr || r.stdout, 12);
    if (!firstError) {
      const lines = String(r.stderr || r.stdout || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      firstError = lines.find(x => /error:|fatal error:/i.test(x)) || lines[0] || '';
    }
  }
  if (fallback) return fallback;
  return { ok: false, header: null, error: lastError || 'no header canary compiled', firstError, candidates };
}
function collectObjects(buildDir, src) {
  const root = path.join(buildDir, 'libraries');
  if (!fs.existsSync(root)) return { objects: [], objRoot: null };
  const dirName = path.basename(src.dir);
  let objRoot = path.join(root, dirName);
  if (!fs.existsSync(objRoot)) {
    const wanted = slugOf(src.name).toLowerCase();
    const hit = fs.readdirSync(root).find(d => slugOf(d).toLowerCase() === wanted);
    if (hit) objRoot = path.join(root, hit);
  }
  if (!fs.existsSync(objRoot)) return { objects: [], objRoot: null };
  return { objects: walk(objRoot, /\.o$/), objRoot };
}

function buildPack({ spec, row, src, canary, ledger, index }) {
  const slug = slugOf(src.name);
  const version = String(src.version);
  const fh = index.flagsHash;
  const corePlan = index.corePlan;
  const dstDir = path.join(STORE, spec.slug, slug, version, fh.slice(0, 8));
  const dst = path.join(dstDir, 'pack.tar.br');
  if (fs.existsSync(dst) && !args.force && !args.repairObjects) {
    const old = readJson(path.join(dstDir, 'pack.json'));
    if (old.sha256 === sha256(fs.readFileSync(dst))) return { packPath: dst, ...old, reused: true };
    throw new Error(`immutable pack collision at ${dst}`);
  }
  // --force only replaces an UNPUBLISHED worktree pack built by this run.
  if (fs.existsSync(dst) && (args.force || args.repairObjects)) {
    const old = readJson(path.join(dstDir, 'pack.json'));
    if (old.flagsHash !== fh || old.name !== src.name || old.version !== version)
      throw new Error(`refusing forced replacement: identity differs at ${dst}`);
    fs.rmSync(dst);
  }
  const files = {}, sourceNames = [];
  const skipDirs = new Set(['examples', 'example', 'docs', 'doc', 'tests', 'test', '.git', 'build', 'builds']);
  for (const abs of walk(src.dir, /./, skipDirs)) {
    const rel = path.relative(src.dir, abs).split(path.sep).join('/');
    if (rel === 'library.properties') continue;
    if (/\.(o|a|so|dll|exe|zip|tar|gz|bin|uf2|elf)$/i.test(rel)) continue;
    if (fs.statSync(abs).size > 8 * 1024 * 1024) continue;
    files[`include/${slug}/${rel}`] = fs.readFileSync(abs);
    sourceNames.push(rel);
  }
  if (!Object.keys(files).length) throw new Error(`no source files for ${src.name} in ${src.dir}`);
  if (fs.existsSync(path.join(src.dir, 'library.properties')))
    files['library.properties'] = fs.readFileSync(path.join(src.dir, 'library.properties'));
  for (const n of ['LICENSE', 'LICENSE.txt', 'LICENSE.md', 'COPYING', 'license.txt']) {
    const abs = path.join(src.dir, n);
    if (fs.existsSync(abs)) { files['LICENSE'] = fs.readFileSync(abs); break; }
  }
  const objectNames = [];
  if (canary.ok) {
    const { objects, objRoot } = collectObjects(canary.buildDir, src);
    for (const abs of objects) {
      const eh = spawnSyncReadelf(abs);
      const wantMachine = spec.fqbn.includes('arch=riscv') ? /Machine:\s+RISC-V/ : /Machine:\s+ARM/;
      if (!eh || !wantMachine.test(eh)) continue;
      const rel = path.relative(objRoot, abs).split(path.sep).join('/');
      const stripped = path.join(CANARY_WORK, spec.variant, slug, rel);
      fs.mkdirSync(path.dirname(stripped), { recursive: true });
      const s = spawnSyncObjcopy(abs, stripped);
      if (s !== 0) throw new Error(`llvm-objcopy --strip-debug failed for ${rel} (exit ${s})`);
      const key = `obj/${slug}/${rel}`;
      files[key] = fs.readFileSync(stripped);
      objectNames.push(key);
    }
  }
  const sourceTree = sourceTreeSha256FromDir(src.dir);
  const headerCount = Object.keys(files).filter(k => k.startsWith(`include/${slug}/`) && /\.(h|hpp|hh|hxx)$/i.test(k)).length;
  const canaryDoc = {
    schema: 1, fqbn: spec.fqbn, header: canary.header, sketch: canary.ok ? path.relative(WT, canary.sketch) : null,
    gccBuildExit: canary.ok ? 0 : null, objectCount: objectNames.length,
    compileNote: canary.ok ? canary.log : `no canary compiled: ${canary.error}`,
    sourceSha256: sourceTree.sha256, includedFiles: sourceNames.length,
  };
  files['canary.json'] = Buffer.from(JSON.stringify(canaryDoc, null, 2) + '\n');
  files['NOTICE'] = Buffer.from([
    `Library pack ${src.name} ${version} for renesas_uno ${spec.fqbn} / core ${index.coreVersion}.`,
    `Source: ${src.kind} (${path.relative(WT, src.dir) || src.dir}), pinned ${version}, verbatim bytes.`,
    `Source-tree sha256: ${sourceTree.sha256}`,
    `Objects: ${objectNames.length} real arduino-cli GCC objects${canary.ok ? '' : ' (none: canary compile failed, see canary.json)'}, debug stripped.`,
    `flagsHash inherited from the real core pack: ${fh}. No upstream source was edited.`,
    'Filesystem/ABI evidence only. No browser run, no L2, no ready claim.', '',
  ].join('\n'));
  const plan = {
    schema: PACK_SCHEMA, kind: 'lib', name: src.name, version, family: 'renesas', fqbn: spec.fqbn,
    coreVersion: index.coreVersion, flagsHash: fh, abiFlags: corePlan.abiFlags, defines: corePlan.defines,
    includes: corePlan.includes, source: sourceNames,
    artifacts: { headers: `include/${slug}`, objects: objectNames, canary: 'canary.json' },
    steps: [{ id: 'lib-compile', tool: 'arm-none-eabi-g++',
      argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] }],
    notes: [
      'Headers/sources copied byte-for-byte from the arduino-cli installed library; no upstream edit.',
      'Objects (when present) are the real GCC outputs of an arduino-cli canary build for this FQBN, debug stripped.',
      `flagsHash inherited from the ${spec.fqbn} core pack: ${fh}.`,
      'Link recipe comes from the core pack plan; library objects are added before obj/core.a.',
    ],
  };
  const meta = {
    schema: PACK_SCHEMA, kind: 'lib', name: src.name, version, family: 'renesas', fqbn: spec.fqbn,
    coreVersion: index.coreVersion, flagsHash: fh, arduinoCliVersion: cliVersion, builtAt: EPOCH,
    libraryProperties: src.props, sourceSha256: sourceTree.sha256, sourceKind: src.kind,
    sourcePath: src.dir, canaryHeader: canary.header, objectCount: objectNames.length,
    counts: { sourceFiles: sourceNames.length, headers: headerCount, objects: objectNames.length },
    files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
  };
  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: fh });
  if (!v.ok) throw new Error(`${src.name} refused by offline pack verifier: ${v.errors.join('; ')}`);
  fs.mkdirSync(dstDir, { recursive: true });
  fs.writeFileSync(dst, buf);
  const check = verifyPackFile(dst, { expectedFlagsHash: fh });
  if (!check.ok) throw new Error(`${src.name} written pack failed verification: ${check.errors.join('; ')}`);
  const info = {
    slug, name: src.name, version, fqbn: spec.fqbn, coreVersion: index.coreVersion, flagsHash: fh,
    path: path.relative(WT, dst), bytes: buf.length, sha256: sha256(buf),
    sourceSha256: sourceTree.sha256, sourceKind: src.kind, sourcePath: src.dir,
    sourceFiles: sourceNames.length, headerCount, objectCount: objectNames.length,
    canaryHeader: canary.header, canaryOk: canary.ok, depIncludeCount: canary.depIncludeCount ?? 0, verified: true,
    note: canary.ok ? null : `source/header-only pack: no GCC objects (${canary.error})`,
  };
  fs.writeFileSync(path.join(dstDir, 'pack.json'), JSON.stringify(info, null, 2) + '\n');
  return { packPath: dst, ...info, reused: false };
}

function spawnSyncObjcopy(src, dst) {
  // eslint-disable-next-line no-undef
  const r = require0('child_process').spawnSync(OBJCOPY, ['--strip-debug', src, dst], { encoding: 'utf8' });
  return r.status;
}
function spawnSyncReadelf(src) {
  const r = require0('child_process').spawnSync(READELF, ['-h', src], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  if (r.status === 0 && /Machine:/.test(r.stdout || '')) return r.stdout;
  const fallback = require0('child_process').spawnSync('/usr/bin/llvm-readelf', ['-h', src], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  return fallback.status === 0 ? fallback.stdout : null;
}
function require0(mod) {
  if (mod === 'child_process') return childProcess;
  throw new Error(`unsupported module ${mod}`);
}
import childProcess from 'node:child_process';

// ---------- main ----------
async function main() {
  fs.mkdirSync(STORE, { recursive: true });
  fs.mkdirSync(EVALDIR, { recursive: true });
  const ledger = loadLedger();
  const specs = FQBNS.filter(s => !args.slug || s.slug === args.slug);
  for (const spec of specs) {
    const manifestPath = path.join(WT, 'data/fqbns', spec.slug, 'libraries.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    if (args.reset || !fs.existsSync(manifestPath))
      fs.copyFileSync(path.join(MAIN, 'data/fqbns', spec.slug, 'libraries.json'), manifestPath);
    const manifest = readJson(manifestPath);
    if (manifest.rows.length !== 100) throw new Error(`${spec.slug}: expected 100 rows`);
    const entry = registry.fqbns.find(f => f.slug === spec.slug);
    if (!entry) throw new Error(`${spec.slug}: missing registry entry`);
    const core = entry.corePack;
    let index = null;
    if (spec.short) {
      if (!core) throw new Error(`${spec.slug}: core pack missing from registry`);
      const coreBuf = fs.readFileSync(core.path);
      const unpacked = deserializePack(coreBuf);
      const fh = unpacked.meta.flagsHash;
      if (fh !== entry.corePack.flagsHash || fh !== unpacked.plan.flagsHash)
        throw new Error(`${spec.slug}: core pack flagsHash disagreement`);
      if (sha256(coreBuf) !== core.sha256 || coreBuf.length !== core.bytes)
        throw new Error(`${spec.slug}: core pack bytes/sha changed in main`);
      index = { flagsHash: fh, coreVersion: core.coreVersion ?? entry.coreVersion ?? '6.0.0', corePlan: unpacked.plan };
    }
    console.log(`[${spec.slug}] core ${index ? index.flagsHash.slice(0, 12) : 'NONE (riscv blocker)'} rows=${manifest.rows.length}`);

    // riscv: never invent flags; give every installable row the named blocker.
    if (!index) {
      for (const row of manifest.rows) {
        if (row.status !== 'installable-not-packed') continue;
        row.reason = RISCV_BLOCKER;
        row.evidence = { ...(row.evidence || {}), noCorePack: true, blockedBy: 'data/fqbns.json:noCorePackReason', flagsHash: null };
        row.pack = null;
      }
    } else {
      let todo = manifest.rows.filter(r => {
        if ((args.force || args.repairObjects) && r.status === 'packed' && r.pack && !r.pack.objectCount) return true;
        return r.status === 'installable-not-packed' && (!args.only || args.only.has(r.name));
      });
      const allTodo = todo;
      if (args.batch) todo = todo.slice(0, args.batch);
      console.log(`[${spec.slug}] ${todo.length} installable rows in scope (batch=${args.batch || 'all'})`);
      // Phase A: resolve/install every distinct source once.
      const sources = new Map();
      for (const row of allTodo) {
        const keyName = row.name;
        const done = ledger.entries[`${spec.slug}:${row.rank}:${row.name}`];
        // Never downgrade an already packed row to a failure.
        if (row.status === 'packed' && !args.repairObjects && !args.force) continue;
        const needsRepair = args.repairObjects && done?.ok && (done.objectCount === 0 || (done.objectCount === undefined && row.pack?.objectCount === 0));
        if (!needsRepair && !args.force && done?.ok && fs.existsSync(path.join(WT, done.packPath))) continue;
        try {
          const src = (needsRepair ? resolveFromCache(row) : null) || await resolveSource(row);
          if (!src) throw new Error('no cached source for object repair');
          sources.set(keyName, { src });
        } catch (e) {
          sources.set(keyName, { error: e.message });
          console.log(`  SOURCE FAIL ${keyName}: ${e.message.slice(0, 220)}`);
        }
      }
      // Phase B: compile canaries + build packs with bounded real concurrency.
      let cursor = 0;
      const worker = async () => {
        while (cursor < todo.length) {
          const row = todo[cursor++];
          const ledKey = `${spec.slug}:${row.rank}:${row.name}`;
          const res = sources.get(row.name);
          if (!res || res.error) {
            const why = res?.error || 'no source resolved';
            if (row.status === 'packed') {
              console.log(`  KEEP ${row.name.padEnd(36)} source unavailable; existing verified pack retained`);
              continue;
            }
            row.status = 'installable-not-packed';
            row.pack = null;
            row.reason = `Named source failure: ${why.slice(0, 600)}`;
            row.evidence = { ...(row.evidence || {}), buildFailure: why.slice(0, 1200) };
            ledger.entries[ledKey] = { ok: false, name: row.name, rank: row.rank, error: why.slice(0, 1200) };
            saveLedger(ledger);
            console.log(`  SOURCE FAIL ${row.name.padEnd(36)} ${why.slice(0, 200)}`);
            continue;
          }
          const led = ledger.entries[ledKey];
          const needsRepair = args.repairObjects && led?.ok && (led.objectCount === 0 || (led.objectCount === undefined && row.pack?.objectCount === 0));
          if (!needsRepair && led?.ok && fs.existsSync(path.join(WT, led.packPath))) {
            const info = readJson(path.join(WT, path.dirname(led.packPath), 'pack.json'));
            if (sha256(fs.readFileSync(path.join(WT, led.packPath))) !== info.sha256)
              throw new Error(`existing pack changed on disk for ${row.name}`);
            row.status = 'packed';
            row.pack = { path: info.path, bytes: info.bytes, sha256: info.sha256, version: info.version,
              flagsHash: info.flagsHash, verified: true, fqbn: spec.fqbn, coreVersion: info.coreVersion,
              sourceSha256: info.sourceSha256, objectCount: info.objectCount,
              canaryHeader: info.canaryHeader, canaryOk: info.canaryOk };
            row.reason = info.note ||
              `Real GCC-built library pack (${info.objectCount} canary objects) offline-verified with ${spec.fqbn} core flagsHash.`;
            console.log(`  REUSE ${row.name.padEnd(36)} ${info.sha256.slice(0, 12)}`);
            continue;
          }
          const primaryVersion = pinned.get(row.name) || row.evidence?.version || res.src.version || null;
          const versions = candidateVersions(row.name, primaryVersion);
          let packed = false;
          let lastFailure = null;
          let lastFailureDetail = null;
          for (let vi = 0; vi < versions.length && !packed; vi++) {
            let src = res.src;
            if (vi > 0) {
              try {
                src = await resolveSource(row, versions[vi]);
              } catch (e) {
                lastFailureDetail = e.message;
                lastFailure = `Named source failure: ${e.message.slice(0, 600)}`;
                continue;
              }
            }
            try {
              const canary = await canaryCompile(spec, src);
              if (!canary.ok) {
                const first = (canary.firstError || canary.error || 'no header canary compiled').slice(0, 600);
                lastFailureDetail = first;
                lastFailure = `Named build failure: no canary header compiled for ${spec.fqbn} with the board's real flags (headers tried: ${(canary.candidates || []).join(', ')}): ${first}`;
                continue;
              }
              // Zero objects for a library that HAS compilable sources means the
              // canary compiled a different library providing the same header
              // (e.g. core WiFi for WiFiNINA's WiFi.h): shipping that pack would
              // link-fail in the browser. Fail honestly instead (§5.1).
              const srcRoot = fs.existsSync(path.join(src.dir, 'src')) ? path.join(src.dir, 'src') : src.dir;
              const hasSources = walk(srcRoot, /\.(cpp|cxx|cc|c|S|s)$/i).length > 0;
              if (hasSources && collectObjects(canary.buildDir, src).objects.length === 0) {
                const why = `canary header '${canary.header}' compiled a different library (header collision); no objects for ${row.name} were produced for ${spec.fqbn}`;
                lastFailureDetail = why;
                lastFailure = `Named build failure: ${why}`;
                continue;
              }
              const built = buildPack({ spec, row, src, canary, ledger, index });
              row.status = 'packed';
              row.pack = {
                path: built.path, bytes: built.bytes, sha256: built.sha256, version: built.version,
                flagsHash: built.flagsHash, verified: true, fqbn: spec.fqbn, coreVersion: built.coreVersion,
                sourceSha256: built.sourceSha256, objectCount: built.objectCount,
                canaryHeader: built.canaryHeader, canaryOk: built.canaryOk,
              };
              row.reason = built.objectCount
                ? `Real GCC-built library pack from ${src.kind} ${src.name}@${built.version}: ${built.objectCount} canary objects, headers verbatim, offline-verified with ${spec.fqbn} core flagsHash.`
                : `Real header-only library pack from ${src.kind} ${src.name}@${built.version}: arduino-cli canary compiled successfully for ${spec.fqbn} but produced no objects (header-only library); headers verbatim, offline-verified with ${spec.fqbn} core flagsHash; no link/L2 claim.`;
              row.evidence = { ...(row.evidence || {}), sourceSha256: built.sourceSha256, sourceKind: src.kind, sourcePath: src.dir, installedBy: 'arduino-cli', canaryOk: built.canaryOk, objectCount: built.objectCount };
              ledger.entries[ledKey] = { ok: true, name: row.name, rank: row.rank, version: built.version,
                packPath: built.path, bytes: built.bytes, sha256: built.sha256, flagsHash: built.flagsHash,
                sourceSha256: built.sourceSha256, note: built.note };
              saveLedger(ledger);
              console.log(`  PACK ${row.name.padEnd(36)} v${built.version} obj=${built.objectCount} bytes=${built.bytes} ${built.sha256.slice(0, 12)}`);
              packed = true;
            } catch (e) {
              lastFailureDetail = e.message;
              lastFailure = `Named build failure: ${e.message.slice(0, 600)}`;
            } finally {
              // Canary build trees are scratch only (~12 MB each); packs are in dist/.
              fs.rmSync(path.join(BUILDS, spec.variant, slugOf(row.name)), { recursive: true, force: true });
            }
          }
          if (!packed) {
            const why = lastFailureDetail || lastFailure || 'no source resolved';
            row.status = 'installable-not-packed';
            row.pack = null;
            row.reason = lastFailure || `Named build failure: ${why.slice(0, 600)}`;
            row.evidence = { ...(row.evidence || {}), buildFailure: why.slice(0, 1200) };
            ledger.entries[ledKey] = { ok: false, name: row.name, rank: row.rank, error: why.slice(0, 1200) };
            saveLedger(ledger);
            console.log(`  FAIL ${row.name.padEnd(36)} ${why.slice(0, 220)}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(args.concurrency, todo.length || 1) }, worker));
    }

    const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
    const packed = [], failures = [];
    let totalBytes = 0;
    for (const row of manifest.rows) {
      counts[row.status]++;
      if (row.status === 'packed' && row.pack) {
        totalBytes += row.pack.bytes;
        packed.push({ rank: row.rank, name: row.name, version: row.pack.version, bytes: row.pack.bytes,
          sha256: row.pack.sha256, flagsHash: row.pack.flagsHash, sourceSha256: row.pack.sourceSha256 || null,
          path: row.pack.path, objectCount: row.pack.objectCount ?? null, canaryOk: row.pack.canaryOk ?? null });
      } else if (row.status === 'installable-not-packed') {
        failures.push({ rank: row.rank, name: row.name, reason: row.reason });
      }
    }
    manifest.counts = counts;
    manifest.note = `${manifest.note || ''} pack100-renesas: ${counts.packed} packed rows from real offline-verified packs; no browser run, no L2, no ready claim.`;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
    const report = {
      schema: 1, fqbn: spec.fqbn, slug: spec.slug, generatedAt: new Date().toISOString(),
      banner: 'FILESystem/ABI EVIDENCE ONLY — no browser run, no serial trace, no L2, no ready claim',
      coreFlagsHash: index?.flagsHash ?? null, corePack: core?.repoPath ?? null,
      noCorePackReason: index ? null : RISCV_BLOCKER,
      counts, rowCount: manifest.rows.length, packedRows: packed, failures,
      totalPackedBytes: totalBytes,
      cliVersion,
    };
    fs.mkdirSync(EVALDIR, { recursive: true });
    fs.writeFileSync(path.join(EVALDIR, `${spec.slug}.json`), JSON.stringify(report, null, 2) + '\n');
    console.log(`[${spec.slug}] packed=${counts.packed} installable=${counts['installable-not-packed']} n/a=${counts['not-applicable-to-family']} bytes=${totalBytes}`);
  }
  saveLedger(ledger);
}
await main();
