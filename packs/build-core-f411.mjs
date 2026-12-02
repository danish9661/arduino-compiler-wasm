#!/usr/bin/env node
// REAL STM32F411 core-pack builder (CI/reference side, no browser claim).
// Canonical serializer is READ from main (packs/pack-format.mjs) — never copied
// or edited. Everything is harvested from the clean F411 arduino-cli reference
// build in eval/m0/stm32/f411/build/{reference,harvest}.
//
//   SOURCE_DATE_EPOCH=0 node packs/build-core-f411.mjs
//
// Determinism: SOURCE_DATE_EPOCH fixes builtAt; canonical serializer uses fixed
// 0644 modes, mtime 0, sorted members, relative paths.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, dirname, basename } from 'node:path';

const CANON = '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';
const { serializePack, fileHashes, planBytes, flagsHash, verifyPackBuffer } = await import(CANON);

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const sha = (b) => createHash('sha256').update(b).digest('hex');
const epoch = process.env.SOURCE_DATE_EPOCH ?? '0';
const builtAt = new Date(Number(epoch) * 1000).toISOString();

const F411 = join(ROOT, 'eval/m0/stm32/f411');
const REF = resolve(process.env.F411_BUILD_DIR || join(F411, 'build/reference'));
const HAR = join(F411, 'build/harvest');
const OUT = join(ROOT, 'dist/packs');
const FQBN = 'STMicroelectronics:stm32:Nucleo_64:pnum=NUCLEO_F411RE';

const seam = JSON.parse(readFileSync(join(ROOT, 'eval/m0/stm32/f411-pack.json'), 'utf8'));
const plan = JSON.parse(readFileSync(join(HAR, 'plan.json'), 'utf8'));
if (plan.fqbn !== FQBN || seam.fqbn !== FQBN) throw new Error('unexpected FQBN');
if (plan.floatAbi !== 'hard' || plan.target !== 'cortex-m4') throw new Error('not the hard-float F411 plan');
const recomputed = flagsHash({ flags: plan.abiFlags || [], defines: plan.defines || [] });
if (plan.flagsHash !== recomputed || seam.flags.flagsHash !== recomputed) {
  throw new Error(`flagsHash mismatch: plan=${plan.flagsHash} seam=${seam.flags.flagsHash} canonical=${recomputed}`);
}
if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(plan))) {
  throw new Error('refusing: plan contains an absolute host path');
}

function walk(dir, prefix, out = {}) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, `${prefix}/${name}`, out);
    else out[`${prefix}/${name}`] = readFileSync(p);
  }
  return out;
}

const files = {};
// ---- headers: harvested -I dirs, mapped to pack-relative include/<index> ----
const cc = JSON.parse(readFileSync(join(HAR, 'compile_commands.json'), 'utf8'));
const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
if (!sketchEntry) throw new Error('sketch entry missing');
const includeFlags = sketchEntry.arguments.filter(a => a.startsWith('-I'));
let includeCount = 0;
const excludedIncludeDirs = [];
includeFlags.forEach((inc, i) => {
  const packDir = `include/${i}`;
  if (!plan.includes.includes(packDir)) {
    excludedIncludeDirs.push({ index: i, reason: 'not packaged (user sketch dir or missing)' });
    return;
  }
  const dir = inc.slice(2);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    excludedIncludeDirs.push({ index: i, reason: 'missing or not a directory' });
    return;
  }
  const tree = walk(dir, packDir);
  Object.assign(files, tree);
  includeCount += Object.keys(tree).length;
});

// ---- objects: core.a + the EXACT direct object list ------------------------
const coreA = join(REF, 'core', 'core.a');
if (!existsSync(coreA)) throw new Error(`missing core.a: ${coreA}`);
files['obj/core.a'] = readFileSync(coreA);
const direct = seam.link.directObjects || [];
if (direct.length === 0) throw new Error('no harvested direct objects');
for (const rel of direct) {
  const src = join(REF, rel);
  if (!existsSync(src)) throw new Error(`direct object missing: ${src}`);
  files[`obj/direct/${rel}`] = readFileSync(src);
}

// ---- syslibs (hard-float thumb/v7e-m+fp/hard) ------------------------------
const syslibNames = ['libgcc.a', 'libc.a', 'libm.a', 'libc_nano.a', 'libm_nano.a',
  'libstdc++_nano.a', 'crt0.o', 'crti.o', 'crtbegin.o', 'crtend.o', 'crtn.o'];
for (const [key, ev] of Object.entries(seam.libs || {})) {
  if (!ev?.path || !existsSync(ev.path)) throw new Error(`syslib missing on disk: ${key}`);
  const name = basename(ev.path);
  if (!syslibNames.includes(name)) throw new Error(`unexpected syslib: ${name}`);
  files[`lnk/${name}`] = readFileSync(ev.path);
}
for (const n of syslibNames) if (!(`lnk/${n}` in files)) throw new Error(`syslib not harvested: ${n}`);

// ---- linker scripts: harvested originals + pack-local lld copy -------------
const linkLine = readFileSync(join(HAR, 'link-line.txt'), 'utf8').trim();
const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
if (!defaultScript || !extraScript) throw new Error('linker scripts not harvested');
for (const [packName, src] of [
  ['lnk/variant-ldscript.ld', defaultScript],
  ['lnk/system-ldscript.ld', extraScript],
  ['lnk/combined.ld', join(F411, 'build/candidate/link/combined.ld')],
]) {
  if (!existsSync(src)) throw new Error(`linker script missing: ${packName}`);
  files[packName] = readFileSync(src);
}

// ---- canonical meta + plan -------------------------------------------------
const planB = planBytes(plan);
const meta = {
  schema: 1, kind: 'core', name: 'stm32-f411-nucleo64-core', version: '2.12.0',
  family: 'stm32', fqbn: FQBN, board: 'NUCLEO_F411RE',
  coreVersion: '2.12.0', arduinoCliVersion: '1.5.1',
  target: 'cortex-m4', floatAbi: 'hard', gccMultilib: seam.gccMultilib,
  flagsHash: plan.flagsHash, builtAt, sourceDateEpoch: epoch,
  cliArgs: [`compile --fqbn ${FQBN} --verbose --build-path <build> sketch`],
  counts: {
    headers: includeCount, coreArchives: 1, directObjects: direct.length,
    syslibs: syslibNames.length, linkerScripts: 3, steps: plan.steps.length,
  },
  linkerScriptTransforms: plan.linkerScripts.transforms,
  excludedIncludeDirs,
  omitted: { headers: [], objects: [], archiveMembers: [] },
  files: fileHashes({ ...files, 'plan.json': planB }),
};
if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(meta))) {
  throw new Error('refusing: meta contains an absolute host path');
}

const pack = serializePack({ meta, plan, files });
const v = verifyPackBuffer(pack, { expectedFlagsHash: plan.flagsHash });
const slug = FQBN.replace(/:/g, '-');
const packDir = join(OUT, 'cores/stm32/2.12.0', slug, plan.flagsHash.slice(0, 12));
mkdirSync(packDir, { recursive: true });
const packPath = join(packDir, 'pack.tar.br');
writeFileSync(packPath, pack);
writeFileSync(join(packDir, 'meta.json'), Buffer.from(JSON.stringify(meta, null, 2) + '\n'));

const report = {
  schema: 1, generator: 'packs/build-core-f411.mjs',
  serializer: CANON, serializerSha256: sha(readFileSync(CANON)),
  fqbn: FQBN, board: 'NUCLEO_F411RE', family: 'stm32',
  target: 'cortex-m4', floatAbi: 'hard', gccMultilib: seam.gccMultilib,
  sourceDateEpoch: epoch, builtAt, flagsHash: plan.flagsHash,
  packPath: relative(ROOT, packPath), bytes: pack.length, sha256: sha(pack),
  files: Object.keys(files).length + 2, counts: meta.counts,
  planSteps: plan.steps.map(s => `${s.id}:${s.tool}`),
  planIncludes: plan.includes.length,
  verify: { ok: v.ok, errors: v.errors, stats: v.stats },
  ready: false, l1Only: true,
};
writeFileSync(join(ROOT, 'packs/f411-pack-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`pack: ${report.packPath}`);
console.log(`bytes=${report.bytes} sha256=${report.sha256}`);
console.log(`flagsHash=${report.flagsHash} files=${report.files} verify=${v.ok ? 'PASS' : 'FAIL'}`);
console.log(`steps=${report.planSteps.join(', ')} includes=${report.planIncludes}`);
console.log(JSON.stringify(meta.counts));
if (!v.ok) { for (const e of v.errors) console.error(`  - ${e}`); process.exitCode = 1; }
