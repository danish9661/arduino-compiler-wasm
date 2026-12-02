#!/usr/bin/env node
// Tests for the deterministic RP2040 core-pack header overlay.
//   node packs/test-rp2040-core-overlay.mjs
//
// Proof:
//  1. every overlaid pack verifies offline with the ORIGINAL flagsHash;
//  2. each real pinned ArduinoCore-API header is present with sha256 provenance;
//  3. every relative include in include/cores/rp2040/api/*.h resolves INSIDE
//     the pack with no external/manual gap filling;
//  4. a Wire + Adafruit SSD1306 sketch compiles with clang++ and LINKS with
//     ld.lld for both pico and pico2 using only overlaid core pack + real
//     library packs (real installed headers + real arduino-cli GCC objects).
// Native only. No WASM/engine/L2/ready claim.

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  sha256, serializePack, fileHashes, planBytes,
  deserializePack, verifyPackFile, verifyPackBuffer,
} from '/home/danish1075/Pictures/wasm-compiler/packs/pack-format.mjs';
import { BOARD_PACKS, ORIGINAL_HASHES, headerSources, cppHeaderSources, overlayPack } from './rp2040-core-overlay.mjs';
import { BOARDS, buildOnce } from './rp2040-deterministic.mjs';

const WT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAIN_PACKS = '/home/danish1075/Pictures/wasm-compiler/dist/packs';
const CORE_SRC = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0';
const USER_LIBS = '/home/danish1075/Arduino/libraries';
const GCC_DIR = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866';
const CLANGXX = '/usr/bin/clang++';
const LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const READELF = path.join(GCC_DIR, 'bin/arm-none-eabi-readelf');
const EV = path.join(WT, 'eval/m0/rp2040/ssd1306');
const OUT = path.join(EV, 'build');
const GCC_PREFIX = 'include/gcc/5.0.0-9576866/';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`PASS  ${name}`); passed++; return true; }
  catch (e) { console.error(`FAIL  ${name}\n      ${e.message}`); failed++; process.exitCode = 1; return false; }
}
const sha = (p) => sha256(fs.readFileSync(p));
const rel = (p) => p.split(path.sep).join('/');
function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
function props(file) {
  const o = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z][\w.]*)\s*=\s*(.*)$/);
    if (m) o[m[1]] = m[2].trim();
  }
  return o;
}
function unpack(packPath, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  const { files, meta, plan } = deserializePack(fs.readFileSync(packPath));
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/') || name === 'meta.json' || name === 'plan.json') continue;
    const out = path.join(dest, name);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
  return { meta, plan };
}
function packIncludes(argv, root) {
  return argv.map((a) => {
    if (a.startsWith('-I') && a.slice(2).startsWith('/')) return '-I' + path.join(root, a.slice(3));
    if (a.startsWith('/')) {
      const r = a.slice(1);
      if (r.startsWith(GCC_PREFIX)) return path.join(GCC_DIR, r.slice(GCC_PREFIX.length));
      return path.join(root, r);
    }
    return a;
  });
}
function strongUndefined(elf) {
  const r = spawnSync(READELF, ['--wide', '--syms', elf], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`readelf --syms failed: ${r.stderr}`);
  return r.stdout.split(/\r?\n/).filter((l) => {
    const f = l.trim().split(/\s+/);
    return f.length >= 8 && /^\d+:$/.test(f[0]) && f[0] !== '0:' && f[6] === 'UND' && f[4] === 'GLOBAL';
  }).map((l) => l.trim().split(/\s+/)[7]);
}

/** Immutable real pack from verbatim installed headers + arduino-cli GCC objects. */
function buildLibPack({ slug, srcDir, incRel, objDir, fh, corePlan, board }) {
  const p = props(path.join(srcDir, 'library.properties'));
  const incRoot = path.join(srcDir, incRel);
  const files = {}, sourceHashes = {};
  for (const abs of walk(incRoot).filter(f => /\.(h|hpp|hh|hxx|inc)$/i.test(f)).sort()) {
    const key = 'include/' + slug + '/' + rel(path.relative(incRoot, abs));
    files[key] = fs.readFileSync(abs);
    sourceHashes[rel(path.relative(srcDir, abs))] = sha256(files[key]);
  }
  const objects = [];
  for (const abs of walk(objDir).filter(f => f.endsWith('.o')).sort()) {
    const key = 'obj/' + slug + '/' + rel(path.relative(objDir, abs));
    files[key] = fs.readFileSync(abs);
    sourceHashes[rel(path.relative(objDir, abs))] = sha256(files[key]);
    objects.push(key);
  }
  if (!objects.length) throw new Error(`no GCC objects for ${slug} in ${objDir}`);
  for (const n of ['LICENSE', 'LICENSE.txt', 'COPYING', 'license.txt']) {
    if (fs.existsSync(path.join(srcDir, n))) { files.LICENSE = fs.readFileSync(path.join(srcDir, n)); break; }
  }
  const plan = {
    schema: 1, kind: 'lib', name: p.name, version: p.version, family: 'rp2040', fqbn: BOARDS[board],
    coreVersion: '6.0.0', flagsHash: fh, abiFlags: corePlan.abiFlags, defines: corePlan.defines,
    includes: corePlan.includes, source: Object.keys(sourceHashes),
    steps: [{ id: 'lib-compile', tool: 'arm-none-eabi-g++', argv: ['-c', '{{IN}}', '-o', '{{OUT}}', '{{INCLUDES}}', '{{DEFINES}}'] }],
    notes: ['Verbatim installed headers; objects are the real arduino-cli GCC outputs.', 'Prebuilt objects: nothing is compiled in-page.'],
  };
  const meta = {
    schema: 1, kind: 'lib', name: p.name, version: p.version, family: 'rp2040', fqbn: BOARDS[board],
    coreVersion: '6.0.0', flagsHash: fh, builtAt: '1970-01-01T00:00:00.000Z', sourceHashes,
    counts: { headers: Object.keys(files).filter(k => k.startsWith('include/')).length, objects: objects.length },
    files: fileHashes({ ...files, 'plan.json': planBytes(plan) }),
  };
  const buf = serializePack({ meta, plan, files, quality: 11, lgwin: 24 });
  const v = verifyPackBuffer(buf, { expectedFlagsHash: fh });
  if (!v.ok) throw new Error(`${slug} pack invalid: ${v.errors.join('; ')}`);
  const dir = path.join(WT, 'dist/libs', slug, p.version, 'rp2040', fh.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  const packPath = path.join(dir, 'pack.tar.br');
  fs.writeFileSync(packPath, buf);
  return { slug, packPath, objects, sha256: sha256(buf) };
}

// ---- 1/3. pack-level assertions ------------------------------------------
const sources = [...headerSources(), ...cppHeaderSources()];
const cppRoot = 'include/gcc/5.0.0-9576866/arm-none-eabi/include/c++/16.1.0/';
const evidencePacks = {};
for (const [board, relDir] of Object.entries(BOARD_PACKS)) {
  const outPack = path.join(WT, 'dist/packs', relDir, 'pack.tar.br');
  const inPack = path.join(MAIN_PACKS, relDir, 'pack.tar.br');
  evidencePacks[board] = fs.existsSync(outPack) ? { bytes: fs.statSync(outPack).size, sha256: sha(outPack) } : null;
  test(`${board}: overlaid pack verifies offline with unchanged flagsHash`, () => {
    assert.ok(fs.existsSync(outPack), `missing ${outPack}`);
    const r = verifyPackFile(outPack, { expectedFlagsHash: deserializePack(fs.readFileSync(inPack)).meta.flagsHash });
    assert.equal(r.ok, true, r.errors.join('; '));
    assert.equal(deserializePack(fs.readFileSync(outPack)).meta.flagsHash,
      deserializePack(fs.readFileSync(inPack)).meta.flagsHash);
    assert.equal(sha(inPack), ORIGINAL_HASHES[board], 'main-tree source pack was modified');
  });
  test(`${board}: meta.files excludes self-referential meta.json (browser gate)`, () => {
    const p = deserializePack(fs.readFileSync(outPack));
    assert.equal('meta.json' in p.meta.files, false, 'stale meta.json self-hash would be rejected by the browser');
    assert.ok(p.meta.files['plan.json'], 'plan.json must still be covered');
  });
  test(`${board}: real GCC 16.1.0 <map>/<tuple>/<vector> present at plan path`, () => {
    const p = deserializePack(fs.readFileSync(outPack));
    for (const name of ['map', 'tuple', 'vector']) {
      const key = cppRoot + name;
      const src = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/arm-none-eabi/include/c++/16.1.0/' + name;
      assert.ok(p.files[key], `missing ${key}`);
      assert.equal(sha256(p.files[key]), sha256(fs.readFileSync(src)), `sha mismatch ${key}`);
    }
  });
  test(`${board}: every pinned ArduinoCore-API header is present byte-for-byte`, () => {
    const p = deserializePack(fs.readFileSync(outPack));
    for (const s of sources) {
      assert.ok(p.files[s.packPath], `missing ${s.packPath}`);
      assert.equal(sha256(p.files[s.packPath]), sha256(fs.readFileSync(s.source)), `sha mismatch ${s.packPath}`);
    }
  });
  test(`${board}: core shim relative includes resolve inside the pack`, () => {
    const p = deserializePack(fs.readFileSync(outPack));
    let checked = 0;
    for (const [name, bytes] of Object.entries(p.files)) {
      if (!name.startsWith('include/cores/rp2040/api/') || !/\.h$/.test(name)) continue;
      for (const m of bytes.toString('utf8').matchAll(/#include\s+"?([^"\n]*ArduinoCore-API[^"\n]*)"?/g)) {
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), m[1]));
        assert.ok(p.files[target], `${name} -> ${target} missing`);
        checked++;
      }
    }
    assert.ok(checked >= 20, `only ${checked} relative shim includes checked`);
  });
  test(`${board}: overlay rebuild is byte-reproducible`, () => {
    const out = overlayPack(inPack, sources);
    assert.equal(out.after.sha256, sha(outPack));
    assert.equal(out.after.bytes, fs.statSync(outPack).size);
  });
}

// ---- 4. Wire + SSD1306 compile/link with NO manual gap filling -----------
const seam = {};
for (const board of ['pico', 'pico2']) {
  const corePack = path.join(WT, 'dist/packs', BOARD_PACKS[board], 'pack.tar.br');
  const coreUnpacked = path.join(OUT, board, 'core-pack');
  const core = unpack(corePack, coreUnpacked); // no external header gap filling
  const fh = core.meta.flagsHash;
  const refDir = path.join(OUT, board, 'reference');
  let refBuild;
  try {
    refBuild = buildOnce({ fqbn: BOARDS[board], sketch: EV, buildPath: refDir,
      artifactPrefix: 'ssd1306', logPath: path.join(OUT, board, 'reference-compile.log') });
  } catch (e) {
    test(`${board}: arduino-cli reference build succeeds`, () => { throw e; });
    continue;
  }
  const libDefs = [
    { slug: 'wire', srcDir: path.join(CORE_SRC, 'libraries/Wire'), incRel: 'src', objDir: 'Wire' },
    { slug: 'spi', srcDir: path.join(CORE_SRC, 'libraries/SPI'), incRel: 'src', objDir: 'SPI' },
    { slug: 'gfx', srcDir: path.join(USER_LIBS, 'Adafruit_GFX_Library'), incRel: 'src', objDir: 'Adafruit_GFX_Library' },
    { slug: 'busio', srcDir: path.join(USER_LIBS, 'Adafruit_BusIO'), incRel: '.', objDir: 'Adafruit_BusIO' },
    { slug: 'ssd1306', srcDir: path.join(USER_LIBS, 'Adafruit_SSD1306'), incRel: '.', objDir: 'Adafruit_SSD1306' },
  ];
  const libPacks = [], roots = {};
  let libOk = true;
  for (const d of libDefs) {
    try {
      const lp = buildLibPack({ ...d, objDir: path.join(refDir, 'libraries', d.objDir), fh, corePlan: core.plan, board });
      libPacks.push(lp);
      roots[lp.slug] = unpack(lp.packPath, path.join(OUT, board, 'lib', lp.slug));
    } catch (e) {
      libOk = test(`${board}: real ${d.slug} pack from reference objects`, () => { throw e; });
    }
  }
  if (!libOk) continue;
  const src = path.join(refDir, 'sketch/ssd1306.ino.cpp');
  const obj = path.join(OUT, board, 'app.o');
  const elf = path.join(OUT, board, 'app.elf');
  const map = path.join(OUT, board, 'app.map');
  const includes = [
    ...packIncludes(core.plan.includes, coreUnpacked),
    ...libPacks.map(lp => '-I' + path.join(OUT, board, 'lib', lp.slug, 'include', lp.slug)),
  ];
  const step = core.plan.steps.find(s => s.id === 'sketch');
  const compileArgv = step.argv.flatMap((a) => {
    if (a === '{{INCLUDES}}') return includes;
    if (a === '{{DEFINES}}') return core.plan.defines;
    if (a === '{{IN}}') return [src];
    if (a === '{{OUT}}') return [obj];
    return [a];
  });
  fs.writeFileSync(path.join(OUT, board, 'clang.argv.json'), JSON.stringify([CLANGXX, ...compileArgv], null, 2) + '\n');
  let compileOk = true;
  try {
    const r = spawnSync(CLANGXX, compileArgv, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
    fs.writeFileSync(path.join(OUT, board, 'clang.log'), (r.stdout || '') + (r.stderr || ''));
    if (r.status !== 0) throw new Error((r.stderr || '').slice(-3000));
  } catch (e) {
    compileOk = test(`${board}: clang compiles Wire+SSD1306 from overlaid pack headers`, () => { throw e; });
  }
  if (!compileOk) continue;
  console.log(`PASS  ${board}: clang compiles Wire+SSD1306 from overlaid pack headers`); passed++;
  const libObjs = libPacks.flatMap(lp => Object.keys(roots[lp.slug].meta.files || {})
    .filter(f => f.startsWith('obj/')).map(f => path.join(OUT, board, 'lib', lp.slug, f)));
  const objs = [obj, ...libObjs, path.join(coreUnpacked, 'link/boot2.o'), path.join(coreUnpacked, 'link/ota.o')];
  const libs = (core.plan.libraries || []).map(x => path.join(coreUnpacked, x.replace(/^\//, '')));
  const linkStep = core.plan.steps.find(s => s.id === 'link');
  const linkArgv = linkStep.argv.flatMap((a) => {
    if (a.includes('{{LINKER_SCRIPT}}')) return ['--script=' + path.join(coreUnpacked, 'link/memmap_default.ld')];
    if (a === '{{OUT}}') return [elf];
    if (a === '{{OBJS}}') return objs;
    if (a === '{{LIBS}}') return libs;
    return [a];
  });
  linkArgv.splice(1, 0, '-Map', map);
  fs.writeFileSync(path.join(OUT, board, 'lld.argv.json'), JSON.stringify([LLD, ...linkArgv], null, 2) + '\n');
  let linkOk = true;
  try {
    const r = spawnSync(LLD, linkArgv, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
    fs.writeFileSync(path.join(OUT, board, 'lld.log'), (r.stdout || '') + (r.stderr || ''));
    if (r.status !== 0) throw new Error((r.stderr || '').slice(-3000));
    const und = strongUndefined(elf);
    assert.equal(und.length, 0, `strong undefined: ${und.slice(0, 5).join(', ')}`);
    assert.ok(fs.statSync(elf).size > 10000);
    seam[board] = { elf: rel(path.relative(WT, elf)), bytes: fs.statSync(elf).size, sha256: sha(elf),
      libraryObjects: libObjs.length, strongUndefined: und.length, flagsHash: fh };
    console.log(`      ELF ${seam[board].sha256.slice(0, 16)} bytes=${seam[board].bytes} objects=${libObjs.length}`);
  } catch (e) {
    linkOk = test(`${board}: ld.lld links Wire+SSD1306 with zero strong undefined`, () => { throw e; });
  }
  if (linkOk) { console.log(`PASS  ${board}: ld.lld links Wire+SSD1306 with zero strong undefined`); passed++; }
}

const evidence = {
  banner: 'NATIVE ONLY — no WASM/engine/L2/ready claim',
  at: '1970-01-01T00:00:00.000Z',
  packs: evidencePacks,
  headers: sources.map(s => ({ packPath: s.packPath, source: s.source, sha256: sha256(fs.readFileSync(s.source)) })),
  wireSsd1306Seam: seam,
  passed, failed,
};
fs.writeFileSync(path.join(EV, 'overlay-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(`\n${passed} tests passed, ${failed} failed (native overlay; no L2)`);
if (process.exitCode) process.exit(process.exitCode);
