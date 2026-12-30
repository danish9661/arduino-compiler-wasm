#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// pack100 ESP32 lane — install pinned libraries with arduino-cli into worktree
// scratch, compile real canaries for each board, and publish verified library packs.
//
// Hard rules: never edit upstream library/core source; inherit the core pack's
// flagsHash by reusing its exact abiFlags/defines; serialize with the canonical
// pack-format.mjs; verify every pack before writing it. No fabricated hashes.
//
// Modes:
//   --install                 install every pinned LM library into scratch/libraries
//   --build --slug <slug> [--shard i/n]   compile + publish packs for one board

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MAIN_ROOT = `${HOME_DIR}/Pictures/wasm-compiler`;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const OBJCOPY = '/usr/bin/llvm-objcopy';
const USER_DIR = path.join(ROOT, 'scratch');
const LIB_DIR = path.join(USER_DIR, 'libraries');
const LEDGER_DIR = path.join(USER_DIR, 'ledger');
const CORE_ROOT = `${HOME_DIR}/.arduino15/packages/esp32/hardware/esp32/3.3.10`;
const S31_CORE_ROOT = '/tmp/opencode/a15/packages/esp32/hardware/esp32/4.0.0';
const S31_CLI_CONFIG = '/tmp/opencode/a15/arduino-cli.yaml';
const SLUGS = ['esp32-esp32-esp32', 'esp32-esp32-esp32s3', 'esp32-esp32-esp32c3', 'esp32-esp32-esp32c6', 'esp32-esp32-esp32h2', 'esp32-esp32-esp32p4', 'esp32-esp32-esp32c5', 'esp32-esp32-esp32s31'];
function coreRootFor(slug) { return slug === 'esp32-esp32-esp32s31' ? S31_CORE_ROOT : CORE_ROOT; }
function cliFor(slug) { return slug === 'esp32-esp32-esp32s31' ? ['--config-file', S31_CLI_CONFIG] : []; }
// Core-bundled library dependency closure per board/library. Only the classic
// Bluedroid BLE build compiles Preferences (NVS persistence in BLE2902.cpp);
// the NimBLE boards do not, so they carry no extra dependency.
// Exact-name Library Manager release fallback for API drift. Source stays
// byte-for-byte unmodified; only the pinned release changes.
const FALLBACK_VERSIONS = { Blynk: ['0.6.1'] };
const BUNDLED_DEPS = {
  'esp32-esp32-esp32': { BLE: ['Preferences'], WiFi: ['Network'] },
  'esp32-esp32-esp32s3': { WiFi: ['Network'] },
  'esp32-esp32-esp32c3': { WiFi: ['Network'] },
  'esp32-esp32-esp32c6': { WiFi: ['Network'] },
  'esp32-esp32-esp32h2': {},
  'esp32-esp32-esp32p4': {},
  'esp32-esp32-esp32c5': {},
  'esp32-esp32-esp32s31': {},
};
const CLICK_ENV = { ...process.env, ARDUINO_DIRECTORIES_USER: USER_DIR };

const pf = await import(pathToFileURL(path.join(MAIN_ROOT, 'packs/pack-format.mjs')).href);
const { PACK_SCHEMA, sha256, canonicalJSON, planBytes, serializePack, fileHashes, verifyPackBuffer, deserializePack, flagsHash: flagsHashOf } = pf;

function args() {
  const o = { mode: null, slug: null, shard: null, total: 1, only: null, limit: 0 };
  for (let i = 0; i < process.argv.length - 2; i++) {
    const a = process.argv[i + 2];
    if (a === '--install') o.mode = 'install';
    else if (a === '--build') o.mode = 'build';
    else if (a === '--finalize') o.mode = 'finalize';
    else if (a === '--slug') o.slug = process.argv[++i + 2];
    else if (a === '--shard') {
      const m = /^(\d+)\/(\d+)$/.exec(process.argv[++i + 2] || '');
      if (!m) throw new Error('--shard expects i/n');
      o.shard = Number(m[1]); o.total = Number(m[2]);
    } else if (a === '--only') o.only = process.argv[++i + 2];
    else if (a === '--limit') o.limit = Number(process.argv[++i + 2]);
    else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}
const opts = args();
if (!opts.mode || ((opts.mode === 'build' || opts.mode === 'finalize') && !SLUGS.includes(opts.slug))) throw new Error('mode --install, --build/--finalize --slug <one of ' + SLUGS.join(', ') + '>');
fs.mkdirSync(LEDGER_DIR, { recursive: true });

function manifest(slug) {
  return JSON.parse(fs.readFileSync(path.join(MAIN_ROOT, 'data/fqbns', slug, 'libraries.json'), 'utf8'));
}
function readJSON(p, fallback) {
  if (!fs.existsSync(p)) return fallback;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}
function writeJSON(p, value) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n');
}
function tail(r, n = 3) {
  return String(r.stderr || r.stdout || '').split('\n').filter(Boolean).slice(-n).join(' | ');
}
function properties(dir) {
  const props = {};
  const p = path.join(dir, 'library.properties');
  if (fs.existsSync(p)) for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const j = line.indexOf('=');
    if (j > 0) props[line.slice(0, j).trim()] = line.slice(j + 1).trim();
  }
  return props;
}
function allFiles(dir, prefix, out = {}) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) allFiles(p, `${prefix}/${e.name}`, out);
    else if (e.isFile()) out[`${prefix}/${e.name}`] = fs.readFileSync(p);
  }
  return out;
}
function installedLibraries() {
  const r = spawnSync(CLI, ['lib', 'list', '--format', 'json'], { encoding: 'utf8', env: CLICK_ENV, timeout: 120000 });
  if (r.status !== 0) throw new Error('arduino-cli lib list failed: ' + tail(r));
  const j = JSON.parse(r.stdout.replace(/^[^{]*/, ''));
  return new Map((j.installed_libraries || []).map((l) => [l.library.name, l.library]));
}

// Install one exact Library Manager release into this worktree's scratch when
// the installed directory is missing or holds a different version. Never
// relabels stale bytes as another release.
function ensureInstalledVersion(name, version) {
  const cur = installedLibraries().get(name);
  if (cur && cur.install_dir && fs.existsSync(cur.install_dir)) {
    const pv = properties(cur.install_dir).version || cur.version;
    if (String(pv) === String(version)) return { dir: cur.install_dir, version: String(pv) };
  }
  const r = spawnSync(CLI, ['lib', 'install', `${name}@${version}`], { encoding: 'utf8', env: CLICK_ENV, timeout: 600000 });
  if (r.status !== 0) return { error: `arduino-cli lib install ${name}@${version} failed: ${tail(r)}` };
  const lib = installedLibraries().get(name);
  if (!lib || !lib.install_dir || !fs.existsSync(lib.install_dir)) {
    return { error: `install ${name}@${version} reported success but no install dir in arduino-cli lib list` };
  }
  const pv = properties(lib.install_dir).version || lib.version || version;
  if (String(pv) !== String(version)) {
    return { error: `requested ${name}@${version} but installed source reports version ${pv}` };
  }
  return { dir: lib.install_dir, version: String(pv) };
}

// ---------- phase 1: pinned installs into worktree scratch -------------------
if (opts.mode === 'install') {
  const byName = new Map();
  for (const slug of SLUGS) {
    for (const r of manifest(slug).rows) if (r.status === 'installable-not-packed') {
      const prev = byName.get(r.name);
      if (!prev || (!prev.evidence?.version && r.evidence?.version)) byName.set(r.name, r);
    }
  }
  const rows = [...byName.values()];
  const ledger = readJSON(path.join(LEDGER_DIR, 'install.json'), { schema: 1, entries: {} });
  for (const row of rows) {
    const name = row.name;
    if (ledger.entries[name]?.status === 'installed' || ledger.entries[name]?.status === 'core') continue;
    if (row.evidence?.source === 'installed-core') {
      ledger.entries[name] = { status: 'core', reason: 'unmodified bundled ESP32 core library; resolved per board from its core root at build time' };
      writeJSON(path.join(LEDGER_DIR, 'install.json'), ledger);
      console.log(`${name.padEnd(40)} core (bundled)`);
      continue;
    }
    const version = row.evidence?.version;
    if (!version) {
      ledger.entries[name] = { status: 'failed', reason: 'no pinned version recorded in the canonical ESP32 manifest' };
      writeJSON(path.join(LEDGER_DIR, 'install.json'), ledger);
      continue;
    }
    const r = spawnSync(CLI, ['lib', 'install', `${name}@${version}`], { encoding: 'utf8', env: CLICK_ENV, timeout: 600000 });
    if (r.status !== 0) {
      ledger.entries[name] = { status: 'failed', reason: `arduino-cli lib install ${name}@${version} failed: ${tail(r)}`, version };
      writeJSON(path.join(LEDGER_DIR, 'install.json'), ledger);
      console.log(`${name.padEnd(40)} FAILED ${ledger.entries[name].reason}`);
      continue;
    }
    const lib = installedLibraries().get(name);
    const dir = lib?.install_dir;
    if (!dir || !fs.existsSync(dir)) {
      ledger.entries[name] = { status: 'failed', reason: `install ${name}@${version} reported success but no install dir in arduino-cli lib list`, version };
    } else {
      const v = properties(dir).version || lib.version || version;
      ledger.entries[name] = { status: 'installed', version: v, pinned: version, dir, reason: `arduino-cli lib install ${name}@${version}` };
    }
    writeJSON(path.join(LEDGER_DIR, 'install.json'), ledger);
    console.log(`${name.padEnd(40)} ${ledger.entries[name].status} ${ledger.entries[name].version || ''}`);
  }
  process.exit(0);
}

// ---------- finalizer: canonical manifest + eval report ----------------------
// Reads the rebuilt manifest (or a skelton manifest for a new board) plus every
// resumable shard ledger for the slug, re-opens and re-verifies each packed
// row's real pack file, writes data/fqbns/<slug>/libraries.json and
// eval/pack100/<slug>.json, and updates the board's registry counts. Never
// edits pack bytes or invents hashes; a missing ledger result stays a named
// installable-not-packed failure.
if (opts.mode === 'finalize') {
  const slug = opts.slug;
  const mf = manifest(slug);
  const flagsHash = mf.coreFlagsHash;
  const ledgers = fs.readdirSync(LEDGER_DIR)
    .filter((f) => (f.startsWith(`${slug}.shard`) || f.startsWith(`${slug}.smoke`)) && f.endsWith('.json'))
    .sort();
  const ledgerByName = {};
  for (const f of ledgers) {
    const j = readJSON(path.join(LEDGER_DIR, f), { entries: {} });
    for (const [name, e] of Object.entries(j.entries || {})) {
      if (!ledgerByName[name] || e.status === 'packed' || ledgerByName[name].status !== 'packed') {
        if (ledgerByName[name]?.status === 'packed' && e.status !== 'packed') continue;
        ledgerByName[name] = e;
      }
    }
  }
  const rows = [];
  for (const original of mf.rows) {
    const row = { ...original };
    if (row.status === 'not-applicable-to-family') {
      row.pack = null;
      rows.push(row);
      continue;
    }
    if (row.status === 'packed' && row.pack) {
      // Already-collected family manifest (old ESP32 boards): keep the row,
      // but verify the referenced pack still exists.
      const abs = path.resolve(ROOT, row.pack.repoPath || row.pack.path);
      if (!fs.existsSync(abs)) throw new Error(`${slug}/${row.name}: packed row references missing file ${abs}`);
      rows.push(row);
      continue;
    }
    const e = ledgerByName[row.name];
    const expectedVersion = row.evidence?.version || null;
    if (!e || e.status !== 'packed') {
      const reason = e?.reason || row.reason
        || `installed ${row.name}@${expectedVersion ?? 'unknown'} but no canary result was recorded for ${mf.fqbn}`;
      row.status = 'installable-not-packed';
      row.pack = null;
      row.reason = reason;
      rows.push(row);
      continue;
    }
    const repoPath = e.repoPath;
    const abs = path.resolve(ROOT, repoPath);
    if (!fs.existsSync(abs)) throw new Error(`${slug}/${row.name}: ledger pack missing at ${abs}`);
    const buf = fs.readFileSync(abs);
    if (buf.length !== e.bytes) throw new Error(`${slug}/${row.name}: pack bytes drift`);
    if (sha256(buf) !== e.sha256) throw new Error(`${slug}/${row.name}: pack sha256 drift`);
    const v = verifyPackBuffer(buf, { expectedFlagsHash: flagsHash });
    if (!v.ok) throw new Error(`${slug}/${row.name}: pack verification failed: ${v.errors.join('; ')}`);
    const d = deserializePack(buf);
    const version = d.meta.version;
    if (d.meta.name !== row.name || d.meta.fqbn !== mf.fqbn || d.meta.flagsHash !== flagsHash)
      throw new Error(`${slug}/${row.name}: embedded pack identity mismatch`);
    const sourceFiles = {};
    for (const k of Object.keys(d.files).filter((k) => k.startsWith(`include/${row.name}/`)).sort()) {
      sourceFiles[k] = sha256(d.files[k]);
    }
    const sourceSha256 = sha256(canonicalJSON(sourceFiles));
    if (sourceSha256 !== e.sourceSha256)
      throw new Error(`${slug}/${row.name}: sourceSha256 mismatch (${sourceSha256} vs ${e.sourceSha256})`);
    const objects = Object.keys(d.files).filter((k) => k.startsWith('obj/') && k.endsWith('.o')).length;
    row.status = 'packed';
    row.pack = {
      path: repoPath,
      repoPath,
      sha256: e.sha256,
      bytes: e.bytes,
      version,
      flagsHash,
      verified: true,
      fqbn: mf.fqbn,
      coreVersion: mf.coreVersion,
      sourceSha256,
      sourceFiles,
      objects: e.objects ?? objects,
      header: e.header,
    };
    row.reason = e.reason || `real arduino-cli GCC canary pack built from unmodified ${row.name}@${version} for ${mf.fqbn}`;
    rows.push(row);
  }
  const statuses = ['packed', 'installable-not-packed', 'not-applicable-to-family'];
  const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  for (const r of rows) counts[r.status]++;
  const extensions = mf.extensions ?? [];
  const extensionCounts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  for (const r of extensions) extensionCounts[r.status]++;
  const outManifest = {
    ...mf,
    schema: 1,
    fqbn: mf.fqbn,
    family: 'esp32',
    board: mf.board,
    count: 100,
    generatedAt: new Date().toISOString(),
    source: 'read-only main data/fqbns/<slug>/libraries.json (canonical names/order and pinned versions) + real verified packs built in this worktree',
    canonicalManifest: 'data/top-100-libraries.json',
    fqbnRegistry: 'data/fqbns.json',
    coreVersion: mf.coreVersion,
    coreFlagsHash: flagsHash,
    statuses,
    counts,
    note: 'Evaluation manifest only. packed rows were re-read and verified from real files in this worktree. No runtime/browser/L2/ready claim.',
    rows,
    extensions,
    extensionCount: extensions.length,
    extensionCounts,
  };
  writeJSON(path.join(ROOT, 'data/fqbns', slug, 'libraries.json'), outManifest);

  const reportRows = rows.map((row) => {
    if (row.status === 'packed' && row.pack) {
      return { rank: row.rank, name: row.name, status: 'packed', reason: row.reason,
        version: row.pack.version, bytes: row.pack.bytes, sha256: row.pack.sha256,
        flagsHash: row.pack.flagsHash, sourceSha256: row.pack.sourceSha256, repoPath: row.pack.repoPath };
    }
    return { rank: row.rank, name: row.name, status: row.status, reason: row.reason,
      version: null, bytes: null, sha256: null, flagsHash: null, sourceSha256: null, repoPath: null };
  });
  const packedBytes = reportRows.filter((r) => r.status === 'packed').reduce((a, r) => a + r.bytes, 0);
  const report = {
    schema: 1, slug, fqbn: mf.fqbn, coreFlagsHash: flagsHash,
    note: 'Evaluation only. Every hash/byte count below is recomputed from a real pack file; no fabricated hashes; no L2/ready claim.',
    counts, packedBytes, rows: reportRows,
    failures: reportRows.filter((r) => r.status === 'installable-not-packed')
      .map((r) => ({ rank: r.rank, name: r.name, reason: r.reason })),
  };
  writeJSON(path.join(ROOT, 'eval/pack100', `${slug}.json`), report);

  // Update this board's per-board counters in the registry (aggregate totals
  // are recomputed separately after all lanes finish).
  const regPath = path.join(MAIN_ROOT, 'data/fqbns.json');
  if (fs.existsSync(regPath)) {
    const reg = readJSON(regPath, null);
    const board = reg?.fqbns?.find((b) => b.slug === slug);
    if (board) {
      board.libraryManifestCounts = counts;
      board.libraryManifestExtensionCounts = extensionCounts;
      board.libraryManifestTotalRows = rows.length + extensions.length;
      writeJSON(regPath, reg);
    }
  }
  console.log(`${slug}: finalized rows=${rows.length} packed=${counts.packed} not-packed=${counts['installable-not-packed']} na=${counts['not-applicable-to-family']} ext=${extensions.length} bytes=${packedBytes} ledgers=${ledgers.length}`);
  process.exit(0);
}

// ---------- phase 2: real canary builds + packs ------------------------------
const slug = opts.slug;
const mf = manifest(slug);
const flagsHash = mf.coreFlagsHash;
const coreDir = path.join(MAIN_ROOT, `dist/packs/cores/esp32/${mf.coreVersion}`, slug, flagsHash.slice(0, 12));
const corePack = path.join(coreDir, 'pack.tar.br');
if (!fs.existsSync(corePack)) throw new Error(`core pack missing: ${corePack}`);
const core = deserializePack(fs.readFileSync(corePack));
if (core.meta.flagsHash !== flagsHash || flagsHashOf({ flags: core.plan.abiFlags || [], defines: core.plan.defines || [] }) !== flagsHash)
  throw new Error('core pack flagsHash collision for ' + slug);
const cliVersion = spawnSync(CLI, ['version'], { encoding: 'utf8' }).stdout.split('\n')[0];
const installLedger = readJSON(path.join(LEDGER_DIR, 'install.json'), { entries: {} }).entries;
const shardName = opts.only ? `${slug}.smoke` : `${slug}.shard${opts.shard}-of-${opts.total}`;
const shardLedgerPath = path.join(LEDGER_DIR, `${shardName}.json`);
const shardLedger = readJSON(shardLedgerPath, { schema: 1, fqbn: mf.fqbn, flagsHash, entries: {} });
shardLedger.fqbn = mf.fqbn; shardLedger.flagsHash = flagsHash;

const rows = mf.rows.filter((r) => r.status === 'installable-not-packed'
  && (!opts.only || r.name === opts.only)
  && (opts.shard === null || ((rowsIndex(r) % opts.total) === opts.shard)));
function rowsIndex(r) { return mf.rows.indexOf(r); }

let n = 0;
for (const row of rows) {
  if (opts.limit && n >= opts.limit) break;
  const name = row.name;
  // Resumable: a prior crash must not re-run or lose already-verified rows.
  if (shardLedger.entries[name] && (shardLedger.entries[name].status === 'packed'
      || shardLedger.entries[name].status === 'installable-not-packed')) continue;
  const libSlug = name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const inst = row.evidence?.source === 'installed-core' ? null : installLedger[name];
  const fail = (reason, extra = {}) => {
    shardLedger.entries[name] = { status: 'installable-not-packed', reason, ...extra };
    writeJSON(shardLedgerPath, shardLedger);
    console.log(`${name.padEnd(40)} FAIL ${reason.slice(0, 160)}`);
    n++;
  };
  const shared = process.env.PACK100_SHARED_BUILD === '1';
  const canaryDir = path.join(USER_DIR, 'canary', slug, shared ? 'canary' : libSlug);
  const workDir = path.join(USER_DIR, 'build', slug, shared ? 'canary' : libSlug);
  const versionCandidates = [];
  if (row.evidence?.source === 'installed-core') {
    const coreDir = path.join(coreRootFor(slug), 'libraries', name);
    if (!fs.existsSync(coreDir)) { fail(`bundled ESP32 core library ${name} not found at ${coreDir} for ${mf.fqbn}`, { version: null }); continue; }
    versionCandidates.push({ dir: coreDir, version: mf.coreVersion });
  } else {
    if (!inst || inst.status === 'failed') {
      fail(`pinned library could not be installed into worktree scratch: ${inst?.reason || 'no install ledger entry'}`, { version: inst?.version ?? null });
      continue;
    }
    const primary = inst.version || inst.pinned || row.evidence?.version || null;
    for (const v of [primary, ...(FALLBACK_VERSIONS[name] || [])]) {
      if (v && !versionCandidates.some((c) => c.version === String(v))) versionCandidates.push({ version: String(v) });
    }
  }
  let dir = null, version = null, props = {}, sourceDir = null, headerCandidates = [];
  let built = null, lastError = '';
  for (const cand of versionCandidates) {
    if (cand.dir) {
      dir = cand.dir; version = cand.version;
    } else {
      const got = ensureInstalledVersion(name, cand.version);
      if (got.error) { lastError = got.error; continue; }
      dir = got.dir; version = got.version;
    }
    props = properties(dir);
    sourceDir = fs.existsSync(path.join(dir, 'src')) ? path.join(dir, 'src') : dir;
    const lib = installedLibraries().get(name);
    headerCandidates = [...new Set([
      ...(row.evidence?.header ? [row.evidence.header] : []),
      ...(lib?.provides_includes || []).filter((h) => /\.h(pp|xx)?$/i.test(h)),
      ...fs.readdirSync(sourceDir, { withFileTypes: true }).filter((e) => e.isFile() && /\.h(pp|xx)?$/i.test(e.name)).map((e) => e.name),
      `${name.replace(/[^A-Za-z0-9]/g, '')}.h`,
    ])].slice(0, 8);
    if (!headerCandidates.length) { lastError = `no C/C++ header found in ${sourceDir}; no canary possible`; continue; }
    if (!shared) {
      fs.rmSync(canaryDir, { recursive: true, force: true });
      fs.rmSync(workDir, { recursive: true, force: true });
    }
    fs.mkdirSync(canaryDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    // Shared builds reuse the board core but must not reuse another version's
    // library objects.
    fs.rmSync(path.join(workDir, 'libraries', path.basename(dir)), { recursive: true, force: true });
    for (let hi = 0; hi < headerCandidates.length; hi++) {
      const header = headerCandidates[hi];
      const sketch = path.join(canaryDir, `${shared ? 'canary' : libSlug}.ino`);
      fs.writeFileSync(sketch, `#include <${header}>\nvoid setup() {}\nvoid loop() {}\n`);
      const r = spawnSync(CLI, [...cliFor(slug), 'compile', '-b', mf.fqbn, sketch, '--build-path', workDir, '--warnings', 'none',
        ...(process.env.PACK100_JOBS ? ['-j', process.env.PACK100_JOBS] : [])],
        { encoding: 'utf8', env: CLICK_ENV, timeout: 420000 });
      if (r.status === 0) { built = { header, sketch, workDir }; break; }
      lastError = tail(r, 4);
      if (!shared) {
        fs.rmSync(workDir, { recursive: true, force: true });
        fs.mkdirSync(workDir, { recursive: true });
      }
    }
    if (built) break;
    if (!shared) fs.rmSync(canaryDir, { recursive: true, force: true });
  }
  if (!built) {
    fail(`installed ${name}@${version} but no canary header compiled for ${mf.fqbn} (${headerCandidates.join(', ')}): ${lastError.slice(0, 400)}`, { version, headers: headerCandidates });
    continue;
  }

  // Copy library source verbatim; collect only this library's real GCC objects.
  // Some bundled core libraries depend on another bundled core library that the
  // browser does not load on its own (the official BLE library needs
  // Preferences for NVS descriptor persistence on classic ESP32). Bundle that
  // dependency's unmodified sources and real canary objects into the same pack.
  const bundledDeps = BUNDLED_DEPS[slug]?.[name] ?? [];
  const files = allFiles(sourceDir, `include/${name}`);
  for (const dep of bundledDeps) {
    const depDir = path.join(coreRootFor(slug), 'libraries', dep);
    if (!fs.existsSync(depDir)) throw new Error(`[${name}] bundled dependency ${dep} missing at ${depDir}`);
    const depSrc = fs.existsSync(path.join(depDir, 'src')) ? path.join(depDir, 'src') : depDir;
    Object.assign(files, allFiles(depSrc, `include/${dep}`));
    if (fs.existsSync(path.join(depDir, 'library.properties'))) {
      files[`include/${dep}/library.properties`] = fs.readFileSync(path.join(depDir, 'library.properties'));
    }
  }
  if (fs.existsSync(path.join(dir, 'library.properties'))) files['library.properties'] = fs.readFileSync(path.join(dir, 'library.properties'));
  const srcKeys = Object.keys(files).filter((k) => k.startsWith('include/')).sort();
  const sourceHashes = Object.fromEntries(srcKeys.map((k) => [k, sha256(files[k])]));
  const sourceSha256 = sha256(canonicalJSON(sourceHashes));
  const objRootGuess = path.join(built.workDir, 'libraries', path.basename(dir));
  let objRoot = fs.existsSync(objRootGuess) ? objRootGuess : null;
  if (!objRoot) {
    const root = path.join(built.workDir, 'libraries');
    if (fs.existsSync(root)) {
      const key = libSlug.replaceAll('_', '').toLowerCase();
      const hit = fs.readdirSync(root).find((d) => d.replace(/[^A-Za-z0-9]/g, '').toLowerCase() === key);
      if (hit) objRoot = path.join(root, hit);
    }
  }
  const objects = [];
  const collectObjects = (root, objPrefix) => {
    if (!root || !fs.existsSync(root)) return 0;
    let count = 0;
    const collect = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) collect(p);
        else if (e.isFile() && e.name.endsWith('.o')) {
          const stripped = path.join(USER_DIR, 'build', slug, libSlug + '.stripped.o');
          const s = spawnSync(OBJCOPY, ['--strip-debug', p, stripped], { encoding: 'utf8', timeout: 120000 });
          if (s.status !== 0) throw new Error(`[${name}] llvm-objcopy --strip-debug failed for ${p}: ${tail(s)}`);
          const rel = path.relative(root, p).replaceAll(path.sep, '/');
          const dst = `obj/${objPrefix}/${rel}`;
          files[dst] = fs.readFileSync(stripped);
          objects.push(dst);
          count++;
        }
      }
    };
    collect(root);
    return count;
  };
  collectObjects(objRoot, libSlug);
  for (const dep of bundledDeps) {
    const depRoot = path.join(built.workDir, 'libraries', dep);
    const depSlug = dep.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const count = collectObjects(depRoot, depSlug);
    if (!count) throw new Error(`[${name}] bundled dependency ${dep} produced no canary objects for ${mf.fqbn}`);
  }
  files['canary.json'] = JSON.stringify({
    schema: 1, fqbn: mf.fqbn, slug, header: built.header,
    sketch: path.relative(ROOT, built.sketch), gccBuildExit: 0, objectCount: objects.length,
    sourceSha256, sourceFiles: sourceHashes, objects,
    ...(bundledDeps.length ? { bundledLibraries: bundledDeps } : {}),
  }, null, 2) + '\n';
  files['NOTICE'] = [
    `Library pack ${name} ${version} for esp32:esp32@${mf.coreVersion} / ${mf.fqbn}.`,
    'Sources/headers copied byte-for-byte from the arduino-cli installed library; no upstream source edit.',
    ...(bundledDeps.length
      ? [`Bundled core libraries (unmodified, same core version): ${bundledDeps.join(', ')}.`]
      : []),
    `Objects: real arduino-cli GCC canary build for ${mf.fqbn}, debug stripped with llvm-objcopy.`,
    `flagsHash inherited unchanged from the ${mf.fqbn} core pack: ${flagsHash}.`,
    '',
  ].join('\n');
  const plan = {
    schema: PACK_SCHEMA, kind: 'lib', family: 'esp32', fqbn: mf.fqbn, coreVersion: mf.coreVersion,
    name, version, flagsHash,
    abiFlags: core.plan.abiFlags, defines: core.plan.defines, abiDefines: core.plan.abiDefines,
    includeDirs: [`include/${name}`, ...bundledDeps.map((d) => `include/${d}`)],
    artifacts: {
      headers: `include/${name}`, objects, canary: 'canary.json',
      ...(bundledDeps.length ? { bundledLibraries: bundledDeps } : {}),
    },
    steps: [
      { id: 'canary', tool: 'clang', argv: ['-c', '{{IN}}', '-o', '{{OUT}}', ...core.plan.abiFlags, '{{DEFINES}}', '{{INCLUDES}}'] },
    ],
    notes: [
      'Unmodified upstream library sources copied byte-for-byte from the arduino-cli install.',
      ...(bundledDeps.length ? [`Dependency closure bundled unmodified from the core: ${bundledDeps.join(', ')}.`] : []),
      `flagsHash inherited from the real ESP32 core pack (${flagsHash}); no hand-added ABI flags.`,
      'Link recipe and ABI flags come from the core pack plan; objects are appended before obj/core.a.',
    ],
  };
  const meta = {
    schema: PACK_SCHEMA, kind: 'lib', name, version, family: 'esp32', fqbn: mf.fqbn,
    coreVersion: mf.coreVersion, flagsHash, arduinoCliVersion: cliVersion,
    builtAt: new Date(0).toISOString(), libraryProperties: props, sourceSha256,
    ...(bundledDeps.length ? { bundledLibraries: bundledDeps } : {}),
    files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
  };
  const buf = serializePack({ meta, plan, files });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: flagsHash });
  if (!v.ok) throw new Error(`[${name}] refusing to publish unverified pack: ${v.errors.join('; ')}`);
  const outDir = path.join(ROOT, 'dist/packs/libs/esp32', slug, libSlug, version, flagsHash.slice(0, 12));
  fs.mkdirSync(outDir, { recursive: true });
  const packPath = path.join(outDir, 'pack.tar.br');
  fs.writeFileSync(packPath, buf);
  shardLedger.entries[name] = {
    status: 'packed', version, flagsHash, header: built.header, objects: objects.length,
    reason: `real arduino-cli GCC canary pack built from unmodified ${name}@${version} for ${mf.fqbn}`,
    repoPath: path.relative(ROOT, packPath), packPath, bytes: buf.length, sha256: sha256(buf), sourceSha256,
  };
  writeJSON(shardLedgerPath, shardLedger);
  console.log(`${name.padEnd(40)} PACKED ${version} objects=${objects.length} bytes=${buf.length}`);
  n++;
}
console.log(`${slug} shard ${opts.shard}/${opts.total}: ${n} packs, ${Object.keys(shardLedger.entries).length} rows processed -> ${shardLedgerPath}`);
