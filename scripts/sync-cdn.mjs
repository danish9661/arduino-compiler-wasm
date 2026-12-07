#!/usr/bin/env node
/**
 * Sync heavy static assets (toolchain + core/library packs) to an S3-compatible
 * CDN / Cloudflare R2 bucket while keeping GitHub as the source-of-truth backup.
 *
 * Usage:
 *   node scripts/sync-cdn.mjs --dry-run
 *   R2_ENDPOINT=https://<account>.r2.cloudflarestorage.com \
 *     node scripts/sync-cdn.mjs --bucket arduino-compiler-wasm
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run') || !args.includes('--bucket');
const bucketIdx = args.indexOf('--bucket');
const bucket = bucketIdx >= 0 ? args[bucketIdx + 1] : (process.env.R2_BUCKET || 'arduino-compiler-wasm');
const endpoint = process.env.R2_ENDPOINT || process.env.S3_ENDPOINT || '';

const IMMUTABLE = 'public, max-age=31536000, immutable';

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.work') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

const uploads = [];

// 1. Toolchain (clang.wasm compressed with Brotli + include.tgz)
const clangWasm = path.join(ROOT, 'toolchain/clang-v3/clang.wasm');
const includeTgz = path.join(ROOT, 'toolchain/clang-v3/include.tgz');
if (fs.existsSync(clangWasm)) {
  uploads.push({
    local: clangWasm,
    key: 'toolchain/clang-v3/clang.wasm',
    contentType: 'application/wasm',
    contentEncoding: 'br',
    brotli: true,
    bytes: fs.statSync(clangWasm).size,
  });
}
if (fs.existsSync(includeTgz)) {
  uploads.push({
    local: includeTgz,
    key: 'toolchain/clang-v3/include.tgz',
    contentType: 'application/gzip',
    contentEncoding: null,
    brotli: false,
    bytes: fs.statSync(includeTgz).size,
  });
}

// 2. Core packs, pack100/extension packs, gcc-fallback, stm32 sysroot
for (const dir of ['dist/packs', 'dist/pack100', 'dist/gcc-fallback']) {
  for (const file of walk(path.join(ROOT, dir))) {
    if (!/\.(?:tar\.br|tar\.gz|json)$/.test(file)) continue;
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const isJson = rel.endsWith('.json');
    uploads.push({
      local: file,
      key: rel,
      contentType: isJson ? 'application/json' : 'application/octet-stream',
      contentEncoding: null,
      brotli: false,
      bytes: fs.statSync(file).size,
    });
  }
}

const sysroot = path.join(ROOT, 'web/stm32-sysroot.tar.br');
if (fs.existsSync(sysroot)) {
  uploads.push({
    local: sysroot,
    key: 'stm32-sysroot.tar.br',
    contentType: 'application/octet-stream',
    contentEncoding: null,
    brotli: false,
    bytes: fs.statSync(sysroot).size,
  });
}

const totalBytes = uploads.reduce((s, u) => s + u.bytes, 0);
console.log(`CDN sync plan: ${uploads.length} files, ${(totalBytes / 1e6).toFixed(1)} MB raw`);
console.log(`Bucket: s3://${bucket}${endpoint ? ` (endpoint: ${endpoint})` : ''}`);

if (dryRun) {
  for (const u of uploads.slice(0, 8)) {
    console.log(`  [dry-run] ${u.key} (${u.bytes} B, type=${u.contentType}${u.contentEncoding ? `, enc=${u.contentEncoding}` : ''})`);
  }
  if (uploads.length > 8) console.log(`  ... and ${uploads.length - 8} more files`);
  process.exit(0);
}

const tmpDir = path.join(ROOT, '.tmp-cdn-sync');
fs.mkdirSync(tmpDir, { recursive: true });
try {
  for (const u of uploads) {
    let src = u.local;
    if (u.brotli) {
      src = path.join(tmpDir, path.basename(u.local) + '.br');
      const raw = fs.readFileSync(u.local);
      const compressed = zlib.brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
      });
      fs.writeFileSync(src, compressed);
      console.log(`Compressed ${u.key}: ${(raw.length / 1e6).toFixed(1)} MB -> ${(compressed.length / 1e6).toFixed(1)} MB (br)`);
    }
    const awsArgs = [
      's3', 'cp', src, `s3://${bucket}/${u.key}`,
      '--cache-control', IMMUTABLE,
      '--content-type', u.contentType,
      ...(u.contentEncoding ? ['--content-encoding', u.contentEncoding] : []),
      ...(endpoint ? ['--endpoint-url', endpoint] : []),
    ];
    execFileSync('aws', awsArgs, { stdio: 'inherit' });
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
