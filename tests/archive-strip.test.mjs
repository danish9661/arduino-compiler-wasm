import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync, spawnSync } from 'node:child_process';
import { stripArchiveMembers } from '../web/full-worker.js';

const require2 = createRequire(import.meta.url);
const ROOT = path.dirname(path.dirname(fileURLToPathSafe(import.meta.url)));

function fileURLToPathSafe(u) {
  return new URL(u).pathname;
}

// Minimal USTAR reader (same shape as packs' own tooling tests).
function readTarMember(tar, wanted) {
  let off = 0;
  const dec = new TextDecoder('latin1');
  while (off + 512 <= tar.length) {
    const h = tar.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = dec.decode(h.subarray(0, 100)).replace(/\0.*$/, '');
    const prefix = dec.decode(h.subarray(345, 500)).replace(/\0.*$/, '');
    const fullName = prefix ? `${prefix}/${name}` : name;
    const size = parseInt(dec.decode(h.subarray(124, 136)).replace(/\s/g, ''), 8) || 0;
    if (fullName === wanted) return tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return null;
}

function loadEspCoreArchive() {
  const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/fqbns.json'), 'utf8'));
  const esp = registry.fqbns.find((f) => f.fqbn === 'esp32:esp32:esp32c3');
  if (!esp?.corePack?.repoPath) return null;
  const tar = zlib.brotliDecompressSync(fs.readFileSync(path.join(ROOT, esp.corePack.repoPath)));
  return readTarMember(tar, 'obj/core.a');
}

const hasBinutils = () => {
  for (const bin of ['ar', 'nm']) {
    if (spawnSync(bin, ['--version'], { encoding: 'utf8' }).status !== 0) return false;
  }
  return true;
};

test('stripArchiveMembers removes the app_main member from ESP32 obj/core.a and keeps the index valid', (t) => {
  const archive = loadEspCoreArchive();
  if (!archive) return t.skip('esp32c3 core pack not found');
  const stripped = stripArchiveMembers(archive, (name, data, syms) => syms.has('app_main'));
  assert.notEqual(stripped, archive, 'archive should change (app_main member dropped)');
  assert.equal(new TextDecoder('latin1').decode(stripped.subarray(0, 8)), '!<arch>\n');

  if (!hasBinutils()) return t.skip('binutils ar/nm not available for archive validation');
  const tmp = fs.mkdtempSync('/tmp/opencode/archive-strip-');
  const file = path.join(tmp, 'core-stripped.a');
  fs.writeFileSync(file, stripped);
  const members = execFileSync('ar', ['t', file], { encoding: 'utf8' }).trim().split('\n');
  assert.ok(!members.includes('main.cpp.o'), `main.cpp.o still present: ${members.filter((m) => m.includes('main')).join(',')}`);
  const nmOut = execFileSync('nm', ['-A', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.ok(!/^.* T app_main$/m.test(nmOut), 'app_main definition must be gone');
  // Symbols from other members survive (index + members intact for lld).
  assert.match(nmOut, / T __wrap_esp_panic_handler$/m);
});

test('stripArchiveMembers is a no-op when no member matches', (t) => {
  const archive = loadEspCoreArchive();
  if (!archive) return t.skip('esp32c3 core pack not found');
  const same = stripArchiveMembers(archive, () => false);
  assert.equal(same, archive);
  const junk = stripArchiveMembers(new Uint8Array([1, 2, 3]), () => true);
  assert.deepEqual([...junk], [1, 2, 3]);
});
