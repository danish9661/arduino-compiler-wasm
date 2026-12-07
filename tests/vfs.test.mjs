import test from 'node:test';
import assert from 'node:assert/strict';
import { LayeredVfs } from '../web/vfs.js';

const B = (s) => new TextEncoder().encode(s);
const S = (b) => (b ? new TextDecoder().decode(b) : b);

test('LayeredVfs reads through layers top-first and writes to overlay', () => {
  const base = new Map([['/a', B('base-a')], ['/b', B('base-b')]]);
  const mid = new Map([['/b', B('mid-b')], ['/c', B('mid-c')]]);
  const v = new LayeredVfs([base, mid]);
  assert.equal(S(v.get('/a')), 'base-a');
  assert.equal(S(v.get('/b')), 'mid-b'); // topmost layer wins
  assert.equal(S(v.get('/c')), 'mid-c');
  assert.equal(v.get('/nope'), undefined);
  assert.ok(v.has('/a') && v.has('/c') && !v.has('/nope'));

  v.set('/b', B('overlay-b'));
  v.set('/d', B('overlay-d'));
  assert.equal(S(v.get('/b')), 'overlay-b');
  // base layers untouched (immutability contract the cache relies on)
  assert.equal(new TextDecoder().decode(base.get('/b')), 'base-b');
  assert.equal(base.has('/d'), false);

  assert.ok(v.delete('/a'));
  assert.equal(v.get('/a'), undefined);
  assert.ok(!v.has('/a'));
  assert.ok(!v.delete('/a'), 'second delete reports not-present');
});

test('LayeredVfs keys/size/entries match a merged-Map oracle', () => {
  const layers = [
    new Map([['/x', B('1')], ['/y', B('2')]]),
    new Map([['/y', B('2b')], ['/z', B('3')]]),
  ];
  const v = new LayeredVfs(layers);
  const oracle = new Map();
  for (const l of layers) for (const [k, val] of l) oracle.set(k, val);

  const ops = [
    ['set', '/y', B('top')],
    ['set', '/w', B('new')],
    ['delete', '/x'],
    ['set', '/x', B('back')],
    ['delete', '/z'],
    ['delete', '/missing'],
  ];
  for (const [op, k, val] of ops) {
    if (op === 'set') { v.set(k, val); oracle.set(k, val); }
    else { v.delete(k); oracle.delete(k); }
    assert.deepEqual([...v.keys()].sort(), [...oracle.keys()].sort(), `keys after ${op} ${k}`);
    assert.equal(v.size, oracle.size, `size after ${op} ${k}`);
    for (const [ok, ov] of oracle) assert.equal(S(v.get(ok)), S(ov), `get ${ok} after ${op} ${k}`);
  }
  assert.deepEqual(
    [...v.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, val]) => [k, S(val)]),
    [...oracle.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, val]) => [k, S(val)]),
  );
  // iteration protocol (spread used by stmBuild builtins extraction)
  assert.deepEqual([...v].map(([k]) => k).sort(), [...oracle.keys()].sort());
});

test('LayeredVfs addLayer appends below overlay; clear resets everything', () => {
  const v = new LayeredVfs([new Map([['/a', B('1')]])]);
  v.set('/a', B('overlay'));
  v.addLayer(new Map([['/a', B('layer2')], ['/b', B('2')]]));
  assert.equal(S(v.get('/a')), 'overlay'); // overlay still wins over new layer
  assert.equal(S(v.get('/b')), '2');
  v.delete('/a');
  assert.equal(v.get('/a'), undefined); // tombstone hides layer2 too
  v.clear();
  assert.equal(v.size, 0);
  assert.equal(v.get('/b'), undefined);
  assert.deepEqual([...v.keys()], []);
});
