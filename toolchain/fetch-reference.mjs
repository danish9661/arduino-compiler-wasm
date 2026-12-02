#!/usr/bin/env node
// Fetch the hash-pinned REFERENCE clang-v3 toolchain into a permanent cache outside the repo.
//   node toolchain/fetch-reference.mjs
// Prefers the vendored bootstrap copy under toolchain/clang-v3/ and falls back
// to the Pages mirror. Re-running is idempotent; a wrong size/hash is refused
// and re-downloaded once.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.join(HERE, 'reference-cache.json'), 'utf8'));
const dir = manifest.location;
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

// The reference set is exactly these two files. bundle.json is not needed:
// its 286 headers duplicate include.tgz and its /firmware payload is
// proprietary. Refuse a manifest that would reintroduce it.
const ALLOWED = new Set(['clang.wasm', 'include.tgz']);
for (const f of manifest.files) {
  if (!ALLOWED.has(f.name)) throw new Error(`reference-cache.json: unexpected toolchain file ${f.name}`);
}
if (manifest.files.length !== ALLOWED.size) {
  throw new Error(`reference-cache.json: expected ${ALLOWED.size} toolchain files, got ${manifest.files.length}`);
}

fs.mkdirSync(dir, { recursive: true });
const staleBundle = path.join(dir, 'bundle.json');
if (fs.existsSync(staleBundle)) {
  console.log(`IGNORE stale bundle.json (${fs.statSync(staleBundle).size} B) — not fetched or used`);
}
let ok = true;
for (const f of manifest.files) {
  const dest = path.join(dir, f.name);
  const valid = fs.existsSync(dest) && fs.statSync(dest).size === f.bytes && sha(dest) === f.sha256;
  if (valid) {
    console.log(`OK    ${f.name} (${f.bytes} B, sha ${f.sha256.slice(0, 12)}…)`);
    continue;
  }
  const bootstrap = manifest.bootstrapDir
    ? path.join(HERE, '..', manifest.bootstrapDir, f.name)
    : null;
  if (bootstrap && fs.existsSync(bootstrap)
      && fs.statSync(bootstrap).size === f.bytes && sha(bootstrap) === f.sha256) {
    console.log(`COPY  ${f.name} from vendored bootstrap`);
    fs.copyFileSync(bootstrap, dest);
    continue;
  }
  console.log(`FETCH ${f.name} -> ${dest}`);
  const url = manifest.urlBase + f.name;
  const r = spawnSync('curl', ['-fsSL', '--compressed', '--max-time', '300', '-o', dest, url], { encoding: 'utf8' });
  if (r.status !== 0) {
    console.error(`curl failed for ${url}: ${r.stderr}`);
    ok = false;
    continue;
  }
  const actual = { bytes: fs.statSync(dest).size, sha256: sha(dest) };
  const match = actual.bytes === f.bytes && actual.sha256 === f.sha256;
  console.log(`${match ? 'OK   ' : 'FAIL '} ${f.name}: bytes=${actual.bytes} sha=${actual.sha256}`);
  if (!match) ok = false;
}

// Keep the short /tmp path for existing scripts; the real bytes live in Pictures.
const symlink = manifest.symlink;
try {
  if (fs.existsSync(symlink) || fs.lstatSync(symlink, { throwIfNoEntry: false })) fs.rmSync(symlink, { recursive: true, force: true });
  fs.symlinkSync(dir, symlink);
  console.log(`link  ${symlink} -> ${dir}`);
} catch (error) {
  console.error(`symlink failed: ${error.message}`);
  ok = false;
}

console.log(ok ? `\nreference toolchain ready: ${dir}` : '\nreference toolchain FAILED hash/size check');
process.exit(ok ? 0 : 1);
