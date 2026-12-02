// Hash-check contract tests for eval/host-reference/build-reference.mjs.
//
// The browser is NOT rebuilt: recorded browser artifact hashes/bytes are read
// read-only from main. Each test rebuilds the host reference from the same
// canary source, recomputes sha256 from the produced bytes, and asserts full
// digest equality (plus raw byte equality where the browser artifact file is
// available). No size comparison, no `ready`, no L3.
//
// Run: node --test eval/host-reference/reference.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const MAIN = process.env.WASM_COMPILER_MAIN ?? '/home/danish1075/Pictures/wasm-compiler';
const SCRIPT = path.join(HERE, 'build-reference.mjs');
const TMP_ROOT = fs.existsSync('/tmp/opencode') ? '/tmp/opencode' : undefined;
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const shaFile = (p) => sha(fs.readFileSync(p));
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

// The contract: compare complete lowercase sha256 digests, nothing else.
const hashEqual = (a, b) => typeof a === 'string' && typeof b === 'string'
  && /^[0-9a-f]{64}$/.test(a) && /^[0-9a-f]{64}$/.test(b) && a === b;

const CANARY = {
  pico: { family: 'rp2040', source: path.join(REPO, 'eval/picoemu/candidate/sketch.ino'),
    expectSourceSha: 'd35cfe8170a82b9867eef650ace0910e73698f7b51fd079e546a7f43aba405fb' },
  pico2: { family: 'rp2040', source: path.join(REPO, 'eval/picoemu/candidate/sketch.ino'),
    expectSourceSha: 'd35cfe8170a82b9867eef650ace0910e73698f7b51fd079e546a7f43aba405fb' },
  c3: { family: 'esp32', source: path.join(MAIN, 'eval/l2-esp-emu/candidate/canary.ino'),
    expectSourceSha: '6a3b3ae32e44f5d1bbd94c39df10bc26831808d8f6742fe4f8c2c8a69871662f' },
  c6: { family: 'esp32', source: path.join(MAIN, 'eval/l2-esp-emu/candidate/canary.ino'),
    expectSourceSha: '6a3b3ae32e44f5d1bbd94c39df10bc26831808d8f6742fe4f8c2c8a69871662f' },
};

function buildReference(board, t) {
  const cfg = CANARY[board];
  const out = fs.mkdtempSync(path.join(TMP_ROOT ?? path.join(REPO, 'eval/host-reference'), 'ref-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  assert.equal(shaFile(cfg.source), cfg.expectSourceSha, `${board}: unexpected canary source`);
  execFileSync(process.execPath, [SCRIPT, '--family', cfg.family, '--board', board,
    '--source', cfg.source, '--out', out], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const manifest = readJson(path.join(out, 'reference.json'));
  const bytes = Object.fromEntries(manifest.artifacts.map((a) => [a.name, fs.readFileSync(path.join(out, a.name))]));
  return { manifest, bytes, out };
}

function recordedBrowser(board) {
  if (board === 'pico' || board === 'pico2') {
    const dir = path.join(MAIN, 'eval/picoemu/candidate', board);
    const md = readJson(path.join(dir, 'browser-build.json'));
    return {
      artifact: { file: path.join(dir, `${board}.elf`), sha256: md.artifact.sha256 },
      firmware: { file: path.join(dir, `${board}.uf2`), sha256: md.packaged.sha256 },
    };
  }
  const md = readJson(path.join(MAIN, 'eval/l2-esp-emu/candidate/build-metadata.json')).boards[`esp32${board}`];
  return {
    artifact: { file: null, sha256: md.artifact.sha256 },
    app: { file: null, sha256: md.merged.appBinSha256 },
    firmware: { file: path.join(MAIN, md.merged.file), sha256: md.merged.sha256 },
  };
}

test('CLI rejects a family/board mismatch before doing any work', () => {
  const out = fs.mkdtempSync(path.join(TMP_ROOT ?? path.join(REPO, 'eval/host-reference'), 'ref-invalid-'));
  try {
    assert.throws(() => execFileSync(process.execPath, [SCRIPT, '--family', 'rp2040', '--board', 'c3',
      '--source', CANARY.pico.source, '--out', out], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    /does not belong to family/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

for (const board of ['pico', 'pico2', 'c3', 'c6']) {
  test(`${board}: rebuilt reference hashes equal the recorded browser artifact hashes`, (t) => {
    const { manifest, bytes } = buildReference(board, t);
    const recorded = recordedBrowser(board);

    // Recompute from bytes actually written; do not trust the manifest digest.
    for (const [name, data] of Object.entries(bytes)) {
      assert.equal(manifest.artifacts.find((a) => a.name === name)?.sha256, sha(data),
        `${board}: manifest hash for ${name} disagrees with bytes on disk`);
    }
    assert.equal(manifest.verdict, 'byte-identical-to-recorded-browser', `${board}: verdict`);
    assert.ok(Object.values(manifest.match).every((v) => v === true), `${board}: all recorded hashes must match`);

    const elf = bytes['app.elf'];
    assert.ok(hashEqual(sha(elf), recorded.artifact.sha256), `${board}: ELF sha256`);
    if (recorded.artifact.file) assert.ok(elf.equals(fs.readFileSync(recorded.artifact.file)), `${board}: ELF bytes`);

    if (recorded.app) {
      assert.ok(hashEqual(sha(bytes['app.bin']), recorded.app.sha256), `${board}: app.bin sha256`);
    }
    const firmwareName = board.startsWith('c') ? 'merged.bin' : 'firmware.uf2';
    const firmware = bytes[firmwareName];
    assert.ok(hashEqual(sha(firmware), recorded.firmware.sha256), `${board}: firmware sha256`);
    assert.ok(firmware.equals(fs.readFileSync(recorded.firmware.file)), `${board}: firmware raw bytes`);

    assert.ok(!/"ready"\s*:\s*true/.test(JSON.stringify(manifest)), `${board}: no ready claim`);
    assert.match(manifest.banner, /No L3, no ready/);
  });
}

test('hash-check contract: a same-size byte change is rejected; sizes are never compared', (t) => {
  const { manifest, bytes } = buildReference('pico', t);
  const original = bytes['firmware.uf2'];
  const changed = Buffer.from(original);
  changed[changed.length - 1] ^= 0x01;
  assert.equal(changed.length, original.length, 'mutated artifact has the same size');
  assert.notEqual(sha(changed), sha(original), 'sha256 detects the one-byte change');
  assert.equal(hashEqual(sha(changed), sha(original)), false, 'hashEqual rejects a same-size mismatch');
  assert.equal(hashEqual(sha(original).slice(0, 32), sha(original)), false, 'truncated digests are not accepted');
  assert.equal(hashEqual(sha(original).toUpperCase(), sha(original)), false, 'digests are compared verbatim');

  assert.ok(!Object.keys(manifest.match).some((k) => /size/i.test(k)), 'no size-based match field');
  assert.deepEqual(Object.values(manifest.match), [true, true]);
});
