// PROTOTYPE test — see src/compile/README.md. Reads the REAL rp2040 core pack
// under dist/packs READ-ONLY. No wasm compile, no fake build.
//   node --experimental-strip-types --test src/compile/test-pack.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadPack, loadPackFromArchive, verifyPackIntegrity, PackProvenanceError, FlagsHashMismatch } from './pack.ts';
import { substitute } from './plan.ts';
import { selectLinkCommand, UnsupportedFamilyError } from './link.ts';
import { selectArtifact } from './package.ts';

const ROOT = '/home/danish1075/Pictures/wasm-compiler/dist/packs';
const DIR = path.join(ROOT, 'cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd');
const BR = path.join(DIR, 'pack.tar.br');
const hasRealPack = fs.existsSync(path.join(DIR, 'meta.json')) && fs.existsSync(BR);

test('real rp2040 pack: sidecar meta/plan integrity and provenance', { skip: !hasRealPack && 'real pack not present' }, () => {
  const pack = loadPack(DIR);
  assert.equal(pack.meta.family, 'rp2040');
  assert.equal(pack.meta.fqbn, 'rp2040:rp2040:rpipico');
  assert.equal(pack.plan.family, 'rp2040');
  assert.equal(pack.plan.target, 'thumbv6m-none-eabi');
  assert.equal(pack.meta.flagsHash, pack.plan.flagsHash);
  assert.match(pack.meta.flagsHash, /^[0-9a-f]{64}$/);
  for (const k of ['compileCommands', 'buildOptions', 'coreArchive', 'linkerScript']) {
    assert.match(pack.meta.sourceHashes[k], /^[0-9a-f]{64}$/, `sourceHashes.${k}`);
  }
  assert.ok(pack.plan.steps.length >= 3);
});

test('real pack.tar.br yields byte-equivalent meta.json / plan.json', { skip: !hasRealPack && 'real pack not present' }, () => {
  const sidecar = loadPack(DIR);
  const fromArchive = loadPackFromArchive(BR);
  assert.deepEqual(fromArchive.meta, sidecar.meta);
  assert.deepEqual(fromArchive.plan, sidecar.plan);
  assert.equal(fromArchive.source, BR);
});

test('real plan substitutes placeholders and selects the uf2 runner contract', { skip: !hasRealPack && 'real pack not present' }, () => {
  const { plan } = loadPack(DIR);
  const objcopy = plan.steps.find(s => s.id === 'objcopy');
  const argv = substitute(objcopy.argv, { IN: '/build/app.elf', OUT: '/build/app.bin' });
  assert.deepEqual(argv, ['-O', 'binary', '/build/app.elf', '/build/app.bin']);

  const link = selectLinkCommand(plan, {
    objs: ['/build/sketch.o', '/obj/core.a'],
    libs: ['/link/gcc/libc.a', '/link/gcc/libgcc.a'],
    linkerScript: '/link/memmap_default.ld',
  });
  assert.equal(link.tool, 'ld.lld');
  assert.ok(!link.argv.some(a => a.includes('{{')), 'no placeholders left');
  assert.ok(link.argv.includes('--script=/link/memmap_default.ld'));
  assert.ok(link.argv.includes('/obj/core.a'));

  const artifact = selectArtifact(plan);
  assert.equal(artifact.runnerKey, 'uf2');
  assert.equal(artifact.needsPackaging, true, 'no uf2 in plan.artifacts; packaging belongs to the real lane');
});

test('refuses flagsHash mismatch and missing provenance', { skip: !hasRealPack && 'real pack not present' }, () => {
  const { meta, plan } = loadPack(DIR);
  const bad = structuredClone(meta);
  bad.flagsHash = '0'.repeat(64);
  assert.throws(() => verifyPackIntegrity(bad, plan), (e) =>
    e instanceof FlagsHashMismatch && /refusing to link/.test(e.message));

  const noProv = structuredClone(meta);
  delete noProv.sourceHashes;
  assert.throws(() => verifyPackIntegrity(noProv, plan), (e) =>
    e instanceof PackProvenanceError && /sourceHashes/.test(e.message));

  const badFamily = structuredClone(plan);
  badFamily.family = 'msp430';
  assert.throws(() => selectArtifact(badFamily), (e) => e instanceof UnsupportedFamilyError);
});
