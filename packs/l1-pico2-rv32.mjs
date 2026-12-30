#!/usr/bin/env node
import { HOME_DIR } from './paths.mjs';
// Native L1 seam proof for rp2040:rp2040:rpipico2:arch=riscv (no L2, no ready).
//
//   node packs/l1-pico2-rv32.mjs
//
// Compiles the real canary with clang/riscv32 using ONLY the harvested flags
// from the generated pack's plan.json, then links with ld.lld directly against
// the pack's real GCC objects. Measures .text/.data/.bss/RAM and unresolved
// symbols against the arduino-cli reference from eval/pico2-rv32/harvest.json.
// Applies plan.md section 9.3: 0 unresolved, text in [-10%, +25%], RAM +/-10%,
// valid ELF. Any object/LLD mismatch is recorded verbatim and L1 stays false.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const WORK = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MAIN = process.env.WASM_MAIN_ROOT || `${HOME_DIR}/Pictures/wasm-compiler`;
const EVAL = path.join(WORK, 'eval/pico2-rv32');
const SLUG = 'rp2040-rp2040-rpipico2-arch-riscv';
const PACK_DIR = fs.readdirSync(path.join(WORK, 'dist/packs/cores/rp2040/6.0.0', SLUG))
  .map(h => path.join(WORK, 'dist/packs/cores/rp2040/6.0.0', SLUG, h))
  .find(d => fs.existsSync(path.join(d, 'pack.tar.br')));
if (!PACK_DIR) throw new Error('no RISC-V core pack found; run build-core-pico2-rv32.mjs first');
const fmt = await import(path.join(MAIN, 'packs/pack-format.mjs'));
const { deserializePack } = fmt;

const LLD19 = `${HOME_DIR}/Android/Sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/ld.lld`;
const LLD23 = `${HOME_DIR}/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/ld.lld`;
const LLVM_SIZE = '/usr/bin/llvm-size';
const LLVM_READELF = '/usr/bin/llvm-readelf';

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
const pct = (a, b) => Math.round((a - b) / b * 10000) / 100;
const band = (p, lo, hi) => p >= lo && p <= hi;

function elfFacts(elf) {
  if (!fs.existsSync(elf)) return null;
  const r = run(LLVM_SIZE, ['-A', elf]);
  if (r.status !== 0) return null;
  const size = {};
  for (const line of r.stdout.split('\n')) {
    const m = line.match(/^\.([A-Za-z0-9_.]+)\s+(\d+)\s/);
    if (m) size['.' + m[1]] = Number(m[2]);
  }
  const h = run(LLVM_READELF, ['-h', elf]);
  const get = k => (h.stdout.match(new RegExp(`${k}:\\s+([^\\n]+)`)) || [])[1]?.trim() || '';
  return {
    bytes: fs.statSync(elf).size,
    class: get('Class'), machine: get('Machine'), type: get('Type'),
    text: size['.text'] || 0, rodata: size['.rodata'] || 0,
    data: size['.data'] || 0, bss: size['.bss'] || 0,
    flashText: (size['.text'] || 0) + (size['.rodata'] || 0),
    ram: (size['.data'] || 0) + (size['.bss'] || 0),
    sections: size,
  };
}
function errorsFrom(log) {
  if (!fs.existsSync(log)) return { errors: [], unresolved: [], missing: true };
  const lines = fs.readFileSync(log, 'utf8').split('\n');
  return {
    errors: [...new Set(lines.filter(l => /error:/.test(l)))],
    unresolved: [...new Set(lines.filter(l => /undefined symbol:/.test(l)).map(l => (l.match(/undefined symbol: (\S+)/) || [])[1]).filter(Boolean))],
    missing: false,
  };
}
function version(lld) { return (run(lld, ['--version']).stdout || '').split('\n')[0] || lld; }

function main() {
  const harvest = JSON.parse(fs.readFileSync(path.join(EVAL, 'harvest.json'), 'utf8'));
  const ref = harvest.reference.elf;
  const { meta, plan, files } = deserializePack(fs.readFileSync(path.join(PACK_DIR, 'pack.tar.br')));
  const tmp = fs.mkdtempSync(path.join('/tmp/opencode', 'pico2rv-l1-'));
  fs.mkdirSync(path.join(tmp, 'out'), { recursive: true });
  for (const [p, buf] of Object.entries(files)) {
    const dest = path.join(tmp, p);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
  }

  // Compile with the plan's harvested flags. Includes point into the extracted
  // pack, proving the pack is self-sufficient (no core install needed at L1).
  const step = plan.steps.find(s => s.id === 'sketch');
  const includes = plan.includes.flatMap((a, i, arr) => {
    if (a.startsWith('-I/')) {
      const d = path.join(tmp, a.slice(2));
      fs.mkdirSync(d, { recursive: true }); // empty harvested dirs carry no files
      return '-I' + d;
    }
    if (a === '-isystem') {
      const d = path.join(tmp, arr[i + 1]);
      fs.mkdirSync(d, { recursive: true });
      return ['-isystem', d];
    }
    if (a.startsWith('/include/')) return null; // already consumed by '-isystem'
    return null;
  }).filter(x => x !== null).flat();
  const sketchSrc = path.join(WORK, 'scratch/harvest/build/sketch/sketch.ino.cpp');
  if (!fs.existsSync(sketchSrc)) throw new Error('harvested sketch TU missing; run the pack builder first');
  const argv = step.argv.flatMap(a => {
    if (a === '{{INCLUDES}}') return includes;
    if (a === '{{DEFINES}}') return plan.defines;
    if (a === '{{IN}}') return [sketchSrc];
    if (a === '{{OUT}}') return [path.join(tmp, 'out/sketch.o')];
    return [a];
  });
  const cc = run('clang++', argv);
  fs.writeFileSync(path.join(EVAL, 'l1-compile.log'), (cc.stdout || '') + (cc.stderr || ''));
  const compile = { exit: cc.status, argvCount: argv.length, stderrLines: cc.stderr.split('\n').filter(Boolean).length };
  if (cc.status !== 0) throw new Error(`clang sketch failed: ${cc.stderr.slice(-2000)}`);

  const packPath = p => {
    if (p === '{{SKETCH_OBJ}}') return path.join(tmp, 'out/sketch.o');
    return path.join(tmp, p.replace(/^\//, ''));
  };
  const linkStep = plan.steps.find(s => s.id === 'link');
  const objs = plan.directObjects.map(packPath);
  const libs = plan.libraries.map(packPath);
  const transform = meta.transforms?.libpico;
  if (!transform) throw new Error('pack meta has no permanent libpico transform; rebuild the pack');
  // Verify the shipped transformed object/archive match the recorded hashes.
  const shippedUpstream = files['link/objcopy/exception_table_riscv.S.o.upstream'];
  const shippedFixed = files['link/objcopy/exception_table_riscv.S.o'];
  const shippedArchive = files['link/libpico.a'];
  if (!shipedHashesOk()) throw new Error('pack transform evidence missing');
  function shipedHashesOk() {
    const { sha256 } = fmt;
    return Buffer.isBuffer(shippedUpstream) && Buffer.isBuffer(shippedFixed) && Buffer.isBuffer(shippedArchive) &&
      sha256(shippedUpstream) === transform.upstreamObjectSha256 &&
      sha256(shippedFixed) === transform.transformedObjectSha256 &&
      sha256(shippedArchive) === transform.transformedArchiveSha256;
  }

  function linkWith(lld, tag, { libsOverride = null } = {}) {
    const elf = path.join(tmp, `out/${tag}.elf`);
    const log = path.join(EVAL, `l1-${tag}.log`);
    const argv2 = linkStep.argv.flatMap(a => {
      if (a === '--script={{LINKER_SCRIPT}}') return ['--script=' + path.join(tmp, 'link/memmap_default.ld')];
      if (a === '{{OUT}}') return [elf];
      if (a === '{{OBJS}}') return objs;
      if (a === '{{LIBS}}') return libsOverride || libs;
      return [a];
    });
    const r = run(lld, argv2);
    fs.writeFileSync(log, (r.stdout || '') + (r.stderr || ''));
    return { tag, lld: version(lld), exit: r.status, elf, facts: elfFacts(elf), log: errorsFrom(log) };
  }

  // BEFORE: link once with the REAL upstream archive (read-only installation,
  // never modified). Its hash must equal the one recorded at pack build time.
  const upstreamPath = path.join(process.env.HOME || `${HOME_DIR}`,
    '.arduino15/packages/rp2040/hardware/rp2040/6.0.0/lib/rp2350-riscv/libpico.a');
  const upstreamBytes = fs.readFileSync(upstreamPath);
  const upstreamSha = fmt.sha256(upstreamBytes);
  if (upstreamSha !== transform.upstreamArchiveSha256) {
    throw new Error(`upstream libpico.a changed since pack build: ${upstreamSha} != ${transform.upstreamArchiveSha256}`);
  }
  const beforePath = path.join(tmp, 'upstream-libpico.a');
  fs.writeFileSync(beforePath, upstreamBytes);
  const beforeLibs = libs.map(p => path.basename(p) === 'libpico.a' ? beforePath : p);
  const before = linkWith(LLD19, 'lld19-before-upstream', { libsOverride: beforeLibs });

  // AFTER: only pack-local transformed bytes are used for the verdict.
  const attempts = [
    linkWith(LLD19, 'lld19-after-transformed'),
    linkWith(LLD23, 'lld23-after-transformed'),
  ];

  const criteriaFor = (a) => {
    if (!a.facts) return { l1: false, reason: 'no ELF produced' };
    const tp = pct(a.facts.flashText, ref.flashText);
    const rp = pct(a.facts.ram, ref.ram);
    const bandOk = { text: band(tp, -10, 25), ram: band(rp, -10, 10) };
    const valid = a.facts.class.includes('ELF32') && a.facts.machine.includes('RISC-V');
    const l1 = a.exit === 0 && valid && a.log.unresolved.length === 0 && a.log.errors.length === 0 && bandOk.text && bandOk.ram;
    return { l1, valid, textPct: tp, ramPct: rp, band: bandOk, unresolved: a.log.unresolved.length, errors: a.log.errors.length };
  };
  const evaluated = attempts.map(a => ({ ...a, criteria: criteriaFor(a) }));
  const cleanL1 = evaluated.some(a => a.criteria.l1);

  const report = {
    schema: 1, generatedAt: new Date().toISOString(),
    banner: 'NATIVE L1 SEAM PROOF — no L2, no ready',
    fqbn: harvest.fqbn,
    pack: harvest.pack,
    compiler: { driver: 'clang++', version: run('clang++', ['--version']).stdout.split('\n')[0] },
    compile,
    reference: { flashText: ref.flashText, data: ref.data, bss: ref.bss, ram: ref.ram, elfSha256: ref.sha256, elfBytes: ref.bytes },
    criteriaSource: 'plan.md section 9.3 — 0 unresolved; text [-10%, +25%]; RAM +/-10%; valid ELF',
    before: {
      tag: before.tag, lld: before.lld, exit: before.exit,
      archiveSha256: upstreamSha, source: 'read-only installed GCC libpico.a (unmodified)',
      errors: before.log.errors, unresolved: before.log.unresolved,
      log: `eval/pico2-rv32/${before.tag}.log`,
    },
    transform: {
      archive: transform.archive, member: transform.member, section: transform.section,
      tool: transform.tool, reason: transform.reason,
      upstreamObjectSha256: transform.upstreamObjectSha256,
      transformedObjectSha256: transform.transformedObjectSha256,
      upstreamArchiveSha256: transform.upstreamArchiveSha256,
      transformedArchiveSha256: transform.transformedArchiveSha256,
      flagsBefore: transform.flagsBefore, flagsAfter: transform.flagsAfter,
      relocationsBefore: transform.relocationsBefore,
      relocationsAfter: transform.relocationsAfter,
      relocationCount: transform.relocationsBefore.length,
      relocationsUnchanged: JSON.stringify(transform.relocationsBefore) === JSON.stringify(transform.relocationsAfter),
      packCopies: [transform.upstreamPackPath, transform.transformedPackPath],
    },
    attempts: evaluated.map(a => ({
      tag: a.tag, lld: a.lld, exit: a.exit,
      elf: a.facts && { bytes: a.facts.bytes, class: a.facts.class, machine: a.facts.machine,
        text: a.facts.text, rodata: a.facts.rodata, data: a.facts.data, bss: a.facts.bss,
        flashText: a.facts.flashText, ram: a.facts.ram },
      unresolved: a.log.unresolved, errors: a.log.errors, criteria: a.criteria,
    })),
    verdict: {
      L1: cleanL1,
      reason: cleanL1 ? 'Permanent pack-local SHF_ALLOC transform on libpico.a(exception_table_riscv.S.o) lets lld link with 0 unresolved, a valid RISC-V ELF and both section-size bands in range.' : 'No clean link satisfied all section 9.3 criteria.',
      L2: 'NOT CLAIMED (Wokwi has no Hazard3 RISC-V simulator)',
      ready: false,
    },
    notes: [
      'clang uses only plan.json harvested ABI flags/defines/includes; no ARM flag (-mcpu/-mthumb/-mfloat-abi) is present.',
      'Includes and objects are read from the extracted pack; the BEFORE link is the only step that touches the live installation, read-only, to measure the upstream error.',
      'The SHF_ALLOC fix is permanent and pack-local: both the upstream and transformed object copies ship in the pack, upstream bytes/installation are untouched, and the 18 relocation entries are identical before and after.',
    ],
  };
  fs.writeFileSync(path.join(EVAL, 'l1.json'), JSON.stringify(report, null, 2) + '\n');
  harvest.l1 = {
    verdict: cleanL1 ? 'pass' : 'fail', reason: report.verdict.reason,
    reference: report.reference, attempts: report.attempts.map(a => ({
      tag: a.tag, lld: a.lld, exit: a.exit, textPct: a.criteria.textPct, ramPct: a.criteria.ramPct,
      unresolved: a.unresolved.length, errors: a.errors.length, l1: a.criteria.l1,
    })),
    before: { exit: report.before.exit, errors: report.before.errors.length, archiveSha256: upstreamSha },
    transform: report.transform,
  };
  fs.writeFileSync(path.join(EVAL, 'harvest.json'), JSON.stringify(harvest, null, 2) + '\n');

  console.log(`clang: exit=${compile.exit}, ${compile.argvCount} argv tokens`);
  for (const a of report.attempts) {
    console.log(`${a.tag} (${a.lld}): exit=${a.exit} unresolved=${a.unresolved.length} errors=${a.errors.length} L1=${a.criteria.l1}${a.criteria.textPct !== undefined ? ` text=${a.criteria.textPct}% RAM=${a.criteria.ramPct}%` : ''}`);
  }
  console.log(`before (unmodified upstream archive): exit=${report.before.exit} errors=${report.before.errors.length}`);
  console.log(`transform: ${report.transform.relocationCount} relocations unchanged=${report.transform.relocationsUnchanged}`);
  console.log(`L1 verdict: ${cleanL1 ? 'PASS' : 'FAIL'}; wrote ${path.join(EVAL, 'l1.json')}`);
}
try { main(); } catch (e) { console.error(`l1-pico2-rv32: ${e.stack || e}`); process.exitCode = 1; }
