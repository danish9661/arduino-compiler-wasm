#!/usr/bin/env node
/**
 * Build release ZIP archives:
 *   1. Single complete archive:  arduino-compiler-wasm-v<version>-all.zip
 *   2. Per-board-type archives:  arduino-compiler-wasm-v<version>-<family>.zip
 *      for each family in: avr, rp2040, stm32, esp32, renesas
 *   3. Checksums file:           SHA256SUMS.txt
 *
 * Uses `zip -q -1 -@` streaming relative paths from the repo root so no
 * multi-GB staging copy is needed.
 *
 * Usage:
 *   node scripts/build-release-zips.mjs [--version 0.1.0] [--out release-zips] [--only all,avr] [--dry-run]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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

const FAMILY_ORDER = ['avr', 'rp2040', 'stm32', 'esp32', 'renesas'];

function parseArgs(argv) {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const opts = {
    version: String(pkg.version || '0.0.0').replace(/^v/, ''),
    out: path.join(ROOT, 'release-zips'),
    only: null,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--version' && argv[i + 1]) opts.version = argv[++i].replace(/^v/, '');
    else if (a === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === '--only' && argv[i + 1]) {
      opts.only = new Set(argv[++i].split(',').map((s) => s.trim()).filter(Boolean));
    } else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/build-release-zips.mjs [--version X.Y.Z] [--out DIR] [--only all,avr,...] [--dry-run]');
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

function totalBytes(relFiles) {
  let sum = 0;
  for (const f of relFiles) {
    sum += fs.statSync(path.join(ROOT, f)).size;
  }
  return sum;
}

function formatMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function collectCommonFiles() {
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
  walkFiles('toolchain/clang-v3', () => true, files);
  for (const f of TOOLCHAIN_LICENSES) addIfExists(f, files);
  for (const f of PACKS_TOP_FILES) addIfExists(f, files);
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'README.md']) addIfExists(f, files);
  return files;
}

function collectFamilySlugs() {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
  const map = new Map();
  for (const fam of FAMILY_ORDER) map.set(fam, []);
  for (const board of reg.fqbns || []) {
    if (!map.has(board.family)) map.set(board.family, []);
    map.get(board.family).push(board.slug);
  }
  return map;
}

function collectAllFiles() {
  const files = collectCommonFiles();
  walkFiles('data/fqbns', () => true, files);
  for (const sub of ['dist/packs', 'dist/pack100', 'dist/gcc-fallback']) {
    walkFiles(sub, (_rel, ent) => {
      if (ent.isDirectory() && ent.name === '.work') return false;
      return true;
    }, files);
  }
  return dedupeSorted(files);
}

function collectFamilyFiles(family, familySlugs) {
  const files = collectCommonFiles();
  for (const slug of familySlugs.get(family) || []) {
    addIfExists(`data/fqbns/${slug}`, files);
  }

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
  } else if (family === 'esp32') {
    addIfExists('dist/packs/cores/esp32', files);
    addIfExists('dist/packs/pruned/esp32', files);
    addIfExists('dist/packs/family/esp32', files);
    addIfExists('dist/packs/libs/esp32', files);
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

  return dedupeSorted(files);
}

function createZip(zipPath, relFiles) {
  return new Promise((resolve, reject) => {
    fs.rmSync(zipPath, { force: true });
    const proc = spawn('zip', ['-q', '-1', '-@', zipPath], {
      cwd: ROOT,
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

  const targets = [
    { name: 'all', files: () => collectAllFiles() },
    ...FAMILY_ORDER.map((fam) => ({ name: fam, files: () => collectFamilyFiles(fam, familySlugs) })),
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
    const rawBytes = totalBytes(files);
    const filename = `arduino-compiler-wasm-v${opts.version}-${target.name}.zip`;
    const zipPath = path.join(opts.out, filename);

    if (opts.dryRun) {
      console.log(`[dry-run] ${filename}: ${files.length} files, ${formatMB(rawBytes)} uncompressed`);
      results.push({ name: target.name, filename, files: files.length, rawBytes, zipBytes: null, sha256: null });
      continue;
    }

    process.stdout.write(`Building ${filename} (${files.length} files, ${formatMB(rawBytes)} raw)... `);
    const start = Date.now();
    await createZip(zipPath, files);
    const zipBytes = fs.statSync(zipPath).size;
    const sha256 = await sha256File(zipPath);
    const secs = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`${formatMB(zipBytes)} (${secs}s) sha256:${sha256.slice(0, 12)}`);

    if (zipBytes > GITHUB_ASSET_LIMIT_BYTES) {
      throw new Error(`${filename} is ${formatMB(zipBytes)}, which exceeds the 2 GiB GitHub Release asset limit.`);
    }

    results.push({ name: target.name, filename, files: files.length, rawBytes, zipBytes, sha256 });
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
      ].join('\n');
      fs.appendFileSync(summaryPath, md);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
