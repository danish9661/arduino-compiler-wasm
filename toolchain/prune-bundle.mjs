#!/usr/bin/env node
// Prune a toolchain bundle's include.tgz to headers actually used by
// freestanding Arduino builds (plan.md §10: an unpruned 16 MB bundle is mostly
// unused headers). The allowlist is derived from M0 harvested dependency files
// in this worktree plus a conservative builtin-header set, or supplied explicitly.
//
//   node toolchain/prune-bundle.mjs --bundle dist/toolchain/clang-v1/bundle.json \
//        [--allowlist toolchain/header-allowlist.txt] [--report path] [--dry-run]
//
// Writes a pruned include.tgz (stable bytes), updates bundle.json in place with
// `pruned` + `prune` metadata, and emits a report of removed files/bytes.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SCRIPT_DIR, '..');

const BUILTIN_HEADERS = [
  // freestanding C
  'stdint.h', 'stddef.h', 'stdbool.h', 'stdarg.h', 'limits.h', 'float.h',
  'stdalign.h', 'stdnoreturn.h', 'stdint.h', 'stdio.h', 'stdlib.h', 'string.h',
  'errno.h', 'assert.h', 'ctype.h', 'time.h', 'math.h', 'inttypes.h',
  // conservative C++ (Arduino cores use these even in simple sketches)
  'algorithm', 'functional', 'utility', 'type_traits', 'cstdint', 'cstddef',
  'cstdbool', 'climits', 'cfloat', 'cstdio', 'cstdlib', 'cstring', 'new',
  'initializer_list', 'iterator', 'memory', 'array', 'string', 'tuple',
  'iosfwd', 'limits', 'utility', 'stdfunctional.h', 'stdatomic.h',
];
const DEFAULT_REQUIRED = ['stdint.h', 'stddef.h'];

function die(msg) { console.error(`ERROR: ${msg}`); process.exit(1); }
function args() {
  const out = {};
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    if (!a[i].startsWith('--')) continue;
    const k = a[i].slice(2);
    if (k === 'dry-run' || k === 'help') { out[k] = true; continue; }
    if (i + 1 >= a.length || a[i + 1].startsWith('--')) die(`--${k} needs a value`);
    const v = a[++i];
    // Repeatable flags (e.g. --allow-header Arduino.h) accumulate.
    if (k === 'allow-header') (out[k] ??= []).push(v);
    else out[k] = v;
  }
  return out;
}

// ---- minimal tar reader/writer (GNU long names + ustar prefix) ------------
const str = (b, o, n) => b.subarray(o, o + n).toString('latin1').replace(/\0.*$/, '');
function readOctetField(b, o, n) {
  const s = str(b, o, n).trim().replace(/\0/g, '');
  const v = parseInt(s, 8);
  return Number.isFinite(v) ? v : 0;
}
function writeStr(b, s, o, n) { b.write(s.slice(0, n), o, n, 'latin1'); }
function writeOct(b, v, o, n) {
  const s = Math.trunc(v).toString(8).padStart(n - 1, '0') + '\0';
  writeStr(b, s, o, n);
}
function parseTar(buf) {
  const out = [];
  let off = 0, longName = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every(x => x === 0)) break;
    const size = readOctetField(h, 124, 12);
    const type = String.fromCharCode(h[156]);
    const rawName = str(h, 0, 100);
    const prefix = str(h, 345, 155);
    let name = prefix ? `${prefix}/${rawName}` : rawName;
    const data = Uint8Array.from(buf.subarray(off + 512, off + 512 + size));
    if (type === 'L') longName = Buffer.from(data).toString('latin1').replace(/\0.*$/, '');
    else {
      if (longName) { name = longName; longName = null; }
      out.push({ name: name.replace(/^\.\//, ''), type, size, data, mode: readOctetField(h, 100, 8) || 0o644 });
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
function writeTar(entries) {
  const chunks = [];
  for (const e of entries) {
    const h = Buffer.alloc(512);
    const name = e.name.replace(/^\.\//, '');
    if (name.length <= 100) writeStr(h, name, 0, 100);
    else {
      const i = name.lastIndexOf('/', name.length - 101);
      if (i <= 0 || i > 155) die(`cannot encode tar name (too long): ${name}`);
      writeStr(h, name.slice(i + 1), 0, 100);
      writeStr(h, name.slice(0, i), 345, 155);
    }
    writeOct(h, e.mode, 100, 8);
    writeOct(h, 0, 108, 8); // uid
    writeOct(h, 0, 116, 8); // gid
    writeOct(h, e.data.length, 124, 12);
    writeOct(h, 0, 136, 12); // fixed mtime => stable bytes across runs
    h[156] = (e.type || '0').charCodeAt(0);
    h[257] = 0x75; h[258] = 0x73; h[259] = 0x74; h[260] = 0x61; h[261] = 0x72; // ustar
    h[262] = 0x30; h[263] = 0x30; // "00"
    h.fill(0x20, 148, 156);
    let sum = 0; for (const b of h) sum += b;
    writeOct(h, sum, 148, 8);
    chunks.push(h, Buffer.from(e.data));
    const pad = (512 - (e.data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad));
  }
  chunks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
}
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

// ---- allowlist derivation from M0 harvest ---------------------------------
function deriveAllowlist() {
  const names = new Set(BUILTIN_HEADERS);
  let foundDeps = 0;
  const roots = [path.join(REPO, 'eval/m0/stm32/build/reference')];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const walk = d => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.d')) {
          const txt = fs.readFileSync(p, 'utf8');
          for (const m of txt.matchAll(/(?:^|[\s\\])([^\s:]+\.(?:h|hpp|inc|def))\s*(?=\\\n|$)/g)) {
            names.add(path.basename(m[1])); foundDeps++;
          }
        }
      }
    };
    walk(root);
  }
  return { names, foundDeps };
}
const FIXTURE = path.join(SCRIPT_DIR, 'header-allowlist.txt');
function readList(file) {
  return fs.readFileSync(file, 'utf8').split(/[\n,]/).map(s => s.trim())
    .filter(Boolean).map(s => path.basename(s));
}
function loadAllowlist(opt) {
  let names, source;
  if (opt.allowlist) {
    names = [...new Set([...BUILTIN_HEADERS, ...readList(opt.allowlist)])];
    source = `${opt.allowlist} + conservative builtin set`;
  } else {
    const derived = deriveAllowlist();
    if (derived.foundDeps > 0) {
      names = [...derived.names];
      source = 'M0 *.d dependency files + conservative builtin set';
    } else if (fs.existsSync(FIXTURE)) {
      names = [...new Set([...BUILTIN_HEADERS, ...readList(FIXTURE)])];
      source = `checked-in fixture ${FIXTURE} (M0 build artifacts absent)`;
    } else {
      names = [...derived.names];
      source = 'conservative builtin set only (no M0 artifacts or fixture)';
    }
  }
  // Explicit --allow-header is always honoured, even when deriving from M0.
  for (const h of (opt['allow-header'] ?? [])) names.push(path.basename(h));
  return { names: [...new Set(names)].sort(), source };
}

function main() {
  const o = args();
  if (o.help) {
    console.log('Usage: node toolchain/prune-bundle.mjs --bundle <bundle.json> [--include <include.tgz>] [--allowlist <file>] [--allow-header NAME]... [--require NAME]... [--report <file>] [--dry-run]');
    return;
  }
  if (!o.bundle) die('--bundle <bundle.json> is required');
  const bundlePath = path.resolve(o.bundle);
  const bundle = JSON.parse(fs.readFileSync(bundlePath, 'utf8'));
  const includePath = path.resolve(o.include ?? path.join(path.dirname(bundlePath), bundle.includeArchive ?? 'include.tgz'));
  if (!fs.existsSync(includePath)) die(`include archive missing: ${includePath}`);

  const { names, source } = loadAllowlist(o);
  const allow = new Set(names);
  const required = o.require ? [].concat(o.require).map(path.basename) : DEFAULT_REQUIRED;

  const rawBefore = fs.readFileSync(includePath);
  const before = zlib.gunzipSync(rawBefore);
  const entries = parseTar(before).filter(e => e.type !== '5'); // drop directory entries
  const keep = [], removed = [];
  for (const e of entries) (allow.has(path.basename(e.name)) ? keep : removed).push(e);
  const present = new Set(keep.map(e => path.basename(e.name)));
  const missing = required.filter(r => !present.has(r));
  if (missing.length) die(`required header(s) missing from allowlist/archive: ${missing.join(', ')} — refusing to produce a pruned bundle`);

  const keptBytes = keep.reduce((n, e) => n + e.data.length, 0);
  const removedBytes = removed.reduce((n, e) => n + e.data.length, 0);
  const newTgz = writeTar(keep);
  const report = {
    schema: 1,
    bundle: bundlePath,
    includeArchive: includePath,
    allowlistSource: source,
    allowlist: names,
    required,
    before: { files: entries.length, bytes: rawBefore.length,
              uncompressedBytes: before.length, sha256: sha(rawBefore) },
    after: { files: keep.length, bytes: newTgz.length, sha256: sha(newTgz) },
    removed: { files: removed.length, bytes: removed.length ? removedBytes : 0 },
    removedFiles: removed.map(e => e.name),
    keptFiles: keep.map(e => e.name),
  };
  const reportPath = path.resolve(o.report ?? path.join(path.dirname(bundlePath), 'prune-report.json'));
  if (o['dry-run']) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  fs.writeFileSync(includePath, newTgz);
  bundle.includeArchive = path.basename(includePath);
  bundle.pruned = true;
  bundle.prune = { filesKept: keep.length, filesRemoved: removed.length,
                   bytesBefore: before.length, bytesAfter: newTgz.length,
                   allowlistSource: source, report: path.basename(reportPath) };
  fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2) + '\n');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  // Keep the published digest file consistent with the changed bundle + archive.
  const digestNames = ['clang.wasm', 'ld.lld.wasm', 'llvm-objcopy.wasm',
    'clang.wasm.br', 'ld.lld.wasm.br', 'llvm-objcopy.wasm.br',
    'bundle.json', 'include.tgz'];
  const dir = path.dirname(bundlePath);
  const lines = digestNames.filter(n => fs.existsSync(path.join(dir, n)))
    .map(n => `${sha(fs.readFileSync(path.join(dir, n)))}  ${n}`);
  if (lines.length) fs.writeFileSync(path.join(dir, 'sha256'), lines.join('\n') + '\n');
  console.log(`pruned ${removed.length} file(s), ${removedBytes} B raw -> ${includePath}; report ${reportPath}`);
}
try { main(); } catch (e) { die(e.stack || e.message || String(e)); }
