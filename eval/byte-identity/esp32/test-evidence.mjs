#!/usr/bin/env node
// Deterministic assertions over the recorded byte-identity evidence. No build
// is rerun here; the heavyweight, hash-pinned build scripts are the producers.
//   node --test eval/byte-identity/test-evidence.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), 'out');
const load = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('pinned toolchain + writer parity on the SAME ELF (esptool 5.3.0 = JS writer)', () => {
  const diff = load('diff-gcc-vs-clang.json');
  for (const chip of ['c3', 'c6']) {
    const p = diff.writerParity[chip];
    assert.equal(p.exit, 0, `${chip}: esptool elf2image exit`);
    assert.equal(p.byteIdentical, true, `${chip}: JS writer byte-identical to esptool on clang ELF`);
    assert.equal(p.esptoolSha256, p.jsWriterSha256);
  }
  const c3 = load('route2-result-c3.json');
  const c6 = load('route2-result-c6.json');
  assert.equal(c3.toolchain.sha256, '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5');
  assert.equal(c6.toolchain.sha256, c3.toolchain.sha256);
});

test('route 2: host clang.wasm/lld + JS writer == real browser artifact (C3 and C6)', () => {
  for (const chip of ['c3', 'c6']) {
    const r = load(`route2-result-${chip}.json`);
    assert.equal(r.verdict, 'host-browser-byte-identical', `${chip}: verdict`);
    assert.deepEqual(r.match, { elf: true, app: true, merged: true, downloadedMerged: true });
    assert.equal(r.inputs.flagsHash, 'cb661e7bf54c6fc1bf49970b2f5b33363c788cb3d121da8d5f81f74dcfaa1aa2');
    const elf = fs.readFileSync(path.join(OUT, `route2-${chip}-app.elf`));
    const merged = fs.readFileSync(path.join(OUT, `route2-${chip}-merged.bin`));
    assert.equal(sha(elf), r.browser.elfSha256);
    assert.equal(sha(merged), r.browser.mergedSha256);
    assert.equal(merged.length, 4 * 1024 * 1024);
  }
  const c3 = load('route2-result-c3.json');
  assert.equal(c3.steps[1].sha256, '8345ad85d21261bc22b65800196cf954e66238e3a7c53efc38ad70468c714de4');
  assert.equal(c3.steps[3].sha256, '69c973080420ae40c6d52c581996791c84d4d5fe0fe340ff26625d8ce1d3b538');
  const c6 = load('route2-result-c6.json');
  assert.equal(c6.steps[1].sha256, 'd271d414ef4b4ae21791b85e93ed57c2bf2e60c81b2a6705182530ff97f87145');
  assert.equal(c6.steps[3].sha256, 'eed0ec3ae104f55e1dfb700e51912225833f78aa6bbfc7ad730883ead500803f');
});

test('route 1: GCC reference and clang browser firmware are NOT byte-identical, and the cause is measured', () => {
  const diff = load('diff-gcc-vs-clang.json');
  const expected = {
    c3: { gccApp: '0d7edbce62147b1f14a24f5533971bc4472640ed5e789d96dc0c2518696136d6',
      clangApp: 'a794dbd15f9e18d4c56694cc16e211e1770db6797339f281a605dd2916480ee0' },
    c6: { gccApp: '894378ccfbee2e763774b196b37b25d30aab66d4fe31aedb06a39f8ac5a5f49b',
      clangApp: 'd27d885f4be894c8606a1d93acacce6e9a11dd6d66642b90425e1be068fe4edf' },
  };
  for (const chip of ['c3', 'c6']) {
    const b = diff.boards[chip];
    assert.equal(b.hashes.app.gcc, expected[chip].gccApp);
    assert.equal(b.hashes.app.clang, expected[chip].clangApp);
    assert.equal(b.hashes.app.equal, false, `${chip}: GCC != clang`);
    assert.ok(b.appByteDiff.differingBytes > 0);
    assert.equal(b.elfSectionLayout['.flash.text'].sameBytes, false, `${chip}: code bytes differ`);
    assert.notEqual(b.imageHeaders.gcc.entry, b.imageHeaders.clang.entry, `${chip}: ELF entry differs`);
    assert.notEqual(b.imageHeaders.gcc.elfSha256DescriptorAt0xb0, b.imageHeaders.clang.elfSha256DescriptorAt0xb0,
      `${chip}: ELF SHA-256 descriptor at 0xb0 differs`);
  }
  assert.equal(diff.boards.c6.imageHeaders.gcc.segments.length, 5);
  assert.equal(diff.boards.c6.imageHeaders.clang.segments.length, 4);
  assert.match(diff.banner, /No L3, no ready/);
});

test('honesty: no L3 / ready claim in any generated evidence', () => {
  for (const f of ['route2-result-c3.json', 'route2-result-c6.json', 'diff-gcc-vs-clang.json']) {
    const text = fs.readFileSync(path.join(OUT, f), 'utf8');
    assert.match(text, /no L3|No L3/);
    assert.match(text, /ready/);
    assert.ok(!/"ready"\s*:\s*true/.test(text));
  }
});
