#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Core pack harvester (agent.md §3 / plan §5.2).
//
//   node packs/build-cores.mjs --family rp2040 --fqbn rp2040:rp2040:rpipico \
//        --core 6.0.0 --out dist/packs
//   node packs/build-cores.mjs --all --out dist/packs
//
// Runs arduino-cli against an UNMODIFIED installed core, then packages the real
// GCC-built objects, headers, linker scripts and pinned toolchain archives.
// Every ABI flag and define comes from compile_commands.json — none are written
// by hand. The resulting plan.json carries {{IN}}/{{OUT}}/{{INCLUDES}}/
// {{OBJS}}/{{LIBS}} placeholders for the browser runtime.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  PACK_FILE, sha256, canonicalJSON, flagsHash, abiFlagsFrom, planBytes, fileHashes, serializePack,
} from './pack-format.mjs';
import { FAMILIES, assertImplemented, fqbnReason, profileFor, hooksFor } from './families.mjs';

const CLI = `${HOME_DIR}/bin/arduino-cli`;
const ARDUINO = path.join(os.homedir(), '.arduino15/packages');

// Family registry, target triple and harvest hooks live in packs/families.mjs.
// Target selection is not an ABI flag: every -march/-mcpu/-mthumb/-mfloat-abi
// value is still harvested verbatim from compile_commands.json.

function usage(msg) {
  if (msg) console.error(`build-cores: ${msg}`);
  console.error('usage: node packs/build-cores.mjs (--family <f> --fqbn <fqbn> --core <v> | --all) --out <dir> [--verify-against <harvest.json>]');
  process.exit(2);
}
function argv() {
  const o = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (a === '--all') o.all = true;
    else if (['--family', '--fqbn', '--core', '--out', '--verify-against'].includes(a)) {
      const key = a === '--verify-against' ? 'verifyAgainst' : a.slice(2);
      o[key] = process.argv[++i];
    } else usage(`unknown argument ${a}`);
  }
  if (!o.out) usage('--out is required');
  o.out = path.resolve(o.out);
  return o;
}

function run(argvList, { cwd, log } = {}) {
  const r = spawnSync(argvList[0], argvList.slice(1), { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const text = (r.stdout || '') + (r.stderr || '');
  if (log) fs.appendFileSync(log, `$ ${argvList.map(a => JSON.stringify(a)).join(' ')}\n${text}\n[exit ${r.status}]\n\n`);
  if (r.status !== 0) throw new Error(`${path.basename(argvList[0])} failed (${r.status}): ${text.slice(-2000)}`);
  return text;
}
function slug(fqbn) { return fqbn.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
function walk(dir, fn) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, fn);
    else if (e.isFile()) fn(p);
  }
}
function readLines(file) { return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(s => s.trim()); }

// Minimal shell-like tokenizer for the verbose GCC link line.
function tokenize(line) {
  const out = []; let cur = ''; let quote = false; let esc = false;
  for (const ch of line) {
    if (esc) { cur += ch; esc = false; continue; }
    if (ch === '\\') { esc = true; continue; }
    if (ch === '"') { quote = !quote; continue; }
    if (/\s/.test(ch) && !quote) { if (cur) out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function coreInstall(vendor, arch, version) {
  const dir = path.join(ARDUINO, vendor, 'hardware', arch, version);
  if (!fs.existsSync(dir)) throw new Error(`core not installed: ${dir}`);
  return dir;
}
function toolchainFor(vendor) {
  const tools = path.join(ARDUINO, vendor, 'tools');
  if (!fs.existsSync(tools)) throw new Error(`no tools dir for ${vendor}`);
  const candidates = fs.readdirSync(tools).filter(n => /gcc$/i.test(n) && !/riscv/i.test(n)).sort();
  if (!candidates.length) throw new Error(`no GCC toolchain under ${tools}`);
  return path.join(tools, candidates[0], fs.readdirSync(path.join(tools, candidates[0])).sort()[0]);
}

/**
 * Expand the database argv's @response files and classify their contents.
 * Returns {defines, includeArgs, otherArgs, responseFiles}.
 */
function expandDatabaseArgv(args) {
  const defines = [], includeArgs = [], responseFiles = [];
  let prefix = '';
  const consume = list => {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.startsWith('@')) {
        responseFiles.push(a);
        consume(readLines(a.slice(1)));
      } else if (a.startsWith('-D')) defines.push(a);
      else if (a === '-iprefix') prefix = list[++i];
      else if (a.startsWith('-iprefix')) prefix = a.slice(8);
      else if (a === '-iwithprefixbefore') includeArgs.push(prefix + list[++i]);
      else if (a.startsWith('-iwithprefixbefore')) includeArgs.push(prefix + a.slice(18));
      else if (a === '-I') includeArgs.push(list[++i]);
      else if (a.startsWith('-I')) includeArgs.push(a.slice(2));
      else if (a.startsWith('-isystem')) includeArgs.push(a);
      // all other argv tokens (-c, -O, -W..., -march, source, -o, …) are not
      // include arguments and are deliberately ignored here.
    }
  };
  consume(args);
  return { defines, includeArgs, responseFiles };
}

function harvestCorePack({ family, fqbn, coreVersion, out, verifyAgainst }) {
  const fam = assertImplemented(family); // named failure before any filesystem work
  const unsupported = fqbnReason(family, fqbn);
  if (unsupported) throw new Error(unsupported);
  const [vendor, arch] = fqbn.split(':');
  const coreDir = coreInstall(vendor, arch, coreVersion);
  const toolchain = toolchainFor(vendor);
  const gccPkg = path.dirname(toolchain);
  const hooks = hooksFor(family, fqbn);
  const prof = profileFor(family, fqbn) || { chip: arch, target: fam.target };
  const target = prof.target;
  const chip = prof.chip || arch;
  const s = slug(fqbn);
  const ctx = { family, fqbn, coreVersion, target, chip, coreDir, toolchain, gccPkg, vendor, arch };
  const work = path.join(out, '.work', s);
  const build = path.join(work, 'build');
  const sketchDir = path.join(work, 'canary');
  fs.mkdirSync(sketchDir, { recursive: true });
  // Always compile from a clean build dir: arduino-cli emits only the changed
  // TUs on an incremental rebuild, which would make compile_commands.json
  // (and therefore the pack hash) non-deterministic.
  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(build, { recursive: true });
  // Use the M0 canary if present; otherwise a dependency-free Blink fallback.
  const canary = path.resolve('eval/m0/rp2040/sketch/sketch.ino');
  const sketchSource = fs.existsSync(canary)
    ? fs.readFileSync(canary, 'utf8')
    : 'void setup(){pinMode(LED_BUILTIN,OUTPUT);}\nvoid loop(){digitalWrite(LED_BUILTIN,HIGH);delay(200);digitalWrite(LED_BUILTIN,LOW);delay(200);}\n';
  fs.writeFileSync(path.join(sketchDir, 'canary.ino'), sketchSource);
  const log = path.join(work, 'arduino-cli.log');
  run([CLI, 'compile', '-b', fqbn, '--build-path', build, sketchDir, '--verbose'], { log });

  // ---- exact flags/defines from the compilation database --------------------
  const cc = JSON.parse(fs.readFileSync(path.join(build, 'compile_commands.json'), 'utf8'));
  const sketchEntry = cc.find(e => e.file.endsWith('/canary.ino.cpp')) || cc.find(e => /\.ino\.cpp$/.test(e.file));
  if (!sketchEntry) throw new Error('sketch TU missing from compile_commands.json');
  const dbArgs = sketchEntry.arguments.slice(1);
  const expanded = expandDatabaseArgv(dbArgs);
  const abiFlags = abiFlagsFrom(dbArgs);
  const defines = expanded.defines;
  const flagsHashValue = flagsHash({ flags: abiFlags, defines });

  // ---- plan.json steps: harvested argv, placeholders only -------------------
  const drops = new Set(['-Wno-psabi', '-Wno-volatile', '-MMD', '-pipe']);
  const includes = expanded.includeArgs;
  // The response files were defines-only (platform_def.txt) or include-only
  // (platform_inc.txt/core_inc.txt): both are replaced by placeholders.
  const includeArgSet = new Set([...includes, ...includes.map(p => '-I' + p)]);
  const compilerArgv = dbArgs.filter(a =>
    !drops.has(a) && !a.startsWith('-D') && !a.startsWith('@') &&
    a !== '-I' && !a.startsWith('-iprefix') && !a.startsWith('-iwithprefixbefore') &&
    !includeArgSet.has(a));
  // add --target (cross-driver equivalent) and harvested GCC sysroot headers
  const sysrootHeaders = [
    path.join(toolchain, 'arm-none-eabi/include/c++/16.1.0'),
    path.join(toolchain, 'arm-none-eabi/include/c++/16.1.0/arm-none-eabi/thumb'),
    path.join(toolchain, 'arm-none-eabi/include/c++/16.1.0/backward'),
    path.join(toolchain, 'lib/gcc/arm-none-eabi/16.1.0/include'),
    path.join(toolchain, 'lib/gcc/arm-none-eabi/16.1.0/include-fixed'),
    path.join(toolchain, 'arm-none-eabi/include'),
  ].filter(fs.existsSync);
  // Keep only genuine compile flags; the path arguments become placeholders.
  const body = compilerArgv.filter(a =>
    !['-c', '-o', '{{IN}}', '{{OUT}}', '{{DEFINES}}', '{{INCLUDES}}'].includes(a) &&
    !/\.ino\.cpp$/.test(a) && !/\/build\/.*\.o$/.test(a));
  const compileStep = {
    id: 'sketch', tool: 'clang',
    argv: ['--target=' + target, '-c', ...body, '{{INCLUDES}}', '{{DEFINES}}', '{{IN}}', '-o', '{{OUT}}'],
  };

  // ---- link step: derived from the verbose GCC link line ---------------------
  const cmdText = fs.readFileSync(log, 'utf8');
  const linkLine = cmdText.split(/\r?\n/).reverse().find(l => /-o\s+.*\.elf/.test(l) && /--script=/.test(l));
  if (!linkLine) throw new Error('link command not found in arduino-cli verbose log');
  const lt = tokenize(linkLine);
  const wrapArgs = [];
  for (const a of lt) if (a.startsWith('@') && /wrap\.txt$/.test(a)) {
    for (const l of readLines(a.slice(1))) if (l.startsWith('-Wl,')) wrapArgs.push(l.slice(4));
  }
  const undefs = lt.filter(a => /^-Wl,--undefined=/.test(a))
    .map(a => a.slice('-Wl,--undefined='.length));
  // -u flags passed directly by compiler.c.elf.flags (printf/scanf float).
  for (let i = 0; i < lt.length; i++) if (lt[i] === '-u') undefs.push(lt[++i]);
  const objs = [], libs = [];
  for (const a of lt) {
    if (a === '--start-group' || a === '--end-group') continue;
    if (a.endsWith('.o') || /\.o$/.test(a)) objs.push(a);
    else if (a.endsWith('.a') || a.startsWith('-l')) libs.push(a);
  }
  // arduino-cli puts EVERY core object on the link line as a DIRECT object in
  // addition to core.a. Archive-only linking drops roots such as
  // init.cpp.o -> init_cyw43_wifi -> CW43/LWIP (pico W) and the softfp helpers
  // (pico 2). Carry the exact direct-object list into the plan.
  const coreObjRoot = path.join(build, 'core') + path.sep;
  const directObjects = objs.map(a => {
    const base = path.basename(a);
    if (/\.ino\.cpp\.o$/.test(a)) return '{{SKETCH_OBJ}}';
    if (base === 'boot2.o') return '/link/boot2.o';
    if (base === 'ota.o') return '/link/ota.o';
    if (a.startsWith(coreObjRoot)) {
      return '/obj/' + path.relative(coreObjRoot, a).split(path.sep).join('/');
    }
    return '/obj/' + base;
  });
  // The GCC driver appends libgcc.a implicitly; ld.lld is called directly,
  // so name the harvested libgcc archive explicitly (plan §5.2).
  const planLibraries = libs.map(a => {
    if (a === '-lm') return '/link/gcc/libm.a';
    if (a === '-lc') return '/link/gcc/libc.a';
    if (a === '-lstdc++') return '/link/gcc/libstdcxx.a';
    const base = path.basename(a);
    return base === 'core.a' ? '/obj/core.a' : '/link/' + base;
  });
  if (!planLibraries.includes('/link/gcc/libgcc.a')) planLibraries.push('/link/gcc/libgcc.a');
  // Keep only archives/objects actually on the reference link line; dedupe.
  const uniq = a => [...new Set(a.filter(Boolean))];
  const linkStep = {
    id: 'link', tool: 'ld.lld',
    argv: [
      '--gc-sections', '--unresolved-symbols=report-all',
      ...wrapArgs, ...uniq(undefs).map(x => '-u' + x),
      '--script={{LINKER_SCRIPT}}', '-o', '{{OUT}}',
      '--start-group', '{{OBJS}}', '{{LIBS}}', '--end-group',
    ],
  };
  const objcopyStep = { id: 'objcopy', tool: 'llvm-objcopy', argv: ['-O', 'binary', '{{IN}}', '{{OUT}}'] };

  let packFiles = {};
  // (harvested files are added below)

  // ---- collect include dirs from the database, preserving layout -------------
  const includeDirs = uniq(includes.map(d => path.normalize(d)));
  const includeMap = new Map(); // abs dir -> pack path
  for (const d of includeDirs) {
    if (!fs.existsSync(d)) continue;
    let rel;
    const n = path.normalize(d);
    if (n.startsWith(path.normalize(coreDir))) rel = path.relative(coreDir, d);
    else if (n.startsWith(path.normalize(build))) rel = 'build-core';
    else if (n.startsWith(path.normalize(toolchain)) || n.startsWith(path.normalize(gccPkg))) rel = path.join('gcc', path.relative(gccPkg, d));
    else rel = path.join('other', String(includeMap.size));
    rel = rel.replace(/^\.\//, '');
    const packDir = path.join('include', rel).split(path.sep).join('/');
    includeMap.set(d, packDir);
    walk(d, f => {
      if (!/\.(h|hpp|hh|hxx|inc)$/i.test(f)) return;
      const targetPath = path.join(packDir, path.relative(d, f)).split(path.sep).join('/');
      packFiles[targetPath] = fs.readFileSync(f);
    });
  }
  // gcc sysroot headers are discovered by the native driver, not database -I.
  for (const d of sysrootHeaders) {
    const packDir = path.join('include', 'gcc', path.relative(gccPkg, d)).split(path.sep).join('/');
    includeMap.set(d, packDir);
    walk(d, f => {
      if (!/\.(h|hpp|hh|hxx|inc)$/i.test(f)) return;
      packFiles[path.join(packDir, path.relative(d, f)).split(path.sep).join('/')] = fs.readFileSync(f);
    });
  }
  const planIncludes = [];
  for (const d of includeDirs) {
    if (includeMap.has(d)) {
      const p = '/' + includeMap.get(d);
      if (!planIncludes.includes('-I' + p)) planIncludes.push('-I' + p);
    }
  }
  for (const d of sysrootHeaders) {
    if (includeMap.has(d)) planIncludes.push('-isystem', '/' + includeMap.get(d));
  }
  // Family hook: include-tree transform (e.g. AVR's pack-local pgmspace copy).
  // rp2040's hook is the identity; stubs throw a named UnimplementedFamilyHook.
  packFiles = hooks.transformIncludeTree({ files: packFiles, ctx });

  // ---- core.a, exact object list, linker scripts, boot/prebuilt archives ----
  const coreA = path.join(build, 'core/core.a');
  const ar = path.join(toolchain, 'bin/arm-none-eabi-ar');
  const members = run([ar, 't', coreA]).split(/\r?\n/).filter(Boolean);
  const memberDir = fs.mkdtempSync(path.join('/tmp/opencode', 'coremembers-'));
  run([ar, 'x', coreA], { cwd: memberDir });
  for (const m of members) {
    const p = path.join(memberDir, m);
    if (fs.existsSync(p)) packFiles['obj/' + m] = fs.readFileSync(p);
  }
  const extracted = Object.keys(packFiles).filter(k => k.startsWith('obj/') && k !== 'obj/core.a').length;
  // Repack with `ar D` (deterministic mode: zero mtime/uid/gid) so identical
  // sources always produce identical archive bytes.
  const deterministicCoreA = path.join(work, 'core.deterministic.a');
  run([ar, 'rcsD', deterministicCoreA, ...members.map(m => path.join(memberDir, m))]);
  packFiles['obj/core.a'] = fs.readFileSync(deterministicCoreA);
  fs.rmSync(memberDir, { recursive: true, force: true });
  // arduino-cli also links some core objects DIRECTLY that are not members of
  // core.a (e.g. init.cpp.o, digital.cpp.o). Harvest every compiled core object
  // under its build-relative path so the browser can reproduce that root set.
  walk(path.join(build, 'core'), f => {
    if (!f.endsWith('.o')) return;
    const rel = path.relative(path.join(build, 'core'), f).split(path.sep).join('/');
    if (!packFiles['obj/' + rel]) packFiles['obj/' + rel] = fs.readFileSync(f);
  });

  const link = path.join(coreDir, 'lib', chip);
  const builtElf = fs.readdirSync(build).find(f => /\.elf$/.test(f));
  const stage2 = builtElf ? path.join(build, builtElf) : null;
  const boot2bin = path.join(work, 'boot2.bin');
  if (stage2) {
    const objcopy = path.join(toolchain, 'bin/arm-none-eabi-objcopy');
    run([objcopy, '-O', 'binary', '--only-section=.boot2', stage2, boot2bin]);
  }
  // Family hook: boot artifact list. rp2040 returns boot2.o, boot2.bin, ota.o.
  const bootCtx = { ...ctx, linkDir: link, buildDir: build, workDir: work, boot2bin };
  for (const artifact of hooks.bootArtifacts(bootCtx)) {
    if (!fs.existsSync(artifact.source)) throw new Error(`boot artifact missing: ${artifact.source}`);
    packFiles[artifact.packPath] = fs.readFileSync(artifact.source);
  }
  // Non-boot link inputs. Linker scripts go through the family hook (LLD-compatible
  // copies); wrap lists and prebuilt archives are copied verbatim.
  const linkFiles = {
    'link/memmap_default.ld': path.join(build, 'memmap_default.ld'),
    'link/memmap_default.template.ld': path.join(link, 'memmap_default.ld'),
    'link/platform_wrap.txt': path.join(link, 'platform_wrap.txt'),
    'link/core_wrap.txt': path.join(coreDir, 'lib/core_wrap.txt'),
    'link/libpico.a': path.join(link, 'libpico.a'),
    ...(fqbn.includes('btcble')
      ? { 'link/liblwip-bt.a': path.join(link, 'liblwip-bt.a') }
      : { 'link/liblwip.a': path.join(link, 'liblwip.a') }),
    'link/libbearssl.a': path.join(link, 'libbearssl.a'),
  };
  for (const [dest, src] of Object.entries(linkFiles)) {
    if (!fs.existsSync(src)) throw new Error(`harvest source missing: ${src}`);
    const bytes = fs.readFileSync(src);
    if (dest.endsWith('.ld')) {
      const out = hooks.transformLinkerScript({ name: dest, bytes, ctx });
      packFiles[out.name] = out.bytes;
    } else {
      packFiles[dest] = bytes;
    }
  }
  // Pinned GCC sysroot archives: take the exact paths recorded in the link map.
  const builtMap = fs.readdirSync(build).find(f => /\.map$/.test(f));
  const mapFile = builtMap ? path.join(build, builtMap) : null;
  const mapText = fs.existsSync(mapFile) ? fs.readFileSync(mapFile, 'utf8') : '';
  // Take the exact archive paths from the link map (thumb for rp2040,
  // thumb/v8-m.main+fp/softfp for rp2350 — never guess the sysroot variant).
  const libc = (mapText.match(/\/[^()\s]+\/libc\.a/) || [])[0];
  const libm = (mapText.match(/\/[^()\s]+\/libm\.a/) || [])[0];
  const libgcc = (mapText.match(/\/[^()\s]+\/libgcc\.a/) || [])[0];
  const libstdcxx = (mapText.match(/\/[^()\s]+\/libstdc\+\+\.a/) || [])[0];
  const gccArchives = { libc, libm, libgcc, libstdcxx };
  for (const [k, v] of Object.entries(gccArchives)) {
    if (!v || !fs.existsSync(v)) throw new Error(`GCC ${k} not found in reference map`);
    packFiles['link/gcc/' + k + '.a'] = fs.readFileSync(v);
  }

  // ---- plan + meta + pack ----------------------------------------------------
  const plan = {
    schema: 1, kind: 'core', family, fqbn, coreVersion, arduinoCli: '1.5.1',
    target, flagsHash: flagsHashValue,
    defines,
    abiFlags,
    responseFiles: expanded.responseFiles,
    includes: planIncludes,
    coreObjects: members,
    directObjects,
    libraries: planLibraries,
    steps: [compileStep, linkStep, objcopyStep],
    artifacts: { elf: '/build/app.elf', bin: '/build/app.bin' },
    pack: { core: `cores/${family}/${coreVersion}/${s}/${flagsHashValue.slice(0, 8)}/${PACK_FILE}` },
    notes: [
      'All ABI flags/defines harvested verbatim from compile_commands.json (response files expanded).',
      'GCC-only diagnostic flags -Wno-psabi/-Wno-volatile/-MMD/-pipe dropped (plan §7).',
      '--target and -isystem sysroot headers added for direct native clang invocation.',
      'ld.lld is called directly; -Wl, prefixes stripped; --cref/--check-sections/--warn-common/--no-warn-rwx-segments dropped.',
      'link roots: -u _printf_float -u _scanf_float and all --undefined= runtime-init symbols are mandatory.',
    ],
  };
  const meta = {
    schema: 1, kind: 'core', name: family, version: coreVersion, family, fqbn,
    coreVersion, flagsHash: flagsHashValue, arduinoCliVersion: '1.5.1',
    builtAt: process.env.SOURCE_DATE_EPOCH ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString() : '1970-01-01T00:00:00.000Z',
    // Verification-only flags are not part of the build recipe, so they must
    // not perturb the pack hash when the same recipe is rebuilt and checked.
    cliArgs: process.argv.slice(2).filter((a, i, arr) =>
      a !== '--verify-against' && arr[i - 1] !== '--verify-against'),
    target,
    linkerScriptTransform: hooks.linkerScriptTransform || null,
    counts: { coreObjects: members.length, extractedObjects: extracted, headers: Object.keys(packFiles).filter(k => k.startsWith('include/')).length },
    sourceHashes: {
      // arduino-cli emits entries in parallel-completion order, so hash a
      // canonical form sorted by file instead of the raw bytes.
      compileCommands: sha256(Buffer.from(canonicalJSON(
        [...cc].sort((a, b) => a.file.localeCompare(b.file))))),
      buildOptions: sha256(fs.readFileSync(path.join(build, 'build.options.json'))),
      coreArchive: sha256(packFiles['obj/core.a']),
      linkerScript: sha256(packFiles['link/memmap_default.ld']),
    },
  };
  meta.files = fileHashes({ ...packFiles, 'plan.json': planBytes(plan) });
  const buf = serializePack({ meta, plan, files: packFiles });

  const packDir = path.join(out, 'cores', family, coreVersion, s, flagsHashValue.slice(0, 8));
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, PACK_FILE), buf);
  fs.writeFileSync(path.join(packDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(packDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  console.log(`pack: ${path.join(packDir, PACK_FILE)}  bytes=${buf.length}  flagsHash=${flagsHashValue}`);
  console.log(`      core objects=${members.length} (extracted ${extracted}), headers=${meta.counts.headers}, defines=${defines.length}, abiFlags=${abiFlags.length}`);

  // Family hook: ESP image writer (rp2040: null; esp32: named stub).
  if (hooks.writeEspImage) {
    const img = hooks.writeEspImage({ packPath: path.join(packDir, PACK_FILE), packBuf: buf, plan, meta, ctx });
    if (!img || !img.bytes) throw new Error(`[${family}] ESP image writer returned no bytes`);
    const name = img.name || 'image.bin';
    fs.writeFileSync(path.join(packDir, name), img.bytes);
    console.log(`      image: ${name} sha256=${sha256(img.bytes)}`);
  }

  if (verifyAgainst) verifyHarvest(plan, verifyAgainst);
  return { packDir, plan, meta, flagsHash: flagsHashValue };
}

/** Diff the regenerated plan's flags against a harvested M0 harvest.json. */
function verifyHarvest(plan, file) {
  const h = JSON.parse(fs.readFileSync(file, 'utf8'));
  const errors = [];
  const harvestedFlags = [...(h.targetFlags || []), ...(h.abiFlags || []), ...(h.stdAndOpt || [])];
  const planFlags = [...(plan.abiFlags || [])];
  for (const f of harvestedFlags) if (!planFlags.includes(f)) errors.push(`missing harvested flag: ${f}`);
  for (const d of (h.targetDefines || [])) {
    if (!plan.defines.includes(d)) errors.push(`missing harvested define: ${d}`);
  }
  const hr = (h.responseFiles || []).map(x => path.basename(x)).sort();
  const pr = (plan.responseFiles || []).map(x => path.basename(x)).sort();
  if (JSON.stringify(hr) !== JSON.stringify(pr)) errors.push(`response files differ: ${hr} vs ${pr}`);
  if (errors.length) {
    console.error('harvest diff FAIL:\n  ' + errors.join('\n  '));
    process.exitCode = 1;
  } else {
    console.log(`harvest diff PASS: ${harvestedFlags.length} flags, ${h.targetDefines.length} defines, ${hr.length} response files identical`);
  }
}

// ---- main -------------------------------------------------------------------
const opts = argv();
if (opts.all) {
  const families = Object.values(FAMILIES).filter(f => !opts.family || f.id === opts.family);
  if (!families.length) { console.error(`unknown family ${opts.family}`); process.exitCode = 1; }
  for (const reg of families) {
    for (const fqbn of reg.fqbns) {
      // Named reasons only: an unimplemented family is skipped BEFORE any
      // build or pack write. No placeholder/fake pack is ever emitted.
      const reason = fqbnReason(reg.id, fqbn);
      if (reason) { console.error(`SKIP ${fqbn}: ${reason}`); continue; }
      const coreVersion = opts.core || reg.core;
      const [vendor, arch] = fqbn.split(':');
      if (!fs.existsSync(path.join(ARDUINO, vendor, 'hardware', arch, coreVersion))) {
        console.error(`SKIP ${fqbn}: [${reg.id}] core ${vendor}:${arch}@${coreVersion} is not installed`);
        continue;
      }
      try { harvestCorePack({ family: reg.id, fqbn, coreVersion, out: opts.out, verifyAgainst: opts.verifyAgainst }); }
      catch (e) { console.error(`SKIP ${fqbn}: [${reg.id}] ${e.message}`); process.exitCode = 1; }
    }
  }
} else {
  if (!opts.family || !opts.fqbn || !opts.core) usage('--family, --fqbn and --core are required without --all');
  try { harvestCorePack({ family: opts.family, fqbn: opts.fqbn, coreVersion: opts.core, out: opts.out, verifyAgainst: opts.verifyAgainst }); }
  catch (e) { console.error(`FAIL ${opts.fqbn}: ${e.message}`); process.exit(1); }
}
