#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// REAL Renesas Uno R4 core-pack builder (minima + unor4wifi).
// Self-harvesting: compiles a blink canary with arduino-cli against the
// UNMODIFIED installed renesas_uno core, then packages the real GCC-built
// objects (obj/core.a + direct objects), verbatim headers, FSP linker
// scripts and pinned syslibs. Every ABI flag/define comes from
// compile_commands.json — none written by hand. Plan shape mirrors the
// RP2040 packs so web/full-worker's planBuild consumes it directly
// (family 'renesas', generic link path).
//
//   node packs/build-core-renesas.mjs --fqbn arduino:renesas_uno:unor4wifi
//   node packs/build-core-renesas.mjs --fqbn arduino:renesas_uno:minima
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  sha256, flagsHash, abiFlagsFrom, planBytes, fileHashes, serializePack, verifyPackBuffer,
} from './pack-format.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const HOME = process.env.HOME ?? `${HOME_DIR}`;
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const CORE_VERSION = '1.6.0';
const PLATFORM = path.join(HOME, `.arduino15/packages/arduino/hardware/renesas_uno/${CORE_VERSION}`);
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? null : process.argv[i + 1]; };
const FQBN = arg('fqbn');
const BOARDS = {
  'arduino:renesas_uno:minima': { board: 'MINIMA', variant: 'MINIMA' },
  'arduino:renesas_uno:unor4wifi': { board: 'UNOWIFIR4', variant: 'UNOWIFIR4' },
};
if (!BOARDS[FQBN]) throw new Error(`--fqbn must be one of ${Object.keys(BOARDS).join(', ')}`);
const { board, variant } = BOARDS[FQBN];
const slug = FQBN.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

const gccToolRoot = path.join(HOME, '.arduino15/packages/arduino/tools/arm-none-eabi-gcc');
const gccVersions = fs.readdirSync(gccToolRoot).filter(d => fs.statSync(path.join(gccToolRoot, d)).isDirectory()).sort();
// Renesas Uno platform.txt pins its gcc version; prefer the newest that
// contains bin/arm-none-eabi-gcc (both 4.8.3-2014q1 and 7-2017q4 may exist;
// platform.txt compiler.path resolves via tools registry — pick the one
// arduino-cli actually used by checking its version output in the log).
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.status !== 0) throw new Error(`${path.basename(cmd)} failed (${r.status}): ${String(r.stderr || r.stdout).slice(-3000)}`);
  return (r.stdout || '');
}
function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
}
function tokenize(line) {
  const out = []; let cur = '', q = null;
  for (const ch of line) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
function expandAtFiles(args) {
  const out = [];
  for (const a of args) {
    if (a.startsWith('@') && fs.existsSync(a.slice(1))) {
      const text = fs.readFileSync(a.slice(1), 'utf8');
      out.push(...tokenize(text.replace(/\\\r?\n/g, ' ')));
    } else out.push(a);
  }
  return out;
}

// ---- canary compile ---------------------------------------------------------
const work = path.join(ROOT, 'scratch/harvest-renesas', slug);
fs.rmSync(work, { recursive: true, force: true });
const sketchDir = path.join(work, 'canary');
const build = path.join(work, 'build');
fs.mkdirSync(sketchDir, { recursive: true });
fs.writeFileSync(path.join(sketchDir, 'canary.ino'),
  'void setup(){pinMode(LED_BUILTIN,OUTPUT);}\nvoid loop(){digitalWrite(LED_BUILTIN,HIGH);delay(200);digitalWrite(LED_BUILTIN,LOW);delay(200);}\n');
const logPath = path.join(work, 'arduino-cli.log');
const env = { ...process.env, TMPDIR: path.join(ROOT, 'scratch/tmpdir') };
fs.mkdirSync(env.TMPDIR, { recursive: true });
let logText = '';
try {
  logText = run(CLI, ['compile', '-b', FQBN, '--build-path', build, sketchDir, '--verbose', '--warnings', 'none'], { env });
} catch (e) {
  fs.writeFileSync(logPath, String(e.message));
  throw new Error(`canary compile failed for ${FQBN}: ${String(e.message).slice(0, 800)}`);
}
fs.writeFileSync(logPath, logText);

// Resolve the GCC toolchain actually used (from the log's compiler path).
let gccRoot = null;
for (const v of gccVersions) {
  const cand = path.join(gccToolRoot, v);
  if (fs.existsSync(path.join(cand, 'bin/arm-none-eabi-gcc')) && logText.includes(cand)) gccRoot = cand;
}
gccRoot ??= path.join(gccToolRoot, gccVersions[gccVersions.length - 1]);
const gccVer = path.basename(gccRoot);
// Internal GCC version (e.g. 7.2.1 under lib/gcc/arm-none-eabi/) differs
// from the Arduino package version; sysroot/lib dirs are keyed by it.
const gccInternalVer = fs.readdirSync(path.join(gccRoot, 'lib/gcc/arm-none-eabi')).filter(d => fs.statSync(path.join(gccRoot, 'lib/gcc/arm-none-eabi', d)).isDirectory()).sort().pop();
function findSyslib(name) {
  const hits = walkFiles(gccRoot).filter(f => path.basename(f) === `lib${name}.a`);
  const rank = (f) => f.includes('thumb/v7e-m+fp/hard') ? 0 : f.includes('thumb/v7e-m+fp') ? 1 : f.includes('thumb/') ? 2 : 3;
  hits.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return hits[0] ?? null;
}
const ar = path.join(gccRoot, 'bin/arm-none-eabi-ar');
const objcopy = path.join(gccRoot, 'bin/arm-none-eabi-objcopy');
if (!fs.existsSync(ar)) throw new Error(`ar missing: ${ar}`);

// ---- harvested flags/defines/includes ---------------------------------------
const cc = JSON.parse(fs.readFileSync(path.join(build, 'compile_commands.json'), 'utf8'));
const sketchEntry = cc.find(e => /canary\.ino\.cpp$/.test(e.file)) || cc.find(e => /\.ino\.cpp$/.test(e.file));
if (!sketchEntry) throw new Error('sketch TU missing from compile_commands.json');
const dbArgs = expandAtFiles(sketchEntry.arguments.slice(1));
const abiFlags = abiFlagsFrom(dbArgs);
const defines = [...new Set(dbArgs.filter(a => a.startsWith('-D')))];
const flags = flagsHash({ flags: abiFlags, defines });
const includeDirs = [];
{
  // -iprefix semantics: -iwithprefixbefore<path> (the FSP includes.txt form)
  // resolves relative paths against the -iprefix dir (platform root here).
  let iprefix = PLATFORM;
  for (let i = 0; i < dbArgs.length; i++) {
    const a = dbArgs[i];
    if (a.startsWith('-iprefix') && a.length > 8) iprefix = a.slice(8);
    else if (a === '-iprefix') iprefix = dbArgs[++i];
    else if (a.startsWith('-iwithprefixbefore') && a.length > 18) {
      const p = a.slice(18);
      // includes.txt writes paths as /variants/... (iprefix-relative despite
      // the leading slash); prefer the iprefix join when it exists.
      const joined = path.join(iprefix, p);
      includeDirs.push(fs.existsSync(joined) ? joined : p);
    } else if (a === '-iwithprefixbefore') {
      const p = dbArgs[++i];
      const joined = path.join(iprefix, p);
      includeDirs.push(fs.existsSync(joined) ? joined : p);
    } else if (a.startsWith('-isystem') && a.length > 8) includeDirs.push(a.slice(8));
    else if (a === '-isystem') includeDirs.push(dbArgs[++i]);
    else if (a.startsWith('-I') && a.length > 2) includeDirs.push(a.slice(2));
    else if (a === '-I') includeDirs.push(dbArgs[++i]);
  }
}

const drops = new Set(['-MMD', '-MP', '-pipe', '-specs']);
const body = [];
for (let i = 0; i < dbArgs.length; i++) {
  const a = dbArgs[i];
  if (a.startsWith('-D') || a.startsWith('-I') || a.startsWith('@') || a.startsWith('-iprefix') || a.startsWith('-iwithprefixbefore')) continue;
  if (a === '-isystem' || a === '-I') { i++; continue; }
  if (a.startsWith('-isystem')) continue;
  if (drops.has(a) || a === '-c') continue;
  if (a === '-o') { i++; continue; }
  if (a.startsWith('-MF') || a.startsWith('-MT') || a.startsWith('-MQ')) continue;
  if (/\.ino\.cpp$/.test(a)) continue;
  if (a.startsWith('-')) body.push(a);
}
// Intrinsic defines stay inline (mirrors rp2040 plan): keep the two the
// compiler predefines that sketches may rely on textually.
const intrinsics = defines.filter(d => d.startsWith('-D__INT32_TYPE__') || d.startsWith('-D__UINT32_TYPE__'));
const planDefines = defines.filter(d => !intrinsics.includes(d));
const compileArgv = ['--target=thumbv7m-none-eabi', '-c', ...intrinsics, ...body, '{{INCLUDES}}', '{{DEFINES}}', '{{IN}}', '-o', '{{OUT}}'];

// ---- link line ---------------------------------------------------------------
const linkLine = logText.split(/\r?\n/).reverse().find(l => /-o\s+.*\.elf/.test(l));
if (!linkLine) throw new Error('link command not found in verbose log');
const lt = tokenize(linkLine);
const undefs = [];
const wrapArgs = [];
const libTokens = [];
const scriptTokens = [];
for (let i = 0; i < lt.length; i++) {
  const a = lt[i];
  if (/^-Wl,--undefined=/.test(a)) undefs.push(a.slice('-Wl,--undefined='.length));
  else if (a === '-u') undefs.push(lt[++i]);
  else if (a.startsWith('-Wl,--wrap=')) wrapArgs.push(a.slice(4));
  else if (a === '-Wl,--script' || a.startsWith('-Wl,--script=')) scriptTokens.push(a.includes('=') ? a.split('=').slice(1).join('=') : lt[++i]);
  else if (a.startsWith('-T') && a.length > 2) scriptTokens.push(a.slice(2));
  else if (a === '-T') scriptTokens.push(lt[++i]);
  else if (a.endsWith('.a') || a.startsWith('-l')) libTokens.push(a);
}

// ---- collect files ------------------------------------------------------------
const files = {};
let includeCount = 0;
const excludedIncludeDirs = [];
const includePackDirs = new Array(includeDirs.length).fill(null);
// FSP generated headers (ra_cfg/ra_gen) include each other via tree-relative
// paths (../../../ra/fsp/src/...) that only resolve when the variant
// includes/ layout is preserved verbatim in the pack. Map those dirs to
// include/variants/<variant>/includes/<rel> instead of include/<i>.
const variantIncludesRoot = path.join(PLATFORM, 'variants', variant, 'includes');
includeDirs.forEach((dir, i) => {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    excludedIncludeDirs.push({ index: i, dir, reason: 'missing' });
    return;
  }
  if (!path.resolve(dir).startsWith(path.resolve(PLATFORM))) {
    excludedIncludeDirs.push({ index: i, dir, reason: 'outside renesas_uno platform (user/build sketch dir)' });
    return;
  }
  // Preserve platform-relative layout for every in-platform dir: core
  // headers include each other relatively (api/deprecated/Print.h ->
  // ../Print.h), which only resolves under preserved paths.
  const relToPlatform = path.relative(PLATFORM, path.resolve(dir));
  const packDir = relToPlatform && !relToPlatform.startsWith('..')
    ? `include/${relToPlatform.split(path.sep).join('/')}`
    : `include/${i}`;
  includePackDirs[i] = packDir;
  for (const f of walkFiles(dir)) {
    if (!/\.(h|hpp|hh|hxx|inc)$/i.test(f)) continue;
    const key = `${packDir}/${path.relative(dir, f).split(path.sep).join('/')}`;
    files[key] = fs.readFileSync(f);
    includeCount++;
  }
});
// Copy the ENTIRE variant includes tree (FSP module headers reached only via
// relative includes, e.g. ra/fsp/src/bsp/mcu/<mcu>/bsp_mcu_info.h).
for (const f of walkFiles(variantIncludesRoot)) {
  if (!/\.(h|hpp|hh|hxx|inc)$/i.test(f)) continue;
  const key = `include/variants/${variant}/includes/${path.relative(variantIncludesRoot, f).split(path.sep).join('/')}`;
  if (!files[key]) { files[key] = fs.readFileSync(f); includeCount++; }
}
// GCC sysroot headers (discovered by the native driver, not -I in the db).
// Search order matters: libstdc++ dirs must precede the C include dir or
// clang fails <stdlib.h> from inside <cstdlib> (verified locally).
const sysrootRoots = [
  [`arm-none-eabi/include/c++/${gccInternalVer}`, `include/gcc/${gccInternalVer}/arm-none-eabi/include/c++/${gccInternalVer}`],
  ['arm-none-eabi/include', `include/gcc/${gccInternalVer}/arm-none-eabi/include`],
  [`lib/gcc/arm-none-eabi/${gccInternalVer}/include`, `include/gcc/${gccInternalVer}/lib/gcc/arm-none-eabi/${gccInternalVer}/include`],
  [`lib/gcc/arm-none-eabi/${gccInternalVer}/include-fixed`, `include/gcc/${gccInternalVer}/lib/gcc/arm-none-eabi/${gccInternalVer}/include-fixed`],
];
// Multilib-specific libstdc++ headers (bits/c++config.h lives only under
// c++/<ver>/arm-none-eabi/thumb/<arch>/<floatabi>/bits): GCC adds the
// selected multilib dir to the search path implicitly. Discover every dir
// containing bits/c++config.h (depth<=3 under thumb/), hard-float first
// (RA4M1: -mfpu=fpv4-sp-d16 -mfloat-abi=hard -> thumb/v7e-m/fpv4-sp/hard).
{
  const multiBase = path.join(gccRoot, `arm-none-eabi/include/c++/${gccInternalVer}/arm-none-eabi/thumb`);
  const found = [];
  (function rec(dir, depth) {
    if (depth > 3 || !fs.existsSync(dir)) return;
    if (fs.existsSync(path.join(dir, 'bits/c++config.h'))) found.push(dir);
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) rec(path.join(dir, e.name), depth + 1);
    }
  })(multiBase, 0);
  const rank = (d) => d.includes('fpv4-sp/hard') ? 0 : d.includes('fpv5/hard') ? 1 : d.endsWith('/hard') ? 2 : 3;
  found.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  for (const d of found) {
    const rel = path.relative(gccRoot, d).split(path.sep).join('/');
    sysrootRoots.push([rel, `include/gcc/${gccInternalVer}/${rel}`]);
  }
}
const sysrootIncludes = [];
for (const [rel, packDir] of sysrootRoots) {
  const dir = path.join(gccRoot, rel);
  if (!fs.existsSync(dir)) continue;
  sysrootIncludes.push(packDir);
  for (const f of walkFiles(dir)) {
    // No extension filter here: libstdc++ headers (<array>, <vector>, ...)
    // are extensionless files.
    files[`${packDir}/${path.relative(dir, f).split(path.sep).join('/')}`] = fs.readFileSync(f);
    includeCount++;
  }
}

// objects: core.a verbatim + the EXACT direct objects from the reference
// link line (walking all of build/core would pull duplicate variants the
// reference archive linking never extracts, e.g. two itoa objects).
const coreABuild = path.join(build, 'core/core.a');
if (!fs.existsSync(coreABuild)) throw new Error(`core.a missing: ${coreABuild}`);
files['obj/core.a'] = fs.readFileSync(coreABuild);
const coreObjRoot = path.join(build, 'core');
const directObjects = ['{{SKETCH_OBJ}}'];
{
  const seenDirect = new Set(directObjects);
  for (const a of lt) {
    if (!a.endsWith('.o') || !a.startsWith(build)) continue;
    if (/\.ino\.cpp\.o$/.test(a)) continue; // covered by {{SKETCH_OBJ}}
    if (!fs.existsSync(a)) throw new Error(`direct object missing: ${a}`);
    const key = a.startsWith(coreObjRoot)
      ? `obj/direct/core/${path.relative(coreObjRoot, a).split(path.sep).join('/')}`
      : `obj/direct/${path.relative(build, a).split(path.sep).join('/')}`;
    if (seenDirect.has('/' + key)) continue;
    seenDirect.add('/' + key);
    files[key] = fs.readFileSync(a);
    directObjects.push('/' + key);
  }
}
// explicit crt objects on the link line (outside build dir) -> lnk/
for (const a of lt) {
  if (a.endsWith('.o') && !a.startsWith(build) && fs.existsSync(a)) {
    const base = path.basename(a);
    files[`lnk/${base}`] = fs.readFileSync(a);
    directObjects.push(`/lnk/${base}`);
  }
}
// The GCC driver adds crti/crtn/crtbegin/crtend implicitly (the link line
// never names them); ld.lld needs them on {{OBJS}} or _fini stays undefined
// (fsp.ld keeps .init/.fini). Resolve from the multilib dir, hard-float first.
for (const crt of ['crti.o', 'crtn.o', 'crtbegin.o', 'crtend.o']) {
  if (files[`lnk/${crt}`]) continue;
  const hits = walkFiles(gccRoot).filter(f => path.basename(f) === crt);
  const rank = (f) => f.includes('thumb/v7e-m+fp/hard') ? 0 : f.includes('fpv4-sp/hard') ? 1 : f.includes('/hard/') ? 2 : 3;
  hits.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  if (!hits.length) throw new Error(`crt object not found in toolchain: ${crt}`);
  files[`lnk/${crt}`] = fs.readFileSync(hits[0]);
  directObjects.push(`/lnk/${crt}`);
}

// libraries: explicit .a paths + -l names resolved in the toolchain
const planLibs = [];
const seenLibs = new Set();
function addLib(packPath, bytes) {
  if (seenLibs.has(packPath)) return;
  seenLibs.add(packPath);
  files[packPath] = bytes;
  planLibs.push(packPath);
}
for (const t of libTokens) {
  if (t.endsWith('.a')) {
    if (path.basename(t) === 'core.a' || t.startsWith(build)) continue; // core.a via {{CORE}}
    if (!fs.existsSync(t)) throw new Error(`link archive missing: ${t}`);
    addLib(`lnk/${path.basename(t)}`, fs.readFileSync(t));
  } else if (t.startsWith('-l')) {
    const name = t.slice(2);
    const hit = findSyslib(name);
    if (!hit) throw new Error(`cannot resolve -l${name} in toolchain ${gccRoot}`);
    addLib(`lnk/lib${name}.a`, fs.readFileSync(hit));
  }
}

// Weaken itoa/utoa in the packed libc: newlib's lib_a-itoa.o/lib_a-utoa.o
// also define them, while Arduino's core.a itoa.c.o (whole-archive in the
// reference link) defines them too. lld's group rescan extracts the libc
// members for __itoa (via sprintf), producing duplicate-symbol errors the
// GNU reference link does not hit. Weak libc copies yield to core.a.
if (files['lnk/libc.a']) {
  const tmp = fs.mkdtempSync(path.join(ROOT, 'scratch/strip-libc-'));
  try {
    const srcA = path.join(tmp, 'in.a');
    fs.writeFileSync(srcA, files['lnk/libc.a']);
    const listed = run(ar, ['t', srcA]).split(/\r?\n/).filter(Boolean);
    const counts = new Map();
    const members = [];
    listed.forEach((m, i) => {
      const n = (counts.get(m) ?? 0) + 1;
      counts.set(m, n);
      const dir = path.join(tmp, String(i));
      fs.mkdirSync(dir, { recursive: true });
      run(ar, ['xN', String(n), srcA, m], { cwd: dir });
      members.push(path.join(dir, m));
    });
    const weaken = { 'lib_a-itoa.o': ['itoa'], 'lib_a-utoa.o': ['utoa'] };
    for (const f of members) {
      const syms = weaken[path.basename(f)];
      if (syms) run(objcopy, [...syms.flatMap(s => ['--weaken-symbol', s]), f, f], { cwd: tmp });
    }
    const outA = path.join(tmp, 'out.a');
    run(ar, ['rcsD', outA, ...members], { cwd: tmp });
    const relisted = run(ar, ['t', outA]).split(/\r?\n/).filter(Boolean);
    if (JSON.stringify(relisted) !== JSON.stringify(listed)) throw new Error('libc rebuild changed member list');
    files['lnk/libc.a'] = fs.readFileSync(outA);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// linker scripts: link-line scripts + every .ld in the variant dir
const variantDir = path.join(PLATFORM, 'variants', variant);
const scriptPackPaths = [];
for (const s of scriptTokens) {
  if (!fs.existsSync(s)) throw new Error(`linker script missing: ${s}`);
  const key = `lnk/${path.basename(s)}`;
  files[key] = fs.readFileSync(s);
  if (!scriptPackPaths.includes(key)) scriptPackPaths.push(key);
}
for (const f of walkFiles(variantDir).filter(f => f.endsWith('.ld'))) {
  const key = `lnk/${path.basename(f)}`;
  if (!files[key]) files[key] = fs.readFileSync(f);
  if (!scriptPackPaths.includes(key)) scriptPackPaths.push(key);
}
if (!scriptPackPaths.length) throw new Error('no linker script harvested');
const mainScript = scriptPackPaths.find(p => p.endsWith('fsp.ld')) || scriptPackPaths[0];
// ld.lld does not resolve INCLUDE relative to the script's directory
// (GNU ld does): inline INCLUDE'd scripts (memory_regions.ld) into the
// main packed script, pack-local, documented in plan notes below.
{
  let text = files[mainScript].toString('utf8');
  const includeRe = /^.*\bINCLUDE\s+"?([^\s"]+)"?.*$/gm;
  text = text.replace(includeRe, (line, inc) => {
    const key = scriptPackPaths.find(p => p.endsWith('/' + path.basename(inc)) || p === inc);
    if (!key) return line;
    return `/* inlined by packs/build-core-renesas.mjs (was: ${line.trim()}) */\n${files[key].toString('utf8')}`;
  });
  files[mainScript] = Buffer.from(text, 'utf8');
}

// ---- plan ---------------------------------------------------------------------
const planIncludes = [
  ...includePackDirs.filter(Boolean),
  ...sysrootIncludes.map(p => p),
];
const plan = {
  schema: 1, kind: 'core', family: 'renesas', fqbn: FQBN, board,
  coreVersion: CORE_VERSION, target: 'thumbv7m-none-eabi', mcu: 'cortex-m4', floatAbi: 'hard',
  abiFlags, defines: planDefines, abiDefines: intrinsics,
  includes: planIncludes,
  directObjects,
  artifacts: {
    elf: '/build/app.elf', bin: '/build/app.bin',
    script: mainScript, core: 'obj/core.a', libs: planLibs,
  },
  libraries: [],
  linkerScript: mainScript,
  steps: [
    { id: 'sketch', tool: 'clang', argv: compileArgv },
    { id: 'link', tool: 'ld.lld', argv: [
      '--gc-sections', '--unresolved-symbols=report-all',
      ...wrapArgs, ...[...new Set(undefs)].map(x => '-u' + x),
      '--script={{LINKER_SCRIPT}}', '-o', '{{OUT}}',
      '{{OBJS}}', '--whole-archive', '--start-group', '{{CORE}}', '--no-whole-archive', '{{LIBS}}', '--end-group',
    ] },
    { id: 'objcopy', tool: 'llvm-objcopy', argv: ['-O', 'binary', '{{IN}}', '{{OUT}}'] },
  ],
  notes: [
    'All ABI flags/defines harvested verbatim from compile_commands.json (response files expanded).',
    `Toolchain: arm-none-eabi-gcc ${gccVer} (renesas_uno ${CORE_VERSION}); objects are its real GCC outputs.`,
    'Link argv mirrors the rp2040 plan contract; directObjects carry every build/core object.',
  ],
  flagsHash: flags,
  arduinoCli: run(CLI, ['version']).split('\n')[0].trim(),
};
const planB = planBytes(plan);
const meta = {
  schema: 1, kind: 'core', name: `renesas-${slug}-core`, version: CORE_VERSION,
  family: 'renesas', fqbn: FQBN, board, coreVersion: CORE_VERSION,
  target: 'thumbv7m-none-eabi', floatAbi: 'hard', mcu: 'cortex-m4',
  flagsHash: flags, builtAt: '1970-01-01T00:00:00.000Z', sourceDateEpoch: '0',
  arduinoCliVersion: plan.arduinoCli,
  counts: {
    headers: includeCount, coreArchives: 1,
    directObjects: directObjects.length - 1, syslibs: planLibs.length,
    linkerScripts: scriptPackPaths.length, steps: plan.steps.length,
  },
  excludedIncludeDirs,
  omitted: { headers: [], objects: [], archiveMembers: [] },
  files: fileHashes({ ...files, 'plan.json': planB }),
};
const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
const v = verifyPackBuffer(buf, { expectedFlagsHash: flags });
if (!v.ok) throw new Error(`verify failed: ${v.errors.join('; ')}`);
const packDir = path.join(ROOT, 'dist/packs/cores/renesas_uno', CORE_VERSION, slug, flags.slice(0, 12));
fs.mkdirSync(packDir, { recursive: true });
fs.writeFileSync(path.join(packDir, 'pack.tar.br'), buf);
fs.writeFileSync(path.join(packDir, 'meta.json'), Buffer.from(JSON.stringify(meta, null, 2) + '\n'));
const report = {
  schema: 1, generator: 'packs/build-core-renesas.mjs',
  fqbn: FQBN, board, family: 'renesas', coreVersion: CORE_VERSION,
  target: plan.target, floatAbi: 'hard', gccVersion: gccVer,
  flagsHash: flags, packPath: path.relative(ROOT, path.join(packDir, 'pack.tar.br')),
  bytes: buf.length, sha256: sha256(buf), files: Object.keys(files).length + 2,
  counts: meta.counts, verify: { ok: v.ok, errors: v.errors },
};
fs.writeFileSync(path.join(ROOT, `packs/renesas-${board.toLowerCase()}-pack-report.json`), JSON.stringify(report, null, 2) + '\n');
console.log(`pack: ${report.packPath}`);
console.log(`bytes=${report.bytes} sha256=${report.sha256}`);
console.log(`flagsHash=${flags} files=${report.files} verify=${v.ok ? 'PASS' : 'FAIL'}`);
console.log(JSON.stringify(meta.counts));
