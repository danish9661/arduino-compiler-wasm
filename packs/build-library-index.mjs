#!/usr/bin/env node
// Generate libraries/index.json from the real per-FQBN 100-row manifests.
//
// Every entry is a row that the manifest already marks `packed`. This script
// re-opens the pack file, re-checks its size and sha256, and refuses to write
// an index if any packed row is missing or changed. No pack, name, version or
// hash is invented; `installable-not-packed` and `not-applicable-to-family`
// rows stay in the per-FQBN manifest and are not catalog entries.
//
// Usage:
//   node packs/build-library-index.mjs
//   node packs/build-library-index.mjs --check   # fail if the file is stale
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'libraries/index.json');
const CHECK = process.argv.includes('--check');

const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const core = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/core-libraries.json'), 'utf8'));
const builtin = new Set(core.builtin ?? []);

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const verified = new Map();
function verifyPack(repoPath, wantSha, wantBytes, label) {
  if (verified.has(repoPath)) return verified.get(repoPath);
  const file = path.join(ROOT, repoPath);
  if (!fs.existsSync(file)) throw new Error(`${label}: pack file missing: ${repoPath}`);
  const bytes = fs.statSync(file).size;
  const hash = sha256(file);
  if (bytes !== wantBytes) {
    throw new Error(`${label}: pack size mismatch for ${repoPath}: manifest ${wantBytes}, file ${bytes}`);
  }
  if (hash !== wantSha) {
    throw new Error(`${label}: pack sha256 mismatch for ${repoPath}: manifest ${wantSha}, file ${hash}`);
  }
  const rec = { bytes, sha256: hash };
  verified.set(repoPath, rec);
  return rec;
}

const entries = [];
const unique = new Map();
const counts = { fqbns: 0, rows: 0, extensionRows: 0, packed: 0, entries: 0, uniqueLibraries: 0, uniquePacks: 0 };
const familyCounts = {};

for (const board of registry.fqbns) {
  const manifestPath = path.join(ROOT, board.libraryManifest);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.fqbn !== board.fqbn) throw new Error(`${manifestPath}: fqbn mismatch`);
  if (manifest.count !== 100 || manifest.rows?.length !== 100) {
    throw new Error(`${manifestPath}: expected exactly 100 rows`);
  }
  const extensions = manifest.extensions ?? [];
  if (!Array.isArray(extensions)
    || (manifest.extensionCount !== undefined && manifest.extensionCount !== extensions.length)
    || extensions.some((r) => r?.extension !== true)) {
    throw new Error(`${manifestPath}: invalid extension rows`);
  }
  counts.fqbns++;
  counts.rows += manifest.rows.length;
  counts.extensionRows += extensions.length;
  familyCounts[board.family] ??= { fqbns: 0, packed: 0 };
  familyCounts[board.family].fqbns++;

  const seenEntryIds = new Set();
  for (const row of [...manifest.rows, ...extensions]) {
    if (row.status !== 'packed') continue;
    // A library that is BOTH a canonical row and a core-bundled extension on
    // the same board (riscv EEPROM/SPI/Wire/Servo) emits one catalog entry:
    // canonical rows are processed first and win; the extension duplicate is
    // skipped (its pack file stays on disk, just not catalogued twice).
    const entryId = `${board.fqbn}/${row.name}@${(row.pack?.version ?? '')}`;
    if (seenEntryIds.has(entryId)) {
      if (row.extension === true) continue;
      throw new Error(`${board.fqbn}/${row.name}: duplicate packed canonical row`);
    }
    seenEntryIds.add(entryId);
    const pack = row.pack ?? {};
    const repoPath = pack.repoPath ?? pack.path;
    if (!repoPath || !pack.sha256 || !Number.isFinite(pack.bytes)) {
      throw new Error(`${board.fqbn}/${row.name}: packed row lacks repoPath/sha256/bytes`);
    }
    const verifiedPack = verifyPack(repoPath, pack.sha256, pack.bytes, `${board.fqbn}/${row.name}`);
    counts.packed++;
    familyCounts[board.family].packed++;

    const version = pack.version ?? null;
    const entry = {
      id: `${board.fqbn}/${row.name}@${version ?? ''}`,
      fqbn: board.fqbn,
      slug: board.slug,
      family: board.family,
      name: row.name,
      version,
      rank: row.rank,
      status: 'packed',
      builtin: builtin.has(row.name),
      flagsHash: pack.flagsHash ?? board.libraryFlagsHash ?? null,
      repoPath,
      sha256: verifiedPack.sha256,
      bytes: verifiedPack.bytes,
      packKey: pack.packKey ?? null,
      sourceSha256: pack.sourceSha256 ?? null,
      canaryHeader: pack.canaryHeader ?? pack.header ?? null,
      objectCount: pack.objectCount ?? pack.objects ?? null,
      extension: row.extension === true,
    };
    entries.push(entry);
    counts.entries++;

    // Unique catalog entry: same family/name/version/hash is one library even
    // when several boards share the identical pack bytes.
    const key = `${board.family}/${row.name}@${version ?? ''}/${verifiedPack.sha256}`;
    let lib = unique.get(key);
    if (!lib) {
      lib = {
        id: `${board.family}/${row.name}@${version ?? ''}`,
        family: board.family,
        name: row.name,
        version,
        builtin: builtin.has(row.name),
        flagsHash: entry.flagsHash,
        sha256: verifiedPack.sha256,
        bytes: verifiedPack.bytes,
        sourceSha256: entry.sourceSha256,
        canaryHeader: entry.canaryHeader,
        extension: row.extension === true,
        fqbns: [],
        packPaths: [],
      };
      unique.set(key, lib);
      counts.uniqueLibraries++;
    }
    if (!lib.fqbns.includes(board.fqbn)) lib.fqbns.push(board.fqbn);
    if (!lib.packPaths.includes(repoPath)) lib.packPaths.push(repoPath);
  }
}

counts.uniquePacks = verified.size;
const libraries = [...unique.values()].sort((a, b) =>
  a.family.localeCompare(b.family) || a.name.localeCompare(b.name)
  || String(a.version ?? '').localeCompare(String(b.version ?? ''))
  || a.sha256.localeCompare(b.sha256));

const output = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  source: 'data/fqbns/<slug>/libraries.json (real packed rows); every pack file re-opened and sha256/size re-verified. data/core-libraries.json supplies builtin flags.',
  counts,
  familyCounts,
  core: {
    builtin: core.builtin ?? [],
    autoAdd: core.autoAdd ?? {},
    defaultMode: core.defaultMode ?? 'auto',
  },
  entries,
  libraries,
};

function withoutTimestamp(value) {
  const copy = JSON.parse(JSON.stringify(value));
  delete copy.generatedAt;
  return JSON.stringify(copy, null, 2) + '\n';
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const text = JSON.stringify(output, null, 2) + '\n';
if (CHECK) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (withoutTimestamp(JSON.parse(current || '{}')) !== withoutTimestamp(output)) {
    console.error('libraries/index.json is stale; run node packs/build-library-index.mjs');
    process.exit(1);
  }
  console.log(`libraries/index.json is current (${counts.entries} entries, ${counts.uniqueLibraries} unique libraries)`);
} else {
  fs.writeFileSync(OUT, text);
  console.log(`wrote ${path.relative(ROOT, OUT)}: ${counts.entries} packed entries, `
    + `${counts.uniqueLibraries} unique libraries, ${counts.uniquePacks} verified pack files, `
    + `${counts.fqbns} FQBNs / ${counts.rows} rows`);
}
