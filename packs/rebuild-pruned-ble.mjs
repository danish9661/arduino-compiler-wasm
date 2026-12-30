#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Rebuild the four ESP32 pruned core packs with the official BLE dependency
// closure, without dropping anything the currently shipped pruned packs keep.
//
// The official `BLE` library (header BLEDevice.h, bundled with the arduino-esp32
// core) needs core headers the demo canary never opened (esp_bt.h, the NimBLE
// host/porting headers, ...). The Pages deployment does not publish the full
// ESP32 core packs, so a strict build on those boards must find them in the
// pruned pack.
//
// Inputs are genuine, never invented:
//   - C3/S3/C6: compiler `.d` dependency files from a real arduino-cli BLE
//     build of the same board (`arduino-cli compile -b <fqbn>`).
//   - classic: the pinned clang.wasm + ld.lld harness builds both the existing
//     demo sketch and the BLE sketch from the full core pack; their real map
//     and dep files are unioned.
// Every header/member already present in the shipped pruned pack is kept, so a
// rebuild can only ADD content.
//
//   node packs/rebuild-pruned-ble.mjs [--only c6|classic|c3|s3] [--dry-run]
//
// Writes dist/packs/pruned/esp32/.../pack.tar.br in place. Run
// `node web/build-manifests.mjs` afterwards to refresh board-runtime/pack-files.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  deserializePack, verifyPackBuffer,
} from './pack-format.mjs';
import { pruneEsp32Pack } from './prune-esp32.mjs';
import { pruneEsp32ClassicPack, parseGnuAr } from './esp32-prune.mjs';
import {
  CLASSIC, CLASSIC_BLE_SKETCH, CLASSIC_BLE_LIBS, runClassicBuild,
} from './esp32-classic-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.HOME ?? `${HOME_DIR}`;
const CORE = path.join(HOME, '.arduino15/packages/esp32/hardware/esp32/3.3.10');
const FLAGS_DIR = 'cb661e7bf54c';
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const DRY = process.argv.includes('--dry-run');
const only = (arg('only', '') || '').split(',').filter(Boolean);

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const BOARDS = {
  esp32: {
    slug: 'esp32-esp32-esp32',
    variant: 'esp32', libs: 'esp32-libs', gcc: 'esp-x32/2601', arch: 'xtensa-esp-elf',
    buildDir: null, // harness-generated
  },
  esp32c3: {
    slug: 'esp32-esp32-esp32c3',
    variant: 'esp32c3', libs: 'esp32c3-libs', gcc: 'esp-rv32/2601', arch: 'riscv32-esp-elf',
    buildDir: process.env.BLE_C3_BUILD ?? '/tmp/opencode/ble-esp32c3-build',
  },
  esp32s3: {
    slug: 'esp32-esp32-esp32s3',
    variant: 'esp32s3', libs: 'esp32s3-libs', gcc: 'esp-x32/2601', arch: 'xtensa-esp-elf',
    buildDir: process.env.BLE_S3_BUILD ?? '/tmp/opencode/ble-esp32s3-build',
  },
  esp32c6: {
    slug: 'esp32-esp32-esp32c6',
    variant: 'esp32c6', libs: 'esp32c6-libs', gcc: 'esp-rv32/2601', arch: 'riscv32-esp-elf',
    buildDir: process.env.BLE_C6_BUILD ?? '/tmp/opencode/ble-c6-build',
  },
};

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith('.d')) out.push(p);
  }
  return out;
}

/** Map a host compiler dependency path to its pack-relative path. */
function hostDepMapper(board) {
  const idf = path.join(HOME, '.arduino15/packages/esp32/tools', board.libs, '3.3.10');
  const gcc = path.join(HOME, '.arduino15/packages/esp32/tools', board.gcc);
  const map = [
    [gcc + path.sep, 'inc/gcc/'],
    [path.join(CORE, 'cores/esp32') + path.sep, 'inc/core/'],
    [path.join(CORE, 'variants', board.variant) + path.sep, 'inc/variant/'],
    [path.join(idf, 'include') + path.sep, 'inc/idf/'],
    [path.join(idf, 'qio_qspi/include') + path.sep, 'inc/qio/'],
  ];
  return (abs) => {
    for (const [prefix, dest] of map) {
      if (abs.startsWith(prefix)) return dest + path.relative(prefix, abs).split(path.sep).join('/');
    }
    return null;
  };
}

function depTokens(buildDir) {
  const tokens = [];
  for (const file of walk(buildDir)) {
    const text = fs.readFileSync(file, 'utf8').replace(/\\\r?\n/g, ' ');
    tokens.push(...text.split(/\s+/).filter((t) => t.startsWith('/')));
  }
  return tokens;
}

function readPack(file) {
  return deserializePack(fs.readFileSync(file));
}

function packHeaders(files) {
  return Object.keys(files).filter((k) => k.startsWith('inc/'));
}

function packMembers(files) {
  const out = [];
  for (const [rel, bytes] of Object.entries(files)) {
    if (!rel.endsWith('.a') || !(rel.startsWith('lnk/') || rel === 'obj/core.a')) continue;
    for (const m of parseGnuAr(bytes).members) out.push({ archive: rel, member: m.name });
  }
  return out;
}

function writePack(outPath, buf) {
  if (DRY) {
    console.log(`[dry-run] would write ${path.relative(ROOT, outPath)} (${buf.length} B)`);
    return;
  }
  const tmp = `${outPath}.rebuild.tmp`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, outPath);
}

const fullPack = (slug) => path.join(ROOT, `dist/packs/cores/esp32/3.3.10/${slug}/${FLAGS_DIR}/pack.tar.br`);
const prunedPack = (slug) => path.join(ROOT, `dist/packs/pruned/esp32/3.3.10/${slug}/${FLAGS_DIR}/pack.tar.br`);

// ---- C3/S3/C6: header-only rebuild with the real BLE .d closure -----------
const rvBoards = ['esp32c3', 'esp32s3', 'esp32c6']
  .filter((b) => !only.length || only.includes(b.replace('esp32', '')));
for (const id of rvBoards) {
  const board = BOARDS[id];
  const fqbn = `esp32:esp32:${id}`;
  const coreFile = fullPack(board.slug);
  const outFile = prunedPack(board.slug);
  if (!board.buildDir || !fs.existsSync(board.buildDir)) {
    throw new Error(`${id}: BLE build dir missing: ${board.buildDir}. Run arduino-cli compile -b ${fqbn} on a BLE sketch first.`);
  }
  const full = readPack(coreFile);
  const current = readPack(outFile);
  const mapper = hostDepMapper(board);
  const rawTokens = depTokens(board.buildDir);
  const reachable = new Set();
  for (const token of rawTokens) {
    const rel = mapper(token);
    if (rel) reachable.add(rel);
  }
  const forceKeep = packHeaders(current.files);
  const keep = new Set([...forceKeep, ...reachable]);
  console.log(`\n## ${id}`);
  console.log(`BLE .d reachable: ${reachable.size} pack headers; current kept: ${forceKeep.length}; union: ${keep.size}`);
  const r = pruneEsp32Pack({
    fqbn, inPack: coreFile, outPack: outFile, plan: full.plan,
    sketch: path.join(ROOT, 'eval/m0/esp32/sketch/sketch.ino'),
    headersOnly: true, reachableDeps: rawTokens, forceKeep,
  });
  const check = verifyPackBuffer(r.buf, { expectedFlagsHash: full.plan.flagsHash });
  if (!check.ok) throw new Error(`${id}: rebuilt pack failed verification: ${check.errors.join('; ')}`);
  if (r.meta.prunedFromSha256 !== sha256(fs.readFileSync(coreFile))) {
    throw new Error(`${id}: prunedFromSha256 does not match the full core pack`);
  }
  const rebuilt = deserializePack(r.buf);
  const keptNow = new Set(packHeaders(rebuilt.files));
  const missing = forceKeep.filter((h) => !keptNow.has(h));
  if (missing.length) throw new Error(`${id}: rebuild dropped ${missing.length} existing headers (${missing[0]})`);
  const bleNeeded = [...reachable].filter((h) => h.startsWith('inc/idf/bt/'));
  console.log(`${r.stats.originalBytes} -> ${r.stats.prunedBytes} B · headers ${r.stats.keptHeaders} · omitted ${r.omitted.headerCount}`);
  console.log(`BLE bt/ headers now kept: ${bleNeeded.filter((h) => keptNow.has(h)).length}/${bleNeeded.length}`);
  console.log(`new sha256 ${sha256(r.buf)}`);
  writePack(outFile, r.buf);
}

// ---- classic: union the demo and BLE wasm build map/deps ------------------
if (!only.length || only.includes('esp32')) {
  const board = BOARDS.esp32;
  const coreFile = fullPack(board.slug);
  const outFile = prunedPack(board.slug);
  const current = readPack(outFile);
  console.log('\n## esp32 (classic)');
  const demo = await runClassicBuild({ corePack: coreFile, libs: CLASSIC.libs });
  // The BLE link can legitimately fail on this chip: ld.lld does not perform
  // the GNU ld Xtensa literal-pool relaxation, so IRAM runs ~15% larger and a
  // full Bluedroid stack overflows by a few hundred bytes. Even then lld writes
  // the real map/why/deps; use them so the pruned pack keeps every header and
  // archive member the BLE build reaches. The build then fails with the true
  // IRAM error instead of a pack-omission error.
  const diagDir = path.join(ROOT, 'scratch/rebuild-ble', board.slug);
  let ble;
  let bleLinked = false;
  try {
    ble = await runClassicBuild({
      corePack: coreFile, sketch: CLASSIC_BLE_SKETCH, libs: CLASSIC_BLE_LIBS,
      outDir: diagDir, writeArtifacts: true,
    });
    bleLinked = true;
  } catch (e) {
    const failedMap = path.join(diagDir, 'app.map.failed');
    const failedDeps = path.join(diagDir, 'sketch.failed.d');
    if (!fs.existsSync(failedMap) || !fs.existsSync(failedDeps)) throw e;
    ble = { map: fs.readFileSync(failedMap), deps: fs.readFileSync(failedDeps), error: e.message };
    console.log(`BLE link did not complete (${String(e.message).split('\n').find((l) => /error:/.test(l))?.trim() ?? e.message.slice(0, 120)})`);
  }
  console.log(`demo build ${demo.elfBytes} B sha ${demo.elfSha256.slice(0, 16)}…`);
  console.log(bleLinked
    ? `BLE  build ${ble.elfBytes} B sha ${ble.elfSha256.slice(0, 16)}…`
    : 'BLE  build: link overflowed IRAM (map/deps still harvested for the pack)');
  const forceKeep = packHeaders(current.files);
  const forceKeepMembers = packMembers(current.files);
  const r = pruneEsp32ClassicPack({
    inPack: coreFile,
    map: demo.map,
    deps: demo.deps,
    extraMap: [ble.map],
    extraDeps: [ble.deps],
    forceKeep,
    forceKeepMembers,
    canary: 'sketch.ino',
  });
  const check = verifyPackBuffer(r.buf, { expectedFlagsHash: readPlan(coreFile).flagsHash });
  if (!check.ok) throw new Error(`esp32: rebuilt pack failed verification: ${check.errors.join('; ')}`);
  const rebuilt = deserializePack(r.buf);
  const keptHeaderSet = new Set(packHeaders(rebuilt.files));
  const missing = forceKeep.filter((h) => !keptHeaderSet.has(h));
  if (missing.length) throw new Error(`esp32: rebuild dropped ${missing.length} existing headers (${missing[0]})`);
  const keptMembers = new Set(packMembers(rebuilt.files).map((e) => `${e.archive}:${e.member}`));
  const lost = forceKeepMembers.filter((e) => !keptMembers.has(`${e.archive}:${e.member}`));
  if (lost.length) throw new Error(`esp32: rebuild dropped ${lost.length} existing archive members (${lost[0].archive}:${lost[0].member})`);
  console.log(`${r.stats.originalBytes} -> ${r.stats.prunedBytes} B · headers ${r.stats.keptHeaders} · members ${r.stats.keptMembers} · omitted ${r.omitted.headerCount}/${r.omitted.archiveMemberCount}`);
  console.log(`new sha256 ${sha256(r.buf)}`);
  writePack(outFile, r.buf);

  // Byte-exactness gate: the rebuilt pack must still reproduce the reference
  // demo ELF. When the BLE link completed, it must also reproduce that ELF.
  if (!DRY) {
    const demoPruned = await runClassicBuild({ corePack: outFile, libs: CLASSIC.libs });
    if (demoPruned.elfSha256 !== CLASSIC.expectedElfSha256) {
      throw new Error(`esp32: rebuilt pruned pack changed the reference demo ELF (${demoPruned.elfSha256} != ${CLASSIC.expectedElfSha256})`);
    }
    console.log(`exact demo ELF ${demoPruned.elfSha256.slice(0, 16)}…`);
    if (bleLinked) {
      const blePruned = await runClassicBuild({ corePack: outFile, sketch: CLASSIC_BLE_SKETCH, libs: CLASSIC_BLE_LIBS });
      if (blePruned.elfSha256 !== ble.elfSha256) {
        throw new Error(`esp32: rebuilt pruned pack changed the BLE ELF (${blePruned.elfSha256} != ${ble.elfSha256})`);
      }
      console.log(`exact BLE ELF ${blePruned.elfSha256.slice(0, 16)}…`);
    } else {
      // Prove the rebuilt pruned pack reaches the same real IRAM error: the
      // compile and link must both run, and only the lld IRAM limit may stop
      // it. A compile failure or a pack-omission error is not this evidence.
      let failure = null;
      try {
        await runClassicBuild({ corePack: outFile, sketch: CLASSIC_BLE_SKETCH, libs: CLASSIC_BLE_LIBS });
      } catch (e) { failure = e.message; }
      if (!failure) {
        throw new Error('esp32: pruned BLE build unexpectedly linked where the full pack overflowed; re-check the IRAM evidence');
      }
      if (!/link failed/.test(failure)) {
        throw new Error(`esp32: pruned BLE build failed before the link (pack content is incomplete): ${failure.slice(0, 600)}`);
      }
      if (!/IRAM0 segment data does not fit|overflowed by \d+ bytes/i.test(failure)) {
        throw new Error(`esp32: pruned BLE link failed on something other than the IRAM limit: ${failure.slice(0, 600)}`);
      }
      console.log('pruned BLE build compiles and reaches the same real IRAM overflow (no omission error)');
    }
  }
}

function readPlan(coreFile) {
  return deserializePack(fs.readFileSync(coreFile)).plan;
}
