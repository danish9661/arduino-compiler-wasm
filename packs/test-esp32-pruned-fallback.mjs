#!/usr/bin/env node
// Focused unit test for the ESP32 pruned-pack fallback control flow in
// web/full-worker.js. No wasm, no network: the tool runner is mocked.
//
//   node packs/test-esp32-pruned-fallback.mjs
//
// Proves:
//   - the first attempt loads ONLY the pruned pack;
//   - an omitted-header failure is detected by name;
//   - the worker retries with the full pack and marks fallback:true;
//   - an unrelated failure does NOT trigger a full-pack retry.

import crypto from 'node:crypto';
import { makeFullBuilder } from '../web/full-worker.js';

let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};
const sha256Hex = (bytes) => Promise.resolve(crypto.createHash('sha256').update(bytes).digest('hex'));
const flagsHash = 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2';
const plan = {
  schema: 1, flagsHash, abiFlags: [], defines: [],
  steps: [
    { id: 'sketch', tool: 'clang', argv: ['-c', '{{IN}}', '-o', '{{OUT}}'] },
    { id: 'link', tool: 'ld.lld', argv: ['{{OBJS}}', '{{OUT}}'] },
  ],
};

function fakePack(kind, marker) {
  return {
    meta: kind === 'pruned'
      ? {
        schema: 1, kind: 'core', fqbn: 'esp32:esp32:esp32', flagsHash,
        prunedFromSha256: 'full-sha', files: {},
        omitted: {
          headers: ['inc/idf/freertos/FreeRTOS.h'], headerCount: 1,
          objects: [], objectCount: 0, archiveMembers: [], archiveMemberCount: 0,
        },
      }
      : { schema: 1, kind: 'core', fqbn: 'esp32:esp32:esp32', flagsHash, files: {} },
    plan,
    files: new Map([[`/${marker}`, new Uint8Array([1])], ['/inc/core/Arduino.h', new Uint8Array([2])]]),
    stats: { name: kind, compressedBytes: kind === 'pruned' ? 100 : 1000, files: 2, bytes: 2, flagsHash },
  };
}

function makeCtx({ failCompileWith = null } = {}) {
  const posted = [];
  const requested = [];
  const ctx = {
    enc: new TextEncoder(),
    progress: () => {},
    post: (r) => posted.push(r),
    sha256Hex,
    getModule: async () => ({ module: {}, meta: { cacheState: 'mock', downloadMs: 0, compileMs: 0 }, fromMemory: true }),
    getFs: async () => ({ files: new Map(), meta: { totalFiles: 0, ms: 0 } }),
    getPack: async (spec) => {
      requested.push(spec.url);
      return spec.url === '/pruned' ? fakePack('pruned', 'marker-pruned') : fakePack('full', 'marker-full');
    },
    getAuxPack: async () => ({ files: new Map(), stats: {} }),
    runTool: (module, files, tool, args, out) => {
      const argv = args.slice();
      if (tool === 'clang') {
        if (failCompileWith && files.has('/marker-pruned')) {
          return { argv, exit: 1, trapped: false, stderr: failCompileWith, bytes: null, bytesBuffer: null, ms: 0 };
        }
        files.set(out, new Uint8Array([0x7f, 0x45, 0x4c, 0x46]));
        return { argv, exit: 0, trapped: false, stderr: '', bytes: 4, bytesBuffer: new Uint8Array([1, 2, 3, 4]).buffer, ms: 0 };
      }
      files.set(out, new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]));
      return { argv, exit: 0, trapped: false, stderr: '', bytes: 8, bytesBuffer: new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3, 4]).buffer, ms: 0 };
    },
  };
  return { ctx, posted, requested };
}

const cfg = {
  mode: 'generic-avr', fqbn: 'esp32:esp32:esp32', board: 'classic', family: 'esp32',
  packs: [
    { key: 'full', kind: 'core', name: 'full', url: '/full', bytes: 1000, sha256: 'f' },
    { key: 'pruned', kind: 'pruned', name: 'pruned', url: '/pruned', bytes: 100, sha256: 'p' },
  ],
  libs: [], auxPacks: [], tabs: [], zips: [], options: [],
};
const source = 'void setup() {}\nvoid loop() {}\n';

// 1. Omitted-header failure -> full-pack retry.
{
  const { ctx, posted, requested } = makeCtx({
    failCompileWith: "fatal error: 'freertos/FreeRTOS.h' file not found",
  });
  const build = makeFullBuilder(ctx);
  await build('id1', source, cfg);
  const result = posted.at(-1);
  check(result?.ok === true, 'retry with full pack succeeds', result?.error?.message ?? 'ok');
  check(!!result?.fallback, 'result marks fallback:true', JSON.stringify(result?.fallback?.named));
  check(result?.fallback?.named?.[0] === 'inc/idf/freertos/FreeRTOS.h',
    'fallback names the omitted header', result?.fallback?.named?.[0]);
  check(result?.steps?.[0]?.name?.includes('full-pack retry'), 'fallback is visible as the first step',
    result?.steps?.[0]?.name);
  check(requested[0] === '/pruned' && requested.includes('/full'),
    'pruned pack loaded first, full pack only on retry', requested.join(' -> '));
}

// 2. Unrelated failure -> no retry, real error preserved.
{
  const { ctx, posted, requested } = makeCtx({
    failCompileWith: 'error: expected ; before } token',
  });
  const build = makeFullBuilder(ctx);
  // A different source avoids the worker's unchanged-source result cache.
  await build('id2', 'void setup() {}\nvoid loop() { /* other */ }\n', cfg);
  const result = posted.at(-1);
  check(result?.ok === false, 'unrelated failure stays failed', result?.error?.message);
  check(!result?.fallback, 'unrelated failure does not retry the full pack');
  check(!requested.includes('/full'), 'full pack was never fetched', requested.join(' -> '));
}

console.log(failures === 0 ? '\nOK' : `\n${failures} FAILURE(S)`);
if (failures !== 0) process.exitCode = 1;
