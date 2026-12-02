#!/usr/bin/env node
// RP2040 (pico) BIG-FIRMWARE L1 seam: eight real libraries in one sketch,
// plus three transitive libraries the arduino-cli reference actually builds.
//
//   node packs/rp2040-biglibs.mjs
//
// Steps (all native, no browser/engine/L2):
//   1. two CLEAN arduino-cli reference builds with the determinism flags from
//      rp2040-deterministic.mjs (SOURCE_DATE_EPOCH=0, -ffile-prefix-map,
//      -frandom-seed) -> byte-identical ELF/BIN/UF2 recorded in biglibs.json;
//   2. build immutable library packs from VERBATIM installed headers and the
//      REAL GCC objects emitted by arduino-cli (no upstream source edits);
//   3. clang++ -c the arduino-cli-generated sketch TU using pack headers and
//      the UNMODIFIED pico core pack plan.json flags; ld.lld link with pack
//      objects/archives; picotool for UF2;
//   4. measure .text/.data/.bss/RAM, UF2 sha256, strong unresolved count,
//      L1 verdict (band from plan.md §9.3), and write eval/m0/rp2040/biglibs/biglibs.json.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  sha256, flagsHash, serializePack, fileHashes, planBytes,
  deserializePack, verifyPackBuffer, verifyPackFile,
} from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';
import { BOARDS, buildOnce, determinismFlags } from './rp2040-deterministic.mjs';

const WT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = '/home/danish1075/Pictures/wasm-compiler';
const CORE_SRC = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0';
const USER_LIBS = '/home/danish1075/Arduino/libraries';
const CORE_PACK = path.join(MAIN, 'dist/packs/cores/rp2040/6.0.0/rp2040-rp2040-rpipico/608479fd/pack.tar.br');
const CLI = '/home/danish1075/bin/arduino-cli';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const GCC = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866';
const READELF = path.join(GCC, 'bin/arm-none-eabi-readelf');
const SIZE = path.join(GCC, 'bin/arm-none-eabi-size');
const PICOTOOL = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-picotool/5.0.0-9576866/picotool';
const EV = path.join(WT, 'eval/m0/rp2040/biglibs');
const SKETCH = EV;
const REF = path.join(EV, 'build/reference');
const REF2 = path.join(EV, 'build/reference2');
const CAND = path.join(EV, 'build/candidate');
const PACKS = path.join(CAND, 'packs');
const GCC_PREFIX = 'include/gcc/5.0.0-9576866/';

// Eight DIRECT libraries; SdFat, SDFS and BusIO are pulled in as real
// transitive dependencies and get real packs too.
const SPECS = [
  { slug: 'wire',    core: 'Wire',    inc: 'src', direct: true },
  { slug: 'spi',     core: 'SPI',     inc: 'src', direct: true },
  { slug: 'servo',   core: 'Servo',   inc: 'src', direct: true },
  { slug: 'sd',      core: 'SD',      inc: 'src', direct: true },
  { slug: 'sdfat',   core: 'SdFat',   inc: 'src', direct: false },
  { slug: 'sdfs',    core: 'SDFS',    inc: 'src', direct: false },
  { slug: 'neopixel', user: 'Adafruit_NeoPixel',    inc: '.',   direct: true },
  { slug: 'stepper',  user: 'Stepper',              inc: 'src', direct: true },
  { slug: 'onewire',  user: 'OneWire',              inc: '.',   direct: true },
  { slug: 'gfx',      user: 'Adafruit_GFX_Library', inc: 'src', direct: true },
  { slug: 'busio',    user: 'Adafruit_BusIO',       inc: '.',   direct: false },
];

function run(argv, { label, allowFailure = false } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  if (r.status !== 0 && !allowFailure) {
    throw new Error(`${label || path.basename(argv[0])} failed (exit ${r.status}):\n${(r.stderr || r.stdout).slice(-4000)}`);
  }
  return r;
}
const sha = (p) => sha256(fs.readFileSync(p));
function walk(dir, suffix) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, suffix));
    else if (suffix.test(e.name)) out.push(p);
  }
  return out;
}
function props(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w.]*)\s*=\s*(.*)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}
function pct(a, b) { return b ? +(((a - b) / b) * 100).toFixed(4) : 0; }

function sections(elf) {
  const o = {};
  for (const line of run([SIZE, '-A', elf], { label: 'size -A' }).stdout.split(/\r?\n/)) {
    const m = line.match(/^\s*(\S+)\s+(\d+)\s+(\d+)/);
    if (m && !['section', 'size'].includes(m[1])) o[m[1]] = Number(m[2]);
  }
  return o;
}
function symbols(elf) {
  const strong = [], weak = [];
  for (const line of run([READELF, '--wide', '--syms', elf], { label: 'readelf --syms' }).stdout.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8 || !/^\d+:$/.test(f[0]) || f[0] === '0:' || f[6] !== 'UND') continue;
    (f[4] === 'GLOBAL' ? strong : weak).push(f[7]);
  }
  return { strong, weak };
}
function header(elf) {
  const h = run([READELF, '-h', elf], { label: 'readelf -h' }).stdout;
  const flags = (h.match(/Flags:\s+(0x[0-9a-f]+)/) || [])[1] || '0x0';
  return { arm: /Machine:\s+ARM/.test(h), class32: /Class:\s+ELF32/.test(h),
    softFloat: !!(parseInt(flags, 16) & 0x200) };
}
function unpack(packPath, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  const { files, meta, plan } = deserializePack(fs.readFileSync(packPath));
  for (const [rel, data] of Object.entries(files)) {
    if (rel.endsWith('/') || rel === 'meta.json' || rel === 'plan.json') continue;
    const out = path.join(dest, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
  return { meta, plan };
}
function packIncludes(argv, root) {
  return argv.map((a) => {
    if (a.startsWith('-I') && a.slice(2).startsWith('/')) return '-I' + path.join(root, a.slice(3));
    if (a.startsWith('/')) {
      const rel = a.slice(1);
      if (rel.startsWith(GCC_PREFIX)) return path.join(GCC, rel.slice(GCC_PREFIX.length));
      return path.join(root, rel);
    }
    return a;
  });
}
function fillCorePackGaps(coreDir) {
  const gaps = [];
  const api = path.join(CORE_SRC, 'ArduinoCore-API/api');
  const dst = path.join(coreDir, 'include/ArduinoCore-API/api');
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(api).filter(n => n.endsWith('.h')).sort()) {
    const src = path.join(api, name), out = path.join(dst, name);
    if (!fs.existsSync(out)) {
      fs.copyFileSync(src, out);
      gaps.push({ packPath: path.relative(coreDir, out), source: src, sha256: sha(src), reason: 'core pack omits ArduinoCore-API headers' });
    }
  }
  for (const rel of ['avr/pgmspace.h', 'avr/interrupt.h', 'avr/dtostrf.h']) {
    const src = path.join(api, 'deprecated-avr-comp', rel), out = path.join(dst, 'deprecated-avr-comp', rel);
    if (fs.existsSync(src) && !fs.existsSync(out)) {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.copyFileSync(src, out);
      gaps.push({ packPath: path.relative(coreDir, out), source: src, sha256: sha(src), reason: 'core pack omits ArduinoCore-API deprecated AVR shims' });
    }
  }
  const genSrc = path.join(CORE_SRC, 'variants/generic/common.h');
  const genDst = path.join(coreDir, 'include/variants/generic/common.h');
  if (fs.existsSync(genSrc) && !fs.existsSync(genDst)) {
    fs.mkdirSync(path.dirname(genDst), { recursive: true });
    fs.copyFileSync(genSrc, genDst);
    gaps.push({ packPath: path.relative(coreDir, genDst), source: genSrc, sha256: sha(genSrc), reason: 'core pack omits variants/generic/common.h' });
  }
  return gaps;
}

/** One immutable pack: verbatim headers + the REAL arduino-cli GCC objects. */
function buildLibPack(spec, cp, fh, refObjRoot) {
  const dirBase = spec.core || spec.user;
  const srcDir = spec.core ? path.join(CORE_SRC, 'libraries', dirBase) : path.join(USER_LIBS, dirBase);
  const incRoot = path.join(srcDir, spec.inc);
  const objDir = path.join(refObjRoot, 'libraries', dirBase);
  const p = props(path.join(srcDir, 'library.properties'));
  const version = p.version;
  if (!version) throw new Error(`no version for ${spec.slug}`);
  const files = {}, sourceHashes = {};
  const headerRel = [];
  for (const abs of walk(incRoot, /\.(h|hpp|hh|hxx)$/i).sort()) {
    const rel = path.join('include', spec.slug, path.relative(incRoot, abs));
    files[rel] = fs.readFileSync(abs);
    sourceHashes[path.relative(srcDir, abs)] = sha256(files[rel]);
    headerRel.push(path.relative(incRoot, abs));
  }
  if (!headerRel.length) throw new Error(`no headers for ${spec.slug} in ${incRoot}`);
  const objRel = [];
  for (const abs of walk(objDir, /\.o$/).sort()) {
    const rel = path.join('obj', spec.slug, path.relative(objDir, abs));
    files[rel] = fs.readFileSync(abs);
    sourceHashes[`${dirBase}/${path.relative(objDir, abs)}`] = sha256(files[rel]);
    objRel.push(path.relative(objDir, abs));
  }
  if (!objRel.length) throw new Error(`no GCC objects for ${spec.slug} in ${objDir}`);
  for (const n of ['LICENSE', 'LICENSE.txt', 'COPYING', 'license.txt']) {
    const abs = path.join(srcDir, n);
    if (fs.existsSync(abs)) { files['LICENSE'] = fs.readFileSync(abs); break; }
  }
  const plan = {
    schema: 1, kind: 'lib', name: p.name, version, family: 'rp2040', fqbn: 'rp2040:rp2040:rpipico',
    coreVersion: '6.0.0', flagsHash: fh, abiFlags: cp.abiFlags, defines: cp.defines,
    source: headerRel.concat(objRel.map(x => `${dirBase}/${x}`)), includes: cp.includes,
    steps: [{ id: 'lib-compile', tool: 'arm-none-eabi-g++',
      argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] }],
    notes: ['Headers copied verbatim from the installed library; objects are the GCC outputs of arduino-cli.',
      'This pack carries prebuilt objects, so no library source is compiled in-page.'],
  };
  const meta = {
    schema: 1, kind: 'lib', name: p.name, version, family: 'rp2040', fqbn: 'rp2040:rp2040:rpipico',
    coreVersion: '6.0.0', flagsHash: fh, arduinoCliVersion: '1.5.1', builtAt: '1970-01-01T00:00:00.000Z',
    architectures: p.architectures, license: files.LICENSE ? 'see LICENSE member' : 'unspecified',
    sourceHashes, counts: { headers: headerRel.length, objects: objRel.length },
    files: fileHashes({ ...files, 'plan.json': planBytes(plan) }),
  };
  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const check = verifyPackBuffer(buf, { expectedFlagsHash: fh });
  if (!check.ok) throw new Error(`${spec.slug} pack failed verification: ${check.errors.join('; ')}`);
  const dir = path.join(WT, 'dist/libs', spec.slug, version, 'rp2040', fh.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pack.tar.br'), buf);
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify({
    slug: spec.slug, name: p.name, version, flagsHash: fh, bytes: buf.length,
    sha256: sha256(buf), members: Object.keys(files).length,
    direct: spec.direct, objectNames: objRel, headerNames: headerRel,
    sourceLibrary: srcDir, sourceObjects: objDir, verified: check.ok,
  }, null, 2) + '\n');
  return { packPath: path.join(dir, 'pack.tar.br'), meta, objectNames: objRel, headerNames: headerRel,
    sha256: sha256(buf), verified: check.ok };
}

function main() {
  fs.mkdirSync(EV, { recursive: true });
  const refBuffer = deserializePack(fs.readFileSync(CORE_PACK));
  const cp = refBuffer.plan;
  const fh = cp.flagsHash || flagsHash({ flags: cp.abiFlags || [], defines: cp.defines || [] });

  // 1. two clean deterministic reference builds -----------------------------
  const tag = 'biglibs';
  const first = buildOnce({ fqbn: BOARDS.pico, sketch: SKETCH, buildPath: REF, artifactPrefix: tag,
    logPath: path.join(EV, 'build/reference-compile.log') });
  const second = buildOnce({ fqbn: BOARDS.pico, sketch: SKETCH, buildPath: REF2, artifactPrefix: tag,
    logPath: path.join(EV, 'build/reference2-compile.log') });
  const refNames = Object.keys(first.files);
  const reproducibility = {};
  for (const n of refNames) {
    reproducibility[n] = { build1: first.files[n].sha256, build2: second.files[n].sha256,
      match: first.files[n].sha256 === second.files[n].sha256 && first.files[n].bytes === second.files[n].bytes };
  }
  const refReproducible = refNames.every(n => reproducibility[n].match);
  if (!refReproducible) throw new Error(`reference build not reproducible: ${refNames.filter(n => !reproducibility[n].match).join(', ')}`);
  console.log(`reference: ${refNames.length} artifacts reproducible across two build paths`);

  // 2. real library packs from real headers + real GCC objects -------------
  const packInfo = [];
  for (const spec of SPECS) {
    const r = buildLibPack(spec, cp, fh, REF);
    const v = verifyPackFile(r.packPath, { expectedFlagsHash: fh });
    if (!v.ok) throw new Error(`${spec.slug}: pack verification failed: ${v.errors.join('; ')}`);
    packInfo.push({ slug: spec.slug, name: r.meta.name, version: r.meta.version, direct: spec.direct,
      pack: r.packPath, sha256: r.sha256, bytes: fs.statSync(r.packPath).size,
      flagsHash: fh, verified: v.ok, headers: r.headerNames.length, objects: r.objectNames.length });
    console.log(`pack ${spec.slug.padEnd(9)} headers=${r.headerNames.length} objects=${r.objectNames.length} sha=${r.sha256.slice(0, 12)}`);
  }

  // 3. unpack core pack and fill its documented gaps ------------------------
  const coreDir = path.join(PACKS, 'core');
  const core = unpack(CORE_PACK, coreDir);
  const packGaps = fillCorePackGaps(coreDir);
  const libRoots = {};
  for (const info of packInfo) {
    libRoots[info.slug] = path.join(PACKS, info.slug);
    unpack(info.pack, libRoots[info.slug]);
  }

  // 4. clang compile the arduino-cli-generated sketch TU -------------------
  const src = path.join(REF, 'sketch/biglibs.ino.cpp');
  if (!fs.existsSync(src)) throw new Error(`missing generated sketch TU: ${src}`);
  const obj = path.join(CAND, 'biglibs.ino.cpp.o');
  fs.mkdirSync(CAND, { recursive: true });
  const includes = [
    ...packIncludes(cp.includes, coreDir),
    ...packInfo.map(i => '-I' + path.join(PACKS, i.slug, 'include', i.slug)),
  ];
  const sketchStep = cp.steps.find(s => s.id === 'sketch');
  if (!sketchStep) throw new Error('core plan has no sketch step');
  const compileArgv = sketchStep.argv.flatMap((a) => {
    if (a === '{{INCLUDES}}') return includes;
    if (a === '{{DEFINES}}') return cp.defines;
    if (a === '{{IN}}') return [src];
    if (a === '{{OUT}}') return [obj];
    return [a];
  });
  fs.writeFileSync(path.join(CAND, 'clang.argv.json'), JSON.stringify([CLANGXX, ...compileArgv], null, 2) + '\n');
  const cc = run([CLANGXX, ...compileArgv], { label: 'clang++ -c (pack headers)' });
  fs.writeFileSync(path.join(CAND, 'clang.log'), (cc.stderr || '') + (cc.stdout || ''));

  // 5. ld.lld link with pack objects/archives ------------------------------
  const linkStep = cp.steps.find(s => s.id === 'link');
  if (!linkStep) throw new Error('core plan has no link step');
  const elf = path.join(CAND, 'app.elf');
  const map = path.join(CAND, 'app.map');
  const libObjs = packInfo.flatMap(i =>
    Object.keys(deserializePack(fs.readFileSync(i.pack)).meta.files || {})
      .filter(f => f.startsWith('obj/')).map(f => path.join(PACKS, i.slug, f)));
  const objs = [obj, ...libObjs, path.join(coreDir, 'link/boot2.o'), path.join(coreDir, 'link/ota.o')];
  const libs = (cp.libraries || []).map(rel => path.join(coreDir, rel.replace(/^\//, '')));
  for (const f of [...objs, ...libs]) if (!fs.existsSync(f)) throw new Error(`pack member missing: ${f}`);
  const linkArgv = linkStep.argv.flatMap((a) => {
    if (a.includes('{{LINKER_SCRIPT}}')) return ['--script=' + path.join(coreDir, 'link/memmap_default.ld')];
    if (a === '{{OUT}}') return [elf];
    if (a === '{{OBJS}}') return objs;
    if (a === '{{LIBS}}') return libs;
    return [a];
  });
  linkArgv.splice(1, 0, '-Map', map); // evidence only, no ABI effect
  fs.writeFileSync(path.join(CAND, 'lld.argv.json'), JSON.stringify([LLD, ...linkArgv], null, 2) + '\n');
  const link = run([LLD, ...linkArgv], { label: 'ld.lld (pack objects/libs)', allowFailure: true });
  fs.writeFileSync(path.join(CAND, 'lld.log'), (link.stderr || '') + (link.stdout || ''));
  if (link.status !== 0) throw new Error(`ld.lld failed (exit ${link.status}):\n${(link.stderr || '').slice(-4000)}`);

  // 6. UF2 via picotool -----------------------------------------------------
  const uf2 = path.join(CAND, 'app.uf2');
  run([PICOTOOL, 'uf2', 'convert', elf, uf2, '--family', 'rp2040'], { label: 'picotool uf2 convert' });

  // 7. measure and write L1 evidence --------------------------------------
  const FLASH = ['.boot2', '.text', '.rodata', '.ARM.extab', '.ARM.exidx'];
  const RAM = ['.data', '.bss', '.ram_vector_table', '.uninitialized_ram', '.uninitialized_data'];
  const sum = (s, keys) => keys.reduce((n, k) => n + (s[k] || 0), 0);
  const rs = sections(path.join(REF, `${tag}.ino.elf`));
  const cs = sections(elf);
  const und = symbols(elf);
  const hdr = header(elf);
  const refUf2 = path.join(REF, `${tag}.ino.uf2`);
  const refElf = path.join(REF, `${tag}.ino.elf`);
  const refS = { '.text': rs['.text'] || 0, '.data': rs['.data'] || 0, '.bss': rs['.bss'] || 0 };
  const candS = { '.text': cs['.text'] || 0, '.data': cs['.data'] || 0, '.bss': cs['.bss'] || 0 };
  const ramRef = sum(rs, RAM), ramCand = sum(cs, RAM);
  const flashRef = sum(rs, FLASH), flashCand = sum(cs, FLASH);
  const textPct = pct(candS['.text'], refS['.text']);
  const ramPct = pct(ramCand, ramRef);
  const l1Verdict = (und.strong.length === 0 && hdr.arm && hdr.softFloat &&
    textPct >= -10 && textPct <= 25 && Math.abs(ramPct) <= 10) ? 'pass' : 'fail';
  const version = (argv) => run(argv, { label: 'version' }).stdout.trim().split('\n')[0];
  const report = {
    schema: 1,
    banner: 'NATIVE ONLY — not browser; no engine run, no serial trace, no L2',
    generatedAt: new Date().toISOString(),
    family: 'rp2040', board: 'pico', fqbn: 'rp2040:rp2040:rpipico',
    sketch: 'biglibs/biglibs.ino (8 direct libraries + 3 transitive: Wire, SPI, Servo, SD, Adafruit NeoPixel, Stepper, OneWire, Adafruit GFX; SdFat, SDFS, Adafruit BusIO)',
    directLibraryCount: SPECS.filter(s => s.direct).length,
    totalLibraryCount: SPECS.length,
    sourceLines: fs.readFileSync(path.join(EV, 'biglibs.ino'), 'utf8').split('\n').length,
    level: 'L1', l1Verdict, l2Claimed: false, ready: false,
    l2Reason: 'No frontend/engine/runner in this worktree; NATIVE ONLY. Browser timing is out of scope here.',
    determinism: {
      sourceDateEpoch: '0',
      flags: determinismFlags(REF),
      appliedTo: ['compiler.c.extra_flags', 'compiler.cpp.extra_flags', 'compiler.S.extra_flags', 'compiler.c.elf.extra_flags'],
      reproducible: refReproducible, artifacts: reproducibility,
      note: 'Debug-metadata-only flags; BIN/UF2 content is unchanged versus an unflagged build.',
    },
    libraries: packInfo,
    packGaps,
    flagsProvenance: {
      compile: 'core pack plan.json steps[id=sketch].argv, includes and defines (verbatim; no hand-added ABI flags)',
      link: 'core pack plan.json steps[id=link].argv and libraries (verbatim; -Map added for evidence only)',
      sysrootHeaders: 'pack -isystem roots redirected to the pinned GCC 5.0.0-9576866 sysroot; pack carries only the canary header subset',
      toolVersions: { clang: version([CLANGXX, '--version']), ldLld: version([LLD, '--version']),
        arduinoCli: version([CLI, 'version']) },
    },
    reference: {
      tool: 'arduino-cli 1.5.1 / rp2040 GCC 5.0.0-9576866',
      elf: refElf, bytes: fs.statSync(refElf).size, sha256: sha(refElf),
      sections: refS, ramBytes: ramRef, flashBytes: flashRef,
      uf2: { path: refUf2, bytes: fs.statSync(refUf2).size, sha256: sha(refUf2) },
      buildLog: path.join(EV, 'build/reference-compile.log'),
    },
    candidate: {
      tool: 'clang 21 / ld.lld (NDK r28)', elf, bytes: fs.statSync(elf).size, sha256: sha(elf),
      object: obj, objectSha256: sha(obj), sections: candS, ramBytes: ramCand, flashBytes: flashCand,
      uf2: { path: uf2, bytes: fs.statSync(uf2).size, sha256: sha(uf2) },
      arm: hdr.arm, class32: hdr.class32, softFloat: hdr.softFloat,
      unresolved: { strongGlobal: und.strong.length, weak: und.weak.length, names: und.strong },
      clangLog: path.join(CAND, 'clang.log'), linkLog: path.join(CAND, 'lld.log'), map,
      libraryObjects: libObjs.length,
    },
    deltas: {
      textBytes: candS['.text'] - refS['.text'], dataBytes: candS['.data'] - refS['.data'],
      bssBytes: candS['.bss'] - refS['.bss'], ramBytes: ramCand - ramRef, flashBytes: flashCand - flashRef,
      textPct, ramPct, uf2BytesPct: pct(fs.statSync(uf2).size, fs.statSync(refUf2).size),
      elfBytesPct: pct(fs.statSync(elf).size, fs.statSync(refElf).size),
      elfBytesNote: 'clang emits a larger DWARF section than GCC; this is debug metadata only (flash delta is measured separately).',
      uf2ShaMatch: sha(uf2) === sha(refUf2),
    },
    l1Band: { textPct: [-10, 25], ramPctAbs: 10, unresolvedStrong: 0, source: 'plan.md §9.3' },
  };
  fs.writeFileSync(path.join(EV, 'biglibs.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`L1 ${l1Verdict}: text ${candS['.text']} vs ${refS['.text']} (${textPct}%), RAM ${ramCand} vs ${ramRef} (${ramPct}%), unresolved ${und.strong.length}`);
  console.log(`UF2 candidate ${sha(uf2)} reference ${sha(refUf2)} match=${report.deltas.uf2ShaMatch}`);
  console.log(`wrote ${path.join(EV, 'biglibs.json')}`);
  if (l1Verdict !== 'pass') process.exitCode = 1;
}
main();
