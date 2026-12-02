#!/usr/bin/env node
// Deterministic evidence tests — no rebuilds, no browser, no network.
// Every assertion checks bytes/hashes produced by capture-browser.mjs and
// build.mjs. Run: node --test eval/host-reference/test-evidence.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAP = path.join(HERE, 'capture');
const OUT = path.join(HERE, 'out');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const TC = '/home/danish1075/Pictures/wasm-compiler-cache/toolchain/clang-v3';
const BOARDS = ['f1', 'f411', 'avr-uno'];
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const shaFile = (p) => sha(fs.readFileSync(p));
const load = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const EXPECTED_TOOLCHAIN = {
  'clang.wasm': '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5',
  'include.tgz': '0298d7c982208f1d78fb7b3cb39980fa993218858a4c7b7ec6ba19695fb31c1d',
};
// Evidence captured before 2026-12-02 also recorded bundle.json. It is kept
// here so those historical files still validate; new runs do not include it.
const HISTORICAL_BUNDLE = '1e44a685e60a73119c9ee33b4b547f7216877470485ac8cc47e93be1ef905bbd';

test('pinned toolchain and STM32 sysroot bytes are exactly the browser inputs', () => {
  for (const [f, want] of Object.entries(EXPECTED_TOOLCHAIN)) {
    assert.equal(shaFile(path.join(TC, f)), want, `${f} hash`);
  }
  assert.equal(shaFile(path.join(MAIN, 'web/stm32-sysroot.tar.br')),
    '2208b80d1f8f1c1218ea4dd1c6f7bea0308f3c29cc27a1bc5b026346c7484aca');
});

for (const board of BOARDS) {
  test(`${board}: every pack/toolchain input hash shown in evidence is verified`, () => {
    const e = load(path.join(HERE, `evidence-${board}.json`));
    for (const [f, v] of Object.entries(e.inputs.toolchain)) {
      assert.equal(v.verified, true, `${f} verified`);
      const want = EXPECTED_TOOLCHAIN[f] ?? (f === 'bundle.json' ? HISTORICAL_BUNDLE : undefined);
      assert.ok(want, `unexpected toolchain input ${f}`);
      assert.equal(v.sha256, want, `${f} hash`);
    }
    for (const p of e.inputs.packs) {
      assert.equal(p.verified, true, `${p.name} pack verified`);
      assert.equal(shaFile(path.join(MAIN, p.rel)), p.sha256);
    }
    if (e.inputs.sysroot) assert.equal(e.inputs.sysroot.verified, true);
  });

  test(`${board}: browser capture is a real successful UI build`, () => {
    const cap = load(path.join(CAP, `${board}.json`));
    assert.ok(cap.artifact.sha256, 'UI reported an artifact hash');
    assert.equal(cap.artifact.measuredSha256, cap.artifact.sha256, 'downloaded bytes match UI hash');
    assert.equal(cap.packaged.measuredSha256, cap.packaged.sha256, 'packaged bytes match UI hash');
    assert.deepEqual(cap.pageErrors, []);
    assert.deepEqual(cap.consoleErrors, []);
    assert.ok(cap.steps.filter((s) => s.tool === 'clang' || s.tool === 'ld.lld').length >= 2);
    assert.ok(cap.steps.every((s) => s.exit === 0), `${board}: all browser steps exited 0`);
    assert.ok(cap.preprocessedSource?.includes('#line 1 "main.ino"'), 'UI preprocessing marker present');
    assert.equal(shaFile(path.join(CAP, `${board}.elf`)), cap.artifact.sha256);
    const ext = cap.packaged.kind === 'hex' ? 'hex' : 'bin';
    assert.equal(shaFile(path.join(CAP, `${board}.${ext}`)), cap.packaged.sha256);
  });

  test(`${board}: pack-derived argv is EXACTLY the browser argv, with no added shims`, () => {
    const e = load(path.join(HERE, `evidence-${board}.json`));
    assert.equal(e.inputs.argvDerivationMatch, true, 'deriveArgv == browser argv');
    assert.deepEqual(e.inputs.derivedArgv, e.inputs.browserArgv);
    for (const s of e.inputs.browserArgv) {
      assert.equal(s.argv[0], s.tool);
      for (const a of s.argv) {
        assert.ok(!String(a).includes('-isystem'), `no -isystem (${a})`);
        assert.ok(!String(a).includes('--gcc-toolchain'), `no --gcc-toolchain (${a})`);
        assert.ok(!String(a).startsWith('/home/'), `no absolute host include (${a})`);
      }
    }
    assert.equal(e.inputs.includedFlags.isystemAdded, false);
    assert.equal(e.inputs.includedFlags.gccToolchainAdded, false);
  });

  test(`${board}: local replay is byte-identical to the browser ELF and packaged firmware`, () => {
    const e = load(path.join(HERE, `evidence-${board}.json`));
    const cap = load(path.join(CAP, `${board}.json`));
    assert.equal(e.verdict, 'host-browser-byte-identical', `verdict: ${e.blockers.join(' | ')}`);
    assert.deepEqual(e.blockers, []);
    assert.equal(e.artifact.elf.match, true);
    assert.equal(e.artifact.packaged.match, true);
    assert.equal(e.artifact.elf.sha256, cap.artifact.sha256);
    assert.equal(e.artifact.packaged.sha256, cap.packaged.sha256);
    assert.equal(e.determinism.identical, true, 'second local build identical');
    assert.equal(e.determinism.secondElfSha256, e.artifact.elf.sha256);
    assert.equal(e.determinism.secondPackagedSha256, e.artifact.packaged.sha256);
    for (const s of e.steps) {
      assert.equal(s.exit, 0, `${s.name} exit`);
      assert.equal(s.argvMatchesBrowser, true, `${s.name} argv`);
      assert.equal(s.sha256, s.expectedSha256, `${s.name} object/ELF hash`);
    }
    assert.equal(shaFile(path.join(OUT, `${board}.elf`)), e.artifact.elf.sha256);
    const ext = e.artifact.packaged.kind === 'hex' ? 'hex' : 'bin';
    assert.equal(shaFile(path.join(OUT, `${board}.${ext}`)), e.artifact.packaged.sha256);
    assert.equal(sha(Buffer.from(cap.preprocessedSource, 'utf8')), e.inputs.source.sha256);
  });
}

test('AVR ELF matches the earlier independent browser-candidate capture too', () => {
  const e = load(path.join(HERE, 'evidence-avr-uno.json'));
  const historical = '/home/danish1075/Pictures/wasm-compiler/eval/adapters-avr/browser-candidate/browser-canary.elf';
  assert.equal(shaFile(historical), e.artifact.elf.sha256);
  // The historical HEX used a different line-ending/writer revision; the
  // authoritative comparison here is the freshly captured browser artifact.
  assert.notEqual(
    shaFile('/home/danish1075/Pictures/wasm-compiler/eval/adapters-avr/browser-candidate/browser-canary.hex'),
    e.artifact.packaged.sha256,
  );
});

test('honesty: no L1/L2/L3 or ready claim in generated evidence', () => {
  for (const board of BOARDS) {
    for (const file of [`evidence-${board}.json`, path.join('capture', `${board}.json`)]) {
      const text = fs.readFileSync(path.join(HERE, file), 'utf8');
      assert.match(text, /no L1\/L2\/L3|No L1\/L2\/L3/, `${file} banner`);
      assert.ok(!/"ready"\s*:\s*true/.test(text), `${file} must not set ready`);
    }
  }
});
