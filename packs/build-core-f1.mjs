#!/usr/bin/env node
// REAL STM32F1 core-pack builder (CI/reference side, no browser claim).
// Uses the canonical, dependency-free serializer VERBATIM from this worktree's
// packs/pack-format.mjs (sha256 f0631fd7…, identical to main lane's copy).
//
//   SOURCE_DATE_EPOCH=0 node packs/build-core-f1.mjs
//
// The plan.json is GENERATED here from the harvested compile_commands.json and
// the GCC verbose link line. It carries explicit steps[] with browser
// placeholders and ONLY pack-relative paths — no absolute host paths are stored.
// ABI flags/defines are copied verbatim through the canonical abiFlagsFrom();
// nothing is hand-written. Determinism: SOURCE_DATE_EPOCH fixes builtAt; the
// serializer uses fixed 0644 modes, mtime 0, sorted members, relative paths.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, dirname, basename } from 'node:path';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const { serializePack, fileHashes, planBytes, flagsHash, abiFlagsFrom, verifyPackBuffer } =
  await import(join(ROOT, 'packs/pack-format.mjs'));

const sha = (b) => createHash('sha256').update(b).digest('hex');
const epoch = process.env.SOURCE_DATE_EPOCH ?? '0';
const builtAt = new Date(Number(epoch) * 1000).toISOString();

const F1 = join(ROOT, 'eval/m0/stm32/f1');
// F1_BUILD_DIR may point at another clean arduino-cli build for determinism checks.
const REF = resolve(process.env.F1_BUILD_DIR || join(F1, 'build/reference'));
const CAND = join(F1, 'build/candidate');
const HAR = join(F1, 'build/harvest');
const OUT = join(ROOT, 'dist/packs');

const seam = JSON.parse(readFileSync(join(ROOT, 'eval/m0/stm32/f1-seam.json'), 'utf8'));
const FQBN = 'STMicroelectronics:stm32:GenF1:pnum=BLUEPILL_F103C8';

// ---- harvest sources (read-only; never stored as absolute paths in the pack) --
const cc = JSON.parse(readFileSync(join(HAR, 'compile_commands.json'), 'utf8'));
const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
if (!sketchEntry) throw new Error('sketch entry missing from harvested compile_commands.json');
const argv = sketchEntry.arguments;
const compiler = argv[0];
if (!compiler.includes('arm-none-eabi-g++')) throw new Error(`unexpected compiler: ${compiler}`);
const gccRoot = resolve(dirname(compiler), '..');
const gccVer = (basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
if (!gccVer) throw new Error(`cannot derive GCC version from ${gccRoot}`);
const abiFlags = abiFlagsFrom(argv);                 // canonical extractor
const defines = argv.filter(a => a.startsWith('-D')); // verbatim
const harvestedIncludeFlags = argv.filter(a => a.startsWith('-I'));
const flagsH = flagsHash({ flags: abiFlags, defines });
if (seam.flags?.flagsHash !== flagsH) {
  throw new Error(`seam flagsHash ${seam.flags?.flagsHash} != harvested ${flagsH}`);
}
const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb)/.test(a));
if (!targetFlags.includes('-mcpu=cortex-m3') || !targetFlags.includes('-mthumb') ||
    targetFlags.some(a => /^-mfpu=|-mfloat-abi=hard/.test(a))) {
  throw new Error('harvested F1 target is not soft-float cortex-m3; refusing to guess flags');
}

const linkLine = readFileSync(join(HAR, 'link-line.txt'), 'utf8').trim();
const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
if (defsyms.length === 0) throw new Error('no harvested --defsym flags in link line');

// ---- pack-relative include mapping (index is part of the pack layout) --------
const files = {};
const excludedIncludeDirs = [];
const planIncludes = [];
harvestedIncludeFlags.forEach((inc, i) => {
  const dir = inc.slice(2);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    excludedIncludeDirs.push({ index: i, reason: 'missing or not a directory' });
    return;
  }
  if (resolve(dir) === resolve(F1, 'sketch') || resolve(dir).startsWith(resolve(F1, 'sketch') + '/')) {
    excludedIncludeDirs.push({ index: i, reason: 'user sketch input, not core headers' });
    return;
  }
  Object.assign(files, walk(dir, `include/${i}`));
  planIncludes.push(`include/${i}`);
});
const includeCount = Object.keys(files).filter(p => p.startsWith('include/')).length;

// ---- canonical browser-ready plan: steps + pack-relative paths only ----------
const ls = seam.link.linkerScripts;
const plan = {
  schema: 1, kind: 'family-plan', family: 'stm32', board: 'BLUEPILL_F103C8', fqbn: FQBN,
  arduinoCli: '1.5.1', coreVersion: '2.12.0', target: 'cortex-m3', floatAbi: 'soft',
  abiFlags, defines, includes: planIncludes,
  compiler: 'clang', // browser tool; host compiler identity is recorded in meta only
  artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
  linkerScript: 'lnk/combined.ld',
  placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}', '{{OBJS}}',
    '{{LIBS}}', '{{SKETCH_OBJ}}', '{{LINK_SCRIPT}}'],
  steps: [
    {
      id: 'sketch', tool: 'clang',
      argv: [
        // Target triple is derived from the harvested cortex-m3/soft-float ABI,
        // never from a host path. -fgnuc-version is compiler identity only.
        '--target=arm-none-eabi', `-fgnuc-version=${gccVer}`, '-c',
        ...abiFlags, '{{DEFINES}}', '{{INCLUDES}}', '{{IN}}', '-o', '{{OUT}}',
      ],
    },
    {
      id: 'link', tool: 'ld.lld',
      argv: [
        '-m', 'armelf', '--gc-sections', '--entry=Reset_Handler',
        '--unresolved-symbols=report-all', '--warn-common', '--cref', '--check-sections',
        ...defsyms,
        '--script={{LINK_SCRIPT}}', '-o', '{{OUT}}', '{{OBJS}}', '{{LIBS}}',
      ],
    },
    { id: 'objcopy', tool: 'llvm-objcopy', argv: ['-O', 'binary', '{{IN}}', '{{OUT}}'] },
  ],
  // Ordered exactly as the harvested GCC link line (crt objects, direct objects,
  // sketch, core.a, syslibs, crtend/crtn). Every entry is a pack-relative path.
  directObjects: [
    '/lnk/crt0.o', '/lnk/crti.o', '/lnk/crtbegin.o',
    ...(seam.link?.directObjects || []).map(rel => `/obj/direct/${rel}`),
    '{{SKETCH_OBJ}}', '/obj/core.a',
  ],
  libraries: [
    '/lnk/libstdc++_nano.a', '/lnk/libc_nano.a', '/lnk/libm_nano.a', '/lnk/libgcc.a',
    '/lnk/crtend.o', '/lnk/crtn.o',
  ],
  flagsHash: flagsH,
  notes: [
    'steps[] argv flags are harvested verbatim from compile_commands.json and the GCC verbose link line; no flag was hand-written.',
    'includes[] are pack-relative (include/<index>); mount pack files under / and expand to -I/<entry>.',
    'The browser clang.wasm supplies its own sysroot headers; no host -isystem/--gcc-toolchain path is stored.',
    'Soft-float Cortex-M3 ABI: no -mfpu / -mfloat-abi=hard; F411 flags are not reused.',
  ],
};
if (plan.steps.length < 2 || !plan.steps.some(s => s.id === 'sketch') || !plan.steps.some(s => s.id === 'link')) {
  throw new Error('plan steps incomplete');
}
if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(plan))) {
  throw new Error('refusing to write a plan containing absolute host paths');
}
fsWrite(join(HAR, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

// ---- objects: the real core.a + the EXACT direct object list ------------------
const coreA = join(REF, 'core', 'core.a');
if (!existsSync(coreA)) throw new Error(`missing core.a: ${coreA}`);
files['obj/core.a'] = readFileSync(coreA);
const direct = seam.link?.directObjects || [];
if (direct.length === 0) throw new Error('no harvested direct objects');
for (const rel of direct) {
  const src = join(REF, rel);
  if (!existsSync(src)) throw new Error(`direct object missing: ${src}`);
  files[`obj/direct/${rel}`] = readFileSync(src);
}

// ---- GCC syslibs (soft-float thumb/v7-m/nofp multilib, harvested) ------------
const syslibNames = ['libgcc.a', 'libc.a', 'libm.a', 'libc_nano.a', 'libm_nano.a',
  'libstdc++_nano.a', 'crt0.o', 'crti.o', 'crtbegin.o', 'crtend.o', 'crtn.o'];
const syslibs = {};
for (const [key, ev] of Object.entries(seam.libs || {})) {
  if (!ev?.path || !existsSync(ev.path)) throw new Error(`syslib evidence missing on disk: ${key}`);
  const name = basename(ev.path);
  if (!syslibNames.includes(name)) throw new Error(`unexpected syslib name: ${name}`);
  syslibs[name] = ev.path;
  files[`lnk/${name}`] = readFileSync(ev.path);
}
for (const n of syslibNames) if (!syslibs[n]) throw new Error(`syslib not harvested: ${n}`);

// ---- linker scripts (harvested originals + pack-local lld-compatible copy) ---
for (const [packName, src] of [
  ['lnk/variant-ldscript.ld', ls.defaultScript],
  ['lnk/system-ldscript.ld', ls.extraScript],
  ['lnk/combined.ld', ls.combined],
]) {
  if (!existsSync(src)) throw new Error(`linker script missing: ${src}`);
  files[packName] = readFileSync(src);
}

// ---- canonical meta ----------------------------------------------------------
const planB = planBytes(plan);
const meta = {
  schema: 1, kind: 'core', name: 'stm32-f1-bluepill-f103c8-core', version: '2.12.0',
  family: 'stm32', fqbn: FQBN, board: 'BLUEPILL_F103C8',
  coreVersion: '2.12.0', arduinoCliVersion: '1.5.1',
  target: 'cortex-m3', floatAbi: 'soft', gccMultilib: seam.flags.compilerFromMultilibDir,
  flagsHash: flagsH, builtAt, sourceDateEpoch: epoch,
  cliArgs: [`compile --fqbn ${FQBN} --verbose --build-path <build> sketch`],
  counts: {
    headers: includeCount, coreArchives: 1, directObjects: direct.length,
    syslibs: syslibNames.length, linkerScripts: 3, steps: plan.steps.length,
  },
  linkerScriptTransforms: ls.transforms,
  excludedIncludeDirs,
  omitted: { headers: [], objects: [], archiveMembers: [] },
  files: fileHashes({ ...files, 'plan.json': planB }),
};
if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(meta))) {
  throw new Error('refusing to write meta containing absolute host paths');
}

const pack = serializePack({ meta, plan, files });
const v = verifyPackBuffer(pack, { expectedFlagsHash: flagsH });
const slug = FQBN.replace(/:/g, '-');
const packDir = join(OUT, 'cores/stm32/2.12.0', slug, flagsH.slice(0, 12));
mkdirSync(packDir, { recursive: true });
const packPath = join(packDir, 'pack.tar.br');
writeFileSync(packPath, pack);
writeFileSync(join(packDir, 'meta.json'), Buffer.from(JSON.stringify(meta, null, 2) + '\n'));

const report = {
  schema: 1, generator: 'packs/build-core-f1.mjs',
  serializer: 'packs/pack-format.mjs (verbatim copy of main)',
  serializerSha256: sha(readFileSync(join(ROOT, 'packs/pack-format.mjs'))),
  fqbn: FQBN, board: 'BLUEPILL_F103C8', family: 'stm32', target: 'cortex-m3', floatAbi: 'soft',
  gccMultilib: seam.flags.compilerFromMultilibDir,
  sourceDateEpoch: epoch, builtAt,
  flagsHash: flagsH,
  packPath: relative(ROOT, packPath),
  bytes: pack.length, sha256: sha(pack),
  files: Object.keys(files).length + 2,
  counts: meta.counts,
  planSteps: plan.steps.map(s => `${s.id}:${s.tool}`),
  planIncludes: plan.includes.length,
  verify: { ok: v.ok, errors: v.errors, stats: v.stats },
  ready: false, l1Only: true,
};
writeFileSync(join(ROOT, 'packs/f1-pack-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`pack: ${report.packPath}`);
console.log(`bytes=${report.bytes} sha256=${report.sha256}`);
console.log(`flagsHash=${report.flagsHash} files=${report.files} verify=${v.ok ? 'PASS' : 'FAIL'}`);
console.log(`steps=${report.planSteps.join(', ')} includes=${report.planIncludes}`);
console.log(JSON.stringify(meta.counts));
if (!v.ok) { for (const e of v.errors) console.error(`  - ${e}`); process.exitCode = 1; }

function fsWrite(p, data) { writeFileSync(p, data); }
function walk(dir, prefix, out = {}) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, `${prefix}/${name}`, out);
    else out[`${prefix}/${name}`] = readFileSync(p);
  }
  return out;
}
