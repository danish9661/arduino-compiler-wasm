#!/usr/bin/env node
// Deterministic hash-gate test for the five-board two-library captures.
// Default run is offline (evidence + on-disk bytes only; no browser, no rebuild).
// Set REBUILD=1 to additionally replay build.mjs for every board and compare
// freshly produced bytes against the recorded browser hashes.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CAP = path.join(HERE, 'capture');
const OUT = path.join(HERE, 'out');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const BOARDS = ['pico', 'pico2', 'esp32c3', 'esp32c6', 'f1'];
const HEX64 = /^[0-9a-f]{64}$/;

function evidenceFile(board) {
  return path.join(HERE, `evidence-${board}-spi-wire.json`);
}
function captureFile(board) {
  return path.join(CAP, `${board}-spi-wire.json`);
}
function artifactPath(dir, board, kind) {
  if (kind === 'uf2') return path.join(dir, `${board}-spi-wire.bin`);
  if (kind === 'merged') return path.join(dir, `${board}-spi-wire-merged.bin`);
  return path.join(dir, `${board}-spi-wire.${kind === 'hex' ? 'hex' : 'bin'}`);
}

test('hash gate compares full lowercase sha256, not size/magic/prefix', () => {
  const bytes = Buffer.from('firmware-bytes');
  const h = sha(bytes);
  assert.match(h, HEX64);
  assert.equal(h, sha(bytes.slice()));
  // One-byte change in a same-size artifact must fail the gate.
  const flipped = Buffer.from(bytes);
  flipped[4] ^= 0x01;
  assert.equal(flipped.length, bytes.length);
  assert.notEqual(sha(flipped), h);
  assert.ok(!(sha(flipped) === h));
  assert.ok(!(h.slice(0, 16) === sha(flipped).slice(0, 16)) || sha(flipped) !== h);
  // Case folding and truncation are not accepted.
  assert.ok(!(h.toUpperCase() === h));
  assert.ok(!(h.slice(0, 32) === h));
});

for (const board of BOARDS) {
  test(`${board}: browser/local artifact sha256 equality (SPI + Wire)`, () => {
    const ev = JSON.parse(fs.readFileSync(evidenceFile(board), 'utf8'));
    const cap = JSON.parse(fs.readFileSync(captureFile(board), 'utf8'));
    assert.equal(ev.verdict, 'host-browser-byte-identical', JSON.stringify(ev.blockers));
    assert.deepEqual(ev.blockers, []);
    assert.equal(ev.fqbn, cap.fqbn);
    assert.equal(ev.family, cap.family);
    assert.ok(ev.inputs.selectedLibraries.length >= 2, 'two library packs must be selected');
    assert.ok(['SPI', 'Wire'].every((n) => ev.inputs.selectedLibraries.includes(n)));
    assert.equal(cap.libraries.length, 2);
    assert.ok(cap.cache?.reused === false, 'capture must be a real compile, not a reuse');

    // Every recorded hash must be a full digest and agree with the other side.
    for (const [local, browser] of [
      [ev.artifact.elf.sha256, cap.artifact.sha256],
      [ev.artifact.elf.sha256, ev.artifact.elf.sha256Browser],
      [ev.artifact.packaged.sha256, cap.packaged?.sha256 ?? cap.merged?.sha256],
      [ev.artifact.packaged.sha256, ev.artifact.packaged.sha256Browser],
    ]) {
      assert.match(local, HEX64);
      assert.match(browser, HEX64);
      assert.equal(local, browser);
    }
    if (ev.artifact.app) {
      assert.equal(ev.artifact.app.sha256, cap.merged.appBinSha256);
      assert.equal(ev.artifact.app.match, true);
    }

    // Recompute from the actual bytes on disk: capture and local reference
    // artifacts must be byte-identical, not merely hash-labelled identically.
    const capElf = fs.readFileSync(path.join(CAP, `${board}-spi-wire.elf`));
    const outElf = fs.readFileSync(path.join(OUT, `${board}-spi-wire.elf`));
    assert.equal(sha(capElf), ev.artifact.elf.sha256Browser);
    assert.equal(sha(outElf), ev.artifact.elf.sha256);
    assert.deepEqual(capElf, outElf);

    const kind = ev.artifact.packaged.kind;
    const capPkg = fs.readFileSync(artifactPath(CAP, board, kind));
    const outPkg = fs.readFileSync(artifactPath(OUT, board, kind));
    assert.equal(sha(capPkg), ev.artifact.packaged.sha256Browser);
    assert.equal(sha(outPkg), ev.artifact.packaged.sha256);
    assert.deepEqual(capPkg, outPkg);

    // Exact argv replay and determinism (two independent local builds).
    assert.equal(ev.inputs.argvDerivationMatch, true);
    assert.deepEqual(ev.inputs.derivedArgv, ev.inputs.browserArgv);
    assert.ok(ev.steps.length >= 2);
    assert.ok(ev.steps.every((s) => s.argvMatchesBrowser && s.exit === 0 && s.sha256 === s.expectedSha256));
    assert.equal(ev.determinism.identical, true);
    assert.equal(ev.determinism.secondElfSha256, ev.artifact.elf.sha256);
    assert.equal(ev.determinism.secondPackagedSha256, ev.artifact.packaged.sha256);
    assert.ok(ev.inputs.packs.every((p) => p.verified === true));
  });
}

if (process.env.REBUILD === '1') {
  for (const board of BOARDS) {
    test(`${board}: fresh local rebuild matches recorded browser hash`, { timeout: 30 * 60 * 1000 }, () => {
      const r = spawnSync(process.execPath, [path.join(HERE, 'build.mjs'),
        `--board=${board}`, `--capture=${board}-spi-wire`], { encoding: 'utf8', timeout: 30 * 60 * 1000 });
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
      const out = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
      assert.equal(out.verdict, 'host-browser-byte-identical');
      assert.equal(out.elf.match, true);
      assert.equal(out.packaged.match, true);
    });
  }
}

test('summary evidence agrees with per-board evidence', () => {
  const summary = JSON.parse(fs.readFileSync(path.join(HERE, 'evidence-summary.json'), 'utf8'));
  assert.equal(summary.boards.length, BOARDS.length);
  for (const row of summary.boards) {
    const ev = JSON.parse(fs.readFileSync(evidenceFile(row.board), 'utf8'));
    assert.equal(row.elfSha256, ev.artifact.elf.sha256);
    assert.equal(row.packagedSha256, ev.artifact.packaged.sha256);
    assert.equal(row.verdict, ev.verdict);
    assert.equal(row.match, true);
  }
});
