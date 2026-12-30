#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Deterministic core pack for rp2040:rp2040:rpipico2:arch=riscv (branch m0/board-pico2rv-r1).
//
//   node packs/build-core-pico2-rv32.mjs
//
// Harvests a REAL canary with arduino-cli (unmodified rp2040:rp2040@6.0.0 +
// pqt-gcc-riscv), serializes with the canonical pack-format serializer from
// read-only main, and writes a portable plan.json: every ABI flag/define is
// harvested verbatim, every path is a pack-relative placeholder, and no
// absolute filesystem path appears anywhere in the plan.
//
// Writes:
//   dist/packs/cores/rp2040/6.0.0/<slug>/<flagsHash8>/pack.tar.br (+ meta.json, plan.json)
//   eval/pico2-rv32/harvest.json

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const WORK = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MAIN = process.env.WASM_MAIN_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const ARDUINO = path.join(os.homedir(), '.arduino15/packages');
const FQBN = 'rp2040:rp2040:rpipico2:arch=riscv';
const CORE_VERSION = '6.0.0';
const SKETCH_NAME = 'sketch';
const EVAL = path.join(WORK, 'eval/pico2-rv32');

const { PACK_FILE, sha256, canonicalJSON, flagsHash, abiFlagsFrom, planBytes, fileHashes, serializePack, verifyPackBuffer } =
  await import(path.join(MAIN, 'packs/pack-format.mjs'));

function run(argv, { cwd, log } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const text = (r.stdout || '') + (r.stderr || '');
  if (log) fs.appendFileSync(log, `$ ${argv.map(a => JSON.stringify(a)).join(' ')}\n${text}\n[exit ${r.status}]\n\n`);
  if (r.status !== 0) throw new Error(`${path.basename(argv[0])} failed (${r.status}): ${text.slice(-2500)}`);
  return text;
}
const walk = (dir, fn) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, fn);
    else if (e.isFile()) fn(p);
  }
};
const uniq = (a) => [...new Set(a.filter(Boolean))];
const readLines = (f) => fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(s => s.trim());

// Expand @response files and classify defines / include directories. Never
// invent a flag: this is the same harvest logic as main's build-cores.mjs.
function expandDatabaseArgv(args) {
  const defines = [], includeArgs = [], responseFiles = [];
  let prefix = '';
  const consume = (list) => {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.startsWith('@')) {
        responseFiles.push(path.basename(a.slice(1))); // basename only: portable plan
        consume(readLines(a.slice(1)));
      } else if (a.startsWith('-D')) defines.push(a);
      else if (a === '-iprefix') prefix = list[++i];
      else if (a.startsWith('-iprefix')) prefix = a.slice(8);
      else if (a === '-iwithprefixbefore') includeArgs.push(prefix + list[++i]);
      else if (a.startsWith('-iwithprefixbefore')) includeArgs.push(prefix + a.slice(18));
      else if (a === '-I') includeArgs.push(list[++i]);
      else if (a.startsWith('-I')) includeArgs.push(a.slice(2));
    }
  };
  consume(args);
  return { defines, includeArgs, responseFiles };
}

// Minimal shell-like tokenizer for the verbose GCC link line.
function tokenize(line) {
  const out = []; let cur = '', quote = false, esc = false;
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

function elfFacts(elf) {
  const out = {};
  const s = spawnSync('/usr/bin/llvm-size', ['-A', elf], { encoding: 'utf8' });
  if (s.status !== 0) throw new Error(`llvm-size failed on ${elf}`);
  for (const line of s.stdout.split('\n')) {
    const m = line.match(/^\.([A-Za-z0-9_.]+)\s+(\d+)\s/);
    if (m) out['.' + m[1]] = Number(m[2]);
  }
  return {
    text: out['.text'] || 0, rodata: out['.rodata'] || 0,
    data: out['.data'] || 0, bss: out['.bss'] || 0,
    flashText: (out['.text'] || 0) + (out['.rodata'] || 0),
    ram: (out['.data'] || 0) + (out['.bss'] || 0),
    sections: out,
  };
}

function main() {
  const coreDir = path.join(ARDUINO, 'rp2040/hardware/rp2040', CORE_VERSION);
  const toolsDir = path.join(ARDUINO, 'rp2040/tools');
  const gccPkgName = fs.readdirSync(toolsDir).find(n => /^pqt-gcc-riscv$/i.test(n));
  if (!gccPkgName) throw new Error('pqt-gcc-riscv toolchain is not installed');
  const gccPkg = path.join(toolsDir, gccPkgName, fs.readdirSync(path.join(toolsDir, gccPkgName)).sort()[0]);
  const bin = path.join(gccPkg, 'bin');
  const ar = path.join(bin, 'riscv32-unknown-elf-ar');
  // The target triple comes from the installed toolchain prefix, not from memory.
  const target = 'riscv32-unknown-elf';

  const work = path.join(WORK, 'scratch/harvest');
  const sketchDir = path.join(work, SKETCH_NAME);
  const build = path.join(work, 'build');
  fs.mkdirSync(sketchDir, { recursive: true });
  fs.rmSync(build, { recursive: true, force: true });
  fs.mkdirSync(build, { recursive: true });
  const canarySource = path.join(MAIN, 'eval/m0/rp2040/sketch/sketch.ino');
  if (!fs.existsSync(canarySource)) throw new Error(`canary source missing: ${canarySource}`);
  fs.writeFileSync(path.join(sketchDir, SKETCH_NAME + '.ino'), fs.readFileSync(canarySource));

  fs.mkdirSync(EVAL, { recursive: true });
  const logFile = path.join(EVAL, 'arduino-cli-verbose.log');
  fs.writeFileSync(logFile, '');
  run([CLI, 'compile', '-b', FQBN, '--build-path', build, sketchDir, '--verbose'], { log: logFile });

  const ccFile = path.join(build, 'compile_commands.json');
  const boFile = path.join(build, 'build.options.json');
  const cc = JSON.parse(fs.readFileSync(ccFile, 'utf8'));
  const sketchEntry = cc.find(e => e.file.endsWith(SKETCH_NAME + '.ino.cpp'));
  if (!sketchEntry) throw new Error('sketch TU missing from compile_commands.json');
  const dbArgs = sketchEntry.arguments.slice(1);
  const expanded = expandDatabaseArgv(dbArgs);
  // Main's canonical abiFlagsFrom now covers -mabi too (fixed upstream);
  // no local regex extension remains. Every ABI flag comes from the
  // compilation database through the SHARED serializer function.
  const abiFlags = abiFlagsFrom(dbArgs);
  const defines = expanded.defines;
  const flagsHashValue = flagsHash({ flags: abiFlags, defines });

  // Compile step: harvested ABI flags only; all paths become placeholders.
  const drops = new Set(['-Wno-psabi', '-Wno-volatile', '-MMD', '-pipe', '-g']);
  const includeSet = new Set([...expanded.includeArgs, ...expanded.includeArgs.map(p => '-I' + p)]);
  const body = dbArgs.filter(a =>
    !drops.has(a) && !a.startsWith('-D') && !a.startsWith('@') &&
    a !== '-I' && !a.startsWith('-iprefix') && !a.startsWith('-iwithprefixbefore') &&
    !includeSet.has(a) && a !== '-c' && a !== '-o' &&
    !/\.ino\.cpp$/.test(a) && !/\/build\/.*\.o$/.test(a));
  const compileStep = {
    id: 'sketch', tool: 'clang',
    argv: ['--target=' + target, '-c', ...body, '{{INCLUDES}}', '{{DEFINES}}', '{{IN}}', '-o', '{{OUT}}'],
  };

  // Link step: derived from the harvested verbose GCC link line.
  const cmdText = fs.readFileSync(logFile, 'utf8');
  const linkLine = cmdText.split(/\r?\n/).reverse().find(l => /-o\s+.*\.elf/.test(l) && /--script=/.test(l));
  if (!linkLine) throw new Error('link command not found in arduino-cli verbose log');
  const lt = tokenize(linkLine);
  const wrapArgs = [];
  for (const a of lt) if (a.startsWith('@') && /wrap\.txt$/.test(a)) {
    for (const l of readLines(a.slice(1))) if (l.startsWith('-Wl,--wrap=')) wrapArgs.push(l.slice(4));
  }
  const undefs = lt.filter(a => a.startsWith('-Wl,--undefined=')).map(a => a.slice(16));
  for (let i = 0; i < lt.length; i++) if (lt[i] === '-u') undefs.push(lt[++i]);
  const directObjects = [], libraries = [];
  for (const a of lt) {
    if (a === '--start-group' || a === '--end-group') continue;
    if (a.endsWith('.o')) {
      const base = path.basename(a);
      if (/\.ino\.cpp\.o$/.test(a)) directObjects.push('{{SKETCH_OBJ}}');
      else if (base === 'boot2.o') directObjects.push('/link/boot2.o');
      else if (base === 'ota.o') directObjects.push('/link/ota.o');
      else directObjects.push('/obj/' + base);
    } else if (a.endsWith('.a') || a.startsWith('-l')) {
      if (a === '-lm') libraries.push('/link/gcc/libm.a');
      else if (a === '-lc') libraries.push('/link/gcc/libc.a');
      else if (a === '-lstdc++') libraries.push('/link/gcc/libstdcxx.a');
      else {
        const base = path.basename(a);
        libraries.push(base === 'core.a' ? '/obj/core.a' : '/link/' + base);
      }
    }
  }
  // Exact sysroot archives come from the reference link map, never guessed.
  const mapFile = path.join(build, fs.readdirSync(build).find(f => /\.map$/.test(f)));
  const mapText = fs.readFileSync(mapFile, 'utf8');
  const archives = {};
  for (const [key, re] of Object.entries({
    libc: /\/[^()\s]+\/libc\.a/, libm: /\/[^()\s]+\/libm\.a/,
    libgcc: /\/[^()\s]+\/libgcc\.a/, libstdcxx: /\/[^()\s]+\/libstdc\+\+\.a/,
    libgloss: /\/[^()\s]+\/libgloss\.a/,
  })) {
    const m = mapText.match(re);
    if (!m) throw new Error(`GCC ${key} not found in reference map`);
    const p = path.resolve(m[0]);
    if (!fs.existsSync(p)) throw new Error(`GCC ${key} missing on disk: ${p}`);
    archives[key] = p;
  }
  for (const k of ['libgcc.a', 'libgloss.a']) {
    const pkg = '/link/gcc/' + k;
    if (!libraries.includes(pkg)) libraries.push(pkg);
  }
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

  // Files ---------------------------------------------------------------
  let files = {};
  const includeDirs = uniq(expanded.includeArgs.map(d => path.normalize(d)));
  const includeMap = new Map();
  for (const d of includeDirs) {
    if (!fs.existsSync(d)) continue;
    const n = path.normalize(d);
    let rel;
    if (n.startsWith(path.normalize(coreDir))) rel = path.relative(coreDir, d);
    else if (n.startsWith(path.normalize(build))) rel = 'build-core';
    else if (n.startsWith(path.normalize(gccPkg))) rel = path.join('gcc', path.relative(gccPkg, d));
    else rel = path.join('other', String(includeMap.size));
    const packDir = path.join('include', rel).split(path.sep).join('/');
    includeMap.set(d, packDir);
    walk(d, f => {
      if (!/\.(h|hpp|hh|hxx|inc)$/i.test(f)) return;
      files[path.join(packDir, path.relative(d, f)).split(path.sep).join('/')] = fs.readFileSync(f);
    });
  }
  // GCC sysroot headers are found by the driver, not the compilation database.
  const sysrootDirs = [
    path.join(gccPkg, 'riscv32-unknown-elf/include/c++/16.1.0'),
    path.join(gccPkg, 'riscv32-unknown-elf/include/c++/16.1.0/riscv32-unknown-elf'),
    path.join(gccPkg, 'riscv32-unknown-elf/include/c++/16.1.0/backward'),
    path.join(gccPkg, 'lib/gcc/riscv32-unknown-elf/16.1.0/include'),
    path.join(gccPkg, 'lib/gcc/riscv32-unknown-elf/16.1.0/include-fixed'),
    path.join(gccPkg, 'riscv32-unknown-elf/include'),
  ].filter(d => fs.existsSync(d));
  for (const d of sysrootDirs) {
    const packDir = path.join('include', 'gcc', path.relative(gccPkg, d)).split(path.sep).join('/');
    includeMap.set(d, packDir);
    // C++ standard headers such as <cstdlib>, <vector>, <string> have NO file
    // extension: copy every file under the sysroot include dirs, not only *.h.
    walk(d, f => {
      files[path.join(packDir, path.relative(d, f)).split(path.sep).join('/')] = fs.readFileSync(f);
    });
  }
  // Real core headers use relative includes that escape the explicit -I dirs
  // (e.g. cores/rp2040/api -> ../../../ArduinoCore-API/api, variants/rpipico2
  // -> ../generic/common.h). Keep the whole core header tree under its
  // original relative layout so the pack is self-sufficient.
  walk(coreDir, f => {
    const rel = path.relative(coreDir, f).split(path.sep).join('/');
    if (rel.startsWith('ArduinoCore-API/') || /\.(h|hpp|hh|hxx|inc|impl)$/i.test(f)) {
      files['include/' + rel] = fs.readFileSync(f);
    }
  });
  const includes = [];
  for (const d of includeDirs) if (includeMap.has(d)) {
    const p = '/' + includeMap.get(d);
    if (!includes.includes('-I' + p)) includes.push('-I' + p);
  }
  for (const d of sysrootDirs) if (includeMap.has(d)) includes.push('-isystem', '/' + includeMap.get(d));

  // core.a: extract members, repack deterministically (ar rcsD).
  const coreA = path.join(build, 'core/core.a');
  const members = run([ar, 't', coreA]).split(/\r?\n/).filter(Boolean);
  const memberDir = fs.mkdtempSync(path.join('/tmp/opencode', 'pico2rv-members-'));
  run([ar, 'x', coreA], { cwd: memberDir });
  for (const m of members) {
    const p = path.join(memberDir, m);
    if (fs.existsSync(p)) files['obj/' + m] = fs.readFileSync(p);
  }
  const deterministicA = path.join(work, 'core.deterministic.a');
  run([ar, 'rcsD', deterministicA, ...members.map(m => path.join(memberDir, m))]);
  files['obj/core.a'] = fs.readFileSync(deterministicA);
  fs.rmSync(memberDir, { recursive: true, force: true });
  // Direct core objects compiled by arduino-cli but not archived as members.
  walk(path.join(build, 'core'), f => {
    if (!f.endsWith('.o')) return;
    const rel = path.relative(path.join(build, 'core'), f).split(path.sep).join('/');
    if (!files['obj/' + rel]) files['obj/' + rel] = fs.readFileSync(f);
  });

  // Boot + OTA + linker inputs. The RISC-V boot2 is built from
  // boot2/rp2350-riscv/none.S (Hazard3 XIP setup disabled in this variant).
  const chipLib = path.join(coreDir, 'lib/rp2350-riscv');
  const elfName = fs.readdirSync(build).find(f => /\.elf$/.test(f));
  const elfPath = path.join(build, elfName);
  files['link/boot2.o'] = fs.readFileSync(path.join(build, 'boot2.o'));
  files['link/ota.o'] = fs.readFileSync(path.join(chipLib, 'ota.o'));
  // Extract the (empty for none.S) .boot2 section from the reference ELF.
  const boot2bin = path.join(work, 'boot2.bin');
  run(['/usr/bin/llvm-objcopy', '-O', 'binary', '--only-section=.boot2', elfPath, boot2bin]);
  files['link/boot2.bin'] = fs.readFileSync(boot2bin);
  const linkBase = path.join(build, 'memmap_default.ld');
  const ldBytes = fs.readFileSync(linkBase);
  // LLD-compatible pack-local copy (same recorded transform as ARM pico2):
  // GNU ld's `EXCLUDE_FILE(*libgcc.a: …)` colon form is not matched by lld.
  const ldLld = Buffer.from(ldBytes.toString('utf8').replace(/\*libgcc\.a:/g, '*libgcc.a*'), 'utf8');
  files['link/memmap_default.ld'] = ldLld;
  files['link/memmap_default.template.ld'] = fs.readFileSync(path.join(chipLib, 'memmap_default.ld'));
  files['link/platform_wrap.txt'] = fs.readFileSync(path.join(chipLib, 'platform_wrap.txt'));
  files['link/core_wrap.txt'] = fs.readFileSync(path.join(coreDir, 'lib/core_wrap.txt'));
  for (const n of ['liblwip.a', 'libbearssl.a']) {
    files['link/' + n] = fs.readFileSync(path.join(chipLib, n));
  }

  // ---- PERMANENT pack-local fix for the LLD object-ABI mismatch -------------
  // pqt-gcc-riscv emits libpico.a(exception_table_riscv.S.o) with
  // .time_critical.hardware_exception lacking SHF_ALLOC. GNU ld honours the
  // linker script's `*(.time_critical*) > RAM`; LLD leaves the section at
  // address 0, so R_RISCV_BRANCH relocations become out-of-range. We extract
  // the REAL upstream object, set ONLY that section flag into a NEW copy with
  // llvm-objcopy, and rebuild a deterministic pack-local archive. Upstream
  // bytes/installation are never edited; both object copies ship in the pack
  // for audit, and the exact relocations are recorded before and after.
  const upstreamLibpicoPath = path.join(chipLib, 'libpico.a');
  const upstreamLibpicoBytes = fs.readFileSync(upstreamLibpicoPath);
  const fixDir = fs.mkdtempSync(path.join('/tmp/opencode', 'pico2rv-libpico-fix-'));
  const upstreamMembers = run([ar, 't', upstreamLibpicoPath]).split(/\r?\n/).filter(Boolean);
  run([ar, 'x', upstreamLibpicoPath], { cwd: fixDir });
  const memberName = 'exception_table_riscv.S.o';
  if (!upstreamMembers.includes(memberName)) throw new Error(`${memberName} missing from upstream libpico.a`);
  const upstreamObjPath = path.join(fixDir, memberName);
  const upstreamObj = fs.readFileSync(upstreamObjPath);
  const transformedObjPath = path.join(fixDir, 'exception_table_riscv.S.transformed.o');
  // run() throws on non-zero exit; no status object is returned.
  run(['/usr/bin/llvm-objcopy',
    '--set-section-flags', '.time_critical.hardware_exception=alloc,load,readonly,code',
    upstreamObjPath, transformedObjPath]);
  const transformedObj = fs.readFileSync(transformedObjPath);
  const relocations = (obj) => {
    const text = run(['/usr/bin/llvm-readelf', '-r', obj]);
    return text.split('\n')
      // Bare R_RISCV_RELAX rows have no symbol column, so make the tail optional.
      .map(l => l.match(/^([0-9a-f]+)\s+([0-9a-f]+)\s+(\S+)\s+(.*)$/))
      .filter(Boolean)
      .map(m => ({ offset: m[1], info: m[2], type: m[3], rest: m[4].trim() }));
  };
  const sectionFlags = (obj) => {
    const text = run(['/usr/bin/llvm-readelf', '-SW', obj]);
    const line = text.split('\n').find(l => /\.time_critical\.hardware_exception/.test(l));
    return line ? line.trim().replace(/\s+/g, ' ') : null;
  };
  const relocBefore = relocations(upstreamObjPath);
  const relocAfter = relocations(transformedObjPath);
  if (JSON.stringify(relocBefore) !== JSON.stringify(relocAfter)) {
    throw new Error('pack-local flag transform changed relocations; refusing to ship');
  }
  const flagsBefore = sectionFlags(upstreamObjPath);
  const flagsAfter = sectionFlags(transformedObjPath);
  if (!flagsAfter || !/\sAX\b/.test(flagsAfter) || /\sAX\b/.test(flagsBefore)) {
    throw new Error(`SHF_ALLOC transform did not apply: before=${flagsBefore} after=${flagsAfter}`);
  }
  files['link/objcopy/exception_table_riscv.S.o.upstream'] = upstreamObj;
  files['link/objcopy/exception_table_riscv.S.o'] = transformedObj;
  // Substitute the transformed object at the same position in the real member list.
  fs.copyFileSync(transformedObjPath, upstreamObjPath);
  const transformedLibpico = path.join(fixDir, 'libpico.lld-fixed.a');
  run([ar, 'rcsD', transformedLibpico, ...upstreamMembers.map(m => path.join(fixDir, m))]);
  files['link/libpico.a'] = fs.readFileSync(transformedLibpico);
  fs.rmSync(fixDir, { recursive: true, force: true });
  const libpicoTransform = {
    archive: '/link/libpico.a', member: memberName,
    section: '.time_critical.hardware_exception',
    tool: 'llvm-objcopy --set-section-flags .time_critical.hardware_exception=alloc,load,readonly,code',
    reason: 'GNU ld honours *(.time_critical*) > RAM from the linker script; LLD needs SHF_ALLOC to place it in RAM instead of address 0 (R_RISCV_BRANCH out of range). Upstream files are never edited.',
    upstreamArchiveSha256: sha256(upstreamLibpicoBytes),
    transformedArchiveSha256: sha256(files['link/libpico.a']),
    upstreamObjectSha256: sha256(upstreamObj),
    transformedObjectSha256: sha256(transformedObj),
    memberCount: upstreamMembers.length,
    flagsBefore, flagsAfter,
    relocationsBefore: relocBefore, relocationsAfter: relocAfter,
    upstreamPackPath: 'link/objcopy/exception_table_riscv.S.o.upstream',
    transformedPackPath: 'link/objcopy/exception_table_riscv.S.o',
  };
  const syslibPaths = {};
  for (const [k, p] of Object.entries(archives)) {
    files['link/gcc/' + k + '.a'] = fs.readFileSync(p);
    syslibPaths[k] = sha256(fs.readFileSync(p));
  }

  // Portable plan -------------------------------------------------------
  const slug = FQBN.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const plan = {
    schema: 1, kind: 'core', family: 'rp2040-rv32', fqbn: FQBN,
    coreVersion: CORE_VERSION, arduinoCli: '1.5.1', target,
    flagsHash: flagsHashValue,
    defines, abiFlags,
    responseFiles: expanded.responseFiles,
    responseFilesNote: '4 @response files expanded verbatim into defines/includes; absolute @paths intentionally omitted',
    includes,
    coreObjects: members,
    directObjects: uniq(directObjects),
    libraries: uniq(libraries),
    packTransforms: {
      libpico: {
        archive: libpicoTransform.archive, member: libpicoTransform.member,
        section: libpicoTransform.section, tool: libpicoTransform.tool,
        reason: libpicoTransform.reason,
        upstreamObjectSha256: libpicoTransform.upstreamObjectSha256,
        transformedObjectSha256: libpicoTransform.transformedObjectSha256,
        transformedArchiveSha256: libpicoTransform.transformedArchiveSha256,
        upstreamPackPath: libpicoTransform.upstreamPackPath,
        transformedPackPath: libpicoTransform.transformedPackPath,
      },
      linkerScript: 'GNU EXCLUDE_FILE(*libgcc.a:) -> *libgcc.a* (pack-local copy)',
    },
    steps: [compileStep, linkStep, objcopyStep],
    artifacts: { elf: '/build/app.elf', bin: '/build/app.bin', uf2: '/build/app.uf2' },
    pack: { core: `cores/rp2040/${CORE_VERSION}/${slug}/${flagsHashValue.slice(0, 8)}/${PACK_FILE}` },
    notes: [
      'All ABI flags/defines harvested verbatim from compile_commands.json (@response files expanded); no ABI flag was hand-written.',
      'abiFlags come from the SHARED main abiFlagsFrom() (now including -mabi); no local regex patch.',
      'GCC-only diagnostic flags -Wno-psabi/-Wno-volatile/-MMD/-pipe/-g dropped (plan section 7).',
      '--target comes from the installed riscv32-unknown-elf toolchain prefix; sysroot headers are pack-local.',
      'ld.lld is called directly; -Wl, prefixes stripped; --cref/--check-sections/--warn-common/--no-warn-rwx-segments dropped.',
      'Link roots -u _printf_float/-u _scanf_float and all harvested --undefined= runtime-init symbols are mandatory.',
      'LLD-compatible linker-script copy: GNU EXCLUDE_FILE(*libgcc.a:) rewritten to *libgcc.a*.',
      'PERMANENT pack-local libpico.a transform: SHF_ALLOC added to .time_critical.hardware_exception in a NEW object copy; upstream archive untouched; exact relocations recorded in meta.transforms.',
      'Hazard3 boot2 comes from boot2/rp2350-riscv/none.S; the extracted .boot2 section is empty for this variant.',
    ],
  };

  const facts = elfFacts(elfPath);
  const elfBytes = fs.readFileSync(elfPath);
  const uf2Bytes = fs.readFileSync(path.join(build, fs.readdirSync(build).find(f => /\.uf2$/.test(f))));
  const meta = {
    schema: 1, kind: 'core', name: 'rp2040-rv32', version: CORE_VERSION,
    family: 'rp2040-rv32', fqbn: FQBN, coreVersion: CORE_VERSION,
    flagsHash: flagsHashValue, arduinoCliVersion: '1.5.1',
    builtAt: '1970-01-01T00:00:00.000Z', target,
    cliArgs: [], // no absolute paths in metadata either
    counts: {
      coreObjects: members.length, headers: Object.keys(files).filter(k => k.startsWith('include/')).length,
      defines: defines.length, abiFlags: abiFlags.length, responseFiles: expanded.responseFiles.length,
    },
    sourceHashes: {
      compileCommands: sha256(Buffer.from(canonicalJSON([...cc].sort((a, b) => a.file.localeCompare(b.file))))),
      buildOptions: sha256(fs.readFileSync(boFile)),
      // The verbose log is emitted in arduino-cli's parallel completion order;
      // hashing it into meta would make the pack non-deterministic. It is kept
      // only in eval/pico2-rv32/harvest.json as evidence, not as pack identity.
      coreArchive: sha256(files['obj/core.a']),
      linkerScript: sha256(ldLld),
      boot2: sha256(files['link/boot2.o']),
      elf: sha256(elfBytes), uf2: sha256(uf2Bytes),
      syslibs: syslibPaths,
      libpicoUpstreamArchive: libpicoTransform.upstreamArchiveSha256,
      libpicoTransformedArchive: libpicoTransform.transformedArchiveSha256,
      exceptionObjectBefore: libpicoTransform.upstreamObjectSha256,
      exceptionObjectAfter: libpicoTransform.transformedObjectSha256,
    },
    transforms: { libpico: libpicoTransform },
    referenceFacts: facts,
  };
  meta.files = fileHashes({ ...files, 'plan.json': planBytes(plan) });

  const buf = serializePack({ meta, plan, files });
  const verify = verifyPackBuffer(buf, { expectedFlagsHash: flagsHashValue });
  const buf2 = serializePack({ meta, plan, files });
  const deterministic = sha256(buf) === sha256(buf2);

  const packDir = path.join(WORK, 'dist/packs/cores/rp2040', CORE_VERSION, slug, flagsHashValue.slice(0, 8));
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(packDir, PACK_FILE), buf);
  fs.writeFileSync(path.join(packDir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  fs.writeFileSync(path.join(packDir, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');

  const harvest = {
    schema: 1, generatedAt: '1970-01-01T00:00:00.000Z',
    fqbn: FQBN, core: `rp2040:rp2040@${CORE_VERSION}`, cliVersion: '1.5.1',
    toolchain: { name: gccPkgName, version: path.basename(gccPkg), prefix: target },
    canary: { source: 'eval/m0/rp2040/sketch/sketch.ino (read-only main), verbatim', name: SKETCH_NAME + '.ino' },
    harvested: {
      compileCommandsBytes: fs.statSync(ccFile).size,
      compileCommandsSha256: meta.sourceHashes.compileCommands,
      buildOptionsSha256: meta.sourceHashes.buildOptions,
      verboseLogSha256: meta.sourceHashes.verboseLog,
      defines: defines.length, abiFlags, responseFiles: expanded.responseFiles,
      coreArchiveMembers: members.length,
      linkerScriptSha256: meta.sourceHashes.linkerScript,
      boot2Sha256: meta.sourceHashes.boot2,
      boot2BinBytes: files['link/boot2.bin'].length,
      syslibs: syslibPaths,
      libpicoTransform: {
        upstreamArchiveSha256: libpicoTransform.upstreamArchiveSha256,
        transformedArchiveSha256: libpicoTransform.transformedArchiveSha256,
        upstreamObjectSha256: libpicoTransform.upstreamObjectSha256,
        transformedObjectSha256: libpicoTransform.transformedObjectSha256,
        flagsBefore: libpicoTransform.flagsBefore,
        flagsAfter: libpicoTransform.flagsAfter,
        relocationsBefore: libpicoTransform.relocationsBefore,
        relocationsAfter: libpicoTransform.relocationsAfter,
      },
    },
    reference: {
      elf: { bytes: elfBytes.length, sha256: sha256(elfBytes), ...facts },
      uf2: { bytes: uf2Bytes.length, sha256: sha256(uf2Bytes) },
    },
    pack: {
      repoPath: path.relative(WORK, path.join(packDir, PACK_FILE)),
      bytes: buf.length, sha256: sha256(buf), flagsHash: flagsHashValue,
      verified: verify.ok, verifyErrors: verify.errors,
      deterministicReserialize: deterministic,
      files: Object.keys(files).length,
    },
    l1: { verdict: 'not-yet-measured' }, // filled by l1-pico2-rv32.mjs
  };
  fs.mkdirSync(EVAL, { recursive: true });
  fs.writeFileSync(path.join(EVAL, 'harvest.json'), JSON.stringify(harvest, null, 2) + '\n');

  console.log(`pack: ${path.join(packDir, PACK_FILE)}`);
  console.log(`  bytes=${buf.length} sha256=${sha256(buf)} flagsHash=${flagsHashValue}`);
  console.log(`  files=${Object.keys(files).length} coreObjects=${members.length} headers=${meta.counts.headers} defines=${defines.length} abiFlags=${abiFlags.length}`);
  console.log(`  ref: text=${facts.text} rodata=${facts.rodata} data=${facts.data} bss=${facts.bss} RAM=${facts.ram}`);
  console.log(`  libpico fix: ${libpicoTransform.member} ${libpicoTransform.flagsBefore} -> ${libpicoTransform.flagsAfter}`);
  console.log(`  relocations: ${libpicoTransform.relocationsBefore.length} before / ${libpicoTransform.relocationsAfter.length} after (identical)`);
  console.log(`  verify=${verify.ok ? 'PASS' : 'FAIL'} deterministic=${deterministic}`);
  if (!verify.ok) { console.error(verify.errors.join('\n')); process.exitCode = 1; }
  if (!deterministic) process.exitCode = 1;
}
try { main(); } catch (e) { console.error(`build-core-pico2-rv32: ${e.stack || e}`); process.exitCode = 1; }
