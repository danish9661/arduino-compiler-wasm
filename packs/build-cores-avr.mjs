#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Build an immutable AVR core pack for arduino:avr:uno, from harvested inputs only.
// No upstream source edit, no hand-added ABI flag. All pack bytes are derived from
// pinned inputs + canonical metadata; no absolute local path or wall-clock time.
//
// This module is the SINGLE canonical serializer used by both the CLI and the
// family hook (packs/avr-family-hook.mjs imports buildPack directly).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  PACK_SCHEMA, sha256, planBytes, serializePack, fileHashes, verifyPackBuffer,
  flagsHash, abiFlagsFrom,
} from './pack-format.mjs';                         // canonical format, copied verbatim from main lane
import { transformIncludeTree, PINNED_PGMSPACE_SHA256 } from './avr-progmemo.mjs';
import { transformLinkerScript, PINNED_AVR5_SHA256 } from './avr-linker-script.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CLI = `${HOME_DIR}/bin/arduino-cli`;
const GCCH = `${HOME_DIR}/.arduino15/packages/arduino/tools/avr-gcc/7.3.0-atmel3.6.1-arduino7`;
const CORE = `${HOME_DIR}/.arduino15/packages/arduino/hardware/avr/1.8.8`;
const OBJCOPY = '/usr/bin/llvm-objcopy';
const AR = path.join(GCCH, 'bin/avr-ar');
const SKETCH_LOGICAL = 'eval/m0/avr/sketch';       // provenance: worktree-relative, not absolute
const SKETCH = path.join(ROOT, SKETCH_LOGICAL);
const WORK = path.join(ROOT, 'dist/.avr-pack-work');
// Pinned upstream linker-script shas, harvested per MCU architecture.
const SCRIPT_SHA = {
  avr5: '064840f4b889a33edc9f525681f83f078d07e514dd5a6089dcac9e9fd71ad954',
  avr6: 'd23fc3f99d99594d8ff774fab7a9d306431134478640960f1b7ae5d0e45a6145',
};

export function parseArgs(argv) {
  const o = { fqbn: 'arduino:avr:uno', out: path.join(ROOT, 'dist/packs') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--fqbn') o.fqbn = argv[++i];
    else if (argv[i] === '--out') o.out = argv[++i];
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return o;
}

/** Harvest board identity from boards.txt; no flags are guessed. */
export function boardProfile(fqbn) {
  const [vendor, arch, board, opt] = fqbn.split(':');
  if (vendor !== 'arduino' || arch !== 'avr') throw new Error(`not an arduino:avr FQBN: ${fqbn}`);
  const menu = opt?.startsWith('cpu=') ? opt.slice(4) : null;
  const props = {};
  for (const line of fs.readFileSync(path.join(CORE, 'boards.txt'), 'utf8').split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) props[line.slice(0, i)] = line.slice(i + 1);
  }
  const get = (name) => {
    const key = menu ? `${board}.menu.cpu.${menu}.${name}` : `${board}.${name}`;
    return props[key] ?? props[`${board}.${name}`] ?? null;
  };
  if (!get('build.mcu')) throw new Error(`[${fqbn}] boards.txt has no build.mcu; refusing to guess`);
  const boot = get('bootloader.file');
  if (!boot) throw new Error(`[${fqbn}] boards.txt has no bootloader.file; refusing to guess`);
  return {
    board, menu, mcu: get('build.mcu'), fCpu: get('build.f_cpu'),
    variant: get('build.variant'), boardDefine: get('build.board'),
    bootSource: path.join(CORE, 'bootloaders', boot),
    slug: fqbn.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, ''),
  };
}

/** Build, verify and publish one AVR core pack. Returns a JSON-safe summary. */
export function buildPack({ fqbn = 'arduino:avr:uno', out = path.join(ROOT, 'dist/packs') } = {}) {
  const SUPPORTED = ['arduino:avr:uno', 'arduino:avr:nano:cpu=atmega328old',
    'arduino:avr:mega:cpu=atmega2560', 'arduino:avr:leonardo'];
  if (!SUPPORTED.includes(fqbn)) throw new Error(`[${fqbn}] no harvest profile; supported: ${SUPPORTED.join(', ')}`);
  // Deterministic build time: SOURCE_DATE_EPOCH when set, else the Unix epoch.
  // Carried in meta.sourceDateEpoch so a differing environment is visible.
  const epoch = Number.parseInt(process.env.SOURCE_DATE_EPOCH ?? '0', 10);
  if (!Number.isFinite(epoch)) throw new Error('SOURCE_DATE_EPOCH must be an integer');

  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(WORK, { recursive: true });

  // ---- 1. Harvest exact argv via a normal reference compile -----------------
  const refDir = path.join(WORK, 'ref');
  fs.mkdirSync(refDir, { recursive: true });
  execFileSync(CLI, ['compile', '-b', fqbn, SKETCH, '--build-path', refDir], { stdio: 'pipe' });
  const db = JSON.parse(fs.readFileSync(path.join(refDir, 'compile_commands.json'), 'utf8'));

  function harvest(lang) {
    const e = db.find((x) => {
      const c = x.arguments[0];
      return lang === 'cpp' ? c.endsWith('g++') : lang === 'S' ? x.file.endsWith('.S') : c.endsWith('gcc');
    });
    if (!e) throw new Error(`no ${lang} entry in compile_commands.json`);
    const a = e.arguments, src = e.file, i = a.indexOf(src);
    const flags = a.slice(1, i);
    const m = flags.findIndex((t) => t.startsWith('-mmcu='));
    return { compiler: a[0], prefix: flags.slice(0, m), all: flags };
  }
  const cpp = harvest('cpp'), cc = harvest('c'), asm = harvest('S');
  const DROP = new Set(['-flto', '-fno-fat-lto-objects', '-fuse-linker-plugin', '-fpermissive',
    '-mrelax', '-mcall-prologues', '-fintegrated-as']);
  const strip = (xs) => xs.filter((x) => !DROP.has(x) && !x.startsWith('--param='));
  const props = {
    'compiler.c.flags': strip(cc.prefix).join(' '),
    'compiler.cpp.flags': strip(cpp.prefix).join(' '),
    'compiler.S.flags': strip(asm.prefix).join(' '),
  };
  let elfFlags = '';
  for (const line of fs.readFileSync(path.join(CORE, 'platform.txt'), 'utf8').split('\n')) {
    if (line.startsWith('compiler.c.elf.flags='))
      elfFlags = line.split('=', 2)[1].trim().replace('{compiler.warning_flags}', cc.prefix.includes('-w') ? '-w' : '');
  }
  props['compiler.c.elf.flags'] = elfFlags.split(/\s+/).filter((x) => !['-flto', '-fuse-linker-plugin'].includes(x)).join(' ');
  const defines = cpp.all.filter((x) => x.startsWith('-D'));

  // Board/linker identity is harvested from boards.txt + the pinned device spec.
  const profile = boardProfile(fqbn);
  const harvestedMcu = cpp.all.find((x) => x.startsWith('-mmcu='))?.slice('-mmcu='.length);
  if (harvestedMcu !== profile.mcu)
    throw new Error(`[${fqbn}] boards.txt mcu ${profile.mcu} != compile_commands mcu ${harvestedMcu}`);
  const gcc = path.join(GCCH, 'bin/avr-gcc');
  const probeC = path.join(WORK, 'probe.c');
  fs.writeFileSync(probeC, 'int main(void){return 0;}\n');
  // Ask avr-gcc which default linker script the MCU selects (no guessed flags).
  const vr = spawnSync(gcc, ['-mmcu=' + profile.mcu, '-Wl,--verbose', '-nostdlib', probeC,
    '-o', path.join(WORK, 'probe.elf')], { encoding: 'utf8' });
  const vtext = (vr.stdout || '') + (vr.stderr || '');
  const sm = vtext.match(/opened script file [^\n]*\/((avr\d+)\.xn)/);
  if (!sm) throw new Error(`[${fqbn}] cannot determine linker script from avr-gcc -Wl,--verbose`);
  const scriptName = sm[1], avrArch = sm[2];
  const spec = fs.readFileSync(path.join(GCCH, 'lib/gcc/avr/7.3.0/device-specs/specs-' + profile.mcu), 'utf8');
  const dsm = spec.match(/\*link_data_start:\s*\*\/\s*\n\s*[^\n]*?-Tdata\s+(0x[0-9a-fA-F]+)/);
  const dataStart = dsm ? dsm[1] : (avrArch === 'avr6' ? '0x800200' : '0x800100');
  const variantDir = cpp.all.find((x) => x.includes('/variants/'))?.match(/\/variants\/([^/]+)/)?.[1];
  if (!variantDir) throw new Error(`[${fqbn}] no harvested variant include dir`);

  // Absolute machine paths are deliberately absent from the pack: this is the
  // logical invocation, with the build directory replaced by a placeholder.
  const cliArgs = ['compile', '-b', fqbn, SKETCH_LOGICAL, '--build-path', '<build>',
    ...Object.entries(props).flatMap(([k, v]) => [`--build-property`, `${k}=${v}`])];

  const clangArgv = [
    '-target', 'avr', '-mmcu=' + profile.mcu,
    ...strip(cpp.prefix).filter((x) => !x.startsWith('-MMD')).map((x) => x === '-Wno-error=narrowing' ? '-Wno-narrowing' : x),
    ...defines,
  ];
  const abiFlags = abiFlagsFrom(clangArgv);
  const fHash = flagsHash({ flags: abiFlags, defines });

  // ---- 2. -fno-lto GCC rebuild (flags only) ---------------------------------
  const nolto = path.join(WORK, 'nolto');
  fs.mkdirSync(nolto, { recursive: true });
  execFileSync(CLI, ['compile', '-b', fqbn, SKETCH, '--build-path', nolto,
    ...Object.entries(props).flatMap(([k, v]) => [`--build-property`, `${k}=${v}`])], { stdio: 'pipe' });
  const coreA = path.join(nolto, 'core/core.a');
  if (!fs.existsSync(coreA)) throw new Error('no -fno-lto core.a produced');

  // ---- 3. Transformed header/script copies (pack-local, upstream untouched) -
  const headerManifest = transformIncludeTree({
    srcDir: path.join(GCCH, 'avr/include'), outDir: path.join(WORK, 'include-system'),
    rel: 'avr/pgmspace.h', expectSha256: PINNED_PGMSPACE_SHA256,
  });
  const scriptManifest = transformLinkerScript({
    srcDir: path.join(GCCH, 'avr/lib/ldscripts'), outDir: path.join(WORK, 'link'),
    rel: scriptName, expectSha256: SCRIPT_SHA[avrArch],
  });

  // ---- 4. Collect files, stripping debug from objects (plan §5.4) -----------
  const files = {};
  function addFile(packPath, diskPath) { files[packPath] = fs.readFileSync(diskPath); }
  function collectTree(dir, packPrefix, skip = () => false) {
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.isFile() && !skip(path.relative(dir, full)))
          addFile(packPrefix + '/' + path.relative(dir, full).replaceAll(path.sep, '/'), full);
      }
    };
    walk(dir);
  }
  collectTree(path.join(CORE, 'cores/arduino'), 'include/core');
  const variantPins = path.join(CORE, 'variants', variantDir, 'pins_arduino.h');
  addFile('include/variant/pins_arduino.h', variantPins);
  // Some variants (nano/eightanaloginputs) forward-include ../standard/pins_arduino.h.
  // Ship that extra header at the relative path the real header expects.
  if (fs.readFileSync(variantPins, 'utf8').includes('../standard/pins_arduino.h'))
    addFile('include/standard/pins_arduino.h', path.join(CORE, 'variants/standard/pins_arduino.h'));
  collectTree(path.join(GCCH, 'avr/include'), 'include/system', (rel) => rel === 'avr/pgmspace.h');
  collectTree(path.join(WORK, 'include-system'), 'include/system');   // transformed pgmspace.h

  const coreObj = path.join(WORK, 'coreobj');
  fs.mkdirSync(coreObj, { recursive: true });
  execFileSync(AR, ['x', coreA], { cwd: coreObj });
  const members = fs.readdirSync(coreObj).filter((f) => f.endsWith('.o')).sort();
  if (members.length < 20) throw new Error(`expected >=20 core objects, found ${members.length}`);
  for (const f of members) {
    const raw = fs.readFileSync(path.join(coreObj, f));
    if (raw.includes('.gnu.lto_')) throw new Error(`core object ${f} is GCC LTO IR, not plain objects — refusing to pack`);
    execFileSync(OBJCOPY, ['--strip-debug', f], { cwd: coreObj });
  }
  // 'D' = deterministic archive: no member mtimes/uids.
  execFileSync(AR, ['rcsD', path.join(WORK, 'core-stripped.a'), ...members], { cwd: coreObj });
  addFile('obj/core.a', path.join(WORK, 'core-stripped.a'));

  const libSrc = [
    ['libgcc.a', path.join(GCCH, 'lib/gcc/avr/7.3.0', avrArch, 'libgcc.a')],
    ['libc.a', path.join(GCCH, 'avr/lib', avrArch, 'libc.a')],
    ['libm.a', path.join(GCCH, 'avr/lib', avrArch, 'libm.a')],
    [`lib${profile.mcu}.a`, path.join(GCCH, 'avr/lib', avrArch, `lib${profile.mcu}.a`)],
    [`crt${profile.mcu}.o`, path.join(GCCH, 'avr/lib', avrArch, `crt${profile.mcu}.o`)],
  ];
  const libDir = path.join(WORK, 'libs');
  fs.mkdirSync(libDir, { recursive: true });
  for (const [name, src] of libSrc) {
    const dst = path.join(libDir, name);
    execFileSync(OBJCOPY, ['--strip-debug', src, dst]);
    addFile('link/' + name, dst);
  }
  addFile('link/' + scriptName, path.join(WORK, 'link', scriptName));
  addFile('link/' + path.basename(profile.bootSource), profile.bootSource);
  files['NOTICE'] = [
    `AVR core pack for arduino:avr@1.8.8 / ${fqbn}.`,
    'Core source: Arduino AVR Boards 1.8.8 (LGPL-2.1); built unmodified with GCC 7.3.0 (-fno-lto).',
    'System headers and archives: avr-gcc 7.3.0-atmel3.6.1-arduino7 / avr-libc (Apache-2.0 / LGPL with GCC Runtime Library Exception).',
    'Transforms (pack-local copies only, upstream untouched):',
    `  avr/pgmspace.h ${headerManifest.sha256.before} -> ${headerManifest.sha256.after}`,
    `  ${scriptName.padEnd(14)}${scriptManifest.sha256.before} -> ${scriptManifest.sha256.after}`,
    'No upstream source was edited; no ABI flag was hand-added. See docs/avr-pack.md.',
    '',
  ].join('\n');

  // ---- 5. plan.json / meta.json --------------------------------------------
  const plan = {
    schema: PACK_SCHEMA, kind: 'core', family: 'avr', fqbn,
    coreVersion: '1.8.8', arduinoCli: execFileSync(CLI, ['version'], { encoding: 'utf8' }).split('\n')[0],
    target: 'avr', mcu: profile.mcu, flagsHash: fHash,
    defines, abiFlags,
    includeDirs: ['include/core', 'include/variant', 'include/system'],
    artifacts: {
      core: 'obj/core.a', script: 'link/' + scriptName, crt: `link/crt${profile.mcu}.o`,
      libs: ['link/libm.a', 'link/libc.a', 'link/libgcc.a', `link/lib${profile.mcu}.a`],
      elf: '{{BUILD}}/app.elf', hex: '{{BUILD}}/app.hex',
    },
    steps: [
      { id: 'sketch', tool: 'clang', argv: ['-target', 'avr', '-mmcu=' + profile.mcu, '-c', '{{IN}}', '-o', '{{OUT}}', ...abiFlags, '{{DEFINES}}', '{{INCLUDES}}'] },
      { id: 'link', tool: 'ld.lld', argv: ['-T', '{{LINK_SCRIPT}}', '--gc-sections', '-Tdata', dataStart, '{{CRT}}', '{{OBJS}}', '{{CORE}}', '{{LIBS}}', '-o', '{{OUT}}'] },
      { id: 'objcopy', tool: 'llvm-objcopy', argv: ['-O', 'ihex', '{{IN}}', '{{OUT}}'] },
    ],
    notes: [
      'ld.lld >= 22 required (AVR R_AVR_7_PCREL range fix, llvm commit 5ae8567).',
      'All objects stripped of .debug_* (lld rejects R_AVR_DIFF16/32).',
      'include/system/avr/pgmspace.h is a transformed pack-local copy; no -D flags.',
      `link/${scriptName} is a transformed pack-local copy; upstream GNU script untouched.`,
    ],
  };
  const meta = {
    schema: PACK_SCHEMA, kind: 'core', name: 'arduino-avr-core', version: '1.8.8',
    family: 'avr', fqbn, coreVersion: '1.8.8', flagsHash: fHash,
    arduinoCliVersion: plan.arduinoCli,
    sourceDateEpoch: epoch,
    builtAt: new Date(epoch * 1000).toISOString(),   // fixed epoch by default, never wall-clock
    cliArgs,
    files: { ...fileHashes(files), 'plan.json': sha256(planBytes(plan)) },
  };

  // ---- 6. Serialize, verify, publish only on success -----------------------
  const buf = serializePack({ meta, plan, files });
  const result = verifyPackBuffer(buf, { expectedFlagsHash: fHash });
  if (!result.ok) {
    throw new Error('refusing to publish (pack verification failed): ' + result.errors.join('; '));
  }
  const packPath = path.join(path.resolve(out), 'cores/avr/1.8.8', profile.slug, fHash, 'pack.tar.br');
  fs.mkdirSync(path.dirname(packPath), { recursive: true });
  fs.writeFileSync(packPath, buf);
  return {
    packPath: path.relative(ROOT, packPath), bytes: buf.length, sha256: sha256(buf),
    flagsHash: fHash, files: result.stats.files, verified: result.ok,
    abiFlags, defines, sourceDateEpoch: epoch,
    transformed: { pgmspace: headerManifest.sha256, avr5: scriptManifest.sha256 },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(buildPack(parseArgs(process.argv.slice(2))), null, 2));
}
