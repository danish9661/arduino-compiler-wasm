#!/usr/bin/env node
// Tests for the local library store and catalog-first/store-second resolution.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ROOT, STORE_DIR, keyOf, loadStore, prewarmFromCatalog,
  putPack, findInStore, verifyStore,
} from './library-store.mjs';
import { sha256 } from './pack-format.mjs';
import { resolveLibraries } from './library-resolve.mjs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
}
const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'avr-libstore-'));
const flagsHash = 'c258fcb943d0727f509b7a77745220b234e464294ce967d915d585e7a52bab03';

// 1-3. Prewarm is idempotent, lists 5 keys, verifies.
const first = prewarmFromCatalog();
const second = prewarmFromCatalog();
check('prewarm produced five entries', first.length === 5);
check('second prewarm created no new packs', second.every((r) => r.created === false));
const m = loadStore();
// The store legitimately grows beyond the five bundled libraries (top-50 and
// big-firmware packs are prewarmed). Require *at least* the five immutable
// bundled keys, then validate every key's shape and recomputed sha256.
const keys = Object.keys(m.entries);
const bundledKeys = ['Wire@1.0', 'SPI@1.0', 'EEPROM@2.0', 'HID@1.0', 'SoftwareSerial@1.0']
  .map((s) => `${s}@avr@${flagsHash}`);
const missingKeys = bundledKeys.filter((k) => !keys.includes(k));
const badFormat = keys.filter((k) => {
  const p = k.split('@');
  return p.length !== 4 || !p[0] || !/^\d+\.\d+(\.\d+)?$/.test(p[1]) ||
    !p[2] || !/^[0-9a-f]{64}$/.test(p[3]);
});
const badHash = keys.filter((k) => {
  const e = m.entries[k];
  const p = path.isAbsolute(e.path) ? e.path : path.join(ROOT, e.path);
  if (!fs.existsSync(p)) return true;
  const b = fs.readFileSync(p);
  return b.length !== e.bytes || sha256(b) !== e.sha256;
});
check('store lists at least five immutable keys with valid format + sha256',
  keys.length >= 5 && missingKeys.length === 0 && badFormat.length === 0 && badHash.length === 0,
  `${keys.length} keys; missing=${missingKeys.join(',') || 'none'}; badFormat=${badFormat.join(',') || 'none'}; badHash=${badHash.join(',') || 'none'}`);
check('store verify passes', verifyStore().ok, `${verifyStore().count} packs`);
const wire = m.entries[`Wire@1.0@avr@${flagsHash}`];
check('key format name@version@family@flagsHash',
  keyOf({ name: 'Wire', version: '1.0', family: 'avr', flagsHash }) === `Wire@1.0@avr@${flagsHash}`);
check('get/find returns a verified pack', !!findInStore({ name: 'Wire', version: '1.0', flagsHash }));
check('wrong flagsHash misses store', findInStore({ name: 'Wire', version: '1.0', flagsHash: 'f'.repeat(64) }) === null);

// 4. Immutable refusal: a different (even corrupt) pack cannot replace a key.
const badPack = path.join(tmp, 'tampered.br');
const srcPack = path.join(ROOT, wire.path);
const buf = Buffer.from(fs.readFileSync(srcPack)); buf[100] ^= 0xff; fs.writeFileSync(badPack, buf);
let refused = false;
try { putPack({ packPath: badPack, name: 'Wire', version: '1.0', flagsHash }); } catch (e) { refused = /refuses unverified pack/.test(e.message); }
check('unverified pack refused by store', refused);

// 5. Tampered stored pack is detected by verifyStore.
const tempStore = path.join(tmp, 'store');
fs.mkdirSync(tempStore, { recursive: true });
const tempPack = path.join(tempStore, 'tampered.br');
fs.copyFileSync(srcPack, tempPack);
const tbuf = Buffer.from(fs.readFileSync(tempPack)); tbuf[200] ^= 0xff; fs.writeFileSync(tempPack, tbuf);
fs.writeFileSync(path.join(tempStore, 'store.json'), JSON.stringify({
  schema: 1, keyFormat: 'name@version@family@flagsHash',
  entries: { [`Wire@1.0@avr@${flagsHash}`]: { ...wire, path: tempPack } },
}, null, 2) + '\n');
const vr = verifyStore(tempStore);
check('tampered stored pack detected', !vr.ok && vr.errors.some((e) => e.includes('sha256 mismatch')), vr.errors.join(' | '));

// 6. Resolver: catalog first (normal), then store fallback when catalog is empty.
const normal = resolveLibraries({ manifest: 'Wire@1.0' });
check('catalog path still resolves', normal.order[0] === 'Wire');
const emptyCat = path.join(tmp, 'empty-catalog.json');
fs.writeFileSync(emptyCat, JSON.stringify({ schema: 1, coreFlagsHash: flagsHash, libraries: [] }) + '\n');
const fallback = resolveLibraries({ manifest: 'Wire@1.0', catalogPath: emptyCat, storeDir: STORE_DIR });
check('store fallback resolves a library absent from catalog',
  fallback.order[0] === 'Wire' && fallback.libraries[0].version === '1.0');
let named = '';
try { resolveLibraries({ manifest: 'NoSuch@1.0', catalogPath: emptyCat, storeDir: STORE_DIR }); } catch (e) { named = e.message; }
check('unknown library still a named error', named.includes('not found in catalog or local store'), named);

// 7. CLI commands.
const cli = (args) => spawnSync(process.execPath, [path.join(ROOT, 'packs/library-store.mjs'), ...args], { cwd: ROOT, encoding: 'utf8' });
check('CLI verify exits 0', cli(['verify']).status === 0);
check('CLI get prints a pack path', cli(['get', `SPI@1.0@avr@${flagsHash}`]).stdout.includes('pack.tar.br'));

const failed = results.filter((r) => !r.ok).length;
const out = {
  schema: 1, cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  note: 'Local store only; no runtime server. L2 and ready flags unchanged.',
  results,
};
fs.writeFileSync(path.join(ROOT, 'eval/m0/avr/library-store-test.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; wrote eval/m0/avr/library-store-test.json`);
process.exit(failed ? 1 : 0);
