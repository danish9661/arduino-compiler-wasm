// PROTOTYPE test — see src/compile/README.md. In-memory Cache API mock only;
// no browser, no compile, no ELF execution.
//   node --experimental-strip-types --test src/compile/test-cache.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { CACHE_KEYS, CACHE_NAME, fileSignature, getOrSet } from './cache.ts';

class MemoryCache {
  constructor() { this.store = new Map(); }
  async match(key) { return this.store.get(key) ?? null; }
  async put(key, response) { this.store.set(key, response); }
}
const stores = new Map();
globalThis.caches = {
  open: async (name) => {
    if (!stores.has(name)) stores.set(name, new MemoryCache());
    return stores.get(name);
  },
};

test('toolchain key is versioned and make() runs only on a miss', async () => {
  const key1 = CACHE_KEYS.toolchain('clang-v1');
  const key2 = CACHE_KEYS.toolchain('clang-v2');
  assert.notEqual(key1, key2);
  let made = 0;
  const bytes = new Uint8Array([1, 2, 3]);
  const a = await getOrSet(key1, async () => { made++; return bytes; });
  const b = await getOrSet(key1, async () => { made++; return new Uint8Array([9]); });
  assert.deepEqual(Array.from(a), [1, 2, 3]);
  assert.deepEqual(Array.from(b), [1, 2, 3]);
  assert.equal(made, 1, 'cache hit compiled/staged nothing');
  assert.equal(CACHE_KEYS.includes('clang-v3').includes('include.tgz'), true);
});

test('pack key includes the full tuple, including flagsHash', () => {
  const base = CACHE_KEYS.corePack('rp2040', 'rpipico', '6.0.0', 'abc');
  assert.equal(base, CACHE_KEYS.corePack('rp2040', 'rpipico', '6.0.0', 'abc'));
  assert.notEqual(base, CACHE_KEYS.corePack('rp2040', 'rpipico', '6.0.0', 'def'));
  assert.notEqual(base, CACHE_KEYS.corePack('rp2040', 'picow', '6.0.0', 'abc'));
  assert.notEqual(base, CACHE_KEYS.corePack('rp2040', 'rpipico', '6.1.0', 'abc'));
  assert.notEqual(base, CACHE_KEYS.corePack('stm32', 'rpipico', '6.0.0', 'abc'));
});

test('object key = sha256(source) + argv; a changed byte or flag is a new key', async () => {
  const k1 = CACHE_KEYS.object('sha-a', ['-c', 'x.c', '-Os']);
  assert.equal(k1, CACHE_KEYS.object('sha-a', ['-c', 'x.c', '-Os']));
  assert.notEqual(k1, CACHE_KEYS.object('sha-b', ['-c', 'x.c', '-Os']));
  assert.notEqual(k1, CACHE_KEYS.object('sha-a', ['-c', 'x.c', '-O0']));
  let made = 0;
  await getOrSet(k1, async () => { made++; return new Uint8Array([7]); });
  await getOrSet(k1, async () => { made++; return new Uint8Array([8]); });
  assert.equal(made, 1);
});

test('session ELF key invalidates on any file byte or library SHA change', () => {
  const f1 = { 'sketch.ino': 'int x=1;' };
  const f2 = { 'sketch.ino': 'int x=2;' };
  const s1 = fileSignature({ files: f1, libShas: ['lib-A'], toolchainVersion: 'clang-v1' });
  assert.equal(s1, fileSignature({ files: { 'sketch.ino': 'int x=1;' }, libShas: ['lib-A'], toolchainVersion: 'clang-v1' }));
  assert.notEqual(s1, fileSignature({ files: f2, libShas: ['lib-A'], toolchainVersion: 'clang-v1' }), 'file byte change');
  assert.notEqual(s1, fileSignature({ files: f1, libShas: ['lib-B'], toolchainVersion: 'clang-v1' }), 'library SHA change');
  assert.notEqual(s1, fileSignature({ files: f1, libShas: ['lib-A'], toolchainVersion: 'clang-v2' }), 'toolchain version change');
  assert.notEqual(s1, fileSignature({ files: f1, libShas: ['lib-A'], toolchainVersion: 'clang-v1', packHashes: { '/cores/x': 'abc' } }), 'pack hash change');
  assert.notEqual(s1, fileSignature({ files: { 'other.ino': 'int x=1;' }, libShas: ['lib-A'], toolchainVersion: 'clang-v1' }), 'file name change');
  assert.match(s1, /^[0-9a-f]{64}$/, 'sha256 signature');
  assert.notEqual(CACHE_KEYS.elf('fqbn', s1), CACHE_KEYS.elf('fqbn', s1 + 'x'));
});

test('undo returns to reuse with 0 compile operations', async () => {
  const fqbn = 'rp2040:rp2040:rpipico';
  const original = { 'sketch.ino': 'int x=1;' };
  const edited = { 'sketch.ino': 'int x=2;' };
  let compiles = 0;
  const load = async (files) => {
    const key = CACHE_KEYS.elf(fqbn, fileSignature({ files, libShas: ['lib-A'], toolchainVersion: 'clang-v1' }));
    return getOrSet(key, async () => { compiles++; return new Uint8Array([compiles]); });
  };
  await load(original);                 // 1 compile
  const changed = await load(edited);   // 2 compiles (signature changed)
  const undone = await load(original);  // undo -> original signature hits cache
  assert.equal(compiles, 2, 'undo must not compile');
  assert.deepEqual(Array.from(changed), [2]);
  assert.deepEqual(Array.from(undone), [1], 'undo restores the original artifact');
});
