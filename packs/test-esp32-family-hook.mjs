#!/usr/bin/env node
// Plug the ESP32 hook into a COPY of the main-lane FAMILIES registry and prove
// the contract: named FQBNs, non-stub hooks, transformed scripts, boot
// artifacts, byte-exact image, and verified packs. No engine/L1/L2 claim.
//   node packs/test-esp32-family-hook.mjs

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { esp32FamilyHook, s3c6Stubs } from './esp32-family-hook.mjs';
import { verifyPackFile, deserializePack } from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';

const root = resolve(new URL('..', import.meta.url).pathname);
const evalDir = join(root, 'eval/m0/esp32');
const testDir = join(evalDir, 'hook-test');
mkdirSync(testDir, { recursive: true });
// Self-contained: build the packs into this test's own tree, never rely on a
// report left behind by a determinism rebuild in another directory.
const outIdx = process.argv.indexOf('--out');
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : join(testDir, 'packs'));
mkdirSync(outDir, { recursive: true });
const build = spawnSync(process.execPath, [join(root, 'packs/build-cores-esp32.mjs'),
  '--all', '--out', outDir], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH ?? '0' } });
if (build.status !== 0) {
  console.error(build.stdout || '', build.stderr || '');
  throw new Error('self-contained pack build failed');
}
console.log(`self-contained packs: ${outDir}`);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const plan = JSON.parse(readFileSync(join(evalDir, 'plan.json'), 'utf8'));
const report = JSON.parse(readFileSync(join(outDir, 'pack-report.json'), 'utf8'));
let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

// 1. Copied registry: main families with esp32 replaced by our implemented hook.
const registryPath = join(testDir, 'families.mjs');
writeFileSync(registryPath, `import { FAMILIES as MAIN } from '/home/danish1075/Pictures/wasm-compiler/packs/families.mjs';
import { esp32FamilyHook } from '${join(root, 'packs/esp32-family-hook.mjs')}';
export const FAMILIES = { ...MAIN, esp32: esp32FamilyHook };
export const getFamily = (id) => FAMILIES[id];
export function assertImplemented(id) { const f = getFamily(id); if (!f?.implemented) throw new Error(id + ': ' + f?.reason); return f; }
export function fqbnReason(id, fqbn) { const f = getFamily(id); return f.unimplementedFqbns?.[fqbn] ?? null; }
`);
const reg = await import(registryPath + `?v=${Date.now()}`);
const fam = reg.getFamily('esp32');
check(fam === esp32FamilyHook && fam.implemented === true, 'copied registry exposes implemented esp32 hook');
for (const fqbn of ['esp32:esp32:esp32', 'esp32:esp32:esp32c3']) {
  check(reg.fqbnReason('esp32', fqbn) == null, `named FQBN ${fqbn} supported`);
}
for (const fqbn of ['esp32:esp32:esp32s3', 'esp32:esp32:esp32c6']) {
  check(typeof reg.fqbnReason('esp32', fqbn) === 'string', `named stub ${fqbn} has a reason`);
}
for (const h of ['transformIncludeTree', 'transformLinkerScript', 'bootArtifacts', 'writeEspImage']) {
  check(typeof fam.hooks[h] === 'function' && !fam.hooks[h].unimplemented, `hook ${h} is implemented`);
  check(typeof s3c6Stubs[h] === 'function' && s3c6Stubs[h].unimplemented, `stub ${h} remains a named stub`);
}

// 2. Include-tree transform adds plan ABI defines (identity otherwise).
const inc = fam.hooks.transformIncludeTree({ files: { 'include/existing.h': Buffer.from('x') },
  ctx: { family: 'esp32', fqbn: 'esp32:esp32:esp32c3' } });
const abiHeader = inc['include/esp32-abi-defines.h']?.toString('utf8') ?? '';
check(inc['include/existing.h']?.toString() === 'x' && plan.defines.every((d) => abiHeader.includes(d.slice(2).replace(/=/, ' '))),
  'transformIncludeTree: identity + plan ABI defines', abiHeader.trim().replace(/\n/g, ' | '));

// 3. Linker-script transform returns the pack-local copy, never identity.
for (const [fqbn, dir] of [['esp32:esp32:esp32c3', 'c3'], ['esp32:esp32:esp32', 'esp32']]) {
  const upstream = readFileSync(join(evalDir, 'link-lld/upstream', dir, 'memory.ld'));
  const out = fam.hooks.transformLinkerScript({ name: 'lnk/memory.ld', bytes: upstream,
    ctx: { family: 'esp32', fqbn } });
  const local = readFileSync(join(evalDir, 'link-lld', dir, 'memory.ld'));
  const changed = !out.bytes.equals(upstream);
  check(out.name === 'lnk/memory.ld' && out.bytes.equals(local) && (dir === 'esp32' || changed),
    `transformLinkerScript ${dir}: pack-local copy`,
    `${out.bytes.length} bytes, changed_vs_upstream=${changed} (classic identity is correct)`);
}

// 4. Boot artifacts exist.
for (const fqbn of ['esp32:esp32:esp32', 'esp32:esp32:esp32c3']) {
  const arts = fam.hooks.bootArtifacts({ family: 'esp32', fqbn });
  check(arts.length === 3 && arts.every((a) => existsSync(a.source)),
    `bootArtifacts ${fqbn}`, arts.map((a) => a.packPath).join(', '));
}

// 5. Byte-exact image hook.
for (const [fqbn, ref] of [['esp32:esp32:esp32', 'build/reference/sketch.ino.merged.bin'],
  ['esp32:esp32:esp32c3', 'build/c3/sketch.ino.merged.bin']]) {
  const img = fam.hooks.writeEspImage({ packPath: '', packBuf: null, plan, meta: {}, ctx: { family: 'esp32', fqbn } });
  const want = sha(readFileSync(join(evalDir, ref)));
  check(img.sha256 === want && img.bytes.length === readFileSync(join(evalDir, ref)).length,
    `writeEspImage ${fqbn} byte-exact`, img.sha256);
}

// 6. Produced packs verify with the main-lane canonical verifier.
for (const p of report.packs) {
  const r = verifyPackFile(join(outDir, p.packPath), { expectedFlagsHash: plan.flagsHash });
  check(r.ok, `verify pack ${p.fqbn}`, r.errors.join(' | ') || `${r.stats.files} files, ${r.stats.bytes} B`);
  const pack = deserializePack(readFileSync(join(outDir, p.packPath)));
  const dir = p.fqbn.endsWith('esp32s3') ? 'esp32s3'
    : p.fqbn.endsWith('esp32c6') ? 'c6'
    : p.fqbn.endsWith('esp32c3') ? 'c3' : 'esp32';
  const local = readFileSync(join(evalDir, 'link-lld', dir, 'memory.ld'));
  check(pack.files['lnk/memory.ld']?.equals(local) && !!pack.files['lnk/bootloader.bin']
    && !!pack.files['lnk/libgcc.a'], `pack ${p.fqbn} contains transformed script + boot + syslibs`);
}

console.log(`\n${failures === 0 ? 'ALL PASS' : `${failures} FAILED`} — esp32 family hook (no L1/L2 claim)`);
process.exitCode = failures === 0 ? 0 : 1;
