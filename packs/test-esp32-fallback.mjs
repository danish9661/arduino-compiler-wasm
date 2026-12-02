#!/usr/bin/env node
// Tests for the §11 fallback reference. No UI repo, no L1/L2 claim.
//   node packs/test-esp32-fallback.mjs

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { resolveEsp32Fallback, assertNotRelabelled, FALLBACK_MESSAGE, FallbackError }
  from './esp32-fallback.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const classic = join(evalDir, 'build/reference/sketch.ino.elf');
const c3 = join(evalDir, 'build/c3/sketch.ino.elf');
const index = {
  'esp32:esp32:esp32/sketch': { elf: classic, sha256: sha(classic) },
  'esp32:esp32:esp32c3/sketch': { elf: c3, sha256: sha(c3) },
};
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

// 1. ready=false + failed build -> prebuilt, exact message, failure preserved.
for (const fqbn of ['esp32:esp32:esp32', 'esp32:esp32:esp32c3']) {
  const r = resolveEsp32Fallback({ ready: false, buildResult: { ok: false, error: 'link failed' },
    prebuiltIndex: index, fqbn, sketch: 'sketch' });
  check(r.source === 'prebuilt' && r.elf === index[`${fqbn}/sketch`].elf
    && r.sha256 === index[`${fqbn}/sketch`].sha256,
  `prebuilt selected for ${fqbn}`, r.sha256);
  check(r.message === FALLBACK_MESSAGE, `exact honest message for ${fqbn}`, r.message);
  check(r.buildOk === false && assertNotRelabelled(r), `failed build not relabelled for ${fqbn}`);
  check(r.claims.L1 === false && r.claims.L2 === false && r.level === 'PREBUILT',
    `no level claim for ${fqbn}`);
}

// 2. ready=false + successful build -> candidate used, no fallback message.
const okBuild = { ok: true, elf: '/build/candidate.elf', sha256: 'a'.repeat(64) };
const ok = resolveEsp32Fallback({ ready: false, buildResult: okBuild, prebuiltIndex: index,
  fqbn: 'esp32:esp32:esp32', sketch: 'sketch' });
check(ok.source === 'prebuilt' && ok.message === FALLBACK_MESSAGE && ok.buildOk === false,
  'not-ready family always uses prebuilt (even if a browser build succeeded)');

// 3. ready=true + failed build -> refuse silent fallback.
let readyFail = null;
try {
  resolveEsp32Fallback({ ready: true, buildResult: { ok: false }, prebuiltIndex: index,
    fqbn: 'esp32:esp32:esp32', sketch: 'sketch' });
} catch (e) { readyFail = e; }
check(readyFail instanceof FallbackError && readyFail.code === 'READY_BUILD_FAILED',
  'ready family refuses silent fallback on failed build', readyFail?.code ?? 'none');

// 4. ready=true + success -> candidate, no message.
const readyOk = resolveEsp32Fallback({ ready: true, buildResult: okBuild, prebuiltIndex: index,
  fqbn: 'esp32:esp32:esp32', sketch: 'sketch' });
check(readyOk.source === 'candidate' && readyOk.message === null && readyOk.buildOk === true,
  'ready + success uses candidate');

// 5. missing prebuilt -> named error.
let missing = null;
try {
  resolveEsp32Fallback({ ready: false, buildResult: { ok: false }, prebuiltIndex: index,
    fqbn: 'esp32:esp32:esp32s3', sketch: 'sketch' });
} catch (e) { missing = e; }
check(missing instanceof FallbackError && missing.code === 'NO_PREBUILT'
  && missing.message.includes('esp32:esp32:esp32s3/sketch'),
'no prebuilt fails loudly with the key', missing?.code ?? 'none');

// 6. guard rejects a forged pass.
let forged = null;
try { assertNotRelabelled({ source: 'prebuilt', buildOk: true, claims: { L1: false, L2: false } }); }
catch (e) { forged = e; }
check(forged instanceof FallbackError && forged.code === 'FAKE_PASS', 'FAKE_PASS guard works');

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} — fallback reference (no L1/L2 claim)`);
process.exitCode = failures === 0 ? 0 : 1;
