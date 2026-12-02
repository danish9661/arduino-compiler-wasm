#!/usr/bin/env node
/**
 * Deterministic tests for hash-gate/check.mjs.
 *
 * No build is rerun and no fixture is generated: every input is a real,
 * read-only artifact under main's eval/byte-identity/**. Expected digests are
 * pinned constants copied from the recorded evidence JSON in that tree.
 *
 *   node --test eval/hash-gate/check.test.mjs
 *
 * Override the read-only artifact root with HASH_GATE_BYTE_IDENTITY if main
 * lives somewhere else.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK = path.join(HERE, 'check.mjs');

const ROOT_CANDIDATES = [
  process.env.HASH_GATE_BYTE_IDENTITY,
  '/home/danish1075/Pictures/wasm-compiler/eval/byte-identity',
  path.resolve(HERE, '../../../../wasm-compiler/eval/byte-identity'),
].filter(Boolean);
const ROOT = ROOT_CANDIDATES.find((dir) =>
  fs.existsSync(path.join(dir, 'rp2040/out/replay-pico2.elf')),
);
if (!ROOT) {
  throw new Error(
    `Cannot locate main's read-only eval/byte-identity tree. Tried:\n${ROOT_CANDIDATES.join('\n')}\n` +
    'Set HASH_GATE_BYTE_IDENTITY to its absolute path.',
  );
}

const abs = (rel) => path.join(ROOT, rel);
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const runGate = (reference, candidate, board) =>
  spawnSync(process.execPath, [CHECK, '--reference', reference, '--candidate', candidate, '--board', board], {
    encoding: 'utf8',
  });

// Boards where a same-pinned-toolchain replay is PROVEN to reproduce the
// browser artifact byte-for-byte. Only these may appear in MATCH_CASES.
const PROVEN = new Set(['rp2040:rpipico2', 'rp2040:rpipico', 'esp32:esp32c3', 'esp32:esp32c6']);
// Not proven: no match case may be fabricated for these boards.
const PENDING = ['avr:uno', 'stm32:f103c8', 'stm32:f411re'];

const PINNED_CLANG_WASM =
  '7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5';

const MATCH_CASES = [
  {
    name: 'rp2040 pico2: browser capture == same-toolchain replay (ELF)',
    board: 'rp2040:rpipico2',
    reference: 'rp2040/out/browser-copy.elf',
    candidate: 'rp2040/out/replay-pico2.elf',
    sha256: 'c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641',
    evidence: 'rp2040/out/replay-pico2.json: recordedBrowser.elfSha256, match.elf=true',
  },
  {
    name: 'esp32c3: browser capture == same-toolchain replay (ELF)',
    board: 'esp32:esp32c3',
    reference: 'esp32/out/browser-c3-app.elf',
    candidate: 'esp32/out/route2-c3-app.elf',
    sha256: '8345ad85d21261bc22b65800196cf954e66238e3a7c53efc38ad70468c714de4',
    evidence: 'esp32/out/route2-result-c3.json: browser.elfSha256, match.elf=true',
  },
  {
    name: 'esp32c3: esptool elf2image == JS writer on the replay ELF (app bin)',
    board: 'esp32:esp32c3',
    reference: 'esp32/out/diff-c3-esptool.bin',
    candidate: 'esp32/out/route2-c3-app.bin',
    sha256: 'a794dbd15f9e18d4c56694cc16e211e1770db6797339f281a605dd2916480ee0',
    evidence: 'esp32/out/route2-result-c3.json: browser.appBinSha256; esp32/out/diff-gcc-vs-clang.json: writerParity.c3',
  },
];

const MISMATCH_CASES = [
  {
    name: 'rp2040: GCC reference ELF != pinned-clang browser ELF',
    board: 'rp2040:rpipico2',
    reference: 'rp2040/out/gcc-ref-copy.elf',
    candidate: 'rp2040/out/browser-copy.elf',
    refSha: '3e026d80d491f1c50c5fe6ca5a2bb08eb4728f35a214c458f95a5e1bc7b069c0',
    candSha: 'c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641',
    evidence: 'rp2040/out/parity-proof.json: links.referenceGccLd vs links.browserPinnedLld',
  },
  {
    name: 'rp2040: Pico 2 replay != Pico replay (different board and plan)',
    board: 'rp2040:rpipico2',
    reference: 'rp2040/out/replay-pico2.elf',
    candidate: 'rp2040/out/replay-pico.elf',
    refSha: 'c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641',
    candSha: 'f2489eb1f9d2fa2e4551f101d0d4a82d7848a5a86109f36939a69306436a339c',
    evidence: 'rp2040/out/replay-pico2.json vs replay-pico.json (different plan hashes)',
  },
  {
    name: 'esp32c3: GCC app bin != pinned-clang app bin',
    board: 'esp32:esp32c3',
    reference: 'esp32/out/c3-esptool.bin',
    candidate: 'esp32/out/route2-c3-app.bin',
    refSha: '0d7edbce62147b1f14a24f5533971bc4472640ed5e789d96dc0c2518696136d6',
    candSha: 'a794dbd15f9e18d4c56694cc16e211e1770db6797339f281a605dd2916480ee0',
    evidence: 'esp32/out/diff-gcc-vs-clang.json: boards.c3.hashes.app (gcc vs clang)',
  },
  {
    name: 'avr (pending): GCC LTO ELF != GCC no-LTO ELF',
    board: 'avr:uno',
    reference: 'avr/gcc-ref1/sketch.ino.elf',
    candidate: 'avr/gcc-nolto/sketch.ino.elf',
    refSha: '32dd52915abb83a10b601baa0476bbdbd1bc4ac252bab3a64386ac02f0c1fcd5',
    candSha: '96283d9824f97b8f1a1c59fa6551ff491312412a2481ac2bc26da94ed46e480a',
    evidence: 'avr/evidence.json: gccLtoElf1 vs gccNoLtoElf; browser replay not proven',
  },
];

test('artifact root is readable and pinned toolchain evidence is present', () => {
  const rp = JSON.parse(fs.readFileSync(abs('rp2040/out/replay-pico2.json'), 'utf8'));
  const c3 = JSON.parse(fs.readFileSync(abs('esp32/out/route2-result-c3.json'), 'utf8'));
  assert.equal(rp.inputs.toolchain['clang.wasm'].sha256, PINNED_CLANG_WASM);
  assert.equal(c3.toolchain.sha256, PINNED_CLANG_WASM);
  assert.equal(rp.match.elf, true);
  assert.equal(c3.match.elf, true);
});

test('recorded fixture hashes still match the read-only artifacts', () => {
  const all = [
    ...MATCH_CASES.map((c) => [c.reference, c.sha256]),
    ...MATCH_CASES.map((c) => [c.candidate, c.sha256]),
    ...MISMATCH_CASES.map((c) => [c.reference, c.refSha]),
    ...MISMATCH_CASES.map((c) => [c.candidate, c.candSha]),
  ];
  for (const [rel, expected] of all) {
    assert.equal(sha(abs(rel)), expected, `fixture drift: ${rel}`);
  }
});

test('no match case is fabricated for a pending board', () => {
  assert.ok(MATCH_CASES.length > 0);
  assert.ok(MISMATCH_CASES.length > 0);
  assert.ok(MATCH_CASES.every((c) => PROVEN.has(c.board)));
  assert.ok(PENDING.every((b) => !PROVEN.has(b)));
  assert.ok(PENDING.every((b) => !MATCH_CASES.some((c) => c.board === b)));
  // AVR is explicitly pending despite real GCC self-reproducibility evidence;
  // it appears only as a measured mismatch case.
  assert.ok(MISMATCH_CASES.some((c) => c.board === 'avr:uno'));
});

for (const c of MATCH_CASES) {
  test(`PASS: ${c.name}`, () => {
    const r = runGate(abs(c.reference), abs(c.candidate), c.board);
    assert.equal(r.status, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
    const out = JSON.parse(r.stdout.trim());
    assert.deepEqual(
      {
        match: out.match,
        verdict: out.verdict,
        referenceSha256: out.referenceSha256,
        candidateSha256: out.candidateSha256,
        board: out.board,
      },
      {
        match: true,
        verdict: 'PASS',
        referenceSha256: c.sha256,
        candidateSha256: c.sha256,
        board: c.board,
      },
    );
    assert.equal(r.stderr, '');
  });
}

for (const c of MISMATCH_CASES) {
  test(`FAIL: ${c.name}`, () => {
    const r = runGate(abs(c.reference), abs(c.candidate), c.board);
    assert.equal(r.status, 1, `stdout=${r.stdout} stderr=${r.stderr}`);
    const out = JSON.parse(r.stdout.trim());
    assert.equal(out.match, false);
    assert.equal(out.verdict, 'FAIL');
    assert.equal(out.referenceSha256, c.refSha);
    assert.equal(out.candidateSha256, c.candSha);
    // Exact hashes must be reported on failure, with no fuzzy comparison.
    assert.match(r.stderr, new RegExp(c.refSha));
    assert.match(r.stderr, new RegExp(c.candSha));
  });
}

test('same-toolchain replay evidence for boards without a second on-disk file', () => {
  // Pico (rp2040:rpipico) and ESP32-C6 have only one artifact file each in
  // main; their browser hash lives in the evidence JSON. Assert consistency
  // without pretending a second file exists (no fabricated match case).
  const pico = JSON.parse(fs.readFileSync(abs('rp2040/out/replay-pico.json'), 'utf8'));
  assert.equal(pico.recordedBrowser.elfSha256, sha(abs('rp2040/out/replay-pico.elf')));
  assert.equal(pico.artifact.uf2Sha256, sha(abs('rp2040/out/replay-pico.uf2')));
  assert.deepEqual(pico.match, { elf: true, uf2: true });

  const c6 = JSON.parse(fs.readFileSync(abs('esp32/out/route2-result-c6.json'), 'utf8'));
  assert.equal(c6.browser.elfSha256, sha(abs('esp32/out/route2-c6-app.elf')));
  assert.equal(c6.browser.appBinSha256, sha(abs('esp32/out/route2-c6-app.bin')));
  assert.equal(c6.browser.mergedSha256, sha(abs('esp32/out/route2-c6-merged.bin')));
  assert.equal(c6.verdict, 'host-browser-byte-identical');
});

test('a single changed byte makes a previously identical pair fail', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hash-gate-tamper-'));
  try {
    const original = abs('rp2040/out/replay-pico2.elf'); // real proven-board artifact
    const tampered = path.join(tmp, 'tampered.elf');
    const bytes = fs.readFileSync(original);
    bytes[0] = bytes[0] === 0 ? 1 : 0;
    fs.writeFileSync(tampered, bytes);

    const before = runGate(original, original, 'rp2040:rpipico2');
    assert.equal(before.status, 0); // identical bytes always pass

    const after = runGate(original, tampered, 'rp2040:rpipico2');
    assert.equal(after.status, 1);
    const out = JSON.parse(after.stdout.trim());
    assert.equal(out.referenceSha256, 'c3c7cf0468ea49dc7e369228d267b1147ef181de7f23b897e3deb522a4e29641');
    assert.notEqual(out.candidateSha256, out.referenceSha256);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('usage errors and unreadable artifacts exit 2', () => {
  const good = abs('rp2040/out/browser-copy.elf');
  const cases = [
    ['--reference', good, '--candidate', good],
    ['--reference', good, '--candidate', good, '--board', 'x', '--bogus', '1'],
    ['--reference', abs('does-not-exist.elf'), '--candidate', good, '--board', 'rp2040:rpipico2'],
  ];
  for (const argv of cases) {
    const r = spawnSync(process.execPath, [CHECK, ...argv], { encoding: 'utf8' });
    assert.equal(r.status, 2, `argv=${argv.join(' ')} stderr=${r.stderr}`);
  }
});
