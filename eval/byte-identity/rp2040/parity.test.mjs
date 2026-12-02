// Deterministic evidence tests for the parity investigation. No rebuilds:
// every assertion checks bytes/hashes that were produced by the scripts in
// this folder (reproduce-browser.mjs, parity-proof.mjs, route-1 logs).
// Run: node --test eval/parity/parity.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'out');
const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const readJson = (p) => JSON.parse(fs.readFileSync(path.join(HERE, p), 'utf8'));

test('pinned toolchain bytes are exactly the hash-pinned reference toolchain', () => {
  const tc = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
  assert.equal(sha(path.join(tc, 'clang.wasm')), '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5');
  assert.equal(sha(path.join(tc, 'include.tgz')), '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d');
});

for (const board of ['pico', 'pico2']) {
  test(`${board}: local WASI replay is byte-identical to the recorded browser artifact`, () => {
    const replay = readJson(`out/replay-${board}.json`);
    const browser = readJson(`../../picoemu/candidate/${board}/browser-build.json`);
    assert.equal(replay.match.elf, true, `${board} replay ELF mismatch`);
    assert.equal(replay.match.uf2, true, `${board} replay UF2 mismatch`);
    assert.equal(replay.artifact.elfSha256, browser.artifact.sha256);
    assert.equal(replay.artifact.uf2Sha256, browser.packaged.sha256);
    assert.equal(sha(path.join(OUT, `replay-${board}.elf`)), browser.artifact.sha256);
    assert.equal(sha(path.join(OUT, `replay-${board}.uf2`)), browser.packaged.sha256);
    assert.equal(sha(path.join(HERE, `../../picoemu/candidate/${board}/${board === 'pico' ? 'pico' : 'pico2'}.elf`)), browser.artifact.sha256);
  });
}

test('arduino-cli GCC UF2 is deterministic but NOT the browser artifact', () => {
  const gcc = sha(path.join(HERE, 'ref/build-rpipico2/sketch.ino.uf2'));
  const gccRepeat = sha(path.join(HERE, 'ref/build-rpipico2-repeat/sketch.ino.uf2'));
  const browser = readJson('../../picoemu/candidate/pico2/browser-build.json').packaged.sha256;
  assert.equal(gcc, gccRepeat, 'GCC UF2 changed between two arduino-cli builds');
  assert.notEqual(gcc, browser, 'GCC and browser-byte-identical UF2 would need identical producers');
});

test('same source, same ABI flags: GCC and pinned clang objects differ (both deterministic)', () => {
  const p = readJson('out/parity-proof.json');
  assert.equal(p.objects.gcc.deterministicOnRetry, true);
  assert.equal(p.objects.clangWasm.deterministicOnRetry, true);
  assert.notEqual(p.objects.gcc.sha256, p.objects.clangWasm.sha256);
  assert.equal(sha(path.join(OUT, 'gcc-sketch-retry.o')), p.objects.gcc.sha256);
  assert.equal(sha(path.join(OUT, 'clang-sketch.o')), p.objects.clangWasm.sha256);
  // Machine code differs too, not only DWARF:
  assert.notEqual(p.objects.gcc.sections['.text.loop'].size, p.objects.clangWasm.sections['.text.loop'].size);
  assert.ok(p.objects.byteDiffGccVsClang.differingBytesInCommonPrefix > 0);
});

test('linker is independently responsible for hash differences', () => {
  const p = readJson('out/parity-proof.json');
  assert.equal(p.links.pinnedLldWithGccSketchObject.equalsReferenceElf, false);
  assert.equal(p.links.gnuLdWithClangSketchObject.equalsReferenceElf, false);
  assert.equal(p.links.referenceGccLd.sha256, sha(path.join(HERE, 'ref/build-rpipico2/sketch.ino.elf')));
  assert.equal(p.links.browserPinnedLld.sha256, sha(path.join(HERE, '../../picoemu/candidate/pico2/pico2.elf')));
  assert.equal(p.links.referenceGccLd.elfBuildId, null);
  assert.equal(p.links.browserPinnedLld.elfBuildId, null);
});

test('section diff summary is measurable and no build-id note explains it', () => {
  const d = readJson('out/section-diff.json');
  const byName = Object.fromEntries(d.diff.map((r) => [r.section, r]));
  assert.equal(byName['.text'].gcc, 49068);
  assert.equal(byName['.text'].browser, 48976);
  assert.equal(byName['.rodata'].gcc, 2560);
  assert.equal(byName['.rodata'].browser, 2552);
  assert.ok(byName['.debug_info'].browser > byName['.debug_info'].gcc);
});

test('route 1 attempt is honestly blocked (no GCC-identical CLI build)', () => {
  const r = readJson('out/route1.json');
  assert.match(r.verdict, /^blocked/);
  const errs = r.attempts.map((a) => a.firstError).filter(Boolean).join('\n');
  assert.match(errs, /invalid arch name/);
  assert.match(errs, /gnu\/stubs-32\.h/);
  assert.match(errs, /lwip\/init\.h/);
  const toolVersion = fs.readFileSync(path.join(OUT, 'cli-wasm-shim-version.txt'), 'utf8');
  assert.match(toolVersion, /clang version 22\.1\.4/);
});
