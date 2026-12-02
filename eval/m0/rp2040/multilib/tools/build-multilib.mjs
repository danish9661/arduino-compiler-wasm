#!/usr/bin/env node
// L1 seam evidence for a THREE-library rp2040 sketch, compiled with clang and
// linked with ld.lld using ONLY the contents of verified packs:
//   * pico (rpipico) core pack  -> headers, core.a, linker script, boot2, GCC libs
//   * Wire / SPI / Adafruit NeoPixel library packs -> headers + real GCC objects
// The arduino-cli build is the reference side. No upstream source is edited and
// no ABI flag is invented: every flag comes from the core pack's plan.json.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sha256, verifyPackFile, deserializePack } from '../../../../../packs/pack-format.mjs';
import { EVAL_ROOT, WORKTREE, REF, CORE_PACK, WIRE_PACK, coreFlagsHash } from './build-lib-packs.mjs';

const CAND = path.join(EVAL_ROOT, 'build/candidate');
const PACKS = path.join(CAND, 'packs');
const CLANGXX = '/usr/bin/clang++';
const LD_LLD = '/home/danish1075/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld';
const READELF = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866/bin/arm-none-eabi-readelf';
const GCC = '/home/danish1075/.arduino15/packages/rp2040/tools/pqt-gcc/5.0.0-9576866';
const CORE_SRC = '/home/danish1075/.arduino15/packages/rp2040/hardware/rp2040/6.0.0';
const GCC_PREFIX = 'include/gcc/5.0.0-9576866/';
const CLI = '/home/danish1075/bin/arduino-cli';

function run(argv, { label, allowFailure = false, cwd } = {}) {
  const r = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, cwd });
  if (r.status !== 0 && !allowFailure) {
    throw new Error(`${label || argv[0]} failed (exit ${r.status}):\n${r.stderr || r.stdout}`);
  }
  return r;
}
function version(argv) { return run(argv, { label: 'version' }).stdout.trim().split('\n')[0]; }
function sha(p) { return sha256(fs.readFileSync(p)); }

function unpack(packPath, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  const { files, meta, plan } = deserializePack(fs.readFileSync(packPath));
  for (const [rel, data] of Object.entries(files)) {
    if (rel.endsWith('/') || rel === 'meta.json' || rel === 'plan.json') continue;
    const out = path.join(dest, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
  return { meta, plan, members: Object.keys(files).length };
}

/**
 * Map a pack-relative include flag (e.g. -I/include/cores/rp2040) to the
 * extracted pack. GCC C++ sysroot headers are resolved from the pinned GCC
 * toolchain (plan §5.2): the core pack carries only the canary's header subset,
 * so <cstdlib> and friends are supplied by the real installed sysroot.
 * This changes no ABI flag; only the -isystem search roots are redirected.
 */
function packIncludes(argv, root) {
  return argv.map(a => {
    if (a.startsWith('-I') && a.slice(2).startsWith('/')) return '-I' + path.join(root, a.slice(3));
    if (a.startsWith('/')) {
      const rel = a.slice(1);
      if (rel.startsWith(GCC_PREFIX)) return path.join(GCC, rel.slice(GCC_PREFIX.length));
      return path.join(root, rel); // -isystem value from the pack
    }
    return a;
  });
}

/**
 * The published core pack carries a one-line ArduinoAPI.h shim that resolves
 * ../../../ArduinoCore-API/api/ArduinoAPI.h, but does not carry those headers.
 * Supply them VERBATIM from the pinned unmodified installed core, and record
 * every such gap in the evidence. No upstream file is edited.
 */
function fillCorePackGaps(coreDir) {
  const gaps = [];
  const srcDir = path.join(CORE_SRC, 'ArduinoCore-API/api');
  const dstDir = path.join(coreDir, 'include/ArduinoCore-API/api');
  fs.mkdirSync(dstDir, { recursive: true });
  for (const name of fs.readdirSync(srcDir).filter(n => n.endsWith('.h')).sort()) {
    const src = path.join(srcDir, name), dst = path.join(dstDir, name);
    if (!fs.existsSync(dst)) {
      fs.copyFileSync(src, dst);
      gaps.push({ packPath: path.relative(coreDir, dst), source: src, sha256: sha(src), reason: 'core pack omits ArduinoCore-API headers' });
    }
  }
  const depSrc = path.join(srcDir, 'deprecated-avr-comp');
  for (const rel of ['avr/pgmspace.h', 'avr/interrupt.h', 'avr/dtostrf.h']) {
    const src = path.join(depSrc, rel), dst = path.join(dstDir, 'deprecated-avr-comp', rel);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      gaps.push({ packPath: path.relative(coreDir, dst), source: src, sha256: sha(src), reason: 'core pack omits ArduinoCore-API deprecated AVR shims' });
    }
  }
  // The rpipico pins_arduino.h shim includes ../generic/common.h, also omitted.
  const genSrc = path.join(CORE_SRC, 'variants/generic/common.h');
  const genDst = path.join(coreDir, 'include/variants/generic/common.h');
  if (fs.existsSync(genSrc) && !fs.existsSync(genDst)) {
    fs.mkdirSync(path.dirname(genDst), { recursive: true });
    fs.copyFileSync(genSrc, genDst);
    gaps.push({ packPath: path.relative(coreDir, genDst), source: genSrc, sha256: sha(genSrc), reason: 'core pack omits variants/generic/common.h' });
  }
  return gaps;
}

function sections(elf) {
  const out = {};
  for (const line of run([READELF, '--wide', '--sections', elf], { label: 'readelf -S' }).stdout.split(/\r?\n/)) {
    // Columns: [Nr] Name Type Addr Off Size ES Flg ... -> capture Addr, Off, Size.
    const m = line.match(/\[\s*\d+\]\s+(\S+)\s+\S+\s+[0-9a-f]+\s+[0-9a-f]+\s+([0-9a-f]+)/);
    if (m) out[m[1]] = parseInt(m[2], 16);
  }
  return out;
}
function undefinedSymbols(elf) {
  const strong = [], weak = [];
  for (const line of run([READELF, '--wide', '--syms', elf], { label: 'readelf --syms' }).stdout.split(/\r?\n/)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8 || !/^\d+:$/.test(f[0]) || f[0] === '0:' || f[6] !== 'UND') continue;
    (f[4] === 'GLOBAL' ? strong : weak).push(f[7]);
  }
  return { strong, weak };
}
function elfHeader(elf) {
  const h = run([READELF, '-h', elf], { label: 'readelf -h' }).stdout;
  const flags = (h.match(/Flags:\s+(0x[0-9a-f]+)/) || [])[1] || '0x0';
  return {
    arm: /Machine:\s+ARM/.test(h), class32: /Class:\s+ELF32/.test(h),
    littleEndian: /little endian/.test(h), type: (h.match(/Type:\s+(\S+)/) || [])[1],
    flags, softFloat: !!(parseInt(flags, 16) & 0x200),
  };
}
function pct(a, b) { return b ? +(((a - b) / b) * 100).toFixed(4) : 0; }

function main() {
  fs.mkdirSync(CAND, { recursive: true });
  const fh = coreFlagsHash();
  const packs = [
    { key: 'core', path: CORE_PACK },
    { key: 'Wire', path: WIRE_PACK },
    { key: 'SPI', path: path.join(WORKTREE, 'dist/libs/spi/1.0/rp2040/608479fd/pack.tar.br') },
    { key: 'Adafruit NeoPixel', path: path.join(WORKTREE, 'dist/libs/neopixel/1.15.5/rp2040/608479fd/pack.tar.br') },
  ];
  const packEvidence = [];
  for (const p of packs) {
    const r = verifyPackFile(p.path, { expectedFlagsHash: fh });
    if (!r.ok) throw new Error(`${p.key}: pack verification failed: ${r.errors.join('; ')}`);
    packEvidence.push({ name: r.meta.name, version: r.meta.version, kind: r.meta.kind,
      pack: p.path, sha256: sha(p.path), bytes: fs.statSync(p.path).size,
      flagsHash: r.meta.flagsHash, verified: r.ok });
  }
  const coreDir = path.join(PACKS, 'core');
  const core = unpack(CORE_PACK, coreDir);
  const libDirs = {};
  for (const p of packs.slice(1)) {
    const key = p.key.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase();
    const u = unpack(p.path, path.join(PACKS, key));
    libDirs[p.key] = { root: path.join(PACKS, key), meta: u.meta, members: u.members };
  }
  const cp = core.plan;
  const packGaps = fillCorePackGaps(coreDir);

  // ---- 1. clang compile the arduino-cli-generated sketch TU from pack headers
  const src = path.join(REF, 'sketch/multilib.ino.cpp');
  if (!fs.existsSync(src)) throw new Error(`missing arduino-cli generated sketch TU: ${src}`);
  const obj = path.join(CAND, 'multilib.ino.cpp.o');
  const includes = [
    ...packIncludes(cp.includes, coreDir),
    ...Object.entries(libDirs).map(([name, d]) => `-I${path.join(d.root, 'include', name)}`),
  ];
  const sketchStep = cp.steps.find(s => s.id === 'sketch');
  if (!sketchStep) throw new Error('core plan has no sketch step');
  const compileArgv = sketchStep.argv.flatMap(a => {
    if (a === '{{INCLUDES}}') return includes;
    if (a === '{{DEFINES}}') return cp.defines;
    if (a === '{{IN}}') return [src];
    if (a === '{{OUT}}') return [obj];
    return [a];
  });
  fs.writeFileSync(path.join(CAND, 'clang.argv.json'), JSON.stringify([CLANGXX, ...compileArgv], null, 2) + '\n');
  const cc = run([CLANGXX, ...compileArgv], { label: 'clang++ -c (pack headers)' });

  // ---- 2. ld.lld link with core plan arguments and pack-supplied objects/libs
  const linkStep = cp.steps.find(s => s.id === 'link');
  if (!linkStep) throw new Error('core plan has no link step');
  const elf = path.join(CAND, 'app.elf');
  const map = path.join(CAND, 'app.map');
  const libObjs = Object.values(libDirs).flatMap(d =>
    Object.keys(d.meta.files || {}).filter(f => f.startsWith('obj/')).map(f => path.join(d.root, f)));
  // boot2.o/ota.o are required by the memmap script and the arduino-cli link
  // line; the core pack ships both under link/. They are pack members, not
  // invented flags.
  const objs = [obj, ...libObjs, path.join(coreDir, 'link/boot2.o'), path.join(coreDir, 'link/ota.o')];
  const libs = (cp.libraries || []).map(rel => path.join(coreDir, rel.replace(/^\//, '')));
  for (const f of [...objs, ...libs]) if (!fs.existsSync(f)) throw new Error(`pack member missing: ${f}`);
  const linkArgv = linkStep.argv.flatMap(a => {
    if (a.includes('{{LINKER_SCRIPT}}')) return ['--script=' + path.join(coreDir, 'link/memmap_default.ld')];
    if (a === '{{OUT}}') return [elf];
    if (a === '{{OBJS}}') return objs;
    if (a === '{{LIBS}}') return libs;
    return [a];
  });
  // -Map is evidence-only (no ABI effect) so the pulled pack members are auditable.
  linkArgv.splice(1, 0, '-Map', map);
  fs.writeFileSync(path.join(CAND, 'lld.argv.json'), JSON.stringify([LD_LLD, ...linkArgv], null, 2) + '\n');
  const link = run([LD_LLD, ...linkArgv], { label: 'ld.lld (pack objects/libs)', allowFailure: true });
  fs.writeFileSync(path.join(CAND, 'lld.log'), (link.stderr || '') + (link.stdout || ''));
  if (link.status !== 0) {
    fs.writeFileSync(path.join(CAND, 'clang.log'), (cc.stderr || '') + (cc.stdout || ''));
    throw new Error(`ld.lld failed (exit ${link.status}):\n${link.stderr}`);
  }
  fs.writeFileSync(path.join(CAND, 'clang.log'), (cc.stderr || '') + (cc.stdout || ''));

  // ---- 3. measure both sides and emit the L1 evidence -----------------------
  const refElf = path.join(REF, 'multilib.ino.elf');
  const rs = sections(refElf), cs = sections(elf);
  const keys = ['.text', '.data', '.bss'];
  const refS = Object.fromEntries(keys.map(k => [k, rs[k] || 0]));
  const candS = Object.fromEntries(keys.map(k => [k, cs[k] || 0]));
  const ramRef = refS['.data'] + refS['.bss'];
  const ramCand = candS['.data'] + candS['.bss'];
  const und = undefinedSymbols(elf);
  const hdr = elfHeader(elf);
  const textPct = pct(candS['.text'], refS['.text']);
  const ramPct = pct(ramCand, ramRef);
  const l1Verdict = (und.strong.length === 0 && hdr.arm && hdr.softFloat &&
    textPct <= 25 && textPct >= -10 && Math.abs(ramPct) <= 10) ? 'pass' : 'fail';
  const report = {
    schema: 1,
    banner: 'NATIVE ONLY — not browser',
    generatedAt: new Date().toISOString(),
    family: 'rp2040', board: 'pico', fqbn: 'rp2040:rp2040:rpipico',
    sketch: 'multilib/multilib.ino (Wire + SPI + Adafruit NeoPixel)',
    level: 'L1', l1Verdict, l2Claimed: false, ready: false,
    l2Reason: 'No frontend repo, engine or runner in this worktree; no serial/telemetry trace.',
    libraries: packEvidence,
    packSources: {
      core: { pack: CORE_PACK, flagsHash: fh, headers: Object.keys(core.meta.files).filter(f => f.startsWith('include/')).length,
        objects: Object.keys(core.meta.files).filter(f => f.startsWith('obj/')).length },
      libraries: Object.fromEntries(Object.entries(libDirs).map(([k, d]) => [k, { pack: packs.find(p => p.key === k).path,
        headers: Object.keys(d.meta.files).filter(f => f.startsWith('include/')).length,
        objects: Object.keys(d.meta.files).filter(f => f.startsWith('obj/')).length }])),
    },
    packGaps,
    flagsProvenance: {
      compile: 'core pack plan.json steps[id=sketch].argv, includes and defines (verbatim; no hand-added ABI flags)',
      link: 'core pack plan.json steps[id=link].argv and libraries (verbatim; -Map added for evidence only)',
      sysrootHeaders: 'pack -isystem roots redirected to the pinned GCC 5.0.0-9576866 sysroot (plan §5.2); pack carries only the canary header subset',
      toolVersions: { clang: version([CLANGXX, '--version']), ldLld: version([LD_LLD, '--version']), arduinoCli: version([CLI, 'version']) },
    },
    reference: {
      tool: 'arduino-cli 1.5.1 / GCC 16.1.0', elf: refElf, sha256: sha(refElf),
      sections: refS, ramBytes: ramRef, buildLog: path.join(EVAL_ROOT, 'build/reference-compile.log'),
    },
    candidate: {
      tool: 'clang 21 / ld.lld (NDK r28)', elf, sha256: sha(elf), object: obj, objectSha256: sha(obj),
      sections: candS, ramBytes: ramCand, arm: hdr.arm, softFloat: hdr.softFloat,
      unresolved: { strongGlobal: und.strong.length, weak: und.weak.length, names: und.strong },
      linkLog: path.join(CAND, 'lld.log'), map: map,
    },
    deltas: {
      textBytes: candS['.text'] - refS['.text'], dataBytes: candS['.data'] - refS['.data'],
      bssBytes: candS['.bss'] - refS['.bss'], ramBytes: ramCand - ramRef,
      textPct, ramPct,
    },
    l1Band: { textPct: [-10, 25], ramPctAbs: 10, unresolvedStrong: 0, source: 'plan.md §9.3' },
  };
  fs.writeFileSync(path.join(EVAL_ROOT, 'multilib.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`L1 ${l1Verdict}: text ${candS['.text']} vs ${refS['.text']} (${textPct}%), RAM ${ramCand} vs ${ramRef} (${ramPct}%), unresolved ${und.strong.length}`);
  console.log(`wrote ${path.join(EVAL_ROOT, 'multilib.json')}`);
  if (l1Verdict !== 'pass') process.exitCode = 1;
}
main();
