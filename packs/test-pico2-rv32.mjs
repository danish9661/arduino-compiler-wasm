#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Offline validation for the Pico 2 RISC-V slice (no browser, no L2, no ready).
//
//   node packs/test-pico2-rv32.mjs
//
// Checks the REAL pack (bytes/hash/canonical reserialize/verifier), portable
// plan (no absolute paths, no ARM flags), 100-row library manifest against
// main's top-100 order, additive family hook, and that L1 evidence is only a
// claim when it was actually measured.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const WORK = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MAIN = process.env.WASM_MAIN_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
const sha256 = b => createHash('sha256').update(b).digest('hex');
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
};
const readJSON = p => JSON.parse(fs.readFileSync(p, 'utf8'));

const fmt = await import(path.join(MAIN, 'packs/pack-format.mjs'));
const hookModule = await import(path.join(WORK, 'packs/pico2-rv32-family-hook.mjs'));
const doc = readJSON(path.join(WORK, 'data/pico2-rv32.json'));
const harvest = readJSON(path.join(WORK, 'eval/pico2-rv32/harvest.json'));
const l1 = readJSON(path.join(WORK, 'eval/pico2-rv32/l1.json'));
const top = readJSON(path.join(MAIN, 'data/top-100-libraries.json'));
const hook = hookModule.PICO2_RV32;

// ---- real pack -----------------------------------------------------------
const packPath = path.join(WORK, doc.corePack.repoPath);
check('core pack file exists at manifest repoPath', fs.existsSync(packPath));
let packBuf = null, unpacked = null;
if (fs.existsSync(packPath)) {
  packBuf = fs.readFileSync(packPath);
  check('core pack bytes match manifest', packBuf.length === doc.corePack.bytes, `${packBuf.length} vs ${doc.corePack.bytes}`);
  check('core pack sha256 matches manifest', sha256(packBuf) === doc.corePack.sha256, sha256(packBuf).slice(0, 16));
  const v = fmt.verifyPackFile(packPath, { expectedFlagsHash: doc.corePack.flagsHash });
  check('core pack passes offline verifier with expected flagsHash', v.ok, v.errors.slice(0, 2).join('; ') || `${v.stats.files} files`);
  unpacked = fmt.deserializePack(packBuf);
  const reserialized = fmt.serializePack({ meta: unpacked.meta, plan: unpacked.plan, files: unpacked.files });
  check('canonical reserialize is byte-identical', sha256(reserialized) === sha256(packBuf));
  check('meta/plan flagsHash agree with manifest',
    unpacked.meta.flagsHash === doc.corePack.flagsHash && unpacked.plan.flagsHash === doc.corePack.flagsHash);
  const recomputed = fmt.flagsHash({ flags: unpacked.plan.abiFlags || [], defines: unpacked.plan.defines || [] });
  check('flagsHash recomputes from plan.abiFlags + defines', recomputed === doc.corePack.flagsHash, recomputed.slice(0, 16));
  const realObjects = Object.keys(unpacked.files).filter(p => p.startsWith('obj/') && p.endsWith('.o')).length;
  const realHeaders = Object.keys(unpacked.files).filter(p => p.startsWith('include/')).length;
  check('pack carries real GCC objects and headers', realObjects > 100 && realHeaders > 1000, `${realObjects} objects, ${realHeaders} headers`);
  check('pack carries Hazard3 boot2, linker script and RV32 syslibs',
    ['link/boot2.o', 'link/ota.o', 'link/memmap_default.ld', 'link/gcc/libc.a', 'link/gcc/libm.a', 'link/gcc/libgcc.a', 'link/gcc/libstdcxx.a', 'link/gcc/libgloss.a']
      .every(p => Buffer.isBuffer(unpacked.files[p])));
}

// ---- portable plan: no absolute paths, no ARM flags ---------------------
const ABS = /\/home\/|\/tmp\/|\/usr\/|\/var\/|\/root\/|\/home\/danish1075|^[A-Za-z]:\\|@\//;
const badPaths = [];
const walkStrings = (v, at, out = badPaths) => {
  if (typeof v === 'string') { if (ABS.test(v)) out.push(`${at}=${v.slice(0, 90)}`); return; }
  if (Array.isArray(v)) { v.forEach((x, i) => walkStrings(x, `${at}[${i}]`, out)); return; }
  if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walkStrings(x, `${at}.${k}`, out);
};
// ---- permanent pack-local SHF_ALLOC transform ----------------------------
const xform = unpacked?.meta?.transforms?.libpico;
const transformedObj = unpacked?.files?.['link/objcopy/exception_table_riscv.S.o'];
const upstreamObjCopy = unpacked?.files?.['link/objcopy/exception_table_riscv.S.o.upstream'];
const transformedArchive = unpacked?.files?.['link/libpico.a'];
check('pack carries upstream + transformed object copies and transformed archive',
  !!xform && Buffer.isBuffer(transformedObj) && Buffer.isBuffer(upstreamObjCopy) && Buffer.isBuffer(transformedArchive));
if (xform && transformedObj) {
  check('shipped object hashes match the recorded before/after transform',
    sha256(upstreamObjCopy) === xform.upstreamObjectSha256 &&
    sha256(transformedObj) === xform.transformedObjectSha256 &&
    sha256(transformedArchive) === xform.transformedArchiveSha256);
  const tmpDir = fs.mkdtempSync('/tmp/opencode/pico2rv-test-xform-');
  const beforeObj = path.join(tmpDir, 'before.o');
  const afterObj = path.join(tmpDir, 'after.o');
  fs.writeFileSync(beforeObj, upstreamObjCopy);
  fs.writeFileSync(afterObj, transformedObj);
  const flags = p => {
    const r = spawnSync('/usr/bin/llvm-readelf', ['-SW', p], { encoding: 'utf8' });
    const line = (r.stdout || '').split('\n').find(l => /\.time_critical\.hardware_exception/.test(l));
    return line || '';
  };
  const fBefore = flags(beforeObj), fAfter = flags(afterObj);
  check('upstream object lacks SHF_ALLOC; transformed object has it',
    !/\sAX\b/.test(fBefore) && /\sAX\b/.test(fAfter), `${fBefore.trim()} -> ${fAfter.trim()}`);
  const relocs = p => {
    const r = spawnSync('/usr/bin/llvm-readelf', ['-r', p], { encoding: 'utf8' });
    return (r.stdout || '').split('\n').filter(l => /R_RISCV/.test(l)).map(l => l.trim());
  };
  const rBefore = relocs(beforeObj), rAfter = relocs(afterObj);
  check('SHF_ALLOC transform leaves every RISC-V relocation identical',
    rBefore.length > 0 && JSON.stringify(rBefore) === JSON.stringify(rAfter), `${rBefore.length} relocations`);
  // Upstream file is read-only evidence: recompute its sha from the live
  // installed core and compare against the pack's recorded upstream hash.
  const installed = path.join(process.env.HOME || `${HOME_DIR}`,
    '.arduino15/packages/rp2040/hardware/rp2040/6.0.0/lib/rp2350-riscv/libpico.a');
  if (fs.existsSync(installed)) {
    const liveSha = sha256(fs.readFileSync(installed));
    check('upstream libpico.a sha unchanged (installed file never edited)',
      liveSha === xform.upstreamArchiveSha256 && liveSha === l1.before?.archiveSha256, liveSha.slice(0, 16));
  } else {
    check('upstream libpico.a sha unchanged', false, 'installed archive missing');
  }
}

if (unpacked) {
  walkStrings(unpacked.plan, 'plan');
  check('plan.json contains no absolute filesystem paths or @response paths', badPaths.length === 0, badPaths.slice(0, 2).join(' | ') || 'clean');
  const flags = unpacked.plan.abiFlags || [];
  const armish = flags.filter(f => /-mcpu=|-mthumb|-mfloat-abi=|armv[678]|--target=arm/.test(f));
  check('abiFlags are RISC-V only (no ARM flags)', armish.length === 0, armish.join(',') || flags.join(' '));
  check('abiFlags carry harvested -march/-mabi', flags.some(f => f.startsWith('-march=rv32')) && flags.includes('-mabi=ilp32'));
  const stepIds = unpacked.plan.steps.map(s => `${s.id}:${s.tool}`).join(',');
  check('plan steps are clang/ld.lld/objcopy with unresolved-symbols=report-all',
    stepIds === 'sketch:clang,link:ld.lld,objcopy:llvm-objcopy' &&
    unpacked.plan.steps[1].argv.includes('--unresolved-symbols=report-all'), stepIds);
  check('plan FQBN is the RISC-V option', unpacked.plan.fqbn === 'rp2040:rp2040:rpipico2:arch=riscv');

  // Plan must point the link at the transformed archive and prove it was
  // derived with the SHARED canonical abiFlagsFrom (no local regex patch).
  const t = unpacked.plan.packTransforms?.libpico;
  check('plan uses the transformed libpico archive for linking',
    !!t && t.archive === '/link/libpico.a' && unpacked.plan.libraries.includes('/link/libpico.a') &&
    t.transformedArchiveSha256 === xform?.transformedArchiveSha256 &&
    t.transformedObjectSha256 === xform?.transformedObjectSha256);
  check('plan records both upstream and transformed object copies',
    t?.upstreamPackPath === 'link/objcopy/exception_table_riscv.S.o.upstream' &&
    t?.transformedPackPath === 'link/objcopy/exception_table_riscv.S.o');
  const builderSrc = fs.readFileSync(path.join(WORK, 'packs/build-core-pico2-rv32.mjs'), 'utf8');
  const formatSrc = fs.readFileSync(path.join(MAIN, 'packs/pack-format.mjs'), 'utf8');
  check('builder uses shared abiFlagsFrom() with no local -mabi regex patch',
    builderSrc.includes('const abiFlags = abiFlagsFrom(dbArgs);') &&
    !/\/\^?-mabi=/.test(builderSrc) && !builderSrc.includes('abiFlagsFrom([a]') &&
    /march\|mabi\|/.test(formatSrc));
  const ccFile = path.join(WORK, 'scratch/harvest/build/compile_commands.json');
  if (fs.existsSync(ccFile)) {
    const cc = JSON.parse(fs.readFileSync(ccFile, 'utf8'));
    const sketch = cc.find(e => e.file.endsWith('sketch.ino.cpp'));
    const canonical = fmt.abiFlagsFrom(sketch.arguments.slice(1));
    check('plan.abiFlags equal shared abiFlagsFrom(harvested argv)',
      JSON.stringify(canonical) === JSON.stringify(unpacked.plan.abiFlags), canonical.join(' '));
  } else {
    check('plan.abiFlags equal shared abiFlagsFrom(harvested argv)', false, 'compile_commands.json missing');
  }
}

// ---- 100-row library manifest -------------------------------------------
const names = doc.rows.map(r => r.name);
check('manifest schema/count/rows consistent', doc.schema === 1 && doc.count === 100 && doc.rows.length === 100);
check('100 unique names in main top-100 order', names.length === 100 && new Set(names).size === 100 && names.join('\n') === top.libraries.map(x => x.name).join('\n'));
check('ranks are 1..100', doc.rows.every((r, i) => r.rank === i + 1));
check('statuses restricted to the three honest values', doc.rows.every(r => ['packed', 'installable-not-packed', 'not-applicable-to-family'].includes(r.status)));
check('counts match rows', ['packed', 'installable-not-packed', 'not-applicable-to-family'].every(s => doc.counts[s] === doc.rows.filter(r => r.status === s).length));
check('no RV32 library pack is claimed', doc.rows.every(r => r.pack === null), `packed=${doc.counts.packed}`);
check('every non-packed row has a named reason and no pack/hash/bytes claims',
  doc.rows.every(r => typeof r.reason === 'string' && r.reason.trim().length > 20 &&
    !r.sha256 && !r.bytes && !r.flagsHash));
const docPaths = [];
walkStrings(doc, 'doc', docPaths);
check('manifest contains no absolute paths', docPaths.length === 0, docPaths.slice(0, 2).join(' | ') || 'clean');

// ---- additive family hook + honest L1 evidence --------------------------
check('family hook descriptor is additive (main registry untouched)', hook.mainRegistryEdit === false && hook.fqbn === 'rp2040:rp2040:rpipico2:arch=riscv');
check('family hook has native L1 but stays not ready / no L2', hook.ready === false && hook.l1 === true && hook.l2 === false);
check('linker-script hook reproduces the recorded transform',
  hook.transformLinkerScript({ name: 'x.ld', bytes: Buffer.from('*(EXCLUDE_FILE(*libgcc.a: *libc.a:) .text*)') })
    .bytes.toString('utf8').includes('*libgcc.a*'));
check('harvest records real CLI/FQBN and reference numbers',
  harvest.fqbn === 'rp2040:rp2040:rpipico2:arch=riscv' && harvest.reference.elf.ram === 22316 && harvest.reference.elf.flashText === 60720);
check('L1 evidence was actually measured (clang + before + 2 after links)',
  l1.compile.exit === 0 && l1.before && l1.before.errors.length > 0 &&
  l1.attempts.length === 2 && l1.attempts.every(a => typeof a.exit === 'number' && Array.isArray(a.errors)));
const verdictConsistent = doc.l1.verdict === (l1.verdict.L1 ? 'pass' : 'fail');
check('manifest L1 verdict matches measured evidence', verdictConsistent, `manifest=${doc.l1.verdict} measured=${l1.verdict.L1}`);
const passing = l1.attempts.filter(a => a.criteria.l1);
check('L1 PASS is backed by valid RISC-V ELFs, 0 unresolved, 0 errors and both size bands',
  l1.verdict.L1 === true && passing.length === 2 &&
  ['lld19-after-transformed', 'lld23-after-transformed'].every(tag => passing.some(a => a.tag === tag)) &&
  passing.every(a => a.exit === 0 && a.criteria.valid && a.criteria.band.text && a.criteria.band.ram &&
    a.unresolved.length === 0 && a.errors.length === 0));
check('before evidence records exact lld errors (R_RISCV_BRANCH out of range)',
  l1.before.errors.length === 3 && l1.before.errors.some(e => /R_RISCV_BRANCH out of range/.test(e)) &&
  Array.isArray(l1.transform.relocationsBefore) && Array.isArray(l1.transform.relocationsAfter));
check('transform relocations measured before and after are identical',
  l1.transform.relocationCount === 20 && l1.transform.relocationsUnchanged === true &&
  JSON.stringify(l1.transform.relocationsBefore) === JSON.stringify(l1.transform.relocationsAfter));
check('link logs for before and both after attempts are on disk',
  ['l1-lld19-before-upstream.log', 'l1-lld19-after-transformed.log', 'l1-lld23-after-transformed.log']
    .every(f => fs.existsSync(path.join(WORK, 'eval/pico2-rv32', f))));
check('L2 is not claimed and ready stays false', doc.l1.ready === false && /NOT CLAIMED/.test(doc.l1.l2) && l1.verdict.ready === false);
check('only one core pack directory exists (no stale hash)',
  fs.readdirSync(path.join(WORK, 'dist/packs/cores/rp2040/6.0.0', 'rp2040-rp2040-rpipico2-arch-riscv')).length === 1);

const failed = results.filter(r => !r.ok).length;
const out = {
  schema: 1, cases: results.length, passed: results.length - failed, failed,
  verdict: failed ? 'fail' : 'pass',
  note: 'Offline evidence validation only: no browser, no L2, no ready, no upstream edits.',
  results,
};
fs.mkdirSync(path.join(WORK, 'eval/pico2-rv32'), { recursive: true });
fs.writeFileSync(path.join(WORK, 'eval/pico2-rv32/test.json'), JSON.stringify(out, null, 2) + '\n');
console.log(`\n${out.passed}/${out.cases} cases passed; verdict=${out.verdict}`);
process.exit(failed ? 1 : 0);
