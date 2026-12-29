#!/usr/bin/env node
// Generate the GCC-WASM 70-board matrix and deduplicated source-based library index:
//   - data/gcc-wasm-matrix.json
//   - data/gcc-wasm-library-index.json
//
// Strategy (3-layer architecture):
//   1. Precompile only invariant core/SDK archives (`core.a`, `libfsp.a`, `libpico.a`,
//      `esp32*-libs`) per board/multilib on free GitHub Actions runners.
//   2. Compile third-party and user libraries from unmodified upstream source directly
//      inside GCC-WASM (`cc1`/`cc1plus` + `as`), never reusing precompiled Clang `.o`/`.a` packs.
//   3. Cache compiled library `.o`/`.a` artifacts in the browser's IndexedDB keyed by
//      `(name@version, gccVersion, flagsHash)` for fast repeat builds with zero flag mismatch.
//
// Usage:
//   node scripts/gen-gcc-wasm-matrix.mjs
//   node scripts/gen-gcc-wasm-matrix.mjs --check

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');

const TOOLCHAINS = {
  avr: {
    id: 'avr-gcc-7.3.0',
    prefix: 'avr',
    gccVersion: '7.3.0-atmel3.6.1-arduino7',
    binutilsVersion: '2.26',
    lto: true,
    license: 'GPL-3.0-or-later',
    packager: 'avr-objcopy -O ihex -R .eeprom',
    outputExt: 'hex',
    workflow: '.github/workflows/gcc-wasm-avr.yml',
    buildRunId: '52444063982',
    artifact: 'repath-sim/avr-toolchain-wasm@v1.1.0',
    artifactMB: 14.96,
    baseLibsStrategy: 'precompiled install.tar + core.a cached in IndexedDB',
    bareMetal: { supported: true, entry: 'main', skipInoPreprocess: true },
  },
  renesas: {
    id: 'arm-none-eabi-gcc-7.2.0',
    prefix: 'arm-none-eabi',
    gccVersion: '7.2.1 (7-2017q4)',
    binutilsVersion: '2.29.1',
    lto: false,
    license: 'GPL-3.0-or-later',
    packager: 'arm-none-eabi-objcopy -O binary -j .text -j .data',
    outputExt: 'bin',
    workflow: '.github/workflows/gcc-wasm-renesas.yml',
    buildRunId: '52444265816',
    artifact: 'renesas-gcc-wasm',
    artifactMB: 11.17,
    baseLibsStrategy: 'precompiled libfsp.a + multilib runtime .a + core.a cached in IndexedDB',
    bareMetal: { supported: true, entry: 'Reset_Handler', skipInoPreprocess: true },
  },
  stm32: {
    id: 'arm-none-eabi-gcc-14.2.0',
    prefix: 'arm-none-eabi',
    gccVersion: '14.2.0 (xpack 14.2.1-1.1)',
    binutilsVersion: '2.43.1',
    lto: false,
    license: 'GPL-3.0-or-later',
    packager: 'arm-none-eabi-objcopy -O binary',
    outputExt: 'bin',
    workflow: '.github/workflows/gcc-wasm-stm32.yml',
    buildRunId: '52445723203',
    artifact: 'stm32-gcc-wasm',
    artifactMB: 16.66,
    baseLibsStrategy: 'multilib runtime .a (grouped by CPU/FPU) + core.a cached in IndexedDB',
    bareMetal: { supported: true, entry: 'Reset_Handler', skipInoPreprocess: true },
  },
  'rp2040-arm': {
    id: 'arm-none-eabi-gcc-16.1.0',
    prefix: 'arm-none-eabi',
    gccVersion: '16.1.0 (pqt-gcc 5.0.0-9576866)',
    binutilsVersion: '2.43.1',
    lto: false,
    license: 'GPL-3.0-or-later',
    packager: 'arm-none-eabi-objcopy -O binary (picotool uf2 for .uf2)',
    outputExt: 'bin',
    workflow: '.github/workflows/gcc-wasm-rp2040.yml',
    buildRunId: '52445700813',
    artifact: 'rp2040-gcc-wasm',
    artifactMB: 18.02,
    baseLibsStrategy: 'precompiled libpico.a/liblwip.a + core.a cached in IndexedDB',
    bareMetal: { supported: true, entry: 'main', skipInoPreprocess: true },
  },
  'rp2350-riscv': {
    id: 'riscv32-unknown-elf-gcc-16.1.0',
    prefix: 'riscv32-unknown-elf',
    gccVersion: '16.1.0 (pqt-gcc-riscv 5.0.0-9576866)',
    binutilsVersion: '2.43.1',
    lto: false,
    license: 'GPL-3.0-or-later',
    packager: 'riscv32-unknown-elf-objcopy -O binary (picotool uf2 for .uf2)',
    outputExt: 'bin',
    workflow: '.github/workflows/gcc-wasm-rp2040-riscv.yml',
    buildRunId: '52445717341',
    artifact: 'rp2350-riscv-gcc-wasm',
    artifactMB: 24.43,
    baseLibsStrategy: 'precompiled libpico.a/liblwip.a + core.a cached in IndexedDB',
    bareMetal: { supported: true, entry: 'main', skipInoPreprocess: true },
  },
  'esp32-rv32': {
    id: 'riscv32-esp-elf-gcc-14.2.0',
    prefix: 'riscv32-esp-elf',
    gccVersion: 'esp-14.2.0_20260121',
    binutilsVersion: 'esp-2.43.1_20260121',
    lto: false,
    license: 'GPL-3.0-or-later',
    packager: 'esptool elf2image',
    outputExt: 'bin',
    workflow: '.github/workflows/gcc-wasm-esp32.yml',
    buildRunId: '52445729772',
    artifact: 'riscv32-esp-elf-gcc-wasm',
    artifactMB: 19.92,
    baseLibsStrategy: 'lazy per-chip esp32*-libs (.a) + core.a cached in IndexedDB',
    bareMetal: { supported: true, entry: 'app_main', skipInoPreprocess: true },
  },
  'esp32-xtensa': {
    id: 'xtensa-esp-elf-gcc-14.2.0',
    prefix: 'xtensa-esp-elf',
    gccVersion: 'esp-14.2.0_20260121',
    binutilsVersion: 'esp-2.43.1_20260121',
    lto: false,
    license: 'GPL-3.0-or-later',
    packager: 'esptool elf2image',
    outputExt: 'bin',
    workflow: '.github/workflows/gcc-wasm-esp32.yml',
    buildRunId: '52445729772',
    artifact: 'xtensa-esp-elf-gcc-wasm',
    artifactMB: 14.76,
    baseLibsStrategy: 'lazy per-chip esp32*-libs (.a) + core.a cached in IndexedDB',
    bareMetal: { supported: true, entry: 'app_main', skipInoPreprocess: true },
  },
};

// Verified strict hash-gate SHA-256 results measured on GitHub Actions against arduino-cli 1.5.1.
const VERIFIED_BOARDS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/gcc-wasm-verified.json'), 'utf8'));

function toolchainKeyFor(board) {
  if (board.family === 'avr') return 'avr';
  if (board.family === 'renesas') return 'renesas';
  if (board.family === 'stm32') return 'stm32';
  if (board.family === 'rp2040') {
    return /arch=riscv/.test(board.fqbn) ? 'rp2350-riscv' : 'rp2040-arm';
  }
  if (board.family === 'esp32') {
    return /(?:^|:)(?:esp32c3|esp32c6|esp32h2|esp32p4|esp32c5|esp32s31)(?::|$)/.test(board.fqbn)
      ? 'esp32-rv32'
      : 'esp32-xtensa';
  }
  throw new Error(`Unknown family for ${board.fqbn}`);
}

const fqbnsData = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
const sourcesData = JSON.parse(fs.readFileSync(path.join(ROOT, 'dist/pack100/sources.json'), 'utf8'));
const libIndexData = JSON.parse(fs.readFileSync(path.join(ROOT, 'libraries/index.json'), 'utf8'));

// 1. Build data/gcc-wasm-matrix.json
const boards = fqbnsData.fqbns.map((b) => {
  const tcKey = toolchainKeyFor(b);
  const tc = TOOLCHAINS[tcKey];
  const ver = VERIFIED_BOARDS[b.fqbn] ?? { status: 'ci-pending', runId: '52460760586', bytes: null, sha256: null };
  return {
    fqbn: b.fqbn,
    slug: b.slug,
    family: b.family,
    board: b.board,
    coreVersion: b.coreVersion,
    toolchainKey: tcKey,
    toolchainId: tc.id,
    prefix: tc.prefix,
    gccVersion: tc.gccVersion,
    binutilsVersion: tc.binutilsVersion,
    lto: tc.lto,
    outputExt: tc.outputExt,
    packager: tc.packager,
    flagsHash: b.libraryFlagsHash ?? b.corePack?.flagsHash ?? null,
    clangMatrixPass: true,
    gccWasmVerification: ver,
    libraryMode: 'source-with-indexeddb-cache',
    reuseClangLibraryPacks: false,
    cacheKeyTemplate: '{name}@{version}@{gccVersion}@{flagsHash}',
    bareMetal: tc.bareMetal,
    libraryManifest: b.libraryManifest ?? null,
    libraryManifestCounts: b.libraryManifestCounts ?? null,
  };
});

const summaryByToolchain = {};
const summaryByStatus = {};
for (const b of boards) {
  summaryByToolchain[b.toolchainKey] = (summaryByToolchain[b.toolchainKey] || 0) + 1;
  summaryByStatus[b.gccWasmVerification.status] = (summaryByStatus[b.gccWasmVerification.status] || 0) + 1;
}

const matrix = {
  schema: 1,
  kind: 'gcc-wasm-board-matrix',
  architecture: {
    layer1: 'Precompiled invariant base archives (core.a, libfsp.a, libpico.a, esp32*-libs) built per multilib/board in CI.',
    layer2: 'Unmodified upstream third-party and user libraries compiled from source directly by GCC-WASM (cc1/cc1plus + as).',
    layer3: 'Compiled library .o/.a artifacts cached in browser IndexedDB keyed by (name@version, gccVersion, flagsHash).',
  },
  counts: {
    totalBoards: boards.length,
    totalToolchains: Object.keys(TOOLCHAINS).length,
    byToolchain: summaryByToolchain,
    byVerificationStatus: summaryByStatus,
  },
  toolchains: TOOLCHAINS,
  boards,
};

// 2. Build data/gcc-wasm-library-index.json (deduplicated unmodified upstream sources)
const libMap = new Map();
for (const entry of libIndexData.libraries || []) {
  const key = `${entry.name}@${entry.version}`;
  let item = libMap.get(key);
  if (!item) {
    item = {
      name: entry.name,
      version: entry.version,
      builtin: Boolean(entry.builtin),
      canaryHeader: entry.canaryHeader ?? null,
      sourceSha256: entry.sourceSha256 ?? null,
      sourceUrl: null,
      architectures: null,
      families: new Set(),
      fqbnCount: 0,
      fqbns: new Set(),
      compileMode: 'source-with-indexeddb-cache',
      reuseClangPack: false,
      cacheKeyTemplate: `${entry.name}@${entry.version}@{gccVersion}@{flagsHash}`,
    };
    libMap.set(key, item);
  }
  if (entry.family) item.families.add(entry.family);
  for (const f of entry.fqbns || []) item.fqbns.add(f);
  if (!item.sourceSha256 && entry.sourceSha256) item.sourceSha256 = entry.sourceSha256;
  if (!item.canaryHeader && entry.canaryHeader) item.canaryHeader = entry.canaryHeader;
}

// Enrich with dist/pack100/sources.json metadata (URL, architectures, includes).
for (const [k, s] of Object.entries(sourcesData.sources || {})) {
  const key = `${s.name}@${s.version}`;
  let item = libMap.get(key);
  if (!item) {
    item = {
      name: s.name,
      version: s.version,
      builtin: false,
      canaryHeader: s.props?.includes ?? null,
      sourceSha256: null,
      sourceUrl: null,
      architectures: null,
      families: new Set(),
      fqbnCount: 0,
      fqbns: new Set(),
      compileMode: 'source-with-indexeddb-cache',
      reuseClangPack: false,
      cacheKeyTemplate: `${s.name}@${s.version}@{gccVersion}@{flagsHash}`,
    };
    libMap.set(key, item);
  }
  if (s.props?.url) item.sourceUrl = s.props.url;
  if (s.props?.architectures) item.architectures = s.props.architectures;
  if (!item.canaryHeader && s.props?.includes) item.canaryHeader = s.props.includes;
}

const libraries = [...libMap.values()]
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
  .map((item) => ({
    name: item.name,
    version: item.version,
    builtin: item.builtin,
    canaryHeader: item.canaryHeader,
    sourceSha256: item.sourceSha256,
    sourceUrl: item.sourceUrl,
    architectures: item.architectures,
    families: [...item.families].sort(),
    fqbnCount: item.fqbns.size,
    compileMode: item.compileMode,
    reuseClangPack: item.reuseClangPack,
    cacheKeyTemplate: item.cacheKeyTemplate,
  }));

const gccLibIndex = {
  schema: 1,
  kind: 'gcc-wasm-library-index',
  note: 'All libraries compile from unmodified upstream source in GCC-WASM and cache .o/.a in IndexedDB keyed by (name@version, gccVersion, flagsHash). Precompiled Clang packs are never reused.',
  counts: {
    uniqueLibraries: libraries.length,
    sourceIndexEntries: Object.keys(sourcesData.sources || {}).length,
    clangPackEntriesCollapsed: (libIndexData.libraries || []).length,
    withSourceSha256: libraries.filter((l) => l.sourceSha256).length,
    withSourceUrl: libraries.filter((l) => l.sourceUrl).length,
  },
  libraries,
};

const outputs = [
  [path.join(ROOT, 'data/gcc-wasm-matrix.json'), JSON.stringify(matrix, null, 2) + '\n'],
  [path.join(ROOT, 'data/gcc-wasm-library-index.json'), JSON.stringify(gccLibIndex, null, 2) + '\n'],
];

if (CHECK) {
  let ok = true;
  for (const [p, content] of outputs) {
    if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== content) {
      console.error(`STALE: ${path.relative(ROOT, p)}`);
      ok = false;
    }
  }
  if (!ok) process.exit(1);
  console.log('OK: gcc-wasm-matrix.json and gcc-wasm-library-index.json are up to date.');
} else {
  for (const [p, content] of outputs) {
    fs.writeFileSync(p, content);
    console.log(`WROTE ${path.relative(ROOT, p)} (${content.length} B)`);
  }
  console.log('Matrix summary:', matrix.counts);
  console.log('Library index summary:', gccLibIndex.counts);
}
