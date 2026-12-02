#!/usr/bin/env node
// Contract tests for packs/library-resolve.mjs (prototype only, no src/compile edits).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { resolveLibraries, ROOT } from './library-resolve.mjs';

const catalogPath = path.join(ROOT, 'dist/packs/catalog.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-resolve-'));
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
function expectError(name, fn, substring) {
  try {
    fn();
    check(name, false, 'expected a named error, none thrown');
  } catch (e) {
    check(name, String(e.message).includes(substring), String(e.message).split('\n')[0].slice(0, 160));
  }
}
function writeCatalog(obj, label) {
  const p = path.join(tmp, label + '.json');
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + '\n');
  return p;
}
function baseCatalog() {
  return { schema: 1, coreFlagsHash: catalog.coreFlagsHash, libraries: [] };
}
function row(name, version, deps = []) {
  const src = catalog.libraries.find((l) => l.name === name) || catalog.libraries[0];
  return {
    name, version, arch: ['avr'], depends: deps,
    packs: { avr: { ...src.packs.avr } },
    verified: { avr: false }, license: 'LGPL-2.1',
  };
}

// 1. Single library.
const one = resolveLibraries({ manifest: 'EEPROM@2.0', catalogPath });
check('resolve EEPROM@2.0', one.order.length === 1 && one.order[0] === 'EEPROM' && one.libraries[0].version === '2.0');
// 2. All five.
const all = resolveLibraries({ manifest: catalog.libraries.map((l) => `${l.name}@${l.version}`).join('\n'), catalogPath });
check('resolve all five bundled libraries', all.order.length === 5, all.order.join(','));
// 3. Duplicate pinned version is idempotent.
const dup = resolveLibraries({ manifest: 'EEPROM@2.0\nEEPROM@2.0', catalogPath });
check('duplicate identical pin deduplicated', dup.order.length === 1);
// 4. Two versions of one name.
expectError('two versions for one name rejected',
  () => resolveLibraries({ manifest: 'EEPROM@2.0\nEEPROM@1.0', catalogPath }), 'two versions');
// 5. Unknown library.
expectError('unknown library is a named error',
  () => resolveLibraries({ manifest: 'NoSuchLib@1.0', catalogPath }), 'not found in catalog');
// 6. Wrong version.
expectError('wrong version is a named error',
  () => resolveLibraries({ manifest: 'EEPROM@1.0', catalogPath }), 'version mismatch');
// 7. Arch filter.
expectError('architecture mismatch named, no silent skip',
  () => resolveLibraries({ manifest: 'EEPROM@2.0', catalogPath, arch: 'stm32' }), 'architecture mismatch');
// 8. Dependency cycle.
const cyc = baseCatalog();
cyc.libraries = [row('A', '1.0', ['B']), row('B', '1.0', ['A'])];
expectError('dependency cycle detected',
  () => resolveLibraries({ manifest: 'A@1.0', catalogPath: writeCatalog(cyc, 'cycle') }), 'dependency cycle');
// 9. Wrong sha256.
const badSha = baseCatalog();
const wire = catalog.libraries.find((l) => l.name === 'Wire');
const badRow = row('Wire', wire.version);
badRow.packs.avr.sha256 = '0'.repeat(64);
badSha.libraries = [badRow];
expectError('wrong sha256 rejected',
  () => resolveLibraries({ manifest: 'Wire@1.0', catalogPath: writeCatalog(badSha, 'badsha') }), 'sha256 mismatch');
// 10. Wrong byte count.
const badBytes = baseCatalog();
const b2 = row('Wire', wire.version);
b2.packs.avr.bytes += 1;
badBytes.libraries = [b2];
expectError('wrong byte count rejected',
  () => resolveLibraries({ manifest: 'Wire@1.0', catalogPath: writeCatalog(badBytes, 'badbytes') }), 'byte-size mismatch');
// 11. flagsHash parity failure.
const badHash = { ...baseCatalog(), coreFlagsHash: 'f'.repeat(64), libraries: [row('Wire', wire.version)] };
expectError('flagsHash mismatch rejected',
  () => resolveLibraries({ manifest: 'Wire@1.0', catalogPath: writeCatalog(badHash, 'badhash') }), 'flagsHash');
// 12. Missing pack file.
const missing = baseCatalog();
const m2 = row('Wire', wire.version);
m2.packs.avr.path = path.join(tmp, 'does-not-exist.br');
missing.libraries = [m2];
expectError('missing pack is a named error',
  () => resolveLibraries({ manifest: 'Wire@1.0', catalogPath: writeCatalog(missing, 'missing') }), 'pack missing');
// 13. GitHub tier stub.
expectError('github tier not silently skipped',
  () => resolveLibraries({ manifest: 'github:owner/repo@deadbeef', catalogPath }), 'tier not implemented');
// 14. Zip tier stub.
expectError('zip tier not silently skipped',
  () => resolveLibraries({ manifest: 'zip:sha256:abc', catalogPath }), 'tier not implemented');

const failed = results.filter((r) => !r.ok).length;
const out = {
  schema: 1, prototype: 'packs/library-resolve.mjs', catalogPath: path.relative(ROOT, catalogPath),
  coreFlagsHash: catalog.coreFlagsHash,
  cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  note: 'Prototype only; src/compile is owned by another lane. No verified:true and no ready flag.',
  results,
};
fs.writeFileSync(path.join(ROOT, 'eval/m0/avr/library-resolve.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; wrote eval/m0/avr/library-resolve.json`);
process.exit(failed ? 1 : 0);
