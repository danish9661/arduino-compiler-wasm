// Tests for toolchain/prune-bundle.mjs using a synthetic include.tgz.
//   node --test toolchain/test-prune-bundle.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const SCRIPT = path.join(import.meta.dirname, 'prune-bundle.mjs');
const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

function makeBundle(files, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `prune-${label}-`));
  const stage = path.join(dir, 'stage');
  fs.mkdirSync(stage);
  for (const [name, body] of Object.entries(files)) {
    const p = path.join(stage, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  const t = spawnSync('tar', ['czf', 'include.tgz', '-C', stage, '.'], { cwd: dir });
  assert.equal(t.status, 0, t.stderr.toString());
  fs.writeFileSync(path.join(dir, 'bundle.json'), JSON.stringify({
    schema: 1, version: 'clang-v1', includeArchive: 'include.tgz', tools: {},
  }, null, 2) + '\n');
  return dir;
}
function run(dir) {
  // Explicit injection: the test must not depend on uncollected M0 build artifacts.
  return spawnSync(process.execPath, [SCRIPT, '--bundle', path.join(dir, 'bundle.json'),
    '--report', path.join(dir, 'prune-report.json'),
    '--allow-header', 'Arduino.h'], { encoding: 'utf8' });
}

test('prunes unrelated headers, keeps M0 + builtin headers, is idempotent', () => {
  const dir = makeBundle({
    'stdint.h': 'typedef unsigned long size_t;\n',
    'stddef.h': '#define NULL 0\n',
    'Arduino.h': 'void pinMode(int, int);\n',
    'algorithm': 'namespace std {}\n',
    'xtensa_specific.h': '// unrelated backend header\n',
    'README.txt': 'not a header\n',
  }, 'ok');

  const first = run(dir);
  assert.equal(first.status, 0, first.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'prune-report.json'), 'utf8'));
  assert.ok(report.removedFiles.includes('xtensa_specific.h'));
  assert.ok(report.removedFiles.includes('README.txt'));
  assert.ok(report.keptFiles.includes('stdint.h'));
  assert.ok(report.keptFiles.includes('stddef.h'));
  assert.ok(report.keptFiles.includes('Arduino.h'), 'M0 harvested dependency header survives');
  assert.ok(report.keptFiles.includes('algorithm'), 'conservative builtin survives');
  assert.equal(report.removed.files, 2);
  assert.ok(report.after.bytes < report.before.bytes, 'pruned archive is smaller');
  assert.equal(report.after.sha256, sha(path.join(dir, 'include.tgz')));

  const bundle = JSON.parse(fs.readFileSync(path.join(dir, 'bundle.json'), 'utf8'));
  assert.equal(bundle.pruned, true);
  assert.equal(bundle.prune.filesRemoved, 2);

  const second = run(dir);
  assert.equal(second.status, 0, second.stderr);
  const report2 = JSON.parse(fs.readFileSync(path.join(dir, 'prune-report.json'), 'utf8'));
  assert.equal(report2.removed.files, 0, 'second run removes nothing');
  assert.equal(report2.after.sha256, report.after.sha256, 'stable bytes across runs');
});

test('missing required header is a hard error', () => {
  const dir = makeBundle({
    'stddef.h': '#define NULL 0\n',
    'Arduino.h': 'void pinMode(int, int);\n',
    'xtensa_specific.h': '// unrelated\n',
  }, 'missing');
  const r = run(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /required header\(s\) missing from allowlist\/archive: stdint\.h/);
  assert.equal(fs.existsSync(path.join(dir, 'prune-report.json')), false, 'no report on failure');
});
