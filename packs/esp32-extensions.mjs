#!/usr/bin/env node
// ESP32 extension libraries: NimBLE-Arduino (BLE, and BLE HID through
// NimBLEHIDDevice) and ESP32 HID Keyboard (BLE HID keyboard).
//
// The canonical top-100 list stays exactly 100 rows. These two libraries are a
// family-specific extension: the per-FQBN manifests keep `rows` = the canonical
// 100 and add an `extensions` array after them, so every existing canonical
// invariant and pack test keeps its meaning.
//
// Modes:
//   --prep      append the two rows to the four ESP32 per-FQBN manifests as
//               installable-not-packed, ready for the real pack100 build.
//   --install   install the pinned Library Manager versions into scratch/ and
//               write the install ledger the pack builder reads.
//   --apply     fold the real packs built by packs/build-pack100-esp.mjs into
//               `extensions`; re-open every pack, re-check size/sha256 and the
//               embedded meta/plan before writing. Failed builds stay
//               installable-not-packed with their named reason.
//   --check     offline: verify every extension pack and every manifest count.
//
// No pack is invented. All bytes/sha256 come from the written pack file.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = '/home/danish1075/bin/arduino-cli';
const USER = path.join(ROOT, 'scratch');
const LEDGER = path.join(USER, 'ledger');
const REGISTRY = path.join(ROOT, 'data/fqbns.json');
const FAMILY = path.join(ROOT, 'data/top-100-libraries.esp32.json');
const CANONICAL = path.join(ROOT, 'data/top-100-libraries.json');
const SLUGS = ['esp32-esp32-esp32', 'esp32-esp32-esp32s3', 'esp32-esp32-esp32c3', 'esp32-esp32-esp32c6'];
const STATUSES = ['packed', 'installable-not-packed', 'not-applicable-to-family'];

const LIBS = [
  {
    rank: 101,
    name: 'NimBLE-Arduino',
    version: '2.6.0',
    header: 'NimBLEDevice.h',
    architectures: ['esp32', 'arm-ble'],
    category: 'Communication',
    reason: 'Lightweight BLE stack for ESP32. Also provides BLE HID through NimBLEHIDDevice.h, so a BLE keyboard/mouse sketch needs no separate HID library.',
  },
  {
    rank: 102,
    name: 'ESP32 HID Keyboard',
    version: '1.0.1',
    header: 'BleKeyboard.h',
    architectures: ['esp32'],
    category: 'Communication',
    reason: 'Standalone Bluetooth Low Energy HID keyboard library for ESP32 boards; the HID counterpart the canonical HID row cannot provide because no exact-name standalone HID library exists for this family.',
  },
];

const pf = await import(pathToFileURL(path.join(ROOT, 'packs/pack-format.mjs')).href);
const { sha256, deserializePack, verifyPackBuffer } = pf;

const readJSON = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };
const slugDir = (slug) => path.join(ROOT, 'data/fqbns', slug);
const manifestPath = (slug) => path.join(slugDir(slug), 'libraries.json');
const recount = (rows) => {
  const out = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const row of rows) out[row.status] = (out[row.status] ?? 0) + 1;
  return out;
};
const libByName = new Map(LIBS.map((l) => [l.name, l]));
const isExt = (row) => libByName.has(row.name);

const mode = process.argv[2];
if (!['--prep', '--install', '--apply', '--check'].includes(mode)) {
  throw new Error('mode: --prep | --install | --apply | --check');
}

// ---------- --install ---------------------------------------------------------
if (mode === '--install') {
  fs.mkdirSync(path.join(USER, 'libraries'), { recursive: true });
  fs.mkdirSync(LEDGER, { recursive: true });
  const env = { ...process.env, ARDUINO_DIRECTORIES_USER: USER };
  const ledgerPath = path.join(LEDGER, 'install.json');
  const ledger = fs.existsSync(ledgerPath) ? readJSON(ledgerPath) : { schema: 1, entries: {} };
  for (const lib of LIBS) {
    const r = spawnSync(CLI, ['lib', 'install', `${lib.name}@${lib.version}`], { encoding: 'utf8', env, timeout: 900000 });
    if (r.status !== 0) throw new Error(`install ${lib.name}@${lib.version} failed: ${String(r.stderr || r.stdout).slice(-400)}`);
    const list = spawnSync(CLI, ['lib', 'list', '--format', 'json'], { encoding: 'utf8', env, timeout: 120000 });
    if (list.status !== 0) throw new Error('arduino-cli lib list failed');
    const installed = JSON.parse(list.stdout.replace(/^[^{]*/, '')).installed_libraries
      .map((l) => l.library).find((l) => l.name === lib.name);
    if (!installed?.install_dir || !fs.existsSync(installed.install_dir)) {
      throw new Error(`installed ${lib.name} but no install dir`);
    }
    ledger.entries[lib.name] = {
      status: 'installed',
      version: installed.version || lib.version,
      pinned: lib.version,
      dir: installed.install_dir,
      reason: `arduino-cli lib install ${lib.name}@${lib.version} into worktree scratch`,
    };
    writeJSON(ledgerPath, ledger);
    console.log(`${lib.name.padEnd(28)} installed ${installed.version || lib.version} ${installed.install_dir}`);
  }
  process.exit(0);
}

// ---------- --prep ------------------------------------------------------------
if (mode === '--prep') {
  for (const slug of SLUGS) {
    const file = manifestPath(slug);
    const m = readJSON(file);
    const base = m.rows.slice(0, 100);
    if (base.length !== 100) throw new Error(`${slug}: expected 100 canonical rows, got ${base.length}`);
    const rows = base.filter((r) => !isExt(r));
    for (const lib of LIBS) {
      rows.push({
        rank: rows.length + 1,
        name: lib.name,
        status: 'installable-not-packed',
        pack: null,
        reason: `${lib.reason} Exact-name Library Manager entry '${lib.name}' version ${lib.version} declares architectures [${lib.architectures.join(', ')}]. Pack not built yet, so no sha256 or bytes are claimed.`,
        evidence: {
          source: 'library-manager-index',
          indexName: lib.name,
          version: lib.version,
          architectures: lib.architectures,
          category: lib.category,
        },
        extension: true,
      });
    }
    m.rows = rows;
    m.count = rows.length;
    m.counts = recount(rows);
    delete m.extensions;
    delete m.extensionCount;
    delete m.extensionCounts;
    writeJSON(file, m);
    console.log(`${slug}: ${m.count} rows (100 canonical + ${LIBS.length} extension) -> ${path.relative(ROOT, file)}`);
  }
  process.exit(0);
}

// ---------- shared pack record ------------------------------------------------
function packRecord(slug, row, entry) {
  const file = path.join(ROOT, entry.repoPath);
  if (!fs.existsSync(file)) throw new Error(`${slug}/${row.name}: built pack missing: ${entry.repoPath}`);
  const bytes = fs.statSync(file).size;
  const sha = sha256(fs.readFileSync(file));
  if (bytes !== entry.bytes || sha !== entry.sha256) {
    throw new Error(`${slug}/${row.name}: built pack size/sha changed on disk`);
  }
  const { meta, plan } = deserializePack(fs.readFileSync(file));
  const fqbn = readJSON(manifestPath(slug)).fqbn;
  const v = verifyPackBuffer(fs.readFileSync(file), { expectedFlagsHash: entry.flagsHash });
  if (!v.ok) throw new Error(`${slug}/${row.name}: pack failed verification: ${v.errors.join('; ')}`);
  if (meta.kind !== 'lib' || meta.name !== row.name || meta.version !== entry.version) {
    throw new Error(`${slug}/${row.name}: embedded meta does not match the row`);
  }
  if (meta.fqbn !== fqbn || meta.flagsHash !== entry.flagsHash || plan.flagsHash !== entry.flagsHash) {
    throw new Error(`${slug}/${row.name}: embedded fqbn/flagsHash does not match this board`);
  }
  const sourceFiles = Object.fromEntries(
    Object.entries(meta.files ?? {}).filter(([k]) => k.startsWith('include/')).sort(([a], [b]) => a.localeCompare(b)),
  );
  return {
    path: entry.repoPath,
    repoPath: entry.repoPath,
    sha256: sha,
    bytes,
    version: entry.version,
    flagsHash: entry.flagsHash,
    verified: true,
    fqbn: meta.fqbn,
    coreVersion: meta.coreVersion,
    sourceSha256: meta.sourceSha256,
    sourceFiles,
    objects: entry.objects,
    header: entry.header,
  };
}

// ---------- --apply -----------------------------------------------------------
if (mode === '--apply') {
  const canonical = readJSON(CANONICAL).libraries.map((r) => r.name);
  const family = readJSON(FAMILY);
  const familyExt = [];

  for (const slug of SLUGS) {
    const file = manifestPath(slug);
    const m = readJSON(file);
    const rows = m.rows.slice(0, 100);
    if (rows.map((r) => r.name).join('\0') !== canonical.join('\0')) {
      throw new Error(`${slug}: canonical 100 rows/order changed; refusing to apply extensions`);
    }
    const ledgerPath = path.join(LEDGER, `${slug}.smoke.json`);
    if (!fs.existsSync(ledgerPath)) throw new Error(`${slug}: build ledger missing: ${path.relative(ROOT, ledgerPath)}`);
    const ledger = readJSON(ledgerPath);
    const extras = [];
    for (const lib of LIBS) {
      const row = m.rows.find((r) => r.name === lib.name)
        ?? { rank: 101, name: lib.name, evidence: { source: 'library-manager-index', indexName: lib.name, version: lib.version, architectures: lib.architectures } };
      const entry = ledger.entries?.[lib.name];
      if (!entry || entry.status !== 'packed') {
        extras.push({
          rank: 0,
          name: lib.name,
          status: 'installable-not-packed',
          pack: null,
          reason: `Real pack build did not succeed for ${m.fqbn}: ${entry?.reason ?? 'no build ledger entry'}. No sha256 or bytes are claimed.`,
          evidence: row.evidence,
          extension: true,
        });
        continue;
      }
      extras.push({
        rank: 0,
        name: lib.name,
        status: 'packed',
        pack: packRecord(slug, row, entry),
        reason: entry.reason,
        evidence: row.evidence,
        extension: true,
      });
    }
    extras.sort((a, b) => a.name.localeCompare(b.name));
    extras.forEach((r, i) => { r.rank = 101 + i; });

    m.rows = rows;
    m.count = rows.length;
    m.counts = recount(rows);
    m.extensions = extras;
    m.extensionCount = extras.length;
    m.extensionCounts = recount(extras);
    writeJSON(file, m);
    console.log(`${slug}: 100 canonical + ${extras.length} extensions (${extras.filter((r) => r.status === 'packed').length} packed)`);

    if (slug === SLUGS[0]) familyExt.push(...extras);
  }

  // Family manifest: keep the canonical 100 rows, document the family extension
  // with every board's real pack.
  const byName = new Map();
  for (const slug of SLUGS) {
    const m = readJSON(manifestPath(slug));
    for (const ext of m.extensions ?? []) {
      if (!byName.has(ext.name)) byName.set(ext.name, { rank: ext.rank, name: ext.name, status: ext.status, evidence: ext.evidence, packByFqbn: {} });
      const rec = byName.get(ext.name);
      if (ext.status === 'packed') rec.packByFqbn[m.fqbn] = ext.pack;
      rec.status = ext.status;
    }
  }
  family.extensionCount = byName.size;
  family.extensions = [...byName.values()];
  family.count = family.rows.length;
  writeJSON(FAMILY, family);

  // Registry: canonical counts stay 1400/983; the extension rows are counted
  // separately so older invariants keep their exact meaning.
  const registry = readJSON(REGISTRY);
  registry.totalExtensionRows = 0;
  for (const entry of registry.fqbns ?? []) {
    const slug = entry.slug;
    if (!SLUGS.includes(slug)) continue;
    const m = readJSON(manifestPath(slug));
    entry.libraryManifestExtensionCounts = recount(m.extensions ?? []);
    entry.libraryManifestTotalRows = m.rows.length + (m.extensions?.length ?? 0);
    registry.totalExtensionRows += m.extensions?.length ?? 0;
  }
  writeJSON(REGISTRY, registry);
  console.log(`family: ${family.extensions.length} extensions documented; registry extension rows ${registry.totalExtensionRows}`);
  process.exit(0);
}

// ---------- --check -----------------------------------------------------------
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };
const canonical = readJSON(CANONICAL).libraries.map((r) => r.name);
const registry = readJSON(REGISTRY);
let totalExt = 0;
for (const slug of SLUGS) {
  const m = readJSON(manifestPath(slug));
  check(`${slug}: rows are exactly the canonical 100`, m.rows.length === 100 && m.rows.map((r) => r.name).join('\0') === canonical.join('\0'));
  check(`${slug}: count/counts match canonical rows`, m.count === 100
    && STATUSES.every((s) => m.counts[s] === m.rows.filter((r) => r.status === s).length));
  const exts = m.extensions ?? [];
  check(`${slug}: ${LIBS.length} extension rows`, exts.length === LIBS.length
    && exts.every((r, i) => r.rank === 101 + i && isExt(r) && r.extension === true));
  check(`${slug}: extensionCounts match extension rows`, m.extensionCount === exts.length
    && STATUSES.every((s) => m.extensionCounts[s] === exts.filter((r) => r.status === s).length));
  for (const row of exts.filter((r) => r.status === 'packed')) {
    const file = path.join(ROOT, row.pack.path);
    if (!fs.existsSync(file)) { check(`${slug}/${row.name}: pack exists`, false, row.pack.path); continue; }
    const buf = fs.readFileSync(file);
    check(`${slug}/${row.name}: size/sha256`, buf.length === row.pack.bytes && sha256(buf) === row.pack.sha256,
      `${buf.length} B · ${sha256(buf).slice(0, 12)}…`);
    const { meta } = deserializePack(buf);
    check(`${slug}/${row.name}: embedded meta matches`, meta.name === row.name && meta.fqbn === m.fqbn
      && meta.flagsHash === row.pack.flagsHash && meta.version === row.pack.version);
    const v = verifyPackBuffer(buf, { expectedFlagsHash: row.pack.flagsHash });
    check(`${slug}/${row.name}: verifyPackBuffer`, v.ok, v.errors.join('; '));
  }
  totalExt += exts.length;
  const reg = registry.fqbns.find((e) => e.slug === slug);
  check(`${slug}: registry extension counts`, reg?.libraryManifestExtensionCounts
    && STATUSES.every((s) => (reg.libraryManifestExtensionCounts[s] ?? 0) === exts.filter((r) => r.status === s).length));
}
check('registry totalExtensionRows', registry.totalExtensionRows === totalExt, `${registry.totalExtensionRows} vs ${totalExt}`);
const family = readJSON(FAMILY);
const familyMatchesBoards = (family.extensions ?? []).every((e) => SLUGS.every((slug) => {
  const m = readJSON(manifestPath(slug));
  const row = (m.extensions ?? []).find((r) => r.name === e.name);
  if (!row) return false;
  if (row.status !== 'packed') return e.status !== 'packed' || !e.packByFqbn[m.fqbn];
  return e.packByFqbn?.[m.fqbn]?.sha256 === row.pack?.sha256
    && e.packByFqbn?.[m.fqbn]?.bytes === row.pack?.bytes;
}));
check('family manifest documents the extensions without changing its 100 rows',
  family.count === 100 && family.rows.length === 100 && family.extensionCount === LIBS.length
  && familyMatchesBoards);
console.log(`\n${failures ? `${failures} FAILED` : 'ALL PASS'} — ${totalExt} extension rows across ${SLUGS.length} boards`);
process.exit(failures ? 1 : 0);
