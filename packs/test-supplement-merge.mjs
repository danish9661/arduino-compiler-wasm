#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Tests for packs/supplement-merge.mjs using the REAL base pruned pack and
// the 109 KB delta from dist/packs. Structural checks + one real ld.lld link.
// Run from any cwd; no core/toolchain harvest required.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { deserializePack, loadLayeredPackFile, findPacks, sha256 } from './pack-format.mjs';
import { mergeSupplementPlans, assertBasePackSha256, SupplementMergeError } from './supplement-merge.mjs';
import { materialize } from './prune-pack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLANG = '/usr/bin/clang++';
const LLD = `${HOME_DIR}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const READELF = `${HOME_DIR}/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-readelf`;
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'merge-test-'));
let passed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.stack}`); process.exitCode = 1; }
}
function sh(argv) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${path.basename(argv[0])} failed: ${(r.stderr || '').slice(-2000)}`);
  return r.stdout;
}

const packs = findPacks(path.join(ROOT, 'dist/packs'));
const deltaPath = packs.find(p => p.includes('/supplement/') && p.includes('/delta/'));
// Base = the pruned pack the delta was built against (by recorded sha), not
// the first pruned pack in discovery order (other families sort earlier now).
const deltaMeta0 = deltaPath ? deserializePack(fs.readFileSync(deltaPath)).meta : null;
const basePath = packs.find(p => p.includes('/pruned/') && !p.includes('/supplement/')
  && (!deltaMeta0?.basePackSha256 || sha256(fs.readFileSync(p)) === deltaMeta0.basePackSha256));
if (!basePath || !deltaPath) { console.error('collected base/delta packs missing'); process.exit(2); }
const baseBuf = fs.readFileSync(basePath), deltaBuf = fs.readFileSync(deltaPath);
const base = deserializePack(baseBuf), delta = deserializePack(deltaBuf);
const work = path.join(tmp, 'view');
const baseFiles = loadLayeredPackFile(basePath).files;
const archives = new Set(Object.keys(delta.files).concat(Object.keys(baseFiles))
  .filter(k => k.endsWith('.a') && (k.startsWith('obj/') || k.startsWith('link/'))));
// Link in the BASE PLAN's library order (as the browser does): alphabetical
// order pulls libpico.a's malloc.c.o before core.a's malloc-lock.cpp.o and
// duplicates __wrap_malloc/__wrap_calloc/__wrap_realloc/__wrap_free.
const libraries = (base.plan.libraries ?? [])
  .map(a => '/' + String(a).replace(/^\/+/, ''))
  .filter(a => archives.has(a.slice(1)));
for (const a of [...archives].sort()) {
  const p = '/' + a;
  if (!libraries.includes(p)) libraries.push(p);
}
const baseObjects = ['/sketch.o', '/link/boot2.o', '/link/ota.o'];
const out = '/app.elf'; // pack-relative; the merged argv is mapped into the VFS below

const merged = mergeSupplementPlans({
  basePlan: base.plan, deltaPlan: delta.plan,
  baseObjects, libraries, out,
  linkerScript: '/link/memmap_default.ld',
});

test('flagsHash is unchanged and ABI flags are identical', () => {
  assert.equal(merged.flagsHash, base.plan.flagsHash);
  assert.equal(merged.flagsHash, delta.plan.flagsHash);
});

test('objects are merged with no duplicates', () => {
  const norm = p => p.replace(/^\/+/, '');
  const all = merged.objects.map(norm);
  assert.equal(new Set(all).size, all.length);
  for (const o of delta.plan.extraObjs) assert.ok(all.includes(norm(o)), `missing ${o}`);
  // Force a duplicate and confirm it is removed.
  const again = mergeSupplementPlans({ basePlan: base.plan, deltaPlan: delta.plan,
    baseObjects: [...baseObjects, delta.plan.extraObjs[0]], libraries, out });
  assert.equal(again.counts.duplicateObjectsRemoved, 1);
});

test('includes/defines merged once; Wire include dir is present', () => {
  // -isystem / -I are two-token flags; dedupe must keep each pair, not collapse
  // the repeated flag token. Check pair-level uniqueness.
  const pairs = [];
  for (let i = 0; i < merged.includes.length; i++) {
    if (['-isystem', '-I'].includes(merged.includes[i])) pairs.push(merged.includes.slice(i, i + 2).join(' '));
  }
  assert.equal(new Set(pairs).size, pairs.length);
  assert.ok(pairs.length >= 6, 'all three -isystem pairs must survive the merge');
  assert.equal(new Set(merged.defines).size, merged.defines.length);
  assert.ok(merged.includes.includes('-I/include/lib/Wire'));
  for (const d of base.plan.defines) assert.ok(merged.defines.includes(d));
});

test('argv contains no unresolved placeholders and keeps -u roots/wraps', () => {
  for (const a of merged.linkArgv) {
    assert.ok(!/^\{\{[A-Z_]+\}\}$/.test(a), `unfilled ${a}`);
  }
  // compileArgv deliberately keeps {{IN}}/{{OUT}} for the runtime to fill.
  for (const a of merged.compileArgv) {
    if (a !== '{{IN}}' && a !== '{{OUT}}') assert.ok(!/^\{\{[A-Z_]+\}\}$/.test(a), `unfilled ${a}`);
  }
  assert.ok(merged.linkArgv.includes('-u_printf_float'));
  assert.ok(merged.linkArgv.includes('--wrap=malloc'));
  assert.ok(merged.compileArgv.includes('-Os'));
});

test('base hash pin and flagsHash mismatch are stop-the-line errors', () => {
  assert.equal(assertBasePackSha256(delta.meta, sha256(baseBuf)), true);
  assert.throws(() => assertBasePackSha256(delta.meta, '0'.repeat(64)), e =>
    e instanceof SupplementMergeError && e.message.includes('base pack hash mismatch'));
  assert.throws(() => mergeSupplementPlans({
    basePlan: { ...base.plan, flagsHash: '0'.repeat(64) }, deltaPlan: delta.plan,
  }), e => e instanceof SupplementMergeError && e.message.includes('flagsHash mismatch'));
});

test('the merged argv actually links the second sketch with 0 undefined globals', () => {
  fs.mkdirSync(work, { recursive: true });
  materialize({ ...baseFiles, ...delta.files }, work);
  // Empty include directories are not represented in the tar; recreate them
  // so -isystem/-I paths from the plan resolve exactly as in the browser VFS.
  for (const inc of merged.includes) {
    const rel = inc.startsWith('-I/') ? inc.slice(3)
      : inc.startsWith('/') ? inc : null;
    if (rel) fs.mkdirSync(path.join(work, rel), { recursive: true });
  }
  const map = t => {
    if (t === '{{IN}}') return path.join(ROOT, 'eval/fixtures/i2c-wire.cpp');
    if (t === '{{OUT}}') return path.join(work, 'sketch.o');
    if (t.startsWith('-I/')) return '-I' + path.join(work, t.slice(3));
    if (t.startsWith('--script=/')) return '--script=' + path.join(work, t.slice(10));
    if (t.startsWith('/')) return path.join(work, t.slice(1));
    return t;
  };
  const compileArgv = merged.compileArgv.map(map);
  sh([CLANG, ...compileArgv]);
  const linkArgv = merged.linkArgv.map(map)
    .filter(t => !t.startsWith('-Map'));
  const idx = linkArgv.indexOf('-Map');
  if (idx >= 0) linkArgv.splice(idx, 2);
  sh([LLD, ...linkArgv]);
  const elfPath = path.join(work, 'app.elf');
  const hdr = sh([READELF, '-h', elfPath]);
  const syms = sh([READELF, '--wide', '--syms', elfPath]);
  const strong = syms.split(/\r?\n/).filter(l => {
    const f = l.trim().split(/\s+/);
    return f.length >= 8 && /^\d+:$/.test(f[0]) && f[0] !== '0:' && f[6] === 'UND' && f[4] === 'GLOBAL';
  });
  assert.match(hdr, /Machine:\s+ARM/);
  assert.match(hdr, /0x5000200/);
  assert.equal(strong.length, 0);
  console.log(`      ELF=${fs.statSync(elfPath).size} B undefined=${strong.length}`);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} tests passed (real base pack + ${Math.round(deltaBuf.length / 1024)} KB delta; no harvest)`);
if (process.exitCode) process.exit(process.exitCode);
