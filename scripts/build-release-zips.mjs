#!/usr/bin/env node
/**
 * Build release ZIP archives:
 *   1. Single complete Clang archive:
 *        arduino-compiler-wasm-v<version>-all.zip
 *   2. Separate Clang per-family archives (with core + library packs + built-ins):
 *        arduino-compiler-wasm-v<version>-clang-<family>.zip
 *   3. Separate GCC per-family archives (with manifests, libraries, built-ins,
 *      optional GCC-WASM bundles from --gcc-dir, and GPL-3.0 *-source.tar notice):
 *        arduino-compiler-wasm-v<version>-gcc-<family>.zip
 *   4. Checksums file:
 *        SHA256SUMS.txt
 *
 * Streams relative paths directly into `zip -q -1 -@` from the repo root so no
 * multi-GB staging copy is needed.
 *
 * Usage:
 *   node scripts/build-release-zips.mjs [--version 0.1.0] [--out release-zips]
 *     [--gcc-dir path/to/gcc-bundles] [--only all,clang-avr,gcc-avr,...] [--dry-run]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GITHUB_ASSET_LIMIT_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB

const WEB_EXCLUDE_RE = /^test-.*\.mjs$|-REPORT\.json$|^PUBLISH-DRY-RUN\.json$|^SITE-SIZE\.json$|^pages-unpublished\.json$|^package(?:-lock)?\.json$/;

const TOOLCHAIN_LICENSES = [
  'toolchain/ATTRIBUTION-clang-wasm.md',
  'toolchain/LICENSE-LLVM.txt',
  'toolchain/LICENSE-MIT-clang-headers.txt',
  'toolchain/LICENSE-wasi-libc.txt',
];

const PACKS_TOP_FILES = [
  'dist/packs/catalog.json',
  'dist/packs/pack.manifest.json',
  'dist/packs/pack-report.json',
];

const SHARED_AVR_LIBS = [
  'dist/packs/libs/eeprom',
  'dist/packs/libs/hid',
  'dist/packs/libs/spi',
  'dist/packs/libs/softwareserial',
  'dist/packs/libs/wire',
];

const GCC_META_FILES = [
  'data/gcc-wasm-toolchain-manifest.json',
  'data/gcc-wasm-builtins.json',
  'data/gcc-wasm-library-index.json',
  'data/gcc-wasm-verified.json',
  'data/gcc-wasm-matrix.json',
  'docs/gcc-wasm.md',
  'docs/gcc-wasm-gpl-notice.md',
];

const FAMILY_ORDER = ['avr', 'rp2040', 'stm32', 'esp32-xtensa', 'esp32-rv32', 'renesas'];

const FAMILY_TO_GCC_KEYS = {
  avr: ['avr'],
  rp2040: ['rp2040-arm', 'rp2350-riscv'],
  stm32: ['stm32'],
  'esp32-xtensa': ['esp32-xtensa-classic', 'esp32-xtensa-s3'],
  'esp32-rv32': ['esp32-rv32', 'esp32-s31'],
  renesas: ['renesas'],
};

const ESP32_XTENSA_SLUGS = new Set(['esp32-esp32-esp32', 'esp32-esp32-esp32s3']);
function isEsp32XtensaName(name) {
  return ESP32_XTENSA_SLUGS.has(name)
    || (/(^|-)esp32($|-)|esp32s3/.test(name) && !/esp32(c3|c5|c6|h2|p4|s31)/.test(name));
}

function parseArgs(argv) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const opts = {
    version: String(pkg.version || '0.0.0').replace(/^v/, ''),
    out: path.join(ROOT, 'release-zips'),
    gccDir: null,
    plansDir: null,
    only: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--version' && argv[i + 1]) opts.version = argv[++i].replace(/^v/, '');
    else if (a === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === '--gcc-dir' && argv[i + 1]) opts.gccDir = path.resolve(argv[++i]);
    else if (a === '--plans-dir' && argv[i + 1]) opts.plansDir = path.resolve(argv[++i]);
    else if (a === '--only' && argv[i + 1]) {
      opts.only = new Set(argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/build-release-zips.mjs [--version X.Y.Z] [--out DIR] [--gcc-dir DIR] [--plans-dir DIR] [--only all,clang-avr,gcc-avr,...] [--dry-run]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

function walkFiles(relDir, filter = () => true, acc = []) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return acc;
  const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    const relPath = path.posix.join(relDir.replace(/\\/g, '/'), ent.name);
    if (!filter(relPath, ent)) continue;
    if (ent.isDirectory()) walkFiles(relPath, filter, acc);
    else if (ent.isFile()) acc.push(relPath);
  }
  return acc;
}

function addIfExists(relPath, acc) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isFile()) acc.push(relPath.replace(/\\/g, '/'));
  else if (st.isDirectory()) walkFiles(relPath, () => true, acc);
}

function dedupeSorted(list) {
  return [...new Set(list)].sort();
}

function totalBytes(relFiles, baseDir = ROOT) {
  let sum = 0;
  for (const f of relFiles) {
    sum += fs.statSync(path.join(baseDir, f)).size;
  }
  return sum;
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function loadGccManifest() {
  const p = path.join(ROOT, 'data/gcc-wasm-toolchain-manifest.json');
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function collectCommonRuntimeFiles() {
  const files = [];
  walkFiles('web', (_rel, ent) => {
    if (ent.isDirectory() && ent.name === 'node_modules') return false;
    if (ent.isFile() && WEB_EXCLUDE_RE.test(ent.name)) return false;
    return true;
  }, files);
  walkFiles('src/engine', () => true, files);
  addIfExists('data/fqbns.json', files);
  addIfExists('data/core-libraries.json', files);
  addIfExists('libraries/index.json', files);
  for (const f of GCC_META_FILES) addIfExists(f, files);
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md']) addIfExists(f, files);
  return files;
}

function collectClangSharedFiles() {
  const files = [];
  walkFiles('toolchain/clang-v3', () => true, files);
  for (const f of TOOLCHAIN_LICENSES) addIfExists(f, files);
  for (const f of PACKS_TOP_FILES) addIfExists(f, files);
  return files;
}

function collectFamilySlugs() {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
  const map = new Map();
  for (const fam of FAMILY_ORDER) map.set(fam, []);
  for (const board of reg.fqbns || []) {
    let fam = board.family;
    if (fam === 'esp32') fam = ESP32_XTENSA_SLUGS.has(board.slug) ? 'esp32-xtensa' : 'esp32-rv32';
    if (!map.has(fam)) map.set(fam, []);
    map.get(fam).push(board.slug);
  }
  return map;
}

function collectFamilyPackFiles(family, familySlugs = new Map()) {
  const files = [];
  if (family === 'avr') {
    addIfExists('dist/packs/cores/avr', files);
    addIfExists('dist/packs/pruned/avr', files);
    for (const lib of SHARED_AVR_LIBS) addIfExists(lib, files);
    addIfExists('dist/gcc-fallback', files);
  } else if (family === 'rp2040') {
    addIfExists('dist/packs/cores/rp2040', files);
    addIfExists('dist/packs/pruned/rp2040', files);
    addIfExists('dist/packs/family/rp2040', files);
    addIfExists('dist/packs/libs/rp2040', files);
    const pack100Dir = path.join(ROOT, 'dist/pack100');
    if (fs.existsSync(pack100Dir)) {
      for (const name of fs.readdirSync(pack100Dir)) {
        if (name.startsWith('rp2040-') || name === 'build-ledger.json' || name === 'sources.json') {
          addIfExists(`dist/pack100/${name}`, files);
        }
      }
    }
  } else if (family === 'stm32') {
    addIfExists('dist/packs/cores/stm32', files);
    addIfExists('dist/packs/pruned/stm32', files);
    addIfExists('dist/packs/libs/stm32', files);
  } else if (family === 'esp32-xtensa' || family === 'esp32-rv32') {
    const wantXt = family === 'esp32-xtensa';
    const matchName = (n) => (wantXt ? isEsp32XtensaName(n) : !isEsp32XtensaName(n));
    for (const root of ['dist/packs/cores/esp32', 'dist/packs/pruned/esp32']) {
      const absRoot = path.join(ROOT, root);
      if (!fs.existsSync(absRoot)) continue;
      for (const ver of fs.readdirSync(absRoot)) {
        const verDir = path.join(absRoot, ver);
        if (!fs.statSync(verDir).isDirectory()) continue;
        for (const chip of fs.readdirSync(verDir)) {
          if (matchName(chip)) addIfExists(`${root}/${ver}/${chip}`, files);
        }
      }
    }
    const libsDir = path.join(ROOT, 'dist/packs/libs/esp32');
    if (fs.existsSync(libsDir)) {
      for (const entry of fs.readdirSync(libsDir)) {
        if (matchName(entry)) addIfExists(`dist/packs/libs/esp32/${entry}`, files);
      }
    }
    addIfExists('dist/packs/family/esp32', files);
    addIfExists('dist/packs/aux/esp32', files);
  } else if (family === 'renesas') {
    addIfExists('dist/packs/cores/renesas_uno', files);
    addIfExists('dist/packs/pruned/renesas_uno', files);
    addIfExists('dist/packs/libs/renesas', files);
    const pack100Dir = path.join(ROOT, 'dist/pack100');
    if (fs.existsSync(pack100Dir)) {
      for (const name of fs.readdirSync(pack100Dir)) {
        if (name.startsWith('arduino-renesas-') || name === 'build-ledger.json' || name === 'sources.json') {
          addIfExists(`dist/pack100/${name}`, files);
        }
      }
    }
  } else {
    throw new Error(`Unsupported family: ${family}`);
  }
  for (const slug of familySlugs.get(family) || []) {
    addIfExists(`eval/pack100/packs/${slug}`, files);
  }
  return files;
}

function collectAllClangFiles() {
  const files = [...collectCommonRuntimeFiles(), ...collectClangSharedFiles()];
  walkFiles('data/fqbns', () => true, files);
  for (const sub of ['dist/packs', 'dist/pack100', 'dist/gcc-fallback', 'eval/pack100/packs']) {
    walkFiles(sub, (_rel, ent) => {
      if (ent.isDirectory() && ent.name === '.work') return false;
      return true;
    }, files);
  }
  return dedupeSorted(files);
}

function collectClangFamilyFiles(family, familySlugs) {
  const files = [...collectCommonRuntimeFiles(), ...collectClangSharedFiles()];
  for (const slug of familySlugs.get(family) || []) {
    addIfExists(`data/fqbns/${slug}`, files);
  }
  files.push(...collectFamilyPackFiles(family, familySlugs));
  return dedupeSorted(files);
}

function collectGccFamilyFiles(family, familySlugs) {
  const files = [...collectCommonRuntimeFiles()];
  for (const f of PACKS_TOP_FILES) addIfExists(f, files);
  for (const slug of familySlugs.get(family) || []) {
    addIfExists(`data/fqbns/${slug}`, files);
  }
  files.push(...collectFamilyPackFiles(family, familySlugs));
  return dedupeSorted(files);
}

function buildGplSourceNotice(family, version, manifest) {
  const keys = FAMILY_TO_GCC_KEYS[family] || [];
  const entries = keys
    .map((k) => ({ key: k, info: manifest?.toolchains?.[k] }))
    .filter((x) => x.info);
  const lines = [
    `# arduino-compiler-wasm v${version} — GCC-WASM (${family}) GPL-3.0 Source Notice`,
    '',
    'GCC and GNU binutils are licensed under GPL-3.0-or-later.',
    'Every published binary bundle MUST be accompanied by its corresponding source tarball (*-source.tar).',
    'See docs/gcc-wasm-gpl-notice.md for full hosting, CORS, and compliance details.',
    '',
    '## Toolchains for this family',
    '',
  ];
  for (const { key, info } of entries) {
    const sourceTar = info.tarball ? info.tarball.replace(/\.tar\.gz$/, '-source.tar') : `${key}-source.tar`;
    lines.push(`- **${key}**`);
    lines.push(`  - GCC version: \`${info.gccVersion}\``);
    lines.push(`  - Prefix: \`${info.prefix}\``);
    lines.push(`  - Binary tarball: \`${info.tarball}\``);
    lines.push(`  - Corresponding source tarball: \`${sourceTar}\``);
    if (info.source) lines.push(`  - Upstream source: \`${info.source}\``);
    if (info.buildRunId) lines.push(`  - Build CI run: https://github.com/danish9661/arduino-compiler-wasm/actions/runs/${info.buildRunId}`);
    if (info.verifyRunId) lines.push(`  - Verify CI run: https://github.com/danish9661/arduino-compiler-wasm/actions/runs/${info.verifyRunId}`);
    lines.push(`  - Packager: \`${info.packager}\``);
    lines.push('');
  }
  lines.push('## Libraries & Built-ins');
  lines.push('- Built-in library index: `data/gcc-wasm-builtins.json`');
  lines.push('- Third-party source library index: `data/gcc-wasm-library-index.json`');
  lines.push('- Browser IndexedDB cache & resolver: `web/gcc-lib-cache.js`, `web/gcc-resolver.js`');
  lines.push('');
  return lines.join('\n');
}

function findExternalGccFiles(gccDir, family, manifest) {
  if (!gccDir || !fs.existsSync(gccDir)) return [];
  const keys = FAMILY_TO_GCC_KEYS[family] || [];
  const wanted = new Set();
  for (const k of keys) {
    const tb = manifest?.toolchains?.[k]?.tarball;
    if (tb) {
      wanted.add(tb);
      wanted.add(tb.replace(/\.tar\.gz$/, '-source.tar'));
      wanted.add(tb.replace(/\.tar\.gz$/, '-source.tar.gz'));
    }
  }
  if (family === 'rp2040') {
    wanted.add('pioasm-wasm-2.2.0.tar.gz');
    wanted.add('picotool-wasm-2.2.0.tar.gz');
  }
  const found = [];
  const candidates = [gccDir, path.join(gccDir, family)];
  for (const dir of candidates) {
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      if (wanted.has(ent.name) || ent.name === 'SHA256SUMS' || ent.name === 'SHA256SUMS.txt') {
        found.push(path.join(dir, ent.name));
      }
    }
  }
  return [...new Set(found)];
}

function createZip(zipPath, relFiles, cwd = ROOT) {
  return new Promise((resolve, reject) => {
    const proc = spawn('zip', ['-q', '-1', '-@', zipPath], {
      cwd,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`zip exited with code ${code} for ${zipPath}`));
    });
    proc.stdin.on('error', (err) => {
      if (err.code !== 'EPIPE') reject(err);
    });
    for (const f of relFiles) proc.stdin.write(`${f}\n`);
    proc.stdin.end();
  });
}

function addFilesToZip(zipPath, relFiles, cwd) {
  return new Promise((resolve, reject) => {
    const proc = spawn('zip', ['-q', '-1', '-g', '-@', zipPath], {
      cwd,
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`zip -g exited with code ${code} for ${zipPath}`));
    });
    proc.stdin.on('error', (err) => {
      if (err.code !== 'EPIPE') reject(err);
    });
    for (const f of relFiles) proc.stdin.write(`${f}\n`);
    proc.stdin.end();
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const familySlugs = collectFamilySlugs();
  const gccManifest = loadGccManifest();

  const targets = [
    { name: 'all', kind: 'clang-all', family: null, files: () => collectAllClangFiles() },
    ...FAMILY_ORDER.map((fam) => ({
      name: `clang-${fam}`,
      kind: 'clang',
      family: fam,
      files: () => collectClangFamilyFiles(fam, familySlugs),
    })),
    ...FAMILY_ORDER.map((fam) => ({
      name: `gcc-${fam}`,
      kind: 'gcc',
      family: fam,
      files: () => collectGccFamilyFiles(fam, familySlugs),
    })),
  ].filter((t) => !opts.only || opts.only.has(t.name));

  if (targets.length === 0) {
    throw new Error('No targets selected.');
  }

  if (!opts.dryRun) {
    fs.mkdirSync(opts.out, { recursive: true });
  }

  const results = [];
  for (const target of targets) {
    const files = target.files();
    let rawBytes = totalBytes(files);
    const extGcc = target.kind === 'gcc' ? findExternalGccFiles(opts.gccDir, target.family, gccManifest) : [];
    for (const p of extGcc) rawBytes += fs.statSync(p).size;

    const filename = `arduino-compiler-wasm-v${opts.version}-${target.name}.zip`;
    const zipPath = path.join(opts.out, filename);

    if (opts.dryRun) {
      const extraNote = target.kind === 'gcc'
        ? ` + GPL-3.0-SOURCE-NOTICE.txt${extGcc.length ? ` + ${extGcc.length} bundle file(s)` : ''}`
        : '';
      console.log(`[dry-run] ${filename}: ${files.length} files, ${formatMB(rawBytes)} uncompressed${extraNote}`);
      results.push({ name: target.name, filename, files: files.length + (target.kind === 'gcc' ? 1 + extGcc.length : 0), rawBytes, zipBytes: null, sha256: null });
      continue;
    }

    process.stdout.write(`Building ${filename} (${files.length} files, ${formatMB(rawBytes)} raw)... `);
    const start = Date.now();
    fs.rmSync(zipPath, { force: true });
    await createZip(zipPath, files, ROOT);

    if (target.kind === 'clang') {
      const brFiles = files.filter((f) => f.endsWith('.tar.br'));
      if (brFiles.length) {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `acw-gz-${target.name}-`));
        try {
          const gzRels = [];
          for (const relBr of brFiles) {
            const relGz = relBr.slice(0, -7) + '.tar.gz';
            const dest = path.join(tmpDir, relGz);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            const tarBuf = zlib.brotliDecompressSync(fs.readFileSync(path.join(ROOT, relBr)));
            fs.writeFileSync(dest, zlib.gzipSync(tarBuf, { level: 6 }));
            gzRels.push(relGz);
          }
          await addFilesToZip(zipPath, gzRels, tmpDir);
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
    }

    if (target.kind === 'gcc') {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `acw-gcc-${target.family}-`));
      try {
        const noticeRel = 'GPL-3.0-SOURCE-NOTICE.txt';
        fs.writeFileSync(path.join(tmpDir, noticeRel), buildGplSourceNotice(target.family, opts.version, gccManifest));
        const extraRels = [noticeRel];
        if (extGcc.length) {
          fs.mkdirSync(path.join(tmpDir, 'toolchain/gcc-wasm'), { recursive: true });
          for (const abs of extGcc) {
            const rel = path.posix.join('toolchain/gcc-wasm', path.basename(abs));
            fs.copyFileSync(abs, path.join(tmpDir, rel));
            extraRels.push(rel);
          }
        }
        if (opts.plansDir && fs.existsSync(opts.plansDir)) {
          const familyPrefixes = {
            renesas: ['browser-plan-renesas-'],
            stm32: ['browser-plan-stm32-'],
            rp2040: ['browser-plan-rp2040-', 'browser-plan-rp2350-'],
            'esp32-xtensa': ['browser-plan-esp32-classic', 'browser-plan-esp32-s3'],
            'esp32-rv32': ['browser-plan-esp32-c3', 'browser-plan-esp32-c6', 'browser-plan-esp32-h2', 'browser-plan-esp32-p4'],
          }[target.family] || [];
          for (const entry of fs.readdirSync(opts.plansDir)) {
            if (!familyPrefixes.some((p) => entry.startsWith(p))) continue;
            const srcDir = path.join(opts.plansDir, entry);
            if (!fs.statSync(srcDir).isDirectory()) continue;
            const planKey = entry.replace(/^browser-plan-/, '');
            const dstDir = path.join(tmpDir, 'toolchain/gcc-plans', planKey);
            fs.mkdirSync(dstDir, { recursive: true });
            for (const f of fs.readdirSync(srcDir)) {
              const abs = path.join(srcDir, f);
              if (!fs.statSync(abs).isFile()) continue;
              const rel = path.posix.join('toolchain/gcc-plans', planKey, f);
              fs.copyFileSync(abs, path.join(tmpDir, rel));
              extraRels.push(rel);
            }
          }
        }
        await addFilesToZip(zipPath, extraRels, tmpDir);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    const zipBytes = fs.statSync(zipPath).size;
    const sha256 = await sha256File(zipPath);
    const secs = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`${formatMB(zipBytes)} (${secs}s) sha256:${sha256.slice(0, 12)}`);

    if (zipBytes > GITHUB_ASSET_LIMIT_BYTES) {
      throw new Error(`${filename} is ${formatMB(zipBytes)}, which exceeds the 2 GiB GitHub Release asset limit.`);
    }

    results.push({
      name: target.name,
      filename,
      files: files.length + (target.kind === 'gcc' ? 1 + extGcc.length : 0),
      rawBytes,
      zipBytes,
      sha256,
    });
  }

  if (!opts.dryRun) {
    const sumsPath = path.join(opts.out, 'SHA256SUMS.txt');
    const lines = results.map((r) => `${r.sha256}  ${r.filename}\n`);
    fs.writeFileSync(sumsPath, lines.join(''));
    console.log(`Wrote ${sumsPath}`);

    const summaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (summaryPath) {
      const md = [
        `### Release ZIPs (v${opts.version})`,
        '',
        '| Archive | Files | Uncompressed | ZIP Size | SHA-256 |',
        '|---|---:|---:|---:|---|',
        ...results.map((r) => `| \`${r.filename}\` | ${r.files} | ${formatMB(r.rawBytes)} | ${formatMB(r.zipBytes)} | \`${r.sha256}\` |`),
        '',
        'GCC-WASM bundles are licensed under **GPL-3.0-or-later**. See `GPL-3.0-SOURCE-NOTICE.txt` inside each `-gcc-<family>.zip` and `docs/gcc-wasm-gpl-notice.md` for corresponding `*-source.tar` details.',
        '',
      ].join('\n');
      fs.appendFileSync(summaryPath, md);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
