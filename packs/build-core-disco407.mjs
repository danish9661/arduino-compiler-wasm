#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// REAL STM32F407VG (DISCO_F407VG) core-pack builder (CI/reference side).
// Adapts the F411 recipe (packs/build-core-f411.mjs + eval/m0/stm32/f411/
// f411-seam.mjs) for STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG:
// harvest a clean arduino-cli reference build of the installed STM32 core
// 2.12.0, then package the real GCC-built objects, headers, pinned syslibs and
// linker scripts with the canonical serializer (packs/pack-format.mjs,
// verbatim). No upstream source is edited or vendored; every ABI flag/define
// is harvested from compile_commands.json / the verbose link line.
//
//   SOURCE_DATE_EPOCH=0 node packs/build-core-disco407.mjs
//
// Env overrides:
//   ARDUINO_CLI           arduino-cli binary (default: ~/bin/arduino-cli, else PATH)
//   DISCO407_BUILD_ROOT   harvest root (default: eval/m0/stm32/disco407/build)
//   DISCO407_REUSE=1      reuse an existing reference+harvest; skip arduino-cli
//
// Determinism: SOURCE_DATE_EPOCH fixes builtAt; the serializer uses fixed
// 0644 modes, mtime 0, sorted members, relative paths. Run from a clean
// reference build (the default) so compile_commands.json is complete.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync, rmSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, relative, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), '..');
const { serializePack, fileHashes, planBytes, flagsHash, abiFlagsFrom, verifyPackBuffer } =
  await import(join(ROOT, 'packs/pack-format.mjs'));

const sha = (b) => createHash('sha256').update(b).digest('hex');
const epoch = process.env.SOURCE_DATE_EPOCH ?? '0';
const builtAt = new Date(Number(epoch) * 1000).toISOString();

const FQBN = 'STMicroelectronics:stm32:Disco:pnum=DISCO_F407VG';
const BOARD = 'DISCO_F407VG';
const SKETCH = join(ROOT, 'eval/m0/stm32/disco407/sketch');
const BUILD = resolve(process.env.DISCO407_BUILD_ROOT || join(ROOT, 'eval/m0/stm32/disco407/build'));
const REF = join(BUILD, 'reference');
const HAR = join(BUILD, 'harvest');
const CAND_LINK = join(BUILD, 'candidate/link');
const OUT = join(ROOT, 'dist/packs');
const REUSE = process.env.DISCO407_REUSE === '1';
const ARDUINO_CLI = process.env.ARDUINO_CLI
  || (existsSync(`${HOME_DIR}/bin/arduino-cli`) ? `${HOME_DIR}/bin/arduino-cli` : 'arduino-cli');

function run(cmd, args, { env = process.env } = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env });
  return { status: r.status, out: (r.stdout || '') + (r.stderr || ''), error: r.error ? String(r.error) : '' };
}
function must(c, m) { if (!c) throw new Error(m); }
function stripAnsi(s) { return s.replace(/\x1b\[[0-9;]*m/g, ''); }
function walk(dir, prefix, out = {}) {
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, `${prefix}/${name}`, out);
    else out[`${prefix}/${name}`] = readFileSync(p);
  }
  return out;
}

// ---- 1. harvest: clean arduino-cli reference build -------------------------
if (!REUSE) {
  rmSync(REF, { recursive: true, force: true });
  for (const d of [REF, HAR, CAND_LINK]) mkdirSync(d, { recursive: true });
  const ref = run(ARDUINO_CLI, ['compile', '--fqbn', FQBN, '--verbose', '--build-path', REF, SKETCH],
    { env: { ...process.env, SOURCE_DATE_EPOCH: epoch } });
  writeFileSync(join(HAR, 'reference-compile.log'), ref.out);
  must(ref.status === 0, `arduino-cli compile failed (${ref.status}):\n${ref.out.slice(-4000)}`);
  must(existsSync(join(REF, 'sketch.ino.elf')), 'reference ELF missing');
  copyFileSync(join(REF, 'compile_commands.json'), join(HAR, 'compile_commands.json'));
  if (existsSync(join(REF, 'build.options.json'))) copyFileSync(join(REF, 'build.options.json'), join(HAR, 'build.options.json'));
} else {
  must(existsSync(join(REF, 'compile_commands.json')), 'DISCO407_REUSE=1 but no reference build; run without it first');
  mkdirSync(HAR, { recursive: true }); mkdirSync(CAND_LINK, { recursive: true });
}

// ---- 2. flags/defines/includes harvested verbatim ----------------------------
const cc = JSON.parse(readFileSync(join(HAR, 'compile_commands.json'), 'utf8'));
const sketchEntry = cc.find(e => e.file.endsWith('/sketch/sketch.ino.cpp'));
must(sketchEntry, 'sketch entry missing from compile_commands.json');
const argv = sketchEntry.arguments;
const compiler = argv[0];
must(compiler.includes('arm-none-eabi-g++'), `unexpected compiler: ${compiler}`);
const gccRoot = resolve(dirname(compiler), '..');
const gccExe = join(gccRoot, 'bin', 'arm-none-eabi-gcc');
const gccVer = (basename(gccRoot).match(/(\d+\.\d+\.\d+)/) || [])[1];
must(gccVer, `cannot derive GCC version from ${gccRoot}`);

const targetFlags = argv.filter(a => /^-m(cpu|fpu|float-abi|thumb)/.test(a));
must(targetFlags.includes('-mcpu=cortex-m4'), `expected -mcpu=cortex-m4, got ${JSON.stringify(targetFlags)}`);
must(targetFlags.includes('-mfpu=fpv4-sp-d16'), `expected -mfpu=fpv4-sp-d16, got ${JSON.stringify(targetFlags)}`);
must(targetFlags.includes('-mfloat-abi=hard'), `expected -mfloat-abi=hard, got ${JSON.stringify(targetFlags)}`);
must(targetFlags.includes('-mthumb'), `expected -mthumb, got ${JSON.stringify(targetFlags)}`);
must(argv.includes('-DSTM32F407xx'), 'expected -DSTM32F407xx from the DISCO_F407VG product line; refusing to guess defines');
must(argv.includes('-DARDUINO_DISCO_F407VG'), 'expected -DARDUINO_DISCO_F407VG; refusing to guess defines');

const probe = run(gccExe, [...targetFlags, '-print-libgcc-file-name']);
must(probe.status === 0, `gcc multilib probe failed: ${probe.out}`);
const libgccFile = resolve(probe.out.trim());
must(existsSync(libgccFile), `libgcc missing: ${libgccFile}`);
const crtDir = dirname(libgccFile);
const gccCoreDir = join(gccRoot, 'lib', 'gcc', 'arm-none-eabi', gccVer);
const multilibRel = relative(gccCoreDir, crtDir).split(/[\\/]/).join('/');
must(multilibRel.includes('v7e-m+fp/hard'), `unexpected F407 multilib ${multilibRel}`);
const sysLibDir = join(gccRoot, 'arm-none-eabi', 'lib', multilibRel);
const libs = {
  libgcc: libgccFile, libc: join(sysLibDir, 'libc.a'), libm: join(sysLibDir, 'libm.a'),
  libcNano: join(sysLibDir, 'libc_nano.a'), libmNano: join(sysLibDir, 'libm_nano.a'),
  libstdcxxNano: join(sysLibDir, 'libstdc++_nano.a'), crt0: join(sysLibDir, 'crt0.o'),
  crti: join(crtDir, 'crti.o'), crtbegin: join(crtDir, 'crtbegin.o'),
  crtend: join(crtDir, 'crtend.o'), crtn: join(crtDir, 'crtn.o'),
};
for (const [k, v] of Object.entries(libs)) must(existsSync(v), `${k} missing: ${v}`);
writeFileSync(join(HAR, 'libs.json'), JSON.stringify(
  Object.fromEntries(Object.entries(libs).map(([k, v]) => [k, { path: v, bytes: statSync(v).size, sha256: sha(readFileSync(v)) }])), null, 2) + '\n');

// ---- 3. link line, direct objects, linker scripts ----------------------------
let linkLine;
const linkLineFile = join(HAR, 'link-line.txt');
if (REUSE && existsSync(linkLineFile)) {
  linkLine = readFileSync(linkLineFile, 'utf8').trim();
} else {
  const log = stripAnsi(readFileSync(join(HAR, 'reference-compile.log'), 'utf8'));
  linkLine = log.split('\n').find(l => l.includes('--unresolved-symbols=report-all')) || '';
  must(linkLine, 'reference link line not found');
  writeFileSync(linkLineFile, linkLine + '\n');
}
const defsyms = [...linkLine.matchAll(/--defsym=(\S+)/g)].map(m => '--defsym=' + m[1]);
must(defsyms.length > 0, 'no harvested --defsym flags in link line');
// DISCO_F407VG: 1048576-byte FLASH / 131072-byte RAM (boards.txt) — harvested, never assumed.
must(defsyms.includes('--defsym=LD_MAX_SIZE=1048576'), `expected F407VG 1MiB flash defsym, got ${JSON.stringify(defsyms)}`);
must(defsyms.includes('--defsym=LD_MAX_DATA_SIZE=131072'), `expected F407VG 128KiB RAM defsym, got ${JSON.stringify(defsyms)}`);
const defaultScript = (linkLine.match(/--default-script=(\S+)/) || [])[1];
const extraScript = (linkLine.match(/--script=(\S+)/) || [])[1];
must(defaultScript && extraScript, 'both linker scripts required');
must(existsSync(defaultScript) && existsSync(extraScript), 'harvested linker script missing on disk');
// Objects may be absolute or build-relative (resolved against --build-path).
// For long build paths arduino-cli groups them into `--whole-archive objs.a`
// archives instead of listing every .o; expand those archives in link order
// (archive member order) so the harvested set stays exact either way.
const linkTokens = linkLine.trim().split(/\s+/).filter(t => t && !t.startsWith('-'));
const wholeArchive = linkLine.includes('--whole-archive');
const gccObjs = [];
{
  const ar = join(gccRoot, 'bin', 'arm-none-eabi-ar');
  const seen = new Set();
  const push = (p) => { if (!seen.has(p) && !p.endsWith('/sketch/sketch.ino.cpp.o')) { seen.add(p); gccObjs.push(p); } };
  for (const t of linkTokens) {
    const p = t.startsWith('/') ? t : join(REF, t);
    if (t.endsWith('.o')) push(p);
    else if (wholeArchive && p.endsWith('/objs.a')) {
      must(existsSync(ar), `ar missing: ${ar}`);
      const lst = run(ar, ['t', p]);
      must(lst.status === 0, `ar t failed for ${p}: ${lst.out.slice(-500)}`);
      for (const m of lst.out.split(/\r?\n/).filter(Boolean)) push(join(dirname(p), m));
    }
  }
}
must(gccObjs.length > 0, 'no direct objects harvested');
for (const o of gccObjs) must(existsSync(o), `direct object missing: ${o}`);
const coreA = join(REF, 'core', 'core.a');
must(existsSync(coreA), 'core.a missing');

// ---- 4. pack-ready plan (steps[] + pack-relative paths only) -----------------
const abiFlags = abiFlagsFrom(argv);
const defines = argv.filter(a => a.startsWith('-D'));
const harvestedIncludeFlags = argv.filter(a => a.startsWith('-I'));
const includeMap = [];
const excludedIncludeDirs = [];
harvestedIncludeFlags.forEach((inc, i) => {
  const dir = inc.slice(2);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    excludedIncludeDirs.push({ index: i, reason: 'missing or not a directory' }); return;
  }
  if (resolve(dir) === resolve(SKETCH) || resolve(dir).startsWith(resolve(SKETCH) + '/')) {
    excludedIncludeDirs.push({ index: i, reason: 'user sketch dir, not core headers' }); return;
  }
  includeMap.push(`include/${i}`);
});

// GCC -dM int type macros for library symbol mangling parity (harvested, never guessed).
const dm = spawnSync(gccExe, [...targetFlags, '-dM', '-E', '-'], { encoding: 'utf8', input: '', maxBuffer: 8 * 1024 * 1024 });
must(dm.status === 0, `gcc -dM -E failed: ${dm.stderr}`);
const abiDefines = dm.stdout.split('\n').filter(l => /^#define __(INT32|UINT32)_TYPE__ /.test(l))
  .map(l => '-D' + l.slice(8).trim().replace(' ', '=')).sort();
must(abiDefines.length === 2, `expected two GCC integer-type macros, got ${JSON.stringify(abiDefines)}`);

// ld.lld-compatible merged linker script (same transform as the F411 seam).
const transforms = [];
let variant = readFileSync(defaultScript, 'utf8');
const system = readFileSync(extraScript, 'utf8');
const insert = system.slice(system.indexOf('SECTIONS'));
const mStart = variant.indexOf('/* Memories definition */');
const mEnd = variant.indexOf('/* Sections */');
must(mStart >= 0 && mEnd > mStart, 'MEMORY/Sections markers missing in variant ldscript');
const mem = variant.slice(mStart, mEnd);
const entryEnd = variant.indexOf('\n', variant.indexOf('ENTRY(Reset_Handler)')) + 1;
must(entryEnd > 0, 'ENTRY(Reset_Handler) missing in variant ldscript');
variant = variant.slice(0, entryEnd) + mem + variant.slice(entryEnd, mStart) + variant.slice(mEnd);
transforms.push('Moved MEMORY block above _estack (ld.lld rejects forward ORIGIN(RAM)).');
if (variant.includes('(READONLY)')) {
  variant = variant.replace(/\s*\(READONLY\)/g, '');
  transforms.push('Stripped (READONLY) output-section attributes (ld.lld: "symbol not found: READONLY").');
}
transforms.push('Merged variant --default-script + system --script (ld.lld has no --default-script); kept INSERT AFTER .bss.');
const combined = join(CAND_LINK, 'combined.ld');
writeFileSync(combined, variant + '\n/* appended from platform system/ldscript.ld */\n' + insert + '\n');

const flagsH = flagsHash({ flags: abiFlags, defines });
const plan = {
  schema: 1, kind: 'family-plan', family: 'stm32', board: BOARD, fqbn: FQBN,
  arduinoCli: '1.5.1', coreVersion: '2.12.0', target: 'cortex-m4', floatAbi: 'hard',
  abiFlags, defines, abiDefines, includes: includeMap, compiler: 'clang',
  artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
  linkerScript: 'lnk/combined.ld',
  placeholders: ['{{IN}}', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}', '{{OBJS}}',
    '{{LIBS}}', '{{SKETCH_OBJ}}', '{{LINK_SCRIPT}}'],
  steps: [
    {
      id: 'sketch', tool: 'clang', argv: [
        '--target=arm-none-eabi', `-fgnuc-version=${gccVer}`, '-c',
        ...abiDefines, ...abiFlags, '{{DEFINES}}', '{{INCLUDES}}', '{{IN}}', '-o', '{{OUT}}',
      ],
    },
    {
      id: 'link', tool: 'ld.lld', argv: [
        '-m', 'armelf', '--gc-sections', '--entry=Reset_Handler',
        '--unresolved-symbols=report-all', '--warn-common', '--cref', '--check-sections',
        ...defsyms, '--script={{LINK_SCRIPT}}', '-o', '{{OUT}}', '{{OBJS}}', '{{LIBS}}',
      ],
    },
    { id: 'objcopy', tool: 'llvm-objcopy', argv: ['-O', 'binary', '{{IN}}', '{{OUT}}'] },
  ],
  // Ordered exactly as the harvested GCC link line (crt objects, direct objects,
  // sketch, core.a, syslibs, crtend/crtn). Every entry is a pack-relative path.
  directObjects: [
    '/lnk/crt0.o', '/lnk/crti.o', '/lnk/crtbegin.o',
    ...gccObjs.map(p => `/obj/direct/${relative(REF, p)}`),
    '{{SKETCH_OBJ}}', '/obj/core.a',
  ],
  libraries: [
    '/lnk/libstdc++_nano.a', '/lnk/libc_nano.a', '/lnk/libm_nano.a', '/lnk/libgcc.a',
    '/lnk/crtend.o', '/lnk/crtn.o',
  ],
  flagsHash: flagsH,
  linkerScripts: {
    defaultScript: 'lnk/variant-ldscript.ld', extraScript: 'lnk/system-ldscript.ld',
    combined: 'lnk/combined.ld', transforms,
  },
  notes: [
    'Hard-float Cortex-M4 F407VG ABI harvested verbatim (STM32F407xx, 1MiB FLASH / 128KiB RAM); F411/F1 flags never reused.',
    'steps[] argv are harvested from compile_commands.json + GCC verbose link line; no flag hand-written.',
    'No absolute host path is stored in the plan; includes[] are pack-relative.',
    ...(wholeArchive ? ['arduino-cli grouped the direct objects into --whole-archive objs.a archives for this build path; directObjects[] is the exact archive-member expansion in link order.'] : []),
  ],
};
if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(plan))) {
  throw new Error('refusing: plan contains an absolute host path');
}
writeFileSync(join(HAR, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

// ---- 5. pack assembly (canonical serializer, pack-relative layout) ----------
// Repack core.a with `ar rcsD` (deterministic: zero mtime/uid/gid) keeping the
// exact member order, so a clean re-harvest yields identical pack bytes
// (arduino-cli's own core.a carries per-build archive timestamps).
let coreADet = coreA;
{
  const ar = join(gccRoot, 'bin', 'arm-none-eabi-ar');
  must(existsSync(ar), `ar missing: ${ar}`);
  const lst = run(ar, ['t', coreA]);
  must(lst.status === 0, `ar t core.a failed: ${lst.out.slice(-500)}`);
  const members = lst.out.split(/\r?\n/).filter(Boolean);
  must(new Set(members).size === members.length, 'duplicate core.a member names; cannot repack deterministically');
  const extractDir = join(HAR, 'core-members');
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  const extract = spawnSync(ar, ['x', coreA], { cwd: extractDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  must(extract.status === 0, `ar x core.a failed: ${extract.stderr || ''}`);
  coreADet = join(HAR, 'core.deterministic.a');
  rmSync(coreADet, { force: true });
  const repack = run(ar, ['rcsD', coreADet, ...members.map(m => join(extractDir, m))]);
  must(repack.status === 0, `ar rcsD failed: ${repack.out.slice(-500)}`);
  rmSync(extractDir, { recursive: true, force: true });
}
const files = {};
let includeCount = 0;
for (const packDir of includeMap) {
  const i = Number(packDir.split('/')[1]);
  const dir = harvestedIncludeFlags[i].slice(2);
  const tree = walk(dir, packDir);
  Object.assign(files, tree);
  includeCount += Object.keys(tree).length;
}
files['obj/core.a'] = readFileSync(coreADet);
const direct = gccObjs.map(p => relative(REF, p));
for (const rel of direct) files[`obj/direct/${rel}`] = readFileSync(join(REF, rel));

const syslibNames = ['libgcc.a', 'libc.a', 'libm.a', 'libc_nano.a', 'libm_nano.a',
  'libstdc++_nano.a', 'crt0.o', 'crti.o', 'crtbegin.o', 'crtend.o', 'crtn.o'];
for (const v of Object.values(libs)) {
  const name = basename(v);
  if (!syslibNames.includes(name)) throw new Error(`unexpected syslib: ${name}`);
  files[`lnk/${name}`] = readFileSync(v);
}
for (const n of syslibNames) if (!(`lnk/${n}` in files)) throw new Error(`syslib not harvested: ${n}`);

for (const [packName, src] of [
  ['lnk/variant-ldscript.ld', defaultScript],
  ['lnk/system-ldscript.ld', extraScript],
  ['lnk/combined.ld', combined],
]) {
  if (!existsSync(src)) throw new Error(`linker script missing: ${packName}`);
  files[packName] = readFileSync(src);
}

const planB = planBytes(plan);
const meta = {
  schema: 1, kind: 'core', name: 'stm32-f407vg-disco-core', version: '2.12.0',
  family: 'stm32', fqbn: FQBN, board: BOARD,
  coreVersion: '2.12.0', arduinoCliVersion: '1.5.1',
  target: 'cortex-m4', floatAbi: 'hard', gccMultilib: multilibRel,
  flagsHash: flagsH, builtAt, sourceDateEpoch: epoch,
  cliArgs: [`compile --fqbn ${FQBN} --verbose --build-path <build> sketch`],
  counts: {
    headers: includeCount, coreArchives: 1, directObjects: direct.length,
    syslibs: syslibNames.length, linkerScripts: 3, steps: plan.steps.length,
  },
  linkerScriptTransforms: transforms,
  excludedIncludeDirs,
  omitted: { headers: [], objects: [], archiveMembers: [] },
  files: fileHashes({ ...files, 'plan.json': planB }),
};
if (/\/(home|tmp)\/|arduino15|wasm-worktrees/.test(JSON.stringify(meta))) {
  throw new Error('refusing: meta contains an absolute host path');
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
  schema: 1, generator: 'packs/build-core-disco407.mjs',
  serializer: 'packs/pack-format.mjs',
  serializerSha256: sha(readFileSync(join(ROOT, 'packs/pack-format.mjs'))),
  fqbn: FQBN, board: BOARD, family: 'stm32',
  target: 'cortex-m4', floatAbi: 'hard', gccMultilib: multilibRel,
  sourceDateEpoch: epoch, builtAt, flagsHash: flagsH,
  packPath: relative(ROOT, packPath), bytes: pack.length, sha256: sha(pack),
  files: Object.keys(files).length + 2, counts: meta.counts,
  planSteps: plan.steps.map(s => `${s.id}:${s.tool}`),
  planIncludes: plan.includes.length,
  verify: { ok: v.ok, errors: v.errors, stats: v.stats },
  ready: false, l1Only: true,
};
writeFileSync(join(ROOT, 'packs/disco407-pack-report.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`pack: ${report.packPath}`);
console.log(`bytes=${report.bytes} sha256=${report.sha256}`);
console.log(`flagsHash=${report.flagsHash} files=${report.files} verify=${v.ok ? 'PASS' : 'FAIL'}`);
console.log(`steps=${report.planSteps.join(', ')} includes=${report.planIncludes}`);
console.log(JSON.stringify(meta.counts));
if (!v.ok) { for (const e of v.errors) console.error(`  - ${e}`); process.exitCode = 1; }
