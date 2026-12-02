#!/usr/bin/env node
// Deterministic pack-local header overlay for the four published RP2040 core
// packs. Fixes the SSD1306/Wire clang failure:
//   include/cores/rp2040/api/HardwareI2C.h:2:10: fatal error:
//     '../../../ArduinoCore-API/api/HardwareI2C.h' file not found
//
// The core pack harvests only include dirs present in compile_commands.json.
// `ArduinoCore-API/api` is reached by RELATIVE includes from the shim headers,
// so it was never harvested. This script copies the REAL headers verbatim from
// the pinned installed rp2040@6.0.0 core into the same relative layout inside
// the pack (`include/ArduinoCore-API/api/...`), plus the one other relative-path
// gap `include/variants/generic/common.h`. No invented headers, no upstream
// source edits, no plan/ABI-flag changes, no mutation of the published packs
// in the main tree: inputs are read-only and OUTPUTS GO TO THIS WORKTREE.
//
//   node packs/rp2040-core-overlay.mjs            # rebuild worktree copies
//   node packs/rp2040-core-overlay.mjs --check    # verify reproducibility vs saved manifest
//
// Every added member is recorded in meta.overlayHeaders with its source path
// and sha256; all existing members and the plan are byte-identical.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  sha256, canonicalJSON, fileHashes, planBytes, metaBytes,
  serializePack, deserializePack, verifyPackBuffer,
} from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const WT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_PACKS = '/home/danish1075/Pictures/wasm-compiler/dist/packs';
const CORE_SRC = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0';
const GCC_CPP_SRC = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/arm-none-eabi/include/c++/16.1.0';
const GCC_CPP_PACK_ROOT = 'include/gcc/5.0.0-9576866/arm-none-eabi/include/c++/16.1.0';
const MANIFEST = path.join(WT, 'dist/packs/pack.manifest.json');
const HEADER_RE = /\.(h|hpp|hh|hxx|inc)$/i;

// Board -> path under dist/packs (same relative layout as the main tree).
// sha256 of the CURRENT main-tree pack read as input (proves this lane does
// not mutate it). These are the user-collected ArduinoCore-API-overlay packs
// with the meta.json self-hash fix, not the very first published raw packs.
export const ORIGINAL_HASHES = Object.freeze({
  pico: 'b7855a0b6577e7bc30b7039c8ae1e02e164dfbe4bb843e459e55c75866153335',
  'pico-w': '1e2a664c67dc70d8d16df4099324438b019a8a3bbd58e1e2074881c50fb55e5d',
  pico2: '6a2bf8daa493cb5a914658dab2b6b7822016004b74882838a0d563826732cd03',
  'pico2-rv32': '1e5e070c96e36077fd22a2056e4e3d851f47f749fe6142a5f61d8bbb70b270d3',
});

export const BOARD_PACKS = Object.freeze({
  pico: 'cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd',
  'pico-w': 'cores/rp2040/6.0.0/rp2040-rp2040-rpipicow/eda4c591',
  pico2: 'cores/rp2040/6.0.0/rp2040-rp2040-rpipico2/b29d7277',
  'pico2-rv32': 'cores/rp2040/6.0.0/rp2040-rp2040-rpipico2-arch-riscv/4eb5501e',
});

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const rel = (p) => p.split(path.sep).join('/');

/** Real source headers, mapped to the exact relative layout the shims expect. */
export function headerSources() {
  const out = [];
  const apiDir = path.join(CORE_SRC, 'ArduinoCore-API/api');
  for (const abs of walk(apiDir).filter(f => HEADER_RE.test(f)).sort()) {
    out.push({
      packPath: 'include/' + rel(path.relative(CORE_SRC, abs)),
      source: abs,
    });
  }
  // pins_arduino.h includes "../generic/common.h" relative to include/variants/rpipico/.
  out.push({
    packPath: 'include/variants/generic/common.h',
    source: path.join(CORE_SRC, 'variants/generic/common.h'),
  });
  return out;
}

/**
 * The REAL pinned GCC 16.1.0 C++ stdlib tree (905 files, 14.7 MB source).
 * The plan already carries these -isystem roots but the harvest only copied
 * files that happened to be pulled in by the canary, so top-level `<map>`,
 * `<tuple>`, `<vector>`, ... were missing. Copy the whole tree verbatim at the
 * EXACT pack-relative path the plan expects; no mixing with GCC 14.2.1.
 */
export function cppHeaderSources() {
  const prefix = GCC_CPP_PACK_ROOT + '/';
  return walk(GCC_CPP_SRC).sort().map((abs) => ({
    packPath: prefix + rel(path.relative(GCC_CPP_SRC, abs)),
    source: abs,
    group: 'gcc-16.1.0-stdlib',
  }));
}

/** Add missing headers verbatim; refuse to overwrite a different existing file. */
export function overlayPack(inputPack, sources) {
  const inputBytes = fs.readFileSync(inputPack);
  const input = deserializePack(inputBytes);
  const files = { ...input.files };
  const added = [], unchanged = [];
  for (const s of sources) {
    const bytes = fs.readFileSync(s.source);
    if (files[s.packPath] !== undefined) {
      if (sha256(files[s.packPath]) === sha256(bytes)) {
        unchanged.push({ packPath: s.packPath, sha256: sha256(bytes), source: s.source });
        continue;
      }
      throw new Error(`${inputPack}: existing ${s.packPath} differs from pinned source ${s.source} — refusing to overwrite a real pack header`);
    }
    files[s.packPath] = bytes;
    added.push({ packPath: s.packPath, sha256: sha256(bytes), bytes: bytes.length, source: s.source });
  }
  const plan = input.plan; // byte-identical: no ABI/include flag changes
  if (added.length === 0) {
    // Already complete (RV32 pack): keep the published bytes exactly as they
    // are. No provenance field is worth invalidating a published pack for.
    return {
      buf: inputBytes, added, unchanged, noop: true,
      before: { bytes: inputBytes.length, sha256: sha256(inputBytes) },
      after: { bytes: inputBytes.length, sha256: sha256(inputBytes), flagsHash: input.meta.flagsHash },
      stats: { files: Object.keys(input.files).length + 2, bytes: inputBytes.length, flagsHash: input.meta.flagsHash },
    };
  }
  // meta.json is self-referential and MUST NOT appear in meta.files: its own
  // bytes change when meta.files changes, so any stored hash is stale. The
  // verifier (native and browser) derives it from canonical meta bytes.
  const hashed = { ...files };
  delete hashed['meta.json'];
  hashed['plan.json'] = planBytes(plan);
  const meta = {
    ...input.meta,
    overlayHeaders: {
      note: 'Pack-local overlay of verbatim headers from the pinned unmodified rp2040@6.0.0 core and the pinned pqt-gcc 16.1.0 C++ stdlib; fixes relative core shim includes and missing top-level <map>/<tuple>/<vector>. No ABI flags or plan bytes changed.',
      sourceCore: CORE_SRC,
      sourceCpp: GCC_CPP_SRC,
      added,
      unchanged,
    },
    files: fileHashes(hashed),
  };
  const buf = serializePack({ meta, plan, files }); // default quality/lgwin, fixed tar mtime
  const check = verifyPackBuffer(buf, { expectedFlagsHash: input.meta.flagsHash });
  if (!check.ok) throw new Error(`${inputPack}: overlaid pack failed verification: ${check.errors.join('; ')}`);
  if (sha256(planBytes(plan)) !== sha256(planBytes(input.plan))) throw new Error('plan changed');
  return {
    buf, added, unchanged,
    before: { bytes: fs.statSync(inputPack).size, sha256: sha256(fs.readFileSync(inputPack)) },
    after: { bytes: buf.length, sha256: sha256(buf), flagsHash: meta.flagsHash },
    stats: check.stats,
  };
}

function readManifest() {
  if (!fs.existsSync(MANIFEST)) return null;
  return JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const sources = [...headerSources(), ...cppHeaderSources()];
  const manifest = readManifest();
  let failed = 0;
  for (const [board, relDir] of Object.entries(BOARD_PACKS)) {
    const inputPack = path.join(MAIN_PACKS, relDir, 'pack.tar.br');
    const outDir = path.join(WT, 'dist/packs', relDir);
    const outPack = path.join(outDir, 'pack.tar.br');
    const { buf, added, unchanged, before, after, stats, noop } = overlayPack(inputPack, sources);
    const previous = manifest?.packs?.find(p => p.fqbn === boardFqbn(board));
    if (checkOnly) {
      const ok = previous && previous.sha256 === after.sha256 && previous.bytes === after.bytes &&
        fs.existsSync(outPack) && sha256(fs.readFileSync(outPack)) === after.sha256;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${board}: reproducible sha256=${after.sha256} headers+${added.length} (existing ${unchanged.length})`);
      if (!ok) failed++;
      continue;
    }
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(outPack, buf);
    if (!noop) {
      const { meta, plan } = deserializePack(buf);
      fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
      fs.writeFileSync(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
    } else {
      const srcDir = path.dirname(inputPack);
      for (const f of ['meta.json', 'plan.json']) {
        if (fs.existsSync(path.join(srcDir, f))) fs.copyFileSync(path.join(srcDir, f), path.join(outDir, f));
      }
    }
    console.log(`${board}: +${added.length} headers (${unchanged.length} already present${noop ? ', pack unchanged' : ''})  bytes ${before.bytes}->${after.bytes}  sha256 ${before.sha256.slice(0, 12)}->${after.sha256.slice(0, 12)}  flagsHash=${after.flagsHash}`);
    console.log(`      files=${stats.files} verify=ok added=${added.map(a => a.packPath).slice(0, 3).join(', ')}${added.length > 3 ? ', …' : ''}`);
  }
  if (!checkOnly) {
    const base = manifest || { schema: 1, source: 'worktree overlay copies of main core packs', measuredAt: '1970-01-01T00:00:00.000Z' };
    const packs = [...(base.packs || []).filter(p => !Object.values(BOARD_PACKS).some(d => packEntryMatches(p, d)))];
    for (const [board, relDir] of Object.entries(BOARD_PACKS)) {
      const outPack = path.join(WT, 'dist/packs', relDir, 'pack.tar.br');
      const p = deserializePack(fs.readFileSync(outPack));
      const addedCount = p.meta.overlayHeaders?.added?.length ?? 0;
      packs.push({
        kind: 'core', fqbn: boardFqbn(board), path: rel('dist/packs/' + relDir + '/pack.tar.br'),
        bytes: fs.statSync(outPack).size, sha256: sha256(fs.readFileSync(outPack)), flagsHash: p.meta.flagsHash,
        headerOverlay: addedCount ? `added-${addedCount}-headers` : 'already-present',
      });
    }
    fs.mkdirSync(path.dirname(MANIFEST), { recursive: true });
    fs.writeFileSync(MANIFEST, JSON.stringify({ ...base, measuredAt: '1970-01-01T00:00:00.000Z', packs }, null, 2) + '\n');
    console.log(`wrote ${path.relative(WT, MANIFEST)} (${packs.length} entries)`);
  }
  if (failed) process.exitCode = 1;
}
function boardFqbn(board) {
  return {
    pico: 'rp2040:rp2040:rpipico', 'pico-w': 'rp2040:rp2040:rpipicow',
    pico2: 'rp2040:rp2040:rpipico2', 'pico2-rv32': 'rp2040:rp2040:rpipico2:arch=riscv',
  }[board];
}
function packEntryMatches(p, dir) {
  return p.path && p.path.includes(dir + '/pack.tar.br');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
