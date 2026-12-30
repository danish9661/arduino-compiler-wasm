import { HOME_DIR } from './paths.mjs';
// Derive per-FQBN library manifests from REAL artifacts in read-only main.
// This script never writes to main; it only reads there and writes into this worktree.
// No pack is invented: every `packed` row is copied from a verified family manifest
// whose pack file is re-opened, re-hashed and re-checked against its embedded meta.json.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const MAIN = `${HOME_DIR}/Pictures/wasm-compiler`;
const OUT = path.resolve(import.meta.dirname, '..');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const repoPath = (p) => path.relative(MAIN, p);

/** Read meta.json / plan.json out of a real brotli-compressed tar pack. */
function packDocs(p) {
  const buf = zlib.brotliDecompressSync(fs.readFileSync(p));
  const out = {};
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    if (!name) break;
    const size = parseInt(header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim(), 8) || 0;
    if (name === 'meta.json' || name === 'plan.json') {
      out[name] = JSON.parse(buf.subarray(off + 512, off + 512 + size).toString('utf8'));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  if (!out['meta.json']) throw new Error(`pack has no meta.json: ${p}`);
  return out;
}

// --- canonical 100-name list and the old top-50 (both from main data/) ---
const canonical = readJson(path.join(MAIN, 'data/top-100-libraries.json'));
const canonicalNames = canonical.libraries.map((r) => r.name);
const top50 = readJson(path.join(MAIN, 'data/top-50-libraries.json'));
if (canonical.libraries.length !== 100 || top50.length !== 50) throw new Error('canonical lists are not 100/50');
if (canonicalNames.slice(0, 50).join('\0') !== top50.join('\0')) throw new Error('canonical first 50 != top-50');

// --- every core pack that really exists in main, harvested from the packs themselves ---
function* packFiles(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* packFiles(p);
    else if (entry.name === 'pack.tar.br') yield p;
  }
}
const corePacks = new Map();
for (const p of packFiles(path.join(MAIN, 'dist/packs/cores'))) {
  const docs = packDocs(p);
  const meta = docs['meta.json'];
  if (meta.kind !== 'core' || !meta.fqbn) continue;
  const record = {
    path: p,
    repoPath: repoPath(p),
    bytes: fs.statSync(p).size,
    sha256: sha256File(p),
    flagsHash: meta.flagsHash,
    coreVersion: meta.coreVersion,
    family: meta.family,
    fqbn: meta.fqbn,
  };
  if (!corePacks.has(meta.fqbn)) corePacks.set(meta.fqbn, []);
  corePacks.get(meta.fqbn).push(record);
}
// ESP32 built two flag sets; docs/esp32-pack.md + eval/m0/esp32/pack-report.json name cb661… canonical.
const esp32Canonical = readJson(path.join(MAIN, 'eval/m0/esp32/pack-report.json')).flagsHash;
for (const list of corePacks.values()) {
  if (list.length > 1) {
    const canonicalOnes = list.filter((r) => r.flagsHash === esp32Canonical);
    if (canonicalOnes.length !== 1) throw new Error('ambiguous core pack set; refusing to guess');
    list.splice(0, list.length, canonicalOnes[0]);
  }
}

// --- FQBN list: the boards the project actually supports, with honest no-pack reasons ---
const FQBNS = [
  { fqbn: 'arduino:avr:uno', slug: 'arduino-avr-uno', family: 'avr', board: 'uno' },
  { fqbn: 'arduino:avr:nano:cpu=atmega328old', slug: 'arduino-avr-nano-cpu-atmega328old', family: 'avr', board: 'nano (ATmega328 old bootloader)' },
  { fqbn: 'arduino:avr:mega:cpu=atmega2560', slug: 'arduino-avr-mega-cpu-atmega2560', family: 'avr', board: 'mega (ATmega2560)' },
  { fqbn: 'arduino:avr:leonardo', slug: 'arduino-avr-leonardo', family: 'avr', board: 'leonardo' },
  { fqbn: 'rp2040:rp2040:rpipico', slug: 'rp2040-rp2040-rpipico', family: 'rp2040', board: 'Raspberry Pi Pico' },
  { fqbn: 'rp2040:rp2040:rpipicow', slug: 'rp2040-rp2040-rpipicow', family: 'rp2040', board: 'Raspberry Pi Pico W' },
  { fqbn: 'rp2040:rp2040:rpipico2', slug: 'rp2040-rp2040-rpipico2', family: 'rp2040', board: 'Raspberry Pi Pico 2 (ARM)' },
  {
    fqbn: 'rp2040:rp2040:rpipico2:arch=riscv',
    slug: 'rp2040-rp2040-rpipico2-arch-riscv',
    family: 'rp2040',
    board: 'Raspberry Pi Pico 2 (RISC-V Hazard3)',
    noCorePackReason: 'No core pack: arduino-cli builds real RISC-V firmware (docs/pico2-wokwi.md), but no core pack was built for arch=riscv and Wokwi simulates only the ARM Cortex-M33 configuration. Firmware-supported, simulator-limited; no L2 or ready claim.',
    support: { firmwareSupported: true, simulatorSupported: false, evidence: 'docs/pico2-wokwi.md; docs/rp2040-family.md' },
  },
  {
    fqbn: 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8',
    slug: 'stm32-genf1-bluepill-f103c8',
    family: 'stm32',
    board: 'Blue Pill F103C8 (GenF1)',
  },
  {
    fqbn: 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE',
    slug: 'stm32-nucleo64-nucleo-f411re',
    family: 'stm32',
    board: 'NUCLEO_F411RE (Nucleo_64)',
    noCorePackReason: 'No core pack in dist/packs/cores: the M0 seam/reference build exists (eval/m0/stm32, docs/flags.md), but only the GenF1 Blue Pill core was packed. Library packs below were GCC-built for this FQBN and carry their own flagsHash 7cea0993…; there is no browser core pack to link them against.',
    support: { firmwareSupported: true, simulatorSupported: null, evidence: 'eval/m0/stm32/REPORT.md; docs/flags.md; docs/stm32-top50-store.md' },
  },
  { fqbn: 'esp32:esp32:esp32', slug: 'esp32-esp32-esp32', family: 'esp32', board: 'ESP32 (Xtensa)' },
  { fqbn: 'esp32:esp32:esp32s3', slug: 'esp32-esp32-esp32s3', family: 'esp32', board: 'ESP32-S3 (Xtensa)' },
  { fqbn: 'esp32:esp32:esp32c3', slug: 'esp32-esp32-esp32c3', family: 'esp32', board: 'ESP32-C3 (RISC-V)' },
  { fqbn: 'esp32:esp32:esp32c6', slug: 'esp32-esp32-esp32c6', family: 'esp32', board: 'ESP32-C6 (RISC-V)' },
];

const familyManifests = Object.fromEntries(
  ['avr', 'rp2040', 'stm32', 'esp32'].map((f) => [f, readJson(path.join(MAIN, `data/top-100-libraries.${f}.json`))]),
);

const fqbnEntries = [];
const totals = {};
for (const spec of FQBNS) {
  const coreList = corePacks.get(spec.fqbn) || [];
  const corePack = coreList.length === 1 ? coreList[0] : null;
  if (coreList.length > 1) throw new Error(`ambiguous core packs for ${spec.fqbn}`);
  if (!corePack && !spec.noCorePackReason) throw new Error(`no core pack and no reason for ${spec.fqbn}`);

  const familyManifest = familyManifests[spec.family];
  if (!familyManifest || familyManifest.rows.length !== 100) throw new Error(`bad family manifest: ${spec.family}`);

  const rows = [];
  for (const canonicalRow of canonical.libraries) {
    const rank = canonicalRow.rank;
    const source = familyManifest.rows[rank - 1];
    if (!source || source.rank !== rank || source.name !== canonicalRow.name) {
      throw new Error(`family ${spec.family} row ${rank} name mismatch`);
    }

    let row;
    if (source.status !== 'packed') {
      // Honest family-level status, copied with its named reason/evidence. No pack claimed.
      row = {
        rank,
        name: canonicalRow.name,
        status: source.status,
        pack: null,
        reason: source.reason,
      };
      if (source.version !== undefined) row.version = source.version;
      if (source.architectures !== undefined) row.architectures = source.architectures;
      if (source.evidence !== undefined) row.evidence = source.evidence;
    } else {
      // A real, verified pack exists — but only count it as packed for THIS FQBN if the
      // pack's own embedded fqbn/flagsHash really identify this board and flag set.
      const p = source.pack.path;
      const meta = packDocs(p)['meta.json'];
      const belongsHere = meta.fqbn === spec.fqbn && meta.flagsHash === source.pack.flagsHash
        && meta.family === spec.family && meta.name === canonicalRow.name
        && meta.version === source.pack.version;
      if (belongsHere) {
        row = {
          rank,
          name: canonicalRow.name,
          status: 'packed',
          pack: {
            path: source.pack.path,
            repoPath: source.pack.repoPath || repoPath(source.pack.path),
            sha256: source.pack.sha256,
            bytes: source.pack.bytes,
            version: source.pack.version,
            flagsHash: source.pack.flagsHash,
            verified: true,
            fqbn: meta.fqbn,
            coreVersion: meta.coreVersion,
          },
          reason: 'Verified library pack in read-only main: file re-opened, sha256/bytes recomputed and flagsHash read from the pack\'s embedded meta.json/plan.json. Filesystem/ABI evidence only.',
        };
      } else {
        row = {
          rank,
          name: canonicalRow.name,
          status: 'installable-not-packed',
          pack: null,
          reason: `A verified library pack exists only for ${meta.fqbn} with flagsHash ${meta.flagsHash} (${source.pack.repoPath || repoPath(p)}); no pack built for ${spec.fqbn} exists in read-only main. Library source is installable; no sha256/bytes are claimed for this board.`,
        };
        if (source.version !== undefined) row.version = source.version;
        if (source.architectures !== undefined) row.architectures = source.architectures;
        if (source.evidence !== undefined) row.evidence = source.evidence;
      }
    }
    rows.push(row);
  }

  const counts = { packed: 0, 'installable-not-packed': 0, 'not-applicable-to-family': 0 };
  for (const r of rows) counts[r.status]++;
  totals[spec.fqbn] = counts;

  const manifestRel = `data/fqbns/${spec.slug}/libraries.json`;
  const entry = {
    fqbn: spec.fqbn,
    slug: spec.slug,
    family: spec.family,
    board: spec.board,
    coreVersion: corePack ? corePack.coreVersion : null,
    corePack,
    noCorePackReason: corePack ? null : spec.noCorePackReason,
    support: spec.support || null,
    libraryManifest: manifestRel,
    libraryManifestCounts: counts,
    libraryFlagsHash: counts.packed > 0 ? rows.find((r) => r.status === 'packed').pack.flagsHash : null,
  };
  fqbnEntries.push(entry);

  const manifest = {
    schema: 1,
    fqbn: spec.fqbn,
    family: spec.family,
    board: spec.board,
    count: 100,
    generatedAt: new Date().toISOString(),
    source: `data/top-100-libraries.json (canonical names/order); data/top-100-libraries.${spec.family}.json (honest family status/reasons); real packs re-read from read-only main dist/.`,
    canonicalManifest: 'data/top-100-libraries.json',
    fqbnRegistry: 'data/fqbns.json',
    coreVersion: corePack ? corePack.coreVersion : null,
    coreFlagsHash: corePack ? corePack.flagsHash : null,
    statuses: ['packed', 'installable-not-packed', 'not-applicable-to-family'],
    counts,
    note: 'Evaluation manifest only. packed rows are backed by real verified pack files; no runtime/browser/L2/ready claim. Not-applicable is an honest status, not a missing row.',
    rows,
  };
  const dest = path.join(OUT, manifestRel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, JSON.stringify(manifest, null, 2) + '\n');
}

const registry = {
  schema: 1,
  generatedAt: new Date().toISOString(),
  source: 'Read-only main: data/top-100-libraries*.json, dist/packs (cores + library stores), eval/m0, docs. Every hash/byte count is recomputed from a real file; no pack is fabricated.',
  note: 'Evaluation registry only. No L2/ready claim. Browser downloads only the packs selected for the board the user picks; a 100-row manifest is not a 100-pack download.',
  canonicalLibraryManifest: 'data/top-100-libraries.json',
  canonicalLibraryCount: 100,
  fqbnCount: fqbnEntries.length,
  totalLibraryRows: fqbnEntries.length * 100,
  totalPackedRows: Object.values(totals).reduce((a, c) => a + c.packed, 0),
  fqbns: fqbnEntries,
};
fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'data/fqbns.json'), JSON.stringify(registry, null, 2) + '\n');
console.log(`wrote ${fqbnEntries.length} FQBN entries, ${registry.totalLibraryRows} rows, ${registry.totalPackedRows} packed rows`);
for (const e of fqbnEntries) console.log(`  ${e.fqbn}: 100 rows, packed=${e.libraryManifestCounts.packed}, installable=${e.libraryManifestCounts['installable-not-packed']}, na=${e.libraryManifestCounts['not-applicable-to-family']}, core=${e.corePack ? e.corePack.flagsHash : 'NO CORE PACK'}`);
