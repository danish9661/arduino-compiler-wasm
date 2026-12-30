#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Evidence for packs/fs-writer.mjs.  No L2/ready claim.
//
// Covers both real writers, two ordered harvested sets each, byte parity
// (strict for littlefs, strict vs a deterministic native reference for
// SPIFFS, plus the documented official-binary padding exception), determinism
// and the named-error path.  All calls go through the browser-ready API;
// no WASI internals are used by the caller.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createFilesystemImage, parsePartitionTable, FsWriterError, PINNED } from './fs-writer.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const DIST = path.join(REPO, 'dist/fs-writer');
const NATIVE_ML = process.env.MKLITTLEFS_NATIVE ||
  `${HOME_DIR}/.arduino15/packages/esp32/tools/mklittlefs/4.0.2-db0513a/mklittlefs`;
const NATIVE_MS = process.env.MKSPIFFS_NATIVE ||
  `${HOME_DIR}/.arduino15/packages/esp32/tools/mkspiffs/0.2.3/mkspiffs`;
const REF_MS = path.join(DIST, 'mkspiffs-native-reference');
const PARTITIONS = process.env.PARTITIONS_CSV ||
  `${HOME_DIR}/.arduino15/packages/esp32/hardware/esp32/3.3.10/tools/partitions/default.csv`;
const ROOT_TIME = 1700000123;
const FILE_TIME = 1700000000;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(30)} ${detail}`);
  ok ? pass++ : fail++;
}
async function expectNamedError(name, opts) {
  try {
    await createFilesystemImage(opts);
    check(name, false, 'returned an image instead of E_NO_FS_WRITER');
  } catch (e) {
    check(name, e instanceof FsWriterError && e.code === 'E_NO_FS_WRITER',
      `${e.name}/${e.code}: ${String(e.message).slice(0, 110)}`);
  }
}
function diffOffsets(a, b) {
  const out = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) out.push(i);
  return out;
}

async function main() {
  const wasmBytes = {
    littlefs: new Uint8Array(fs.readFileSync(path.join(DIST, PINNED.littlefs.name))),
    spiffs: new Uint8Array(fs.readFileSync(path.join(DIST, PINNED.spiffs.name))),
  };
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'manifest.json'), 'utf8'));
  check('pinned-artifacts-match-manifest',
    Object.keys(PINNED).every(k => PINNED[k].sha256 === manifest.tools[k].wasm.sha256 && PINNED[k].bytes === manifest.tools[k].wasm.bytes),
    Object.entries(PINNED).map(([k, v]) => `${k}=${v.sha256.slice(0, 12)}`).join(' '));

  const part = parsePartitionTable(fs.readFileSync(PARTITIONS, 'utf8'), 'spiffs');
  check('partition-offset-size', part.offset === 0x290000 && part.size === 0x160000,
    `offset=0x${part.offset.toString(16)} size=0x${part.size.toString(16)}`);

  // Deterministic native reference for strict SPIFFS parity.
  if (!fs.existsSync(REF_MS)) {
    const b = spawnSync(process.execPath, ['packs/build-spiffs-reference-native.mjs'], { cwd: REPO, encoding: 'utf8' });
    check('native-reference-built', b.status === 0 && fs.existsSync(REF_MS), (b.stdout + b.stderr).trim().slice(0, 160));
  }
  check('native-reference-present', fs.existsSync(REF_MS), REF_MS);

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-writer-test-'));
  // Fixed wall clock: only an input to the official littlefs tool.
  const shimC = path.join(work, 'fixtime.c');
  fs.writeFileSync(shimC, `#include <time.h>\ntime_t time(time_t *t){time_t v=${ROOT_TIME};if(t)*t=v;return v;}\n` +
    `int clock_gettime(clockid_t id,struct timespec *tp){(void)id;tp->tv_sec=${ROOT_TIME};tp->tv_nsec=0;return 0;}\n`);
  const shim = path.join(work, 'fixtime.so');
  const cc = spawnSync('gcc', ['-shared', '-fPIC', '-o', shim, shimC], { encoding: 'utf8' });
  if (cc.status !== 0) throw new Error(`fixtime compile failed: ${cc.stderr}`);

  // Two ordered harvested sets (the second has a non-inline 1000-byte file).
  const sets = [];
  const d1 = path.join(work, 'data1');
  fs.mkdirSync(path.join(d1, 'css'), { recursive: true });
  for (const [name, text] of Object.entries({
    'index.html': '<html><body>hello littlefs</body></html>\n',
    'config.json': '{"ssid":"test","value":42}\n',
    'css/site.css': 'body { color: #123456; }\n',
  })) {
    const p = path.join(d1, name);
    fs.writeFileSync(p, text);
    fs.utimesSync(p, FILE_TIME, FILE_TIME);
  }
  sets.push({ dir: d1, size: part.size, label: 'setA' });
  const d2 = path.join(work, 'data2');
  fs.mkdirSync(path.join(d2, 'cfg'), { recursive: true });
  const note = path.join(d2, 'cfg/note.txt');
  fs.writeFileSync(note, Buffer.from(Array.from({ length: 1000 }, (_, i) => i & 0xff)));
  fs.utimesSync(note, FILE_TIME + 5, FILE_TIME + 5);
  sets.push({ dir: d2, size: 0x20000, label: 'setB' });

  const makeFiles = (dir, order) => order.map(p => {
    const rel = p.replace(/^\//, '');
    const st = fs.statSync(path.join(dir, rel));
    return { path: p, data: new Uint8Array(fs.readFileSync(path.join(dir, rel))), mtime: Math.trunc(st.mtimeMs / 1000) };
  });
  const nativeRun = (tool, dir, size, image, extra = [], fixedClock = false) => spawnSync(tool, [
    '-c', dir, '-s', String(size), '-b', '4096', '-p', '256', '-d', '1', ...extra, image,
  ], { encoding: 'utf8', env: fixedClock ? { ...process.env, LD_PRELOAD: shim } : process.env });
  const harvestOrder = stdout => stdout.split(/\r?\n/).map(l => l.trim()).filter(l => /^\//.test(l));

  for (const set of sets) {
    // ---- littlefs: strict byte parity with the official native tool ----
    const nativeImage = path.join(work, `${set.label}-ml.bin`);
    const mlRun = nativeRun(NATIVE_ML, set.dir, set.size, nativeImage, [], true);
    const order = harvestOrder(mlRun.stdout);
    check(`${set.label}-littlefs-order`, mlRun.status === 0 && order.length > 0, JSON.stringify(order));
    const files = makeFiles(set.dir, order);
    const lf = await createFilesystemImage({
      files, partition: { offset: 0x290000, size: set.size, fs: 'littlefs' },
      rootTime: ROOT_TIME, wasmBytes,
    });
    const nb = fs.readFileSync(nativeImage);
    check(`${set.label}-littlefs-parity`, Buffer.from(lf.image).equals(nb),
      `sha=${lf.sha256} bytes=${lf.image.length}`);
    const again = await createFilesystemImage({
      files, partition: { offset: 0x290000, size: set.size, fs: 'littlefs' },
      rootTime: ROOT_TIME, wasmBytes,
    });
    check(`${set.label}-littlefs-deterministic`, again.sha256 === lf.sha256, again.sha256.slice(0, 16));

    // ---- SPIFFS: strict vs deterministic native reference, official modulo padding ----
    const spiffsNative = path.join(work, `${set.label}-ms.bin`);
    const msRun = nativeRun(NATIVE_MS, set.dir, set.size, spiffsNative);
    const spOrder = harvestOrder(msRun.stdout);
    check(`${set.label}-spiffs-order`, msRun.status === 0 && spOrder.length > 0, JSON.stringify(spOrder));
    const spFiles = makeFiles(set.dir, spOrder);
    const sp = await createFilesystemImage({
      files: spFiles, partition: { offset: 0x290000, size: set.size, fs: 'spiffs' },
      rootTime: ROOT_TIME, wasmBytes,
    });
    const refImage = path.join(work, `${set.label}-ms-ref.bin`);
    nativeRun(REF_MS, set.dir, set.size, refImage);
    const refBytes = fs.readFileSync(refImage);
    check(`${set.label}-spiffs-parity-native-ref`, Buffer.from(sp.image).equals(refBytes),
      `sha=${sp.sha256} ref=${sha(refBytes)}`);
    const official = fs.readFileSync(spiffsNative);
    const diffs = diffOffsets(official, sp.image);
    const onlyAlign = diffs.every(i => (i % 256) >= 5 && (i % 256) <= 7);
    check(`${set.label}-spiffs-official-padding-only`, onlyAlign,
      `diffs=${diffs.length} offsets=${diffs.slice(0, 8).map(i => '0x' + i.toString(16)).join(',')}`);
    const againSp = await createFilesystemImage({
      files: spFiles, partition: { offset: 0x290000, size: set.size, fs: 'spiffs' },
      rootTime: ROOT_TIME, wasmBytes,
    });
    check(`${set.label}-spiffs-deterministic`, againSp.sha256 === sp.sha256, sp.sha256.slice(0, 16));
  }

  // Official SPIFFS tool is not byte-stable for identical inputs: the 3
  // _align bytes it leaks come from uninitialised stack memory.
  const hashes = new Set();
  for (let i = 0; i < 8; i++) {
    const p = path.join(work, `official-repeat-${i}.bin`);
    nativeRun(NATIVE_MS, d1, part.size, p);
    hashes.add(sha(fs.readFileSync(p)));
  }
  check('official-spiffs-nondeterministic', hashes.size > 1,
    `${hashes.size} distinct sha256 values from 8 identical runs`);

  // ---- named-error path ----
  const one = [{ path: '/a.txt', data: new TextEncoder().encode('hello'), mtime: FILE_TIME }];
  const base = { files: one, partition: { offset: 0x290000, size: part.size, fs: 'littlefs' }, rootTime: ROOT_TIME, wasmBytes };
  const badBytes = new Uint8Array(wasmBytes.littlefs.length);
  await expectNamedError('error-missing-wasm', { ...base, wasmBytes: { littlefs: undefined } });
  await expectNamedError('error-wasm-hash', { ...base, wasmBytes: { littlefs: badBytes } });
  await expectNamedError('error-unsupported-fs', { ...base, partition: { ...base.partition, fs: 'fat32' } });
  await expectNamedError('error-missing-rootTime', { ...base, rootTime: undefined });
  await expectNamedError('error-unaligned-size', { ...base, partition: { ...base.partition, size: part.size - 1 } });
  await expectNamedError('error-duplicate-path', { ...base, files: [one[0], one[0]] });
  await expectNamedError('error-expected-sha', { ...base, expectedSha256: '00'.repeat(32) });
  await expectNamedError('error-spiffs-wasm-hash', {
    ...base, partition: { ...base.partition, fs: 'spiffs' }, wasmBytes: { spiffs: badBytes },
  });

  if (process.env.KEEP_FS_WRITER_WORK) {
    const dest = path.join('/tmp/opencode/fs-research', `fs-writer-${Date.now()}`);
    fs.cpSync(work, dest, { recursive: true });
    console.log('KEPT', dest);
  }
  fs.rmSync(work, { recursive: true, force: true });
  console.log(`\n${pass}/${pass + fail} checks passed`);
  process.exitCode = fail ? 1 : 0;
}

main().catch(e => { console.error(e); process.exitCode = 1; });
